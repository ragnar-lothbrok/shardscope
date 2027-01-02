import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { crc32, deflateRawSync, gzipSync } from "node:zlib";
import { main } from "../src/cli/cli.ts";
import {
  PRESETS, STRATEGIES, analyze, crc16, evenSlots, generateTable, readBytes, rebalanceSlots, redisSlot, sweepCounts, toMarkdown, type Config,
} from "../src/engine/index.ts";
import { unpackIfNeeded, isGzip } from "../src/shared/unpack.ts";

const table = generateTable({ workload: "big-tenants", rows: 5000, seed: 1 });
const bytes = (text: string) => new TextEncoder().encode(text);

// ---- compare keys ----

test("a second key is run with the same settings and matches a run of its own", () => {
  const base: Config = { key: ["tenant_id"], shards: 8, reshardTo: 10, weight: "bytes", time: "created_at" };
  const both = analyze(table, { ...base, compareKeys: [["user_id"], ["tenant_id", "id"]] });
  assert.equal(both.otherKeys.length, 2);
  assert.deepEqual(both.otherKeys.map((k) => k.key), [["user_id"], ["tenant_id", "id"]]);
  const alone = analyze(table, { ...base, key: ["user_id"] });
  assert.deepEqual(both.otherKeys[0]!.results, alone.results);
  assert.deepEqual(both.results, analyze(table, base).results);
  // The two keys really differ on this workload: one tenant is too big, no single user is.
  assert.equal(both.results[0]!.hotKey.level, "too-big");
  assert.equal(both.otherKeys[0]!.results[0]!.hotKey.level, "ok");
});

test("no other key means an empty list and no extra table", () => {
  const report = analyze(table, { key: ["tenant_id"], shards: 4 });
  assert.deepEqual(report.otherKeys, []);
  assert.doesNotMatch(toMarkdown(report), /Keys side by side/);
  const text = toMarkdown(analyze(table, { key: ["tenant_id"], shards: 4, compareKeys: [["user_id"]] }));
  assert.match(text, /## Keys side by side/);
  assert.match(text, /\| user\\_id \| Hash modulo N \|/);
});

test("keys to compare are checked", () => {
  const run = (compareKeys: string[][]) => analyze(table, { key: ["tenant_id"], shards: 4, compareKeys });
  assert.throws(() => run([["tenant_id"]]), /listed twice/);
  assert.throws(() => run([["user_id"], ["user_id"]]), /listed twice/);
  assert.throws(() => run([[]]), /at least one key column/);
  assert.throws(() => run([["nope"]]), /nope/);
  assert.throws(() => run([["id"], ["user_id"], ["region"], ["bytes"], ["created_at"]]), /at most 4/);
});

test("split points given for the first key are not used for another key", () => {
  const report = analyze(table, { key: ["tenant_id"], shards: 4, strategies: ["range"], range: { mode: "custom", points: ["t0005"] }, compareKeys: [["user_id"]] });
  assert.equal(report.results[0]!.shards, 2);
  assert.equal(report.otherKeys[0]!.results[0]!.shards, 4);
  assert.ok(report.notes.some((n) => n.includes("split points you gave belong to the first key")));
});

// ---- shard count sweep ----

test("sweep counts cover the range and stay within 64", () => {
  assert.deepEqual(sweepCounts(2, 6), [2, 3, 4, 5, 6]);
  const wide = sweepCounts(1, 1024);
  assert.ok(wide.length <= 65);
  assert.equal(wide[0], 1);
  assert.equal(wide.at(-1), 1024);
  assert.throws(() => sweepCounts(8, 8), /must be larger/);
  assert.throws(() => sweepCounts(0, 8), /whole number from 1/);
  assert.throws(() => sweepCounts(2, 2000), /whole number from 1/);
});

test("each sweep point matches a run at that shard count", () => {
  const report = analyze(table, { key: ["user_id"], shards: 8, weight: "bytes", sweep: { from: 2, to: 12 } });
  for (const result of report.results) {
    assert.deepEqual(result.sweep!.map((p) => p.shards), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const now = result.sweep!.find((p) => p.shards === 8)!;
    assert.equal(now.rowsMovedShare, 0);
    assert.equal(now.maxToAverage, result.load.maxToAverage);
  }
  for (const n of [3, 12]) {
    const moved = analyze(table, { key: ["user_id"], shards: 8, weight: "bytes", reshardTo: n });
    const fresh = analyze(table, { key: ["user_id"], shards: n, weight: "bytes" });
    report.results.forEach((result, i) => {
      const point = result.sweep!.find((p) => p.shards === n)!;
      assert.equal(point.rowsMovedShare, moved.results[i]!.reshard!.rowsMovedShare);
      assert.ok(Math.abs(point.maxToAverage - moved.results[i]!.reshard!.maxToAverageAfter) < 1e-9);
      // For the hash strategies, moving to n shards gives the same placement as starting with n.
      if (result.strategy !== "range") assert.ok(Math.abs(point.largestShare - fresh.results[i]!.load.largestShare) < 1e-9);
    });
  }
});

test("the sweep shows where one large key stops more shards from helping", () => {
  const report = analyze(table, { key: ["tenant_id"], shards: 8, strategies: ["modulo"], sweep: { from: 2, to: 32 } });
  const result = report.results[0]!;
  const top = result.hotKey.topShare;
  for (const p of result.sweep!) assert.ok(p.largestShare >= top - 1e-12);
  const last = result.sweep!.at(-1)!;
  assert.ok(last.largestShare < top * 1.3, "the largest shard is little more than the big key");
  assert.ok(last.maxToAverage > 5);
  assert.match(toMarkdown(report), /## As the shard count changes/);
});

test("no sweep is run unless asked", () => {
  const report = analyze(table, { key: ["tenant_id"], shards: 4 });
  for (const r of report.results) assert.equal(r.sweep, null);
  assert.doesNotMatch(toMarkdown(report), /As the shard count changes/);
});

// ---- gzip ----

async function collect(source: AsyncIterable<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of source) text += decoder.decode(chunk, { stream: true });
  return text + decoder.decode();
}
async function* pieces(data: Uint8Array, size: number): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < data.length; i += size) yield data.subarray(i, i + size);
}

