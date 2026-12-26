import assert from "node:assert/strict";
import { test } from "node:test";
import {
  WORKLOADS, analyze, generateRows, generateTable, parseQueries, parseText, toJson, toMarkdown,
  type Config, type StrategyName, type Table,
} from "../src/engine/index.ts";

const run = (table: Table, config: Config, strategy: StrategyName) => analyze(table, { ...config, strategies: [strategy] }).results[0]!;
const table = (header: string, rows: string[]) => parseText([header, ...rows].join("\n"));
const unique = table("id", Array.from({ length: 40_000 }, (_, i) => `k${i}`));

// 1,000 rows: tenant "big" has 400, the other 600 have one row each.
const heavy = table("tenant,seq", Array.from({ length: 1000 }, (_, i) => `${i < 400 ? "big" : `t${i}`},${i}`));

test("unique keys spread evenly under every strategy", () => {
  const { results } = analyze(unique, { key: ["id"], shards: 16, virtualNodes: 512 });
  for (const r of results) {
    assert.equal(r.rows.perShard.reduce((a, b) => a + b, 0), 40_000);
    assert.ok(r.rows.maxToAverage < (r.strategy === "ring" ? 1.25 : 1.1), `${r.strategy} ${r.rows.maxToAverage}`);
    assert.equal(r.hotKey.level, "ok");
  }
});

test("a chi-squared check does not reject even spread for modulo", () => {
  const { rows } = run(unique, { key: ["id"], shards: 16 }, "modulo");
  const chi = rows.perShard.reduce((a, n) => a + (n - 2500) ** 2 / 2500, 0);
  assert.ok(chi < 37.7, `chi-squared ${chi} on 15 degrees of freedom (p = 0.001 at 37.7)`);
});

test("a heavy key is measured and flagged", () => {
  for (const strategy of ["modulo", "ring", "range"] as const) {
    const r = run(heavy, { key: ["tenant"], shards: 8 }, strategy);
    assert.equal(r.biggestKeys[0]!.key, "big");
    assert.equal(r.biggestKeys[0]!.rows, 400);
    assert.deepEqual(r.hotKey, { topShare: 0.4, usefulShards: 2, level: "too-big" });
    assert.ok(r.load.maxToAverage >= 3.2);
    assert.match(r.watch.join(" "), /One key alone \(big\)/);
  }
  assert.ok(Math.abs(run(heavy, { key: ["tenant"], shards: 8 }, "range").load.maxToAverage - 3.2) < 1e-9);
});

test("adding shards does not shrink a heavy key's shard, but bucketing does", () => {
  const at = (shards: number) => run(heavy, { key: ["tenant"], shards }, "modulo").load.largestShare;
  assert.ok(at(8) >= 0.4 && at(512) >= 0.4);
  const split = run(heavy, { key: ["tenant"], shards: 8, compound: { kind: "bucket", column: "seq", buckets: 32 } }, "compound");
  assert.ok(split.load.largestShare < 0.25);
  assert.equal(split.hotKey.level, "ok");
});

test("load follows the weight column", () => {
  const t = table("k,w", ["a,1", "b,1", "c,98", "d,x", "e,-5"]);
  const report = analyze(t, { key: ["k"], shards: 2, weight: "w", strategies: ["modulo"] });
  assert.equal(report.results[0]!.biggestKeys[0]!.loadShare, 0.98);
  assert.match(report.notes.join(" "), /2 rows have a blank, negative or non-numeric w/);
});

test("ranges compare numbers as numbers and text as text", () => {
  const range = { mode: "custom", points: ["9", "10"] } as const;
  const numbers = run(table("n", ["2", "9", "10", "100"]), { key: ["n"], shards: 5, range: { mode: "custom", points: [...range.points] } }, "range");
  assert.equal(numbers.shards, 3);
  assert.deepEqual(numbers.rows.perShard, [1, 1, 2]);
  const text = run(table("n", ["2", "9", "10", "x"]), { key: ["n"], shards: 2, range: { mode: "custom", points: ["3"] } }, "range");
  assert.deepEqual(text.rows.perShard, [2, 2]);
  assert.throws(() => run(heavy, { key: ["seq"], shards: 2, range: { mode: "custom", points: ["10", "9"] } }, "range"), /must go upwards/);
});

test("ids longer than a double can hold still sort correctly", () => {
  const t = table("id", ["9007199254740993", "9007199254740992", "9007199254740994", "9007199254740995"]);
  const r = run(t, { key: ["id"], shards: 2, range: { mode: "custom", points: ["9007199254740993"] } }, "range");
  assert.deepEqual(r.rows.perShard, [1, 3]);
});

test("time-ordered ids: totals look even while one range takes all the current load", () => {
  const t = generateTable({ workload: "time-ids", rows: 20_000, seed: 1 });
  const base: Config = { key: ["id"], shards: 8, time: "created_at" };
  const range = run(t, base, "range");
  assert.ok(range.load.maxToAverage < 1.01);
  assert.ok(range.time!.averageHotRatio > 7.5);
  assert.equal(range.time!.changes, 7);
  assert.match(range.watch.join(" "), /concentrated in time/);
  assert.ok(run(t, base, "modulo").time!.averageHotRatio < 1.5);
  // Split points fixed from the first half: the last shard takes the whole second half.
  const old = run(t, { ...base, range: { mode: "history", fraction: 0.5 } }, "range");
  assert.ok(old.load.perShard[7]! / 20_000 > 0.55);
});

