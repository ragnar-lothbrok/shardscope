import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { HELP, OPTIONS } from "../src/cli/cli.ts";
import * as engine from "../src/engine/index.ts";

// These tests fail when the docs and the code drift apart.
const read = (name: string) => readFileSync(new URL(`../docs/${name}`, import.meta.url), "utf8");
const pages = readdirSync(new URL("../docs/", import.meta.url)).filter((f) => f.endsWith(".html"));

test("every command line option is in the help text and the docs", () => {
  const page = read("cli.html");
  for (const name of Object.keys(OPTIONS)) {
    assert.ok(HELP.includes(`--${name}`), `--${name} is missing from --help`);
    assert.ok(page.includes(`--${name}`), `--${name} is missing from docs/cli.html`);
  }
});

test("the docs name no option that does not exist", () => {
  const known = new Set(Object.keys(OPTIONS));
  for (const [, name] of read("cli.html").matchAll(/--([a-z][a-z-]*)/g)) assert.ok(known.has(name!), `docs/cli.html mentions --${name}`);
});

test("every engine export is in the docs", () => {
  const page = read("api.html");
  for (const name of engine.PRESETS) assert.ok(read("cli.html").includes(name) && page.includes(name), `${name} is missing from the docs`);
  for (const name of Object.keys(engine)) assert.ok(page.includes(`<code>${name}</code>`), `${name} is missing from docs/api.html`);
});

test("every settings and report field is in the docs", () => {
  const page = read("api.html");
  const report = engine.analyze(engine.generateTable({ workload: "even", rows: 200, seed: 1 }), {
    key: ["tenant_id"], shards: 4, reshardTo: 5, time: "created_at", weight: "bytes", queries: engine.parseQueries("tenant_id"),
    compareKeys: [["user_id"]], sweep: { from: 2, to: 6 },
  });
  const result = report.results[0]!;
  const objects: object[] = [report, report.input, report.config, result, result.rows, result.biggestKeys[0]!, result.hotKey, result.time!, result.reshard!, result.queries[0]!, result.sweep![0]!, report.otherKeys[0]!];
  for (const object of objects) {
    for (const name of Object.keys(object)) assert.ok(page.includes(`<code>${name}</code>`), `${name} is missing from docs/api.html`);
  }
});

test("docs pages load nothing from outside and their links resolve", () => {
  assert.ok(pages.length >= 3);
  for (const name of pages) {
    const page = read(name);
    assert.doesNotMatch(page, /<script|<iframe|<img|@import|url\(/i, `${name} must stay plain HTML`);
    for (const [, target] of page.matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (target!.startsWith("https://github.com/ragnar-lothbrok/shardscope") || target === "../") continue;
      const file = target!.split("#")[0]!;
      assert.ok(existsSync(new URL(`../docs/${file}`, import.meta.url)), `${name} links to ${target}`);
    }
  }
  assert.doesNotMatch(read("style.css"), /@import|url\(/i);
});