test("gzip input is unpacked, however it is cut into pieces", async () => {
  const text = "tenant,bytes\n" + Array.from({ length: 3000 }, (_, i) => `t${i % 40},${i}`).join("\n") + "\n";
  const packed = gzipSync(text);
  assert.ok(isGzip(packed));
  for (const size of [1, 7, 4096, packed.length]) assert.equal(await collect(unpackIfNeeded(pieces(packed, size))), text);
  const fromGzip = await readBytes(unpackIfNeeded(pieces(packed, 500)));
  const plain = await readBytes(pieces(bytes(text), 500));
  assert.equal(fromGzip.rows, 3000);
  assert.deepEqual(analyze(fromGzip, { key: ["tenant"], shards: 4 }).results, analyze(plain, { key: ["tenant"], shards: 4 }).results);
});

test("plain input passes through untouched", async () => {
  assert.equal(isGzip(bytes("a,b\n")), false);
  for (const text of ["", "a", "a,b\n1,2\n"]) {
    for (const size of [1, 3, 100]) assert.equal(await collect(unpackIfNeeded(pieces(bytes(text), size))), text);
  }
});

test("a damaged gzip file is reported in plain words", async () => {
  const packed = gzipSync("tenant,bytes\n" + "t1,5\n".repeat(5000));
  await assert.rejects(collect(unpackIfNeeded(pieces(packed.subarray(0, packed.length - 20), 64))), /could not be unpacked/);
  const broken = Uint8Array.from(packed);
  broken.fill(0xff, 12, 40);
  await assert.rejects(collect(unpackIfNeeded(pieces(broken, 64))), /could not be unpacked/);
});

// ---- zip ----

