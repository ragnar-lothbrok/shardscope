import assert from "node:assert/strict";
import { test } from "node:test";
import { PRESETS, STRATEGIES, analyze, generateTable, getColumn, parseText, postgresHash, postgresPartition, postgresType, type PostgresType } from "../src/engine/index.ts";

// What PostgreSQL 18.3 answered: the remainder for which satisfies_hash_partition() is true, with modulus 8 and 1000.
// The tables were PARTITION BY HASH on (bigint), (text), (uuid) and (text, bigint). A blank stands for NULL.
const ANSWERS: [kind: string, a: string, b: string, of8: number, of1000: number][] = [
  ["int", "0", "", 0, 768],
  ["int", "1", "", 0, 40],
  ["int", "-1", "", 5, 869],
  ["int", "42", "", 2, 514],
  ["int", "1001", "", 4, 420],
  ["int", "2147483647", "", 7, 119],
  ["int", "-2147483648", "", 6, 606],
  ["int", "4294967296", "", 0, 40],
  ["int", "-4294967297", "", 2, 114],
  ["int", "9223372036854775807", "", 6, 606],
  ["int", "-9223372036854775808", "", 7, 119],
  ["text", "a", "", 6, 342],
  ["text", "t0001", "", 1, 449],
  ["text", "hello world", "", 0, 600],
  ["text", "exactly12byt", "", 2, 450],
  ["text", "exactly 24 bytes long!!!", "", 4, 244],
  ["text", "héllo wörld", "", 1, 913],
  ["text", "a longer key that passes several blocks of twelve bytes", "", 4, 900],
  ["text", "日本", "", 3, 315],
  ["uuid", "00000000-0000-0000-0000-000000000000", "", 5, 925],
  ["uuid", "123e4567-e89b-12d3-a456-426614174000", "", 5, 981],
  ["uuid", "ffffffff-ffff-4fff-bfff-ffffffffffff", "", 7, 535],
  ["text+int", "t0001", "7", 6, 598],
  ["text+int", "t0002", "-9", 0, 200],
  ["text+int", "", "5", 5, 205],
  ["text+int", "t0003", "", 0, 376],
];
const TYPES: Record<string, PostgresType[]> = { int: ["bigint"], text: ["text"], uuid: ["uuid"], "text+int": ["text", "bigint"] };

test("partitions match the ones a real PostgreSQL picks", () => {
  assert.equal(ANSWERS.length, 26);
  for (const [kind, a, b, of8, of1000] of ANSWERS) {
    const types = TYPES[kind]!;
    const hash = postgresHash([a, b].slice(0, types.length), types);
    assert.deepEqual([postgresPartition(hash, 8), postgresPartition(hash, 1000)], [of8, of1000], `${kind} ${a} ${b}`);
  }
});

test("a column's type is read from its values", () => {
  const table = parseText("n,big,u,t,empty,lead\n1,9223372036854775807,123e4567-e89b-12d3-a456-426614174000,t1,,007\n-5,9223372036854775808,FFFFFFFF-FFFF-4FFF-BFFF-FFFFFFFFFFFF,2,,8\n");
  const type = (name: string) => postgresType(getColumn(table, name));
  assert.deepEqual(["n", "big", "u", "t", "empty"].map(type), ["bigint", "text", "uuid", "text", "text"]);
  // Leading zeros would be lost in a number column, so this can only be text.
  assert.equal(type("lead"), "text");
});

test("the PostgreSQL preset runs only when asked and says which types it read", () => {
  assert.ok(!STRATEGIES.includes("postgres-hash") && PRESETS.includes("postgres-hash"));
  const table = generateTable({ workload: "even", rows: 5000, seed: 1 });
  const filters = [{ column: "tenant_id", range: false }];
  const report = analyze(table, { key: ["tenant_id", "id"], shards: 8, reshardTo: 16, strategies: ["postgres-hash"], queries: [{ name: "tenant", filters }, { name: "row", filters: [...filters, { column: "id", range: false }] }] });
  const [result] = report.results;
  assert.equal(result!.how, "PARTITION BY HASH (tenant_id, id), modulus 8");
  // Hash partitioning reads one partition only when every key column is given.
  assert.deepEqual(result!.queries.map((q) => q.reach), ["all", "one"]);
  assert.ok(Math.abs(result!.reshard!.rowsMovedShare - 0.5) < 0.05);
  assert.match(report.notes.join(" "), /tenant_id as text, id as /);
  assert.ok(result!.rows.maxToAverage < 1.2);
});
