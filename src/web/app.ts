import { MAX_COMPARE_KEYS, STRATEGIES, WORKLOADS, parseQueries, reachText, type ColumnProfile, type CompoundSuffix, type Config, type RangeSplits, type Report, type StrategyName, type TimeUnit, type WorkloadName } from "../engine/index.ts";
import { beam, heatmap, ramp, isDark, shardJars, sweepChart, windowLabel } from "./charts.ts";
import { byId, compact, h, percent, ratio, whole } from "./dom.ts";
import { guessSetup } from "./guess.ts";
import type { Request, Response } from "./worker.ts";

const input = (id: string) => byId<HTMLInputElement>(id);
const select = (id: string) => byId<HTMLSelectElement>(id);
const worker = new Worker("worker.js", { type: "module" });
const send = (request: Request) => worker.postMessage(request);

let profile: ColumnProfile[] = [];
let key: string[] = [];
/** Keys to compare with. The last one is the one being built. */
let otherKeys: string[][] = [];
/** Which key the charts show: 0 is the first key, then the keys to compare with. */
let shownKey = 0;
let source = "";
let report: Report | null = null;
/** The columns of the data that the report on screen was made from. */
let shownProfile: ColumnProfile[] = [];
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
    ...(otherKeys.some((k) => k.length) && { compareKeys: otherKeys.filter((k) => k.length) }),
    ...(from && { sweep: { from: wholeNumber("sweep-from", "The first shard count to try"), to: wholeNumber("sweep-to", "The last shard count to try") } }),
    ...((input("redis").checked || input("postgres").checked) && { strategies: [...STRATEGIES, ...(input("redis").checked ? ["redis-cluster" as const] : []), ...(input("postgres").checked ? ["postgres-hash" as const] : [])] }),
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
  byId("other-key").replaceChildren(...otherKeys.map((columns, i) => h("div", { class: "chips", role: "group", "aria-label": `Columns of key ${i + 2}, in order` },
    h("b", {}, `Key ${i + 2}`),
    ...columns.map((name) => h("button", {
      type: "button", title: "Remove from this key", "aria-label": `Remove ${name} from key ${i + 2}`,
      onclick: () => {
        const left = columns.filter((k) => k !== name);
        otherKeys = otherKeys.flatMap((k, at) => (at !== i ? [k] : left.length ? [left] : []));
        keyChanged();
      },
    }, `${name} ×`)),
    columns.length === 0 && h("span", { class: "hint" }, "pick its first column"))));
  const last = otherKeys.at(-1) ?? [];
  byId("other-key-label").textContent = otherKeys.length > 1 ? `Add a column to key ${otherKeys.length + 1}` : "Add a column";
  byId("other-key-more").hidden = !last.length || otherKeys.length >= MAX_COMPARE_KEYS;
  options(select("other-key-add"), [{ value: "", label: last.length ? "Choose another" : "None" }, ...profile.filter((c) => !last.includes(c.name)).map((c) => ({ value: c.name, label: c.name }))], "");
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

/** The results on screen belong to the old data, so dim them until the new ones are drawn. */
function newData(): void {
  profile = [];
  setError("");
  byId("results").classList.add("stale");
}

function generate(): void {
  try {
    const rows = wholeNumber("rows", "Rows");
    if (rows < 1 || rows > 500_000) throw new Error("Rows must be from 1 to 500,000.");
    source = "generated";
    newData();
    byId("status").textContent = "Generating…";
    byId("status").classList.add("busy");
    send({ type: "generate", options: { workload: select("workload").value as WorkloadName, rows, seed: wholeNumber("seed", "Seed") } });
  } catch (error) {
    setError((error as Error).message);
  }
}

function openFile(file: File): void {
  source = file.name;
  newData();
  byId("status").textContent = `Reading ${file.name}…`;
  byId("status").classList.add("busy");
  send({ type: "file", file, seed: 1 });
}

