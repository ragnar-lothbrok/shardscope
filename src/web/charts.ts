import type { StrategyResult } from "../engine/index.ts";
import { byId, compact, h, hideTip, percent, ratio, s, showTip, whole } from "./dom.ts";

function niceTop(max: number): { top: number; step: number } {
  const raw = max / 3 || 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((v) => v >= raw)!;
  return { top: Math.ceil(max / step) * step, step };
}

/** A beam scale: the largest shard on the left, the average shard on the right. It tilts further the less even the load is. */
export function beam(ratioNow: number): SVGElement {
  const angle = ((1 - 1 / Math.max(1, ratioNow)) * 24 * Math.PI) / 180;
  const [cx, cy, arm] = [46, 11, 30];
  const dx = arm * Math.cos(angle);
  const dy = arm * Math.sin(angle);
  const pan = (x: number, y: number, heap: number, colour: string) => [
    s("path", { d: `M${x},${y}L${x - 11},${y + 18}M${x},${y}L${x + 11},${y + 18}`, stroke: "var(--glass)", fill: "none" }),
    s("path", { d: `M${x - 8},${y + 18}Q${x},${y + 18 - heap * 2} ${x + 8},${y + 18}z`, fill: colour }),
    s("path", { d: `M${x - 13},${y + 18}h26q-2,6 -13,6t-13,-6z`, fill: "var(--glass)" }),
  ];
  return s("svg", { width: 92, height: 54, viewBox: "0 0 92 54", "aria-hidden": "true" },
    s("path", { d: `M${cx},${cy}V50M${cx - 14},51H${cx + 14}`, stroke: "var(--shelf)", "stroke-width": 3, fill: "none" }),
    s("g", { class: "beam" },
      s("line", { x1: cx - dx, y1: cy + dy, x2: cx + dx, y2: cy - dy, stroke: "var(--text)", "stroke-width": 2.5, "stroke-linecap": "round" }),
      ...pan(cx - dx, cy + dy, 9, "var(--largest)"), ...pan(cx + dx, cy - dy, 5, "var(--bar)")),
    s("circle", { cx, cy, r: 3.5, fill: "var(--shelf)" }));
}

/** One jar per shard on a shelf, filled with sand to its load, with a dashed line at the average. All cards share one scale. */
export function shardJars(result: StrategyResult, max: number, width: number, measure: string): SVGElement {
  const { perShard, largestShard, maxToAverage } = result.load;
  const n = perShard.length;
  const total = perShard.reduce((a, b) => a + b, 0);
  const average = total / n;
  const height = 206;
  const box = { left: 44, right: 4, top: 36, bottom: 38 };
  const plotW = Math.max(10, width - box.left - box.right);
  const plotH = height - box.top - box.bottom;
  const { top, step } = niceTop(max);
  const y = (v: number) => box.top + plotH * (1 - v / top);
  const band = plotW / n;
  const jar = Math.min(56, Math.max(1, band - (band > 20 ? 7 : band > 5 ? 2 : band > 2 ? 1 : 0)));
  // Jars too thin to draw become plain columns of sand.
  const glass = jar >= 13;
  const inset = glass ? 2.5 : 0;
  const grain = `grain-${result.strategy}`;
  const svg = s("svg", { width, height, role: "img", "aria-label": `${result.label}: load on ${n} shards, drawn as jars. Largest is shard ${largestShard} at ${ratio(maxToAverage)} the average.` },
    s("defs", {}, s("pattern", { id: grain, width: 7, height: 7, patternUnits: "userSpaceOnUse" },
      ...[[1, 1.5], [4.5, 3], [2.5, 5.5], [6, 6]].map(([cx, cy]) => s("circle", { cx: cx!, cy: cy!, r: 0.65, fill: "var(--surface)", opacity: 0.55 })))));
  for (let v = 0; v <= top * 1.0001; v += step) {
    svg.append(s("line", { x1: box.left, x2: width - box.right, y1: y(v), y2: y(v), stroke: "var(--line)" }));
    svg.append(s("text", { x: box.left - 8, y: y(v) + 4, "text-anchor": "end" }, compact(v)));
  }
  const labelEvery = Math.max(1, Math.ceil(26 / band));
  perShard.forEach((value, shard) => {
    const x = box.left + band * shard + (band - jar) / 2;
    const w = jar - inset * 2;
    const tall = y(0) - y(value);
    if (value > 0) {
      // The surface is a low mound whose middle height is the value.
      const mound = glass ? Math.min(3, tall / 2) : 0;
      const r = glass ? Math.min(4, tall / 2) : 0;
      const d = `M${x + inset},${y(value) + mound}Q${x + jar / 2},${y(value) - mound} ${x + inset + w},${y(value) + mound}V${y(0) - r}q0,${r} ${-r},${r}H${x + inset + r}q${-r},0 ${-r},${-r}z`;
      svg.append(s("g", { class: "sand" },
        s("path", { d, fill: shard === largestShard && n > 1 ? "var(--largest)" : "var(--bar)" }),
        glass && s("path", { d, fill: `url(#${grain})` })));
    }
    if (glass) {
      const t = box.top - 4;
      const neck = jar * 0.12;
      svg.append(s("path", {
        d: `M${x + neck - 2},${t - 9}H${x + jar - neck + 2}M${x + neck},${t - 9}v4Q${x},${t - 2} ${x},${t + 5}V${y(0) - 3}q0,5 5,5H${x + jar - 5}q5,0 5,-5V${t + 5}Q${x + jar},${t - 2} ${x + jar - neck},${t - 5}v-4`,
        fill: "none", stroke: "var(--glass)", "stroke-width": 1.75, "stroke-linejoin": "round", "stroke-linecap": "round",
      }));
    }
    if (shard % labelEvery === 0) svg.append(s("text", { x: x + jar / 2, y: height - 16, "text-anchor": "middle" }, String(shard)));
  });
  svg.append(s("rect", { x: box.left - 4, y: y(0) + 2, width: plotW + 8, height: 5, fill: "var(--shelf)" }));
  svg.append(s("text", { x: box.left + plotW / 2, y: height - 2, "text-anchor": "middle" }, "shard"));
  svg.append(s("line", { x1: box.left, x2: width - box.right, y1: y(average), y2: y(average), stroke: "var(--text)", "stroke-width": 1.5, "stroke-dasharray": "6 4" }));
  if (n > 1) {
    const x = Math.min(width - 24, Math.max(box.left + 20, box.left + band * (largestShard + 0.5)));
    svg.append(s("text", { x, y: glass ? box.top - 19 : y(perShard[largestShard]!) - 6, "text-anchor": "middle", class: "value" }, ratio(maxToAverage)));
  }
  svg.addEventListener("pointermove", (event) => {
    const shard = Math.floor((event.clientX - svg.getBoundingClientRect().left - box.left) / band);
    if (shard < 0 || shard >= n) return hideTip();
    showTip(event, `Shard ${shard}\n${whole(perShard[shard]!)} ${measure} (${percent(total ? perShard[shard]! / total : 0)})\n${whole(result.rows.perShard[shard]!)} rows\nAverage ${whole(average)}`);
  });
  svg.addEventListener("pointerleave", hideTip);
  return svg;
}

