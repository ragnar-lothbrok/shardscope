import { WORKLOADS, parseQueries, parseTime, reachText, type ColumnProfile, type CompoundSuffix, type Config, type RangeSplits, type Report, type StrategyName, type TimeUnit, type WorkloadName } from "../engine/index.ts";
import { heatmap, ramp, isDark, shardBars, sweepChart, windowLabel } from "./charts.ts";
import { byId, compact, h, percent, ratio, whole } from "./dom.ts";
import type { Request, Response } from "./worker.ts";

const input = (id: string) => byId<HTMLInputElement>(id);
const select = (id: string) => byId<HTMLSelectElement>(id);
const worker = new Worker("worker.js", { type: "module" });
const send = (request: Request) => worker.postMessage(request);

let profile: ColumnProfile[] = [];
let key: string[] = [];
let otherKey: string[] = [];
let source = "";
let report: Report | null = null;
let exports = { markdown: "", json: "" };
let heatStrategy: StrategyName = "modulo";
let busy = false;
let again = false;

// ---- settings ----

function options(node: HTMLSelectElement, items: { value: string; label: string }[], chosen: string): void {
  node.replaceChildren(...items.map((i) => h("option", { value: i.value }, i.label)));
  node.value = items.some((i) => i.value === chosen) ? chosen : (items[0]?.value ?? "");
}

function wholeNumber(id: string, name: string): number {
  const text = input(id).value.trim();
  if (!/^\d+$/.test(text)) throw new Error(`${name} needs a whole number.`);
  return Number(text);
}

function readConfig(): Config {
  const suffix = select("suffix").value;
  const time = select("time").value;
  let compound: CompoundSuffix;
  if (suffix === "bucket") {
    const column = select("bucket-column").value;
    compound = { kind: "bucket", buckets: wholeNumber("buckets", "Buckets"), ...(column && { column }) };
  } else {
    if (!time) throw new Error("Pick a time column to use a compound key with a time part.");
    compound = { kind: "time", column: time, unit: suffix as TimeUnit };
  }
  const mode = select("split-mode").value;
  const range: RangeSplits = mode === "custom" ? { mode, points: byId<HTMLTextAreaElement>("points").value.split("\n") }
    : mode === "history" ? { mode, fraction: wholeNumber("fraction", "Oldest rows") / 100 } : { mode: "even" };
  const weight = select("weight").value;
  const from = input("sweep-from").value.trim();
  const to = input("sweep-to").value.trim();
  if (Boolean(from) !== Boolean(to)) throw new Error("Fill in both shard counts to try, or clear both.");
  return {
    ...(otherKey.length && { compareKeys: [otherKey] }),
    ...(from && { sweep: { from: wholeNumber("sweep-from", "The first shard count to try"), to: wholeNumber("sweep-to", "The last shard count to try") } }),
    ...(input("redis").checked && { strategies: ["modulo", "ring", "range", "compound", "redis-cluster"] as StrategyName[] }),
    key, shards: wholeNumber("shards", "The shard count"),
    ...(input("reshard").value.trim() && { reshardTo: wholeNumber("reshard", "The new shard count") }),
    hash: select("hash").value as "murmur3" | "fnv1a", virtualNodes: wholeNumber("vnodes", "Virtual nodes"),
    ...(weight && { weight }), ...(time && { time }), range, compound,
    queries: parseQueries(byId<HTMLTextAreaElement>("queries").value),
  };
}

function showRows(): void {
  const mode = select("split-mode").value;
  byId("fraction-row").hidden = mode !== "history";
  byId("points-row").hidden = mode !== "custom";
  const bucket = select("suffix").value === "bucket";
  byId("bucket-column-row").hidden = !bucket;
  byId("buckets-row").hidden = !bucket;
}

function drawKey(): void {
  byId("key").replaceChildren(...key.map((name) => h("button", {
    type: "button", title: "Remove from the key", "aria-label": `Remove ${name} from the key`,
    onclick: () => { key = key.filter((k) => k !== name); keyChanged(); },
  }, `${name} ×`)));
  options(select("key-add"), [{ value: "", label: key.length ? "Choose another" : "Choose a column" }, ...profile.filter((c) => !key.includes(c.name)).map((c) => ({ value: c.name, label: c.name }))], "");
  byId("other-key").replaceChildren(...otherKey.map((name) => h("button", {
    type: "button", title: "Remove from the key to compare with", "aria-label": `Remove ${name} from the key to compare with`,
    onclick: () => { otherKey = otherKey.filter((k) => k !== name); keyChanged(); },
  }, `${name} ×`)));
  options(select("other-key-add"), [{ value: "", label: otherKey.length ? "Choose another" : "None" }, ...profile.filter((c) => !otherKey.includes(c.name)).map((c) => ({ value: c.name, label: c.name }))], "");
}

