import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { generateTable, parseText, profileColumns } from "../src/engine/index.ts";
import { compact, percent, ratio, whole } from "../src/web/dom.ts";
import { guessSetup } from "../src/web/guess.ts";
import type { Request, Response } from "../src/web/worker.ts";

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

test("every element the page script asks for is in the HTML", () => {
  const html = read("site/index.html");
  const script = read("src/web/app.ts");
  const asked = new Set([...script.matchAll(/\b(?:byId|input|select)(?:<\w+>)?\("([^"]+)"/g), ...script.matchAll(/wholeNumber\("([^"]+)"/g)].map((m) => m[1]!));
  const listened = /for \(const id of \[([^\]]+)\]\)/.exec(script)![1]!.matchAll(/"([^"]+)"/g);
  for (const [, id] of listened) asked.add(id!);
  assert.ok(asked.size > 20, "the search found the page's ids");
  for (const id of asked) assert.ok(html.includes(`id="${id}"`), `#${id} is missing from site/index.html`);
});

test("every setting on the page redraws the results when it changes", () => {
  const html = read("site/index.html");
  const script = read("src/web/app.ts");
  const controls = [...html.matchAll(/<(?:input|select|textarea)[^>]*\bid="([^"]+)"/g)].map((m) => m[1]!);
  // These act in their own way: they load data or add a column, rather than change a setting.
  const other = new Set(["file", "workload", "rows", "seed", "key-add", "other-key-add"]);
  const list = /for \(const id of \[([^\]]+)\]\)/.exec(script)![1]!;
  for (const id of controls) if (!other.has(id)) assert.ok(list.includes(`"${id}"`), `#${id} does nothing when it changes`);
});

test("first choices for a file come from its columns", () => {
  const guess = (csv: string) => guessSetup(profileColumns(parseText(csv)));
  assert.deepEqual(guess("when,customer_id,n\n2026-01-01,c1,5\n2026-01-02,c2,6\n"), {
    key: "customer_id", time: "when", queries: ["By customer_id: customer_id", "Recent rows: when (range)"],
  });
  assert.deepEqual(guess("region,n\neu,5\nus,6\n"), { key: "region", time: "", queries: ["By region: region"] });
  assert.equal(guess("created_at,n\n1767225600,5\n1767225700,6\n").time, "created_at", "Unix time is found by name and size");
  assert.equal(guess("format,n\n1767225600,5\n1767225700,6\n").time, "", "a large number alone is not taken for a time");
  assert.equal(guess("day\n2026-01-01\n2026-01-02\n").key, "day", "a file with only a time column still gets a key");
  const made = guessSetup(profileColumns(generateTable({ workload: "even", rows: 50, seed: 1 })));
  assert.equal(made.key, "tenant_id");
  assert.equal(made.time, "created_at");
});

test("numbers on the page are short and readable", () => {
  assert.equal(percent(0), "0%");
  assert.equal(percent(0.0004), "under 0.1%");
  assert.equal(percent(0.034), "3.4%");
  assert.equal(percent(0.5), "50%");
  assert.equal(ratio(1.5), "1.50x");
  assert.equal(whole(1234567.8), "1,234,568");
  assert.equal(compact(9999), "9,999");
  assert.equal(compact(1_250_000), "1.3M");
});

test("the background worker loads, analyses, and recovers from mistakes", async () => {
  const sent: Response[] = [];
  let wake = () => {};
  const scope = globalThis as unknown as { self?: unknown };
  const fake = { postMessage: (m: Response) => { sent.push(m); wake(); }, onmessage: (_: { data: Request }) => {} };
  scope.self = fake;
  await import("../src/web/worker.ts");
  const ask = async (data: Request): Promise<Response> => {
    const from = sent.length;
    fake.onmessage({ data });
    for (;;) {
      const answer = sent.slice(from).find((m) => m.type !== "progress");
      if (answer) return answer;
      await new Promise<void>((resolve) => { wake = resolve; });
    }
  };
  const config = { key: ["tenant"], shards: 2 };

  const early = await ask({ type: "analyze", config });
  assert.ok(early.type === "error" && early.during === "analyze" && /Load some data first/.test(early.message));

  const loaded = await ask({ type: "file", seed: 1, file: new File([gzipSync("tenant,bytes\na,1\nb,2\na,3\n")], "sample.csv.gz") });
  assert.ok(loaded.type === "table" && loaded.rows === 3);
  assert.deepEqual(loaded.profile.map((c) => c.name), ["tenant", "bytes"]);

  const wrong = await ask({ type: "analyze", config: { key: ["nope"], shards: 2 } });
  assert.ok(wrong.type === "error" && /no column called "nope"/.test(wrong.message));

  const done = await ask({ type: "analyze", config });
  assert.ok(done.type === "report" && done.report.results.length === 4);
  assert.match(done.markdown, /^# Shard key report/);
  assert.equal(JSON.parse(done.json).tool, "shardscope");

  const empty = await ask({ type: "file", seed: 1, file: new File(["tenant,bytes\n"], "empty.csv") });
  assert.ok(empty.type === "error" && empty.during === "file" && /No data rows/.test(empty.message));
  const made = await ask({ type: "generate", options: { workload: "even", rows: 20, seed: 1 } });
  assert.ok(made.type === "table" && made.rows === 20);
});
