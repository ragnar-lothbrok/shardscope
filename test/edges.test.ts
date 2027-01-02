import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli/cli.ts";
import { HashRing, VERSION, analyze, generateTable, hashString, parseText, toMarkdown } from "../src/engine/index.ts";
import { comparatorFor, sortedPlaces } from "../src/engine/keys.ts";

// ---- engine ----

test("a sample keeps no values from rows that were replaced", () => {
  const text = "k\nabc\n" + Array.from({ length: 3000 }, (_, i) => i).join("\n") + "\n";
  let without = 0;
  for (let seed = 1; seed <= 10; seed++) {
    const table = parseText(text, { maxRows: 50, seed });
    const column = table.columns[0]!;
    const used = new Set(Array.from(column.codes, (c) => column.dict[c]!));
    assert.deepEqual(new Set(column.dict), new Set(["", ...used]));
    assert.equal(column.dict[0], "");
    if (used.has("abc")) continue;
    without++;
    // With the one word gone the column is all numbers, so 9 sorts before 10.
    assert.ok(comparatorFor(column)("9", "10") < 0);
  }
  assert.ok(without > 0);
});

test("sorted places agree with the comparator", () => {
  for (const values of [["10", "9", "007", "7", "-1", "1.5"], ["b", "a", "B", "10", "9"]]) {
    const column = parseText("k\n" + values.join("\n") + "\n").columns[0]!;
    const places = sortedPlaces(column);
    const compare = comparatorFor(column);
    for (let a = 0; a < column.dict.length; a++) {
      for (let b = 0; b < column.dict.length; b++) assert.equal(Math.sign(places[a]! - places[b]!), Math.sign(compare(column.dict[a]!, column.dict[b]!)));
    }
  }
});

test("the ring gives a key to the next point at or after its hash", () => {
  const points = [0, 1, 2].flatMap((s) => [0, 1, 2, 3].map((v) => ({ at: hashString("murmur3", `shard-${s}#${v}`), s }))).sort((a, b) => a.at - b.at);
  const ring = new HashRing(3, 4, "murmur3");
  for (const hash of [0, 2 ** 31, 2 ** 32 - 1, ...points.flatMap((p) => [p.at - 1, p.at, p.at + 1])]) {
    assert.equal(ring.shard(hash), (points.find((p) => p.at >= hash) ?? points[0]!).s);
  }
});

test("a ring is the same whatever rings were built before it", () => {
  const hashes = Array.from({ length: 500 }, (_, i) => hashString("murmur3", `key-${i}`));
  const place = (shards: number, nodes: number, hash: "murmur3" | "fnv1a") => { const ring = new HashRing(shards, nodes, hash); return hashes.map((h) => ring.shard(h)); };
  const first = place(6, 16, "murmur3");
  const other = place(6, 16, "fnv1a");
  for (const [shards, nodes] of [[2, 16], [40, 16], [6, 8], [3, 32]] as const) place(shards, nodes, "murmur3");
  assert.deepEqual(place(6, 16, "murmur3"), first);
  assert.deepEqual(place(6, 16, "fnv1a"), other);
  assert.notDeepEqual(first, other);
});

test("the report names the shards really in use when split points set their number", () => {
  const table = generateTable({ workload: "even", rows: 500, seed: 1 });
  const text = toMarkdown(analyze(table, { key: ["tenant_id"], shards: 8, strategies: ["range"], range: { mode: "custom", points: ["t0500"] }, sweep: { from: 2, to: 4 } }));
  assert.match(text, /from the shards in use now \(2\)/);
  assert.doesNotMatch(text, /from 8 shards/);
});

test("chance is offered as a reason only where placement is random and no key is too big", () => {
  const big = analyze(generateTable({ workload: "big-tenants", rows: 5000, seed: 1 }), { key: ["tenant_id"], shards: 8 });
  for (const r of big.results.filter((x) => x.strategy !== "compound")) assert.ok(!r.watch.some((w) => w.includes("chance alone")), r.label);
  const few = analyze(parseText("k\n" + Array.from({ length: 40 }, (_, i) => `k${i}`).join("\n") + "\n"), { key: ["k"], shards: 8, strategies: ["modulo"] });
  assert.ok(few.results[0]!.watch.some((w) => w.includes("chance alone")));
});

test("settings that would give an empty report are refused", () => {
  const table = parseText("a,b\n1,2\n");
  assert.throws(() => analyze(table, { key: ["a"], shards: 2, strategies: [] }), /at least one strategy/);
  assert.throws(() => analyze(table, { key: ["a"], shards: 2, strategies: ["ring", "ring"] }), /listed twice/);
  assert.throws(() => analyze({ ...table, rows: 0 }, { key: ["a"], shards: 2 }), /no rows/);
});