function keyChanged(): void {
  drawKey();
  run();
}

function setError(message: string): void {
  byId("error").textContent = message;
  byId("error").hidden = !message;
}

let timer = 0;
function run(): void {
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    if (!profile.length) return;
    if (busy) { again = true; return; }
    try {
      const config = readConfig();
      setError("");
      busy = true;
      byId("results").classList.add("stale");
      send({ type: "analyze", config });
    } catch (error) {
      setError((error as Error).message);
      byId("results").classList.add("stale");
    }
  }, 150);
}

// ---- data ----

function generate(): void {
  try {
    const rows = wholeNumber("rows", "Rows");
    if (rows < 1 || rows > 500_000) throw new Error("Rows must be from 1 to 500,000.");
    source = "generated";
    profile = [];
    setError("");
    byId("status").textContent = "Generating…";
    send({ type: "generate", options: { workload: select("workload").value as WorkloadName, rows, seed: wholeNumber("seed", "Seed") } });
  } catch (error) {
    setError((error as Error).message);
  }
}

function openFile(file: File): void {
  source = file.name;
  profile = [];
  setError("");
  byId("status").textContent = `Reading ${file.name}…`;
  send({ type: "file", file, seed: 1 });
}

function tableReady(message: Extract<Response, { type: "table" }>): void {
  profile = message.profile;
  const names = profile.map((c) => c.name);
  const generated = source === "generated";
  const time = (generated ? "created_at" : profile.find((c) => c.kind === "time" || (c.kind === "number" && /(time|date|_at|ts|when)$/i.test(c.name) && parseTime(c.topValue) !== null))?.name) ?? "";
  // Keep the user's choices when the new data has the same columns.
  const same = key.length > 0 && key.every((k) => names.includes(k)) && names.includes(select("time").value || names[0]!);
  if (!same) {
    const likely = profile.find((c) => /(tenant|customer|account|org|user|client).*id$/i.test(c.name)) ?? profile.find((c) => c.kind !== "time") ?? profile[0]!;
    key = [generated ? "tenant_id" : likely.name];
    otherKey = [];
  }
  otherKey = otherKey.filter((k) => names.includes(k));
  const none = { value: "", label: "None" };
  const all = profile.map((c) => ({ value: c.name, label: c.name }));
  const keep = (id: string, fallback: string) => (same ? select(id).value : fallback);
  options(select("weight"), [{ value: "", label: "Count rows" }, ...profile.filter((c) => c.kind === "number").map((c) => ({ value: c.name, label: c.name }))], keep("weight", generated ? "bytes" : ""));
  options(select("time"), [none, ...all], keep("time", time));
  options(select("bucket-column"), [{ value: "", label: "The row number" }, ...all], keep("bucket-column", generated ? "id" : ""));
  if (!same) {
    const lines = generated
      ? ["Rows for a tenant: tenant_id", "One row: tenant_id, id", "One user's rows: user_id", "Tenant, last 7 days: tenant_id, created_at (range)", "Everything recent: created_at (range)"]
      : [`By ${key[0]}: ${key[0]}`, ...(time ? [`Recent rows: ${time} (range)`] : [])];
    byId<HTMLTextAreaElement>("queries").value = lines.join("\n");
  }
  drawKey();
  byId("status").textContent = `${generated ? "Generated workload" : source}: ${whole(message.rows)} rows, ${profile.length} columns${message.info.sampled ? ` (random sample of ${whole(message.info.rowsRead)})` : ""}`;
  run();
}

// ---- results ----

function table(head: string[], rows: (string | Node)[][], label: string): HTMLElement {
  return h("div", { class: "scroll", tabindex: 0, role: "region", "aria-label": label }, h("table", {},
    h("thead", {}, h("tr", {}, ...head.map((t) => h("th", { scope: "col" }, t)))),
    h("tbody", {}, ...rows.map((row) => h("tr", {}, ...row.map((cell, i) => (i === 0 ? h("th", { scope: "row" }, cell) : h("td", {}, cell)))))),
  ));
}

const cell = (main: string, small: string, flag = "") => h("span", {}, main, h("small", {}, small), flag ? h("span", { class: "flag" }, flag) : null);
const plural = (n: number) => (n === 1 ? "once" : `${n} times`);
const swatch = (colour: string, text: string) => h("span", {}, h("i", { style: `background:${colour}` }), text);

