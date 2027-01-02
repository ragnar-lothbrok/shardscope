import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { HELP, OPTIONS } from "../src/cli/cli.ts";
import * as engine from "../src/engine/index.ts";

// These tests fail when the docs and the code drift apart.
const read = (name: string) => readFileSync(new URL(`../docs/${name}`, import.meta.url), "utf8");
const SITE = "https://ragnar-lothbrok.github.io/shardscope/";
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
  for (const [, name] of read("cli.html").replace(/<svg.*?<\/svg>/gs, "").matchAll(/--([a-z][a-z-]*)/g)) assert.ok(known.has(name!), `docs/cli.html mentions --${name}`);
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

test("each diagram has a draw.io file and a picture that say the same", () => {
  const folder = new URL("../docs/diagrams/", import.meta.url);
  const files = readdirSync(folder);
  const names = files.filter((f) => f.endsWith(".drawio")).map((f) => f.replace(".drawio", ""));
  assert.deepEqual(names.sort(), ["architecture", "how-it-works"]);
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const plain = (text: string) => text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
  for (const name of names) {
    const source = readFileSync(new URL(`${name}.drawio`, folder), "utf8");
    const picture = readFileSync(new URL(`${name}.svg`, folder), "utf8");
    const inSource = [...source.matchAll(/ value="([^"]+)"/g)].flatMap((m) => plain(m[1]!).replace(/<\/?b>/g, "").split("<br>"));
    const inPicture = [...picture.matchAll(/<text[^>]*>([^<]+)<\/text>/g)].map((m) => plain(m[1]!));
    assert.deepEqual(inSource.sort(), inPicture.sort(), `run npm run diagrams: ${name}.svg and ${name}.drawio differ`);
    // Folders and files named in a diagram must exist. dist/ is made by the build.
    for (const [path] of inSource.join(" ").matchAll(/\b(?:src|site)\/[\w./]*/g)) assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), `${name} names ${path}`);
    assert.ok(readme.includes(`docs/diagrams/${name}.svg`) && readme.includes(`docs/diagrams/${name}.drawio`), `${name} is missing from the README`);
  }
});

test("every file and section the README and contribution guide link to exists", () => {
  for (const name of ["README.md", "CONTRIBUTING.md"]) {
    const text = readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
    const anchors = new Set([...text.matchAll(/^#+ (.+)$/gm)].map((m) => m[1]!.toLowerCase().replace(/[^\w\s-]/g, "").trim().replace(/\s/g, "-")));
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^https?:/.test(target!)) continue;
      if (target!.startsWith("#")) assert.ok(anchors.has(target!.slice(1)), `${name} links to ${target}`);
      else assert.ok(existsSync(new URL(`../${target!.split("#")[0]}`, import.meta.url)), `${name} links to ${target}`);
    }
  }
});

test("the README lists every command line option and npm script", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  for (const name of Object.keys(OPTIONS)) assert.ok(readme.includes(`--${name}`), `--${name} is missing from the README`);
  const scripts = Object.keys(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts);
  for (const name of scripts) if (name !== "prepare") assert.ok(readme.includes(`npm run ${name}`) || (name === "test" && readme.includes("npm test")), `npm run ${name} is missing from the README`);
});

test("docs pages load nothing from outside and their links resolve", () => {
  assert.ok(pages.length >= 3);
  for (const name of pages) {
    const page = read(name);
    assert.doesNotMatch(page, /<script|<iframe|@import|url\(/i, `${name} must stay plain HTML`);
    for (const [, target] of page.matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (target!.startsWith("https://github.com/ragnar-lothbrok/shardscope") || target!.startsWith(SITE) || target === "../" || target!.startsWith("data:")) continue;
      const file = target!.split("#")[0]!;
      // The build puts site/ one level above the docs.
      const place = file.startsWith("../") ? `../site/${file.slice(3)}` : `../docs/${file}`;
      assert.ok(existsSync(new URL(place, import.meta.url)), `${name} links to ${target}`);
    }
  }
  assert.doesNotMatch(read("style.css"), /@import|url\(/i);
});

test("each public page has its own title, description, preview and place in the sitemap", () => {
  const site = (name: string) => readFileSync(new URL(`../site/${name}`, import.meta.url), "utf8");
  const all = [["", site("index.html")], ...pages.map((name) => [name === "index.html" ? "docs/" : `docs/${name}`, read(name)])] as [string, string][];
  const titles = new Set<string>(), descriptions = new Set<string>();
  for (const [path, html] of all) {
    const meta = (key: string) => html.match(new RegExp(`<meta (?:name|property)="${key}" content="([^"]+)"`))?.[1] ?? "";
    const title = html.match(/<title>([^<]+)<\/title>/)![1]!;
    assert.ok(title.length < 60 && title.startsWith("Shard key"), `${path}: title "${title}"`);
    assert.ok(meta("description").length >= 120 && meta("description").length <= 155, `${path}: description has ${meta("description").length} characters`);
    titles.add(title); descriptions.add(meta("description"));
    assert.ok(html.includes(`<link rel="canonical" href="${SITE}${path}">`), `${path}: canonical link`);
    assert.equal(meta("og:title"), title);
    assert.equal(meta("og:description"), meta("description"));
    assert.equal(meta("twitter:card"), "summary_large_image");
    assert.equal(meta("og:image"), `${SITE}preview.png`);
    assert.equal(html.match(/<h1[ >]/g)?.length, 1, `${path}: one h1`);
    assert.match(html, /<html lang="en"/);
    assert.match(html, /<link rel="icon"/);
    assert.ok(site("sitemap.xml").includes(`<loc>${SITE}${path}</loc>`), `${path}: sitemap`);
    for (const [img] of html.matchAll(/<img [^>]*>/g)) assert.match(img, /alt="[^"]{10,}"/);
  }
  assert.equal(titles.size, all.length);
  assert.equal(descriptions.size, all.length);
  assert.ok(site("robots.txt").includes(`${SITE}sitemap.xml`));
  const png = readFileSync(new URL("../site/preview.png", import.meta.url));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
});

test("the structured data is valid and matches the package", () => {
  const html = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
  const data = JSON.parse(html.match(/<script type="application\/ld\+json">(.+?)<\/script>/s)![1]!);
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(data.softwareVersion, version);
  assert.equal(data["@type"], "WebApplication");
  for (const claim of ["aggregateRating", "review"]) assert.ok(!(claim in data));
});