test("query filters on part of a range key count the shards the key crosses", () => {
  const table = generateTable({ workload: "big-tenants", rows: 2000, seed: 1 });
  const report = analyze(table, {
    key: ["tenant_id", "id"], shards: 8, strategies: ["range"],
    queries: [{ name: "tenant", filters: [{ column: "tenant_id", range: false }] }, { name: "ids", filters: [{ column: "id", range: true }] }, { name: "span", filters: [{ column: "tenant_id", range: true }] }],
  });
  const [tenant, ids, span] = report.results[0]!.queries;
  assert.equal(tenant!.reach, "some");
  assert.ok(tenant!.most! >= 3 && tenant!.most! < 8, "the 30% tenant crosses several of 8 shards");
  assert.equal(ids!.reach, "all");
  assert.equal(span!.reach, "some");
  assert.equal(span!.average, null);
});

test("the version is the same everywhere", () => {
  const read = (name: string) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));
  assert.equal(read("package.json").version, VERSION);
  assert.equal(read("package-lock.json").version, VERSION);
});

// ---- command line, run as a real process ----

const CLI = fileURLToPath(new URL("../src/cli/cli.ts", import.meta.url));
const run = (args: string[], stdin = "") => new Promise<{ code: number; out: string; err: string }>((resolve) => {
  const child = execFile(process.execPath, [CLI, ...args], (error, out, err) => resolve({ code: error ? Number(error.code) : 0, out, err }));
  child.stdin!.on("error", () => {});
  child.stdin!.end(stdin);
});

test("the command reads standard input and exits with 0", async () => {
  const { code, out, err } = await run(["analyze", "-", "--key", "a", "--shards", "2"], "a,b\n1,2\n3,4\n");
  assert.equal(code, 0);
  assert.equal(err, "");
  assert.match(out, /^# Shard key report/);
});

test("a mistake prints one plain line and exits with 1", async () => {
  const results = await Promise.all([run(["analyze", "missing.csv", "--key", "a"]), run(["analyze", ".", "--key", "a"]), run(["columns"])]);
  for (const { code, out, err } of results) {
    assert.equal(code, 1);
    assert.equal(out, "");
    assert.match(err, /^shardscope: [^\n]+\n$/);
  }
  assert.match(results[0]!.err, /There is no such file or folder: missing\.csv/);
  assert.match(results[1]!.err, /This is a folder, not a file/);
});

test("help and version", async () => {
  let text = "";
  const write = (t: string) => { text += t; };
  await main(["--version"], write);
  assert.equal(text, `${VERSION}\n`);
  text = "";
  await main([], write);
  assert.match(text, /Analyze options/);
});

test("empty and conflicting options are refused, and every range option works", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shardscope-"));
  try {
    const file = join(dir, "sample.csv");
    await main(["generate", "--rows", "300", "--out", file]);
    const json = async (...more: string[]) => {
      let text = "";
      await main(["analyze", file, "--key", "tenant_id", "--format", "json", ...more], (t) => { text += t; });
      return JSON.parse(text);
    };
    await assert.rejects(json("--splits="), /--splits needs a value/);
    await assert.rejects(json("--query", " "), /--query needs a value/);
    await assert.rejects(json("--strategies", ","), /at least one strategy/);
    await assert.rejects(json("--splits", "a", "--splits-from-oldest", "50"), /not both/);
    await assert.rejects(json("--bucket", "id:4", "--time-bucket", "created_at:day"), /not both/);
    await assert.rejects(json("--bucket", "id"), /column:8/);
    await assert.rejects(json("--format", "xml"), /md or json/);
    await assert.rejects(json("--max-rows", "0"), /at least 1/);
    await assert.rejects(json("--splits-from-oldest", "50"), /needs a time column/);
    await assert.rejects(main(["analyze", file, "extra", "--key", "id"]), /Unexpected argument "extra"/);
    await assert.rejects(main(["generate", "--rows", "0"]), /--rows must be at least 1/);
    await assert.rejects(main(["generate", "--format", "md"]), /csv or jsonl/);

    assert.equal((await json("--splits", "t0300,t0600")).results[2].shards, 3);
    assert.match((await json("--splits-from-oldest", "50", "--time", "created_at")).results[2].how, /oldest 50%/);
    assert.match((await json("--bucket", ":4")).results[3].how, /row number in 4 buckets/);
    assert.equal((await json("--max-rows", "100", "--seed", "2")).input.rowsUsed, 100);
    const out = join(dir, "report.md");
    await main(["analyze", file, "--key", "tenant_id", "--out", out], () => assert.fail("nothing goes to standard output with --out"));
    assert.match(await readFile(out, "utf8"), /^# Shard key report/);
    let text = "";
    await writeFile(join(dir, "array.json"), "[{\"a\":1}]\n");
    text = "";
    await main(["columns", join(dir, "array.json")], (t) => { text += t; });
    assert.match(text, /^a\tnumber\t1\t/m);
  } finally {
    await rm(dir, { recursive: true });
  }
});