function draw(): void {
  if (!report) return;
  const { results, config } = report;
  const root = byId("results");
  root.classList.remove("stale");
  // Keep open tables open and stop the page jumping while it is redrawn.
  const open = new Set([...root.querySelectorAll<HTMLDetailsElement>("details[open]")].map((d) => d.id));
  const width = root.clientWidth;
  const twoUp = matchMedia("(min-width: 901px)").matches;
  const chartWidth = (twoUp ? (width - 16) / 2 : width) - 34;
  const max = Math.max(...results.map((r) => r.load.perShard[r.load.largestShard]!));
  const measure = config.weight ?? "rows";

  const compare = h("section", {}, h("h2", {}, "Side by side"),
    table(["Strategy", "Largest shard / average", "Biggest single key", "Busiest shard within a time window", ...(config.reshardTo && config.reshardTo !== config.shards ? [`Rows moved, ${config.shards} to ${config.reshardTo}`] : [])],
      results.map((r) => [r.label,
        cell(ratio(r.load.maxToAverage), config.weight ? `rows: ${ratio(r.rows.maxToAverage)}` : `${whole(r.rows.perShard[r.rows.largestShard]!)} rows`),
        cell(percent(r.hotKey.topShare), r.biggestKeys[0]!.key, r.hotKey.level === "too-big" ? "Too big for one shard" : ""),
        r.time ? cell(ratio(r.time.averageHotRatio), `changes ${plural(r.time.changes)}`) : "No time column",
        ...(config.reshardTo && config.reshardTo !== config.shards ? [r.reshard ? cell(percent(r.reshard.rowsMovedShare), `largest after: ${ratio(r.reshard.maxToAverageAfter)}`) : "None"] : []),
      ]), "Strategies side by side"));

  const cards = h("section", {}, h("h2", {}, "Load per shard"),
    h("p", {}, `Load is ${config.weight ? `the total of ${config.weight}` : "the number of rows"}. All ${results.length} charts use the same scale.`),
    h("div", { class: "legend" }, swatch("var(--bar)", "Shard"), swatch("var(--largest)", "Largest shard, with its ratio to the average"), h("span", {}, h("i", { class: "dash" }), "Average shard")),
    h("div", { class: "grid" }, ...results.map((r) => h("article", { class: "card" },
      h("h3", {}, r.label), h("p", { class: "how" }, r.how),
      shardBars(r, max, chartWidth, measure),
      h("ul", {}, ...r.good.map((t) => h("li", { class: "good" }, t)), ...r.watch.map((t) => h("li", { class: "watch" }, t))),
      h("details", { class: "data", id: `keys-${r.strategy}` }, h("summary", {}, "Biggest keys and shard numbers"),
        table(["Key", "Rows", "Share of load", "Shard"], r.biggestKeys.map((k) => [k.key, whole(k.rows), percent(k.loadShare), String(k.shard)]), `${r.label}: biggest keys`),
        table(["Shard", "Rows", "Load"], r.rows.perShard.map((n, i) => [String(i), whole(n), whole(r.load.perShard[i]!)]), `${r.label}: numbers per shard`)),
    ))));

  const parts: Node[] = [compare];
  if (report.otherKeys.length) {
    const moved = Boolean(config.reshardTo && config.reshardTo !== config.shards);
    parts.push(h("section", { id: "keys" }, h("h2", {}, "Keys side by side"),
      h("p", {}, "Both keys were run with the same shard count and settings. The charts below are for the first key."),
      table(["Key", "Strategy", "Distinct keys", "Largest shard / average", "Biggest single key", "Busiest shard within a time window", ...(moved ? ["Rows moved"] : []), ...(config.queries?.length ? ["Queries that reach one shard"] : [])],
        [{ key: config.key, results }, ...report.otherKeys].flatMap((k) => k.results.map((r) => [`${k.key.join(", ")}`, r.label, whole(r.distinctKeys),
          ratio(r.load.maxToAverage),
          cell(percent(r.hotKey.topShare), r.biggestKeys[0]!.key, r.hotKey.level === "too-big" ? "Too big for one shard" : ""),
          r.time ? ratio(r.time.averageHotRatio) : "No time column",
          ...(moved ? [r.reshard ? percent(r.reshard.rowsMovedShare) : "None"] : []),
          ...(config.queries?.length ? [`${r.queries.filter((q) => q.reach === "one").length} of ${r.queries.length}`] : []),
        ])), "Keys side by side")));
  }
  parts.push(cards);
  if (results.some((r) => r.sweep)) {
    const swept = results.filter((r) => r.sweep);
    const top = Math.min(1, Math.ceil(Math.max(...swept.flatMap((r) => r.sweep!.map((p) => p.largestShare))) * 10) / 10);
    parts.push(h("section", { id: "sweep" }, h("h2", {}, "As the shard count changes"),
      h("p", {}, `The largest shard's share of all load at each shard count. When the line stops falling, more shards no longer make the largest one smaller. Each count is reached from the ${config.shards} you have now.`),
      h("div", { class: "legend" }, h("span", {}, h("i", { class: "line" }), "Largest shard"), h("span", {}, h("i", { class: "dash" }), "An even split"), h("span", {}, h("i", { class: "dot" }), "Now")),
      h("div", { class: "grid" }, ...swept.map((r) => h("article", { class: "card" },
        h("h3", {}, r.label),
        sweepChart(r, chartWidth, top),
        h("details", { class: "data", id: `sweep-${r.strategy}` }, h("summary", {}, "Show as a table"),
          table(["Shards", "Largest shard's share", "Compared with average", "An even split", `Rows moved from ${r.shards}`], r.sweep!.map((p) => [String(p.shards), percent(p.largestShare), ratio(p.maxToAverage), percent(1 / p.shards), percent(p.rowsMovedShare)]), `${r.label}: shard counts`)),
      )))));
  }
  if (config.queries?.length) {
    parts.push(h("section", {}, h("h2", {}, "Which queries reach one shard"),
      h("p", {}, "A query that must ask every shard gets slower and costs more as you add shards."),
      table(["Query", ...results.map((r) => r.label)], config.queries.map((q, i) => [q.name, ...results.map((r) => cell(reachText(r.queries[i]!, r.shards), r.queries[i]!.why))]), "Query fit")));
  }

  if (results.some((r) => r.reshard)) {
    parts.push(h("section", {}, h("h2", {}, `Going from ${config.shards} to ${config.reshardTo} shards`),
      h("div", { class: "legend" }, swatch("var(--bar)", "Rows moved to another shard"), h("span", {}, h("i", { class: "tick" }), "What theory expects for many small keys")),
      h("div", { class: "card moves" }, ...results.filter((r) => r.reshard).map((r) => {
        const m = r.reshard!;
        return h("div", { class: "move" }, h("span", {}, r.label), h("div", { class: "track" },
          h("div", { style: `width:${m.rowsMovedShare * 100}%` }),
          m.expectedShare !== null && h("i", { style: `left:${m.expectedShare * 100}%` }),
          h("b", { style: `left:${Math.max(m.rowsMovedShare, m.expectedShare ?? 0) * 100}%` }, percent(m.rowsMovedShare))),
        h("p", {}, `${m.method} Largest shard afterwards: ${ratio(m.maxToAverageAfter)} the average.${m.from !== config.shards ? ` Starts from ${m.from} shards.` : ""}${m.expectedShare !== null ? ` Theory: ${percent(m.expectedShare)}.` : ""}`));
      }))));
  }

  const heat = results.find((r) => r.strategy === heatStrategy) ?? results[0]!;
  if (heat.time) {
    const { node, top } = heatmap(heat, width - 34);
    const span = heat.time.starts.length > 1 ? heat.time.starts[1]! - heat.time.starts[0]! : 0;
    parts.push(h("section", { id: "heat" }, h("h2", {}, "Where the hot shard is over time"),
      h("p", {}, "Each column is one slice of time and each row is a shard. A dark band in one row at a time means new work keeps landing on one shard.".replace("dark", isDark() ? "bright" : "dark")),
      h("div", { class: "tabs", role: "group", "aria-label": "Strategy to show" }, ...results.map((r) => h("button", {
        type: "button", "aria-pressed": String(r === heat), onclick: () => { heatStrategy = r.strategy; draw(); document.querySelector<HTMLElement>('#heat [aria-pressed="true"]')?.focus(); },
      }, r.label))),
      h("div", { class: "card" }, h("div", { class: "legend" }, h("span", {}, "No load", h("i", { class: "ramp", style: `--ramp:linear-gradient(90deg,${ramp().join(",")})` }), `${top}x the average shard`)),
        node,
        h("p", { class: "hint" }, `${heat.label}: the busiest shard has ${ratio(heat.time.averageHotRatio)} the average within a window, and changes ${plural(heat.time.changes)} over ${heat.time.starts.length} windows. Times are UTC.`),
        h("details", { class: "data", id: "heat-data" }, h("summary", {}, "Show as a table"),
          table(["Window starts", "Busiest shard", "Compared with average", "Load"], heat.time.starts.map((t, i) => [windowLabel(t, span), String(heat.time!.hotShard[i]), ratio(heat.time!.hotRatio[i]!), compact(heat.time!.load[i]!.reduce((a, b) => a + b, 0))]), "Busiest shard in each window")))));
  }

  parts.push(h("section", {}, h("h2", {}, "Columns in this data"),
    h("p", {}, "A good hash key has many distinct values and no single value with a large share."),
    table(["Column", "Type", "Distinct values", "Most common value", "Try it"], profile.map((c) => [c.name, c.kind, whole(c.distinct),
      cell(percent(c.topShare), c.topValue ? (c.topValue.length > 40 ? `${c.topValue.slice(0, 40)}…` : c.topValue) : "(blank)"),
      h("button", { type: "button", class: "pick", "aria-label": `Use only ${c.name} as the key`, onclick: () => { key = [c.name]; keyChanged(); } }, "Use as key")]), "Columns")));

  parts.push(h("section", {}, h("h2", {}, "Take the results with you"),
    h("div", { class: "actions" },
      h("button", { type: "button", onclick: () => download("shardscope-report.md", exports.markdown, "text/markdown") }, "Download Markdown"),
      h("button", { type: "button", onclick: () => download("shardscope-report.json", exports.json, "application/json") }, "Download JSON")),
    h("ul", { class: "notes" }, ...report.notes.map((n) => h("li", {}, n)))));

  const y = scrollY;
  root.replaceChildren(...parts);
  for (const id of open) if (id) byId<HTMLDetailsElement>(id)?.setAttribute("open", "");
  if (scrollY !== y) scrollTo(0, y);
}