/** A small zip writer. With `later`, sizes come after the data, as tools that stream write them. */
function zip(files: [name: string, text: string][], { later = false, store = false, flags = 0 } = {}): Uint8Array {
  const local: Buffer[] = [], list: Buffer[] = [];
  let at = 0;
  for (const [name, text] of files) {
    const data = Buffer.from(text), body = store ? data : deflateRawSync(data), title = Buffer.from(name);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); common.writeUInt16LE(flags | (later ? 8 : 0), 2); common.writeUInt16LE(store ? 0 : 8, 4);
    common.writeUInt32LE(crc32(data), 10); common.writeUInt32LE(body.length, 14); common.writeUInt32LE(data.length, 18); common.writeUInt16LE(title.length, 22);
    const head = Buffer.from(common);
    if (later) head.fill(0, 10, 22);
    const tail = Buffer.alloc(later ? 16 : 0);
    if (later) { tail.writeUInt32LE(0x08074b50, 0); common.copy(tail, 4, 10, 22); }
    const entry = Buffer.concat([Buffer.from("PK\x03\x04"), head, title, body, tail]);
    const where = Buffer.alloc(14);
    where.writeUInt32LE(at, 10);
    list.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\0"), common, where, title]));
    local.push(entry);
    at += entry.length;
  }
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06"); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(list).length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...local, ...list, end]);
}

test("a zip with one file in it is unpacked", async () => {
  const text = "tenant,bytes\n" + Array.from({ length: 3000 }, (_, i) => `t${i % 7},${i}\n`).join("");
  for (const options of [{}, { later: true }, { store: true }]) {
    for (const size of [1000, 1e6]) assert.equal(await collect(unpackIfNeeded(pieces(zip([["data/", ""], ["data/sample.csv", text], ["__MACOSX/data/._sample.csv", "x"]], options), size))), text);
  }
});

test("a zip that cannot be used says why", async () => {
  const refuse = (packed: Uint8Array, why: RegExp) => assert.rejects(collect(unpackIfNeeded(pieces(packed, 500))), why);
  const good = zip([["a.csv", "a,b\n1,2\n".repeat(50)]]);
  await refuse(zip([["a.csv", "a"], ["b.csv", "b"]]), /holds 2 files/);
  await refuse(zip([]), /no file in it/);
  await refuse(zip([["[Content_Types].xml", "<x/>"], ["xl/workbook.xml", "<x/>"]]), /Export the sheet as CSV/);
  await refuse(zip([["a.csv", "a"]], { flags: 1 }), /password/);
  await refuse(good.slice(0, good.length - 30), /cut short or damaged/);
  const wrong = Uint8Array.from(zip([["a.csv", "a,b\n1,2\n"]], { store: true }));
  wrong[30 + 5 + 4]! ^= 1;
  await refuse(wrong, /cut short or damaged/);
});

// ---- Redis Cluster slots ----

test("CRC16 matches the value in the Redis Cluster specification", () => {
  assert.equal(crc16(bytes("123456789")), 0x31c3);
  assert.equal(crc16(bytes("")), 0);
});

test("key slots match the ones the Redis documentation shows", () => {
  // From the redis-cli session in the Redis "Scale with Redis Cluster" guide.
  assert.equal(redisSlot("foo"), 12182);
  assert.equal(redisSlot("hello"), 866);
});

test("hash tags follow the examples in the specification", () => {
  assert.equal(redisSlot("{user1000}.following"), redisSlot("user1000"));
  assert.equal(redisSlot("{user1000}.followers"), redisSlot("user1000"));
  assert.equal(redisSlot("foo{bar}{zap}"), redisSlot("bar"));
  assert.equal(redisSlot("foo{{bar}}zap"), redisSlot("{bar"));
  // An empty tag means the whole key is hashed.
  assert.notEqual(redisSlot("foo{}{bar}"), redisSlot("bar"));
  assert.equal(redisSlot("{}foo"), crc16(bytes("{}foo")) % 16384);
  assert.equal(redisSlot("foo{bar"), crc16(bytes("foo{bar")) % 16384);
});