/** The largest shard's share of load at each shard count, against the share an even split would give. */
export function sweepChart(result: StrategyResult, width: number, top: number): SVGElement {
  const points = result.sweep!;
  const height = 170;
  const box = { left: 44, right: 14, top: 12, bottom: 30 };
  const plotW = Math.max(10, width - box.left - box.right);
  const plotH = height - box.top - box.bottom;
  const first = points[0]!.shards;
  const last = points[points.length - 1]!.shards;
  const x = (n: number) => box.left + (plotW * (n - first)) / Math.max(1, last - first);
  const y = (v: number) => box.top + plotH * (1 - v / top);
  const end = points[points.length - 1]!;
  const svg = s("svg", { width, height, role: "img", "aria-label": `${result.label}: the largest shard holds ${percent(points[0]!.largestShare)} of the load at ${first} shards and ${percent(end.largestShare)} at ${last}. An even split at ${last} would be ${percent(1 / last)}.` });
  for (const v of [0, top / 2, top]) {
    svg.append(s("line", { x1: box.left, x2: width - box.right, y1: y(v), y2: y(v), stroke: "var(--line)" }));
    svg.append(s("text", { x: box.left - 6, y: y(v) + 4, "text-anchor": "end" }, `${Math.round(v * 100)}%`));
  }
  const labelEvery = Math.max(1, Math.ceil((points.length * 26) / plotW));
  points.forEach((p, i) => {
    if (i % labelEvery === 0 || i === points.length - 1) {
      if (i !== points.length - 1 && x(last) - x(p.shards) < 22) return;
      svg.append(s("text", { x: x(p.shards), y: height - 14, "text-anchor": "middle" }, String(p.shards)));
    }
  });
  svg.append(s("text", { x: box.left + plotW / 2, y: height - 1, "text-anchor": "middle" }, "shards"));
  const path = (value: (n: number, i: number) => number) => points.map((p, i) => `${i ? "L" : "M"}${x(p.shards).toFixed(1)},${y(Math.min(top, value(p.shards, i))).toFixed(1)}`).join("");
  svg.append(s("path", { d: path((n) => 1 / n), fill: "none", stroke: "var(--muted)", "stroke-width": 1.5, "stroke-dasharray": "6 4" }));
  svg.append(s("path", { d: path((_, i) => points[i]!.largestShare), fill: "none", stroke: "var(--bar)", "stroke-width": 2, "stroke-linejoin": "round" }));
  const now = points.find((p) => p.shards === result.shards);
  if (now) svg.append(s("circle", { cx: x(now.shards), cy: y(now.largestShare), r: 5, fill: "var(--bar)", stroke: "var(--surface)", "stroke-width": 2 }));
  const cross = s("line", { y1: box.top, y2: box.top + plotH, stroke: "var(--muted)", visibility: "hidden" });
  const dot = s("circle", { r: 4, fill: "var(--bar)", stroke: "var(--surface)", "stroke-width": 2, visibility: "hidden" });
  svg.append(cross, dot);
  svg.addEventListener("pointermove", (event) => {
    const at = event.clientX - svg.getBoundingClientRect().left;
    let near = points[0]!;
    for (const p of points) if (Math.abs(x(p.shards) - at) < Math.abs(x(near.shards) - at)) near = p;
    for (const [name, value] of [["x1", x(near.shards)], ["x2", x(near.shards)]] as const) cross.setAttribute(name, String(value));
    dot.setAttribute("cx", String(x(near.shards)));
    dot.setAttribute("cy", String(y(Math.min(top, near.largestShare))));
    cross.setAttribute("visibility", "visible");
    dot.setAttribute("visibility", "visible");
    showTip(event, `${near.shards} shards${near.shards === result.shards ? " (now)" : ""}\nLargest shard: ${percent(near.largestShare)} of load, ${ratio(near.maxToAverage)} the average\nAn even split: ${percent(1 / near.shards)}\n${near.shards === result.shards ? "No rows move" : `${percent(near.rowsMovedShare)} of rows move from ${result.shards}`}`);
  });
  svg.addEventListener("pointerleave", () => { hideTip(); cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); });
  return svg;
}

