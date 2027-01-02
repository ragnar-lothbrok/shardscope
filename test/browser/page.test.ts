import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { serveSite, startChrome, type Page } from "./chrome.ts";

let page: Page;
let origin = "";
let close = async () => {};

before(async () => {
  const site = await serveSite();
  origin = site.origin;
  const chrome = await startChrome();
  page = chrome.page;
  close = async () => { await chrome.close(); site.close(); };
});
after(() => close());

// The results are marked stale from the moment a setting changes until the new report is drawn.
const settled = `document.querySelector("#results h2") && !document.querySelector("#results.stale")`;
const ready = () => page.until(settled, "the results");
/** Change a control the way a person does, then wait for the new results. */
async function set(id: string, value: string): Promise<void> {
  await page.eval(`(() => { const e = document.getElementById(${JSON.stringify(id)}); e.value = ${JSON.stringify(value)}; window.before = document.querySelector("#results").firstChild; for (const type of ["input", "change"]) e.dispatchEvent(new Event(type, { bubbles: true })); })()`);
  await page.until(`document.querySelector("#results").firstChild !== window.before && ${settled}`, `new results after changing ${id}`);
}
const openFile = (name: string, body: string) => page.eval(`(async () => { const d = new DataTransfer(); d.items.add(new File([${body}], ${JSON.stringify(name)})); const f = document.getElementById("file"); f.files = d.files; f.dispatchEvent(new Event("change", { bubbles: true })); })()`);
const headings = () => page.eval<string[]>(`[...document.querySelectorAll("#results h2")].map((h) => h.textContent)`);
const error = () => page.eval<string>(`document.getElementById("error").hidden ? "" : document.getElementById("error").textContent`);

beforeEach(async () => {
  page.problems.length = 0;
  page.requests.length = 0;
  await page.size(1280, 900);
  await page.open(`${origin}/?${Math.random()}`);
  await ready();
});

function nothingWrong(): void {
  assert.deepEqual(page.problems, []);
  for (const url of page.requests) assert.ok(url.startsWith(origin) || url.startsWith("data:") || url.startsWith("blob:"), `the page asked for ${url}`);
}

test("the page opens with a worked example and no errors", async () => {
  assert.deepEqual((await headings()).slice(0, 3), ["Load per shard", "Side by side", "For and against"]);
  assert.equal(await page.eval(`document.querySelectorAll("#results .grid")[0].querySelectorAll("svg[role=img]").length`), 4);
  assert.equal(await page.eval(`document.querySelectorAll("#results .weigh > svg").length`), 4);
  assert.equal(await page.eval(`document.querySelectorAll("#sweep svg").length`), 4);
  assert.equal(await page.eval(`document.querySelectorAll("canvas").length`), 1);
  nothingWrong();
});

const shade = () => page.eval<number>(`(() => { const [r, g, b] = getComputedStyle(document.body).backgroundColor.match(/\\d+/g).map(Number); return (r + g + b) / 3; })()`);
test("the theme switch changes the page and the docs, and stores nothing", async () => {
  for (const dark of [false, true]) {
    await page.size(1280, 900, dark);
    for (const [path, control] of [["/", "theme"], ["/docs/", "other-theme"]] as const) {
      await page.open(`${origin}${path}?${Math.random()}`);
      if (path === "/") await ready();
      const was = await shade();
      await page.eval(`document.getElementById("${control}").click()`);
      const now = await shade();
      assert.ok(dark ? was < 80 && now > 180 : was > 180 && now < 80, `${path} went from ${was} to ${now}`);
      assert.equal(await page.eval(`localStorage.length + sessionStorage.length + document.cookie.length`), 0);
    }
  }
  nothingWrong();
});