test("slots are shared evenly and a change of node count moves as few as it can", () => {
  for (const [from, to] of [[3, 4], [8, 10], [10, 8], [5, 1], [1, 7], [6, 6]] as const) {
    const before = evenSlots(from);
    const after = rebalanceSlots(before, to);
    const have = new Array<number>(to).fill(0);
    let moved = 0;
    after.forEach((node, slot) => { assert.ok(node >= 0 && node < to); have[node]!++; if (node !== before[slot]) moved++; });
    assert.ok(Math.max(...have) - Math.min(...have) <= 1, `${from} to ${to} is even`);
    const least = Math.abs(to - from) / Math.max(from, to);
    assert.ok(Math.abs(moved / 16384 - least) < 0.001, `${from} to ${to} moved ${moved}`);
  }
  const sizes = new Array<number>(3).fill(0);
  for (const node of evenSlots(3)) sizes[node]!++;
  assert.deepEqual(sizes, [5462, 5461, 5461]);
});

test("the Redis preset runs only when asked, and places keys by slot", () => {
  assert.ok(!STRATEGIES.includes("redis-cluster"));
  assert.ok(PRESETS.includes("redis-cluster"));
  assert.equal(analyze(table, { key: ["tenant_id"], shards: 8 }).results.length, 4);
  const report = analyze(table, { key: ["tenant_id"], shards: 8, reshardTo: 10, strategies: ["redis-cluster"], queries: [{ name: "mine", filters: [{ column: "tenant_id", range: false }] }, { name: "all", filters: [] }] });
  const result = report.results[0]!;
  assert.equal(result.label, "Redis Cluster slots");
  const owners = evenSlots(8);
  for (const key of result.biggestKeys) assert.equal(key.shard, owners[redisSlot(key.key)]);
  assert.equal(result.rows.perShard.reduce((a, b) => a + b, 0), 5000);
  assert.equal(result.queries[0]!.reach, "one");
  assert.equal(result.queries[1]!.reach, "all");
  assert.equal(result.reshard!.expectedShare, 0.2);
  assert.ok(report.notes.some((n) => n.startsWith("Redis Cluster slots:")));
  assert.throws(() => analyze(table, { key: ["tenant_id"], shards: 8, strategies: ["mongo" as never] }), /Unknown strategy "mongo"/);
});

test("key columns are joined with a colon for the Redis preset", () => {
  const report = analyze(table, { key: ["tenant_id", "user_id"], shards: 8, strategies: ["redis-cluster"] });
  const owners = evenSlots(8);
  const top = report.results[0]!.biggestKeys[0]!;
  assert.equal(top.shard, owners[redisSlot(top.key.replace(" | ", ":"))]);
});

// ---- command line ----

test("the command line takes the new options and reads a gzip file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shardscope-"));
  try {
    const plain = join(dir, "sample.csv");
    await main(["generate", "--workload", "big-tenants", "--rows", "3000", "--out", plain]);
    const packed = join(dir, "sample.csv.gz");
    await writeFile(packed, gzipSync(await readFile(plain)));
    const run = async (file: string, more: string[] = []) => {
      let text = "";
      await main(["analyze", file, "--key", "tenant_id", "--format", "json", ...more], (t) => { text += t; });
      return JSON.parse(text);
    };
    assert.deepEqual((await run(packed)).results, (await run(plain)).results);
    const report = await run(packed, ["--compare-key", "user_id", "--compare-key", "tenant_id,id", "--sweep", "2:6", "--strategies", "modulo,redis-cluster"]);
    assert.deepEqual(report.otherKeys.map((k: { key: string[] }) => k.key), [["user_id"], ["tenant_id", "id"]]);
    assert.deepEqual(report.results.map((r: { strategy: string }) => r.strategy), ["modulo", "redis-cluster"]);
    assert.equal(report.results[0].sweep.length, 5);
    let columns = "";
    await main(["columns", packed], (t) => { columns += t; });
    assert.match(columns, /tenant_id\ttext/);
    await assert.rejects(run(plain, ["--sweep", "8"]), /--sweep needs a value like/);
    await assert.rejects(run(plain, ["--sweep", "a:b"]), /two whole numbers/);
    await assert.rejects(run(plain, ["--sweep", "9:3"]), /must be larger/);
    await assert.rejects(run(plain, ["--compare-key", "tenant_id"]), /listed twice/);
    await assert.rejects(run(plain, ["--strategies", "mongo"]), /Unknown strategy/);
  } finally {
    await rm(dir, { recursive: true });
  }
});