const RAMP = ["#f2e2c2", "#e3c48f", "#d2a25b", "#b87a24", "#945a1c", "#6d3e17", "#472611"];

export const isDark = () => {
  const set = document.documentElement.dataset.theme;
  return set ? set === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
};

/** Light to dark on a light page, the other way round on a dark one, so low values stay quiet. */
export const ramp = () => (isDark() ? [...RAMP].reverse() : RAMP);

export function windowLabel(ms: number, width: number): string {
  const text = new Date(ms).toISOString();
  return width >= 86_400_000 ? text.slice(0, 10) : text.slice(0, 16).replace("T", " ");
}

/** Shards down, time across. Colour is load compared with the average shard in that window. */
export function heatmap(result: StrategyResult, width: number): { node: HTMLElement; top: number } {
  const time = result.time!;
  const windows = time.load.length;
  const n = result.shards;
  const left = 40;
  const cellH = Math.max(2, Math.min(22, Math.floor(420 / n)));
  const cellW = (width - left) / windows;
  const gap = cellH > 6 ? 2 : cellH > 3 ? 1 : 0;
  const height = cellH * n;
  const span = windows > 1 ? time.starts[1]! - time.starts[0]! : 0;
  const top = Math.min(n, Math.max(2, Math.ceil(Math.max(...time.hotRatio))));
  const colours = ramp();
  const canvas = h("canvas", { role: "img", "aria-label": `${result.label}: load by shard and time window. The busiest shard averages ${ratio(time.averageHotRatio)} the average shard and changes ${time.changes} times.` });
  const scale = devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round((height + 22) * scale);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height + 22}px`;
  const g = canvas.getContext("2d")!;
  g.scale(scale, scale);
  const totals = time.load.map((w) => w.reduce((a, b) => a + b, 0));
  const relative = (w: number, shard: number) => (totals[w] ? (time.load[w]![shard]! * n) / totals[w]! : 0);
  for (let w = 0; w < windows; w++) {
    for (let shard = 0; shard < n; shard++) {
      const value = relative(w, shard);
      g.fillStyle = colours[Math.min(colours.length - 1, Math.floor((value / top) * colours.length))]!;
      g.globalAlpha = value === 0 ? 0.25 : 1;
      g.fillRect(left + w * cellW, shard * cellH, Math.max(1, cellW - (cellW > 6 ? 2 : 0)), cellH - gap);
    }
  }
  g.globalAlpha = 1;
  g.fillStyle = getComputedStyle(byId("status")).color;
  g.font = "12px system-ui, sans-serif";
  g.textAlign = "right";
  const every = Math.max(1, Math.ceil(14 / cellH));
  for (let shard = 0; shard < n; shard += every) g.fillText(String(shard), left - 8, shard * cellH + Math.min(cellH, 14) / 2 + 4);
  g.textAlign = "left";
  g.fillText(windowLabel(time.starts[0]!, span), left, height + 16);
  g.textAlign = "right";
  g.fillText(windowLabel(time.starts[windows - 1]!, span), width, height + 16);
  canvas.addEventListener("pointermove", (event) => {
    const box = canvas.getBoundingClientRect();
    const w = Math.floor((event.clientX - box.left - left) / cellW);
    const shard = Math.floor((event.clientY - box.top) / cellH);
    if (w < 0 || w >= windows || shard < 0 || shard >= n) return hideTip();
    showTip(event, `Shard ${shard}, from ${windowLabel(time.starts[w]!, span)}\n${ratio(relative(w, shard))} the average in this window\nBusiest here: shard ${time.hotShard[w]}`);
  });
  canvas.addEventListener("pointerleave", hideTip);
  return { node: canvas, top };
}