test("range resharding moves only the upper half of split ranges", () => {
  const r = run(unique, { key: ["id"], shards: 8, reshardTo: 16 }, "range");
  assert.ok(Math.abs(r.reshard!.rowsMovedShare - 0.5) < 0.01);
  assert.equal(r.reshard!.expectedShare, null);
  assert.ok(r.reshard!.maxToAverageAfter < 1.05);
});

test("resharding inside a report agrees with the formulas", () => {
  const { results } = analyze(unique, { key: ["id"], shards: 8, reshardTo: 9, virtualNodes: 512, strategies: ["modulo", "ring"] });
  for (const { reshard } of results) assert.ok(Math.abs(reshard!.rowsMovedShare - reshard!.expectedShare!) < 0.03);
  assert.ok(results[0]!.reshard!.rowsMovedShare > 0.85 && results[1]!.reshard!.rowsMovedShare < 0.15);
});

test("query fit", () => {
  const queries = parseQueries("mine: tenant\npoint: tenant, seq\nrecent: seq (range)\nother: nope\ntenant");
  assert.deepEqual(queries[2], { name: "recent", filters: [{ column: "seq", range: true }] });
  assert.equal(queries[4]!.name, "tenant");
  const reach = (config: Config, s: StrategyName) => run(heavy, { queries, ...config }, s).queries.map((q) => q.reach);
  assert.deepEqual(reach({ key: ["tenant"], shards: 8 }, "modulo"), ["one", "one", "all", "unknown", "one"]);
  assert.deepEqual(reach({ key: ["tenant", "seq"], shards: 8 }, "ring"), ["all", "one", "all", "unknown", "all"]);
  assert.deepEqual(reach({ key: ["seq"], shards: 8 }, "range"), ["all", "one", "some", "unknown", "all"]);
  const compound: Config = { key: ["tenant"], shards: 8, compound: { kind: "bucket", column: "seq", buckets: 4 } };
  assert.deepEqual(reach(compound, "compound"), ["some", "one", "all", "unknown", "some"]);
  assert.ok(run(heavy, { queries, ...compound }, "compound").queries[0]!.most! <= 4);
  // A key prefix on ranges: "big" is 40% of rows, so it covers several of 8 ranges.
  const prefix = run(heavy, { key: ["tenant", "seq"], shards: 8, queries }, "range").queries[0]!;
  assert.equal(prefix.reach, "some");
  assert.ok(prefix.most! >= 3 && prefix.most! <= 5);
});

test("a time bucket puts one tenant's hours on different shards", () => {
  const t = generateTable({ workload: "big-tenants", rows: 5000, seed: 2 });
  const r = run(t, { key: ["tenant_id"], shards: 8, compound: { kind: "time", column: "created_at", unit: "day" }, queries: parseQueries("tenant_id, created_at (range)") }, "compound");
  assert.equal(r.queries[0]!.reach, "some");
  assert.equal(r.hotKey.level, "ok");
});

test("generators repeat for a seed and differ between seeds", () => {
  for (const { name } of WORKLOADS) {
    const rows = (seed: number) => [...generateRows({ workload: name, rows: 200, seed })];
    assert.deepEqual(rows(7), rows(7));
    assert.notDeepEqual(rows(7), rows(8));
  }
  const [first] = generateRows({ workload: "even", rows: 1, seed: 1 });
  assert.deepEqual(first, ["8706c4ebfb2627fd", "t0003", "u0003-144", "br", "2026-01-19T19:29:35.654Z", "424"]);
});

test("the same input gives the same exports, and Markdown cells are escaped", () => {
  const t = table("k,w", ['"a|b <i>",1', "c,2"]);
  const report = () => analyze(t, { key: ["k"], shards: 2, reshardTo: 3, queries: parseQueries("k") });
  assert.equal(toJson(report()), toJson(report()));
  assert.equal(JSON.parse(toJson(report())).results.length, 4);
  assert.ok(toMarkdown(report()).includes("a\\|b \\<i\\>"));
});

test("bad settings give clear errors", () => {
  assert.throws(() => analyze(heavy, { key: [], shards: 8 }), /at least one key/);
  assert.throws(() => analyze(heavy, { key: ["zip"], shards: 8 }), /no column called "zip"/);
  assert.throws(() => analyze(heavy, { key: ["tenant"], shards: 0 }), /whole number/);
  assert.throws(() => analyze(heavy, { key: ["tenant"], shards: 2, time: "tenant" }), /No dates/);
  assert.throws(() => analyze(heavy, { key: ["tenant"], shards: 2, range: { mode: "history", fraction: 0.5 } }), /needs a time column/);
});

test("uneven windows caused by too few rows are put down to chance", () => {
  const t = table("id,when", Array.from({ length: 3000 }, (_, i) => `c${i},${1767225600 + i * 60}`));
  const r = run(t, { key: ["id"], shards: 200, time: "when" }, "modulo");
  assert.match(r.watch.join(" "), /too few rows in each time window/);
  assert.match(r.watch.join(" "), /chance alone gives about/);
  assert.doesNotMatch(r.watch.join(" "), /concentrated in time/);
});

test("a bucket taken from a key column is pointed out", () => {
  const note = (column: string) => analyze(heavy, { key: ["tenant"], shards: 4, compound: { kind: "bucket", column, buckets: 4 } }).notes.join(" ");
  assert.match(note("tenant"), /already in the key/);
  assert.doesNotMatch(note("seq"), /already in the key/);
});

test("one shard, one key and one row work", () => {
  for (const r of analyze(table("k", ["a"]), { key: ["k"], shards: 1, reshardTo: 2 }).results) {
    assert.equal(r.load.maxToAverage, 1);
    assert.equal(r.hotKey.level, "ok");
  }
});
