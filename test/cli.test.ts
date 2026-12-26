import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli/cli.ts";

test("generate, columns and analyze work together", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shardscope-"));
  try {
    const file = join(dir, "sample.jsonl");
    await main(["generate", "--workload", "big-tenants", "--rows", "2000", "--format", "jsonl", "--out", file]);
    assert.equal((await readFile(file, "utf8")).trim().split("\n").length, 2000);
    let text = "";
    await main(["columns", file], (t) => { text += t; });
    assert.match(text, /tenant_id\ttext/);
    text = "";
    await main(["analyze", file, "--key", "tenant_id", "--shards", "8", "--reshard", "10", "--time", "created_at", "--weight", "bytes", "--time-bucket", "created_at:day", "--query", "mine: tenant_id", "--format", "json"], (t) => { text += t; });
    const report = JSON.parse(text);
    assert.equal(report.results.length, 4);
    assert.equal(report.results[0].hotKey.level, "too-big");
    assert.equal(report.results[0].queries[0].reach, "one");
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("mistakes are explained", async () => {
  await assert.rejects(main(["analyze", "x.csv"]), /--key is required|ENOENT/);
  await assert.rejects(main(["generate", "--workload", "odd"]), /Unknown workload/);
  await assert.rejects(main(["dance"]), /Unknown command/);
});
