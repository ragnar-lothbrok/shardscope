import type { QueryFit, Report } from "./analyze.ts";

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const ratio = (x: number) => `${x.toFixed(2)}x`;
const num = (x: number) => x.toLocaleString("en-US", { maximumFractionDigits: 0 });
const safe = (text: string) => text.replace(/[\r\n]+/g, " ").replace(/[\\|<>`*_\[\]]/g, "\\$&");

export function reachText(q: QueryFit, shards: number): string {
  if (q.reach === "unknown") return "Unknown column";
  if (q.reach === "one") return "One shard";
  if (q.reach === "all") return `All ${shards}`;
  if (q.average === null) return q.most === null ? "Some, depends on the range" : `Some, up to ${q.most}`;
  return `Some, ${q.average.toFixed(1)} on average, up to ${q.most}`;
}

function markdownTable(head: string[], rows: string[][]): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [line(head), line(head.map(() => "---")), ...rows.map(line)].join("\n");
}

export function toMarkdown(report: Report): string {
  const { config, results } = report;
  const out: string[] = ["# Shard key report", ""];
  out.push(`- Rows analysed: ${num(report.input.rowsUsed)}${report.input.sampled ? ` (random sample of ${num(report.input.rowsRead)})` : ""}`);
  out.push(`- Key: ${config.key.map(safe).join(", ")}`);
  out.push(`- Shards: ${config.shards}`);
  out.push(`- Load is measured by: ${safe(report.loadMeasure)}`, "");
  out.push("## Side by side", "");
  out.push(markdownTable(
    ["Strategy", "Rows, largest / average", "Load, largest / average", "Biggest key", "Busiest shard per time window", "Rows moved on resharding"],
    results.map((r) => [
      r.label, ratio(r.rows.maxToAverage), ratio(r.load.maxToAverage),
      `${pct(r.hotKey.topShare)}${r.hotKey.level === "too-big" ? " (too big)" : ""}`,
      r.time ? `${ratio(r.time.averageHotRatio)} the average` : "no time column",
      r.reshard ? `${pct(r.reshard.rowsMovedShare)} (${r.reshard.from} to ${r.reshard.to})` : "not asked",
    ]),
  ), "");
  const queries = results[0]?.queries ?? [];
  if (queries.length) {
    out.push("## Query fit", "", markdownTable(
      ["Query", ...results.map((r) => r.label)],
      queries.map((q, i) => [safe(q.query), ...results.map((r) => reachText(r.queries[i]!, r.shards))]),
    ), "");
  }
  if (report.otherKeys.length) {
    const keys = [{ key: config.key, results }, ...report.otherKeys];
    out.push("## Keys side by side", "", "Every key was run with the same shard count and settings.", "");
    out.push(markdownTable(
      ["Key", "Strategy", "Distinct keys", "Load, largest / average", "Biggest key", "Busiest shard per time window", "Rows moved on resharding", "Queries that reach one shard"],
      keys.flatMap((k) => k.results.map((r) => [
        k.key.map(safe).join(", "), r.label, num(r.distinctKeys), ratio(r.load.maxToAverage),
        `${pct(r.hotKey.topShare)}${r.hotKey.level === "too-big" ? " (too big)" : ""}`,
        r.time ? `${ratio(r.time.averageHotRatio)} the average` : "no time column",
        r.reshard ? pct(r.reshard.rowsMovedShare) : "not asked",
        r.queries.length ? `${r.queries.filter((q) => q.reach === "one").length} of ${r.queries.length}` : "none given",
      ])),
    ), "");
  }
  if (results.some((r) => r.sweep)) {
    out.push("## As the shard count changes", "", `The largest shard's share of all load at each shard count, with its ratio to the average shard and the rows moved to get there from the shards in use now (${[...new Set(results.map((r) => r.shards))].join(" or ")}).`, "");
    const counts = results.find((r) => r.sweep)!.sweep!.map((p) => p.shards);
    out.push(markdownTable(
      ["Shards", "An even split", ...results.filter((r) => r.sweep).map((r) => r.label)],
      counts.map((n, i) => [String(n), pct(1 / n), ...results.filter((r) => r.sweep).map((r) => {
        const p = r.sweep![i]!;
        return `${pct(p.largestShare)} (${ratio(p.maxToAverage)}), ${pct(p.rowsMovedShare)} moved`;
      })]),
    ), "");
  }
  for (const r of results) {
    out.push(`## ${r.label}`, "", safe(r.how), "");
    if (r.good.length) out.push("In its favour:", "", ...r.good.map((t) => `- ${safe(t)}`), "");
    if (r.watch.length) out.push("To watch:", "", ...r.watch.map((t) => `- ${safe(t)}`), "");
    out.push("Biggest keys:", "", markdownTable(["Key", "Rows", "Share of load", "Shard"], r.biggestKeys.slice(0, 5).map((k) => [safe(k.key), num(k.rows), pct(k.loadShare), String(k.shard)])), "");
    if (r.shards <= 64) {
      out.push("Per shard:", "", markdownTable(["Shard", "Rows", "Load"], r.rows.perShard.map((n, s) => [String(s), num(n), num(r.load.perShard[s]!)])), "");
    } else out.push("The per-shard numbers are in the JSON export.", "");
  }
  out.push("## Read this first", "", ...report.notes.map((n) => `- ${safe(n)}`), "");
  return out.join("\n");
}

export function toJson(report: Report): string {
  return JSON.stringify(report, null, 2) + "\n";
}