test("text stays readable in both themes", async () => {
  for (const dark of [false, true]) {
    await page.size(1280, 900, dark);
    for (const path of ["/", "/docs/"]) {
      await page.open(`${origin}${path}?${Math.random()}`);
      if (path === "/") await ready();
      const weak = await page.eval<string[]>(`(() => {
        const rgb = (c) => c.match(/[\\d.]+/g).map(Number);
        const light = (c) => { const [r, g, b] = rgb(c).slice(0, 3).map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const behind = (e) => { for (; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length < 4 || c[3] > 0) return getComputedStyle(e).backgroundColor; } return "rgb(255,255,255)"; };
        const out = new Set();
        for (const e of document.querySelectorAll("body *")) {
          if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || !e.getClientRects().length) continue;
          const style = getComputedStyle(e);
          const a = light(e.closest("svg") ? style.fill : style.color), b = light(behind(e));
          const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          if (ratio < 4.5) out.add(e.tagName + " " + e.textContent.trim().slice(0, 30) + " " + ratio.toFixed(2));
        }
        return [...out];
      })()`);
      assert.deepEqual(weak, [], `${path} ${dark ? "dark" : "light"}`);
    }
  }
});

test("a second key and the Redis preset add their rows", async () => {
  await set("other-key-add", "user_id");
  assert.equal(await page.eval(`document.querySelectorAll("#keys tbody tr").length`), 8);
  await page.eval(`window.before = document.querySelector("#results").firstChild; document.getElementById("redis").click()`);
  await page.until(`document.querySelectorAll("#keys tbody tr").length === 10`, "the Redis rows");
  assert.match(await page.eval(`document.querySelector("#keys").textContent`), /Redis Cluster slots/);
  nothingWrong();
});

test("several keys can be compared, and the charts follow the key on show", async () => {
  await set("other-key-add", "user_id");
  const first = await page.eval<string>(`document.querySelector("#results .ratio").textContent`);
  await page.eval(`document.getElementById("other-key-more").click()`);
  await set("other-key-add", "id");
  await set("other-key-add", "region");
  const tabs = () => page.eval<string[]>(`[...document.querySelectorAll("#shown-key button")].map((b) => b.textContent)`);
  assert.deepEqual(await tabs(), ["tenant_id", "user_id", "id, region"]);
  await page.eval(`document.querySelectorAll("#shown-key button")[1].click()`);
  assert.notEqual(await page.eval(`document.querySelector("#results .ratio").textContent`), first);
  assert.match(await page.eval(`document.querySelector("#results .how").textContent`), /user_id/);
  // Taking that key away brings the charts back to a key that is still there.
  await page.eval(`window.before = document.querySelector("#results").firstChild; document.querySelector('[aria-label="Remove user_id from key 2"]').click()`);
  await page.until(`document.querySelector("#results").firstChild !== window.before && ${settled}`, "the results without that key");
  assert.deepEqual(await tabs(), ["tenant_id", "id, region"]);
  nothingWrong();
});

test("PostgreSQL partitions, and a JSON array work on the page", async () => {
  await openFile("sample.json", `JSON.stringify(Array.from({ length: 400 }, (_, i) => ({ customer_id: 1000 + i % 50, note: "a, b" })), null, 1)`);
  await page.until(`document.getElementById("status").textContent.startsWith("sample.json: 400 rows") && ${settled}`, "the JSON file");
  await page.eval(`window.before = document.querySelector("#results").firstChild; document.getElementById("postgres").click()`);
  await page.until(`document.querySelector("#results").firstChild !== window.before && ${settled}`, "the PostgreSQL card");
  const text = await page.eval<string>(`document.getElementById("results").textContent`);
  assert.match(text, /PARTITION BY HASH \(customer_id\), modulus 8/);
  assert.match(text, /customer_id as bigint/);
  nothingWrong();
});

test("the charts wait while the page has no width, then come back", async () => {
  const resize = (width: string) => page.eval(`(async () => { document.getElementById("output").style.width = "${width}"; await new Promise((done) => setTimeout(done, 200)); })()`);
  await resize("0");
  nothingWrong();
  await resize("500px");
  await page.until(`Number(document.querySelector("#results svg[role=img]").getAttribute("width")) < 500`, "charts at the new width");
  nothingWrong();
});