function download(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---- wiring ----

worker.onmessage = ({ data }: MessageEvent<Response>) => {
  if (data.type === "progress") {
    byId("status").textContent = `Reading ${source}: ${compact(data.rows)} rows, ${(data.bytes / 1e6).toFixed(0)} MB`;
  } else if (data.type === "table") {
    tableReady(data);
  } else {
    if (data.type === "report") {
      report = data.report;
      exports = data;
      draw();
    } else {
      setError(data.message);
      byId("results").classList.add("stale");
      if (data.during !== "analyze") byId("status").textContent = "No data loaded.";
    }
    if (data.type === "report" || data.during === "analyze") {
      busy = false;
      if (again) { again = false; run(); }
    }
  }
};
worker.onerror = () => setError("The background worker could not start. Try reloading the page.");

options(select("workload"), WORKLOADS.map((w) => ({ value: w.name, label: w.label })), "big-tenants");
const about = () => { byId("workload-about").textContent = WORKLOADS.find((w) => w.name === select("workload").value)!.about; };
select("workload").addEventListener("change", () => { about(); generate(); });
byId("generate").addEventListener("click", generate);
byId("controls").addEventListener("submit", (event) => event.preventDefault());
input("file").addEventListener("change", () => { const file = input("file").files?.[0]; if (file) openFile(file); });
const drop = byId("drop");
drop.addEventListener("dragover", (event) => { event.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (event) => {
  event.preventDefault();
  drop.classList.remove("over");
  const file = event.dataTransfer?.files[0];
  if (file) openFile(file);
});
select("key-add").addEventListener("change", () => { const name = select("key-add").value; if (name) { key = [...key, name]; keyChanged(); } });
select("other-key-add").addEventListener("change", () => { const name = select("other-key-add").value; if (name) { otherKey = [...otherKey, name]; keyChanged(); } });
for (const id of ["sweep-from", "sweep-to", "redis", "shards", "reshard", "weight", "time", "queries", "hash", "vnodes", "split-mode", "fraction", "points", "suffix", "bucket-column", "buckets"]) {
  byId(id).addEventListener("input", () => { showRows(); run(); });
}

const themeButton = byId("theme");
const themeText = () => { themeButton.textContent = isDark() ? "Light mode" : "Dark mode"; };
themeButton.addEventListener("click", () => { document.documentElement.dataset.theme = isDark() ? "light" : "dark"; themeText(); draw(); });
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { themeText(); draw(); });
let lastWidth = 0;
new ResizeObserver(() => {
  const width = byId("results").clientWidth;
  if (width !== lastWidth) { lastWidth = width; draw(); }
}).observe(byId("results"));

about(); themeText(); showRows(); generate();