function tableReady(message: Extract<Response, { type: "table" }>): void {
  profile = message.profile;
  const names = profile.map((c) => c.name);
  const generated = source === "generated";
  const guess = guessSetup(profile);
  // Keep the user's choices when the new data has the same columns.
  const same = key.length > 0 && key.every((k) => names.includes(k)) && names.includes(select("time").value || names[0]!);
  if (!same) {
    key = [guess.key];
    otherKeys = [];
  }
  otherKeys = otherKeys.filter((k) => k.every((name) => names.includes(name)));
  const none = { value: "", label: "None" };
  const all = profile.map((c) => ({ value: c.name, label: c.name }));
  const keep = (id: string, fallback: string) => (same ? select(id).value : fallback);
  options(select("weight"), [{ value: "", label: "Count rows" }, ...profile.filter((c) => c.kind === "number").map((c) => ({ value: c.name, label: c.name }))], keep("weight", generated ? "bytes" : ""));
  options(select("time"), [none, ...all], keep("time", guess.time));
  options(select("bucket-column"), [{ value: "", label: "The row number" }, ...all], keep("bucket-column", generated ? "id" : ""));
  if (!same) {
    const lines = generated
      ? ["Rows for a tenant: tenant_id", "One row: tenant_id, id", "One user's rows: user_id", "Tenant, last 7 days: tenant_id, created_at (range)", "Everything recent: created_at (range)"]
      : guess.queries;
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

function draw(fresh = false): void {
  if (!report) return;
  const { config } = report;
  const keys = [{ key: config.key, results: report.results }, ...report.otherKeys];
  if (shownKey >= keys.length) shownKey = 0;
  const { key: chartKey, results } = keys[shownKey]!;
  const root = byId("results");
  const width = root.clientWidth;
  // Nothing to draw on while the page is hidden or closing. The size watcher draws again when there is.
  if (width === 0) return;
  // Sand pours in for new numbers, not when the page is only resized or recoloured.
  root.classList.toggle("pour", fresh);
  // Keep open tables open and stop the page jumping while it is redrawn.
  const open = new Set([...root.querySelectorAll<HTMLDetailsElement>("details[open]")].map((d) => d.id));
  const twoUp = matchMedia("(min-width: 901px)").matches;
  const chartWidth = (twoUp ? (width - 16) / 2 : width) - 34;
  const max = Math.max(...results.map((r) => r.load.perShard[r.load.largestShard]!));
  const measure = config.weight ?? "rows";

  const compare = h("section", {}, h("h2", {}, "Side by side"),
    table(["Strategy", "Largest shard / average", "Biggest single key", "Busiest shard within a time window", ...(results.some((r) => r.reshard) ? [`Rows moved, ${config.shards} to ${config.reshardTo}`] : [])],
      results.map((r) => [r.label,
        cell(ratio(r.load.maxToAverage), config.weight ? `rows: ${ratio(r.rows.maxToAverage)}` : `${whole(r.rows.perShard[r.rows.largestShard]!)} rows`),
        cell(percent(r.hotKey.topShare), r.biggestKeys[0]!.key, r.hotKey.level === "too-big" ? "Too big for one shard" : ""),
        r.time ? cell(ratio(r.time.averageHotRatio), `changes ${plural(r.time.changes)}`) : "No time column",
        ...(results.some((x) => x.reshard) ? [r.reshard ? cell(percent(r.reshard.rowsMovedShare), `largest after: ${ratio(r.reshard.maxToAverageAfter)}`) : "None"] : []),
      ]), "Strategies side by side"));

  const cards = h("section", {}, h("h2", {}, "Load per shard"),
    h("p", {}, `Each jar is a shard, and the sand in it is its load: ${config.weight ? `the total of ${config.weight}` : "the number of rows"}. The scale tips towards the largest shard. All ${results.length} charts use the same scale.`),
    h("div", { class: "legend" }, swatch("var(--bar)", "Shard"), swatch("var(--largest)", "Largest shard, with its ratio to the average"), h("span", {}, h("i", { class: "dash" }), "Average shard")),
    h("div", { class: "grid" }, ...results.map((r) => h("article", { class: "card" },
      h("div", { class: "weigh" }, h("h3", {}, r.label), h("p", { class: "how" }, r.how), beam(r.load.maxToAverage),
        h("p", { class: "ratio" }, ratio(r.load.maxToAverage), h("small", {}, "the average"))),
      shardJars(r, max, chartWidth, measure)))));

  const verdicts = h("section", { id: "verdicts" }, h("h2", {}, "For and against"),
    h("p", {}, "A plus is in the strategy's favour. An exclamation mark is something to watch. There is no single winner: it depends on what matters most to you."),
    h("div", { class: "grid" }, ...results.map((r) => h("article", { class: "card" },
      h("h3", {}, r.label),
      h("ul", {}, ...r.good.map((t) => h("li", { class: "good" }, t)), ...r.watch.map((t) => h("li", { class: "watch" }, t))),
      h("details", { class: "data", id: `keys-${r.strategy}` }, h("summary", {}, "Biggest keys and shard numbers"),
        table(["Key", "Rows", "Share of load", "Shard"], r.biggestKeys.map((k) => [k.key, whole(k.rows), percent(k.loadShare), String(k.shard)]), `${r.label}: biggest keys`),
        table(["Shard", "Rows", "Load"], r.rows.perShard.map((n, i) => [String(i), whole(n), whole(r.load.perShard[i]!)]), `${r.label}: numbers per shard`)),
    ))));

  const parts: Node[] = [cards, compare, verdicts];
  if (keys.length > 1) {
    parts.unshift(h("section", { id: "shown-key" }, h("h2", {}, "Key on show"),
      h("div", { class: "tabs", role: "group", "aria-label": "Key to show in the charts" }, ...keys.map((k, i) => h("button", {
        type: "button", "aria-pressed": String(i === shownKey), onclick: () => { shownKey = i; draw(true); document.querySelector<HTMLElement>('#shown-key [aria-pressed="true"]')?.focus(); },
      }, k.key.join(", "))))));
  }
  if (report.otherKeys.length) {
    const moved = results.some((r) => r.reshard);
    parts.push(h("section", { id: "keys" }, h("h2", {}, "Keys side by side"),
      h("p", {}, `Every key was run with the same shard count and settings. The charts and the other tables are for ${chartKey.join(", ")}.`),
      table(["Key", "Strategy", "Distinct keys", "Largest shard / average", "Biggest single key", "Busiest shard within a time window", ...(moved ? ["Rows moved"] : []), ...(config.queries?.length ? ["Queries that reach one shard"] : [])],
        keys.flatMap((k) => k.results.map((r) => [`${k.key.join(", ")}`, r.label, whole(r.distinctKeys),
          ratio(r.load.maxToAverage),
          cell(percent(r.hotKey.topShare), r.biggestKeys[0]!.key, r.hotKey.level === "too-big" ? "Too big for one shard" : ""),
          r.time ? ratio(r.time.averageHotRatio) : "No time column",
          ...(moved ? [r.reshard ? percent(r.reshard.rowsMovedShare) : "None"] : []),
          ...(config.queries?.length ? [`${r.queries.filter((q) => q.reach === "one").length} of ${r.queries.length}`] : []),
        ])), "Keys side by side")));
  }
  if (results.some((r) => r.sweep)) {
    const swept = results.filter((r) => r.sweep);
    const top = Math.min(1, Math.ceil(Math.max(...swept.flatMap((r) => r.sweep!.map((p) => p.largestShare))) * 10) / 10);
    parts.push(h("section", { id: "sweep" }, h("h2", {}, "As the shard count changes"),
      h("p", {}, `The largest shard's share of all load at each shard count. When the line stops falling, more shards no longer make the largest one smaller. Each count is reached from the shards in use now.`),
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
    table(["Column", "Type", "Distinct values", "Most common value", "Try it"], shownProfile.map((c) => [c.name, c.kind, whole(c.distinct),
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
  if (data.type !== "progress") byId("status").classList.remove("busy");
  if (data.type === "progress") {
    byId("status").textContent = `Reading ${source}: ${compact(data.rows)} rows, ${(data.bytes / 1e6).toFixed(0)} MB`;
  } else if (data.type === "table") {
    tableReady(data);
  } else {
    if (data.type === "report") {
      // A report that was still running when new data was opened belongs to the old data.
      if (profile.length) {
        report = data.report;
        exports = data;
        shownProfile = profile;
        byId("results").classList.remove("stale");
        draw(true);
      }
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
select("other-key-add").addEventListener("change", () => { const name = select("other-key-add").value; if (name) { otherKeys = [...otherKeys.slice(0, -1), [...(otherKeys.at(-1) ?? []), name]]; keyChanged(); } });
byId("other-key-more").addEventListener("click", () => { otherKeys = [...otherKeys, []]; drawKey(); select("other-key-add").focus(); });
for (const id of ["sweep-from", "sweep-to", "redis", "postgres", "shards", "reshard", "weight", "time", "queries", "hash", "vnodes", "split-mode", "fraction", "points", "suffix", "bucket-column", "buckets"]) {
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