test("clearing the shard counts to try removes the charts", async () => {
  await page.eval(`document.getElementById("sweep-from").value = ""`);
  await set("sweep-to", "");
  assert.ok(!(await headings()).includes("As the shard count changes"));
  nothingWrong();
});

test("a plain file and a gzip file give the same table", async () => {
  const csv = `"customer_id,when,n\\n" + Array.from({ length: 500 }, (_, i) => "c" + (i % 9) + ",2026-01-" + String(1 + i % 28).padStart(2, "0") + "," + i).join("\\n")`;
  const seen: string[] = [];
  for (const [name, body] of [["sample.csv", csv], ["sample.csv.gz", `await new Response(new Blob([${csv}]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer()`]] as const) {
    await openFile(name, body);
    await page.until(`document.getElementById("status").textContent.startsWith(${JSON.stringify(`${name}: 500 rows`)}) && ${settled}`, name);
    assert.match(await page.eval(`document.getElementById("key").textContent`), /customer_id/);
    assert.equal(await page.eval(`document.getElementById("time").value`), "when");
    seen.push(await page.eval(`document.querySelector("#results table").innerText`));
  }
  assert.equal(seen[0], seen[1]);
  nothingWrong();
});

test("mistakes are explained and the page recovers", async () => {
  await openFile("broken.gz", `new Uint8Array([0x1f, 0x8b, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7])`);
  await page.until(`!document.getElementById("error").hidden`, "an error message");
  assert.match(await error(), /could not be unpacked/);
  assert.ok(await page.eval(`document.getElementById("results").classList.contains("stale")`), "the old results stay dimmed");
  await page.eval(`document.getElementById("generate").click()`);
  await page.until(`document.getElementById("error").hidden && ${settled}`, "results again");
  await page.eval(`(() => { const e = document.getElementById("shards"); e.value = "0"; e.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await page.until(`!document.getElementById("error").hidden`, "an error message");
  assert.match(await error(), /shard count must be a whole number from 1 to 1024/);
  await set("shards", "4");
  assert.equal(await error(), "");
  nothingWrong();
});

test("text from a file is shown as text, never as HTML", async () => {
  await openFile("sample.csv", `"id,n\\n<img src=x onerror=window.bad=1>,5\\n<b>two</b>,6\\n"`);
  await page.until(`document.getElementById("results").textContent.includes("<img src=x") && ${settled}`, "the odd key");
  assert.equal(await page.eval(`document.querySelectorAll("#results img, #results td b").length`), 0);
  assert.equal(await page.eval(`window.bad`), undefined);
  nothingWrong();
});

for (const [width, dark] of [[1280, false], [1280, true], [360, false], [360, true], [768, false]] as const) {
  test(`nothing runs off the side at ${width} pixels, ${dark ? "dark" : "light"}`, async () => {
    for (const path of ["/", "/docs/", "/docs/cli.html", "/docs/api.html"]) {
      await page.size(width, 900, dark);
      await page.open(origin + path);
      if (path === "/") { await ready(); await set("other-key-add", "user_id"); }
      const wide = await page.eval<string[]>(`[...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && !e.closest(".scroll, pre")).map((e) => e.tagName + "#" + e.id)`);
      assert.deepEqual(wide, [], path);
      assert.equal(await page.eval(`document.documentElement.scrollWidth`), width, path);
      const dim = await page.eval<number>(`(() => { const [r, g, b] = getComputedStyle(document.body).backgroundColor.match(/\\d+/g).map(Number); return (r + g + b) / 3; })()`);
      assert.ok(dark ? dim < 80 : dim > 180, `${path} follows the ${dark ? "dark" : "light"} setting`);
    }
    nothingWrong();
  });
}
