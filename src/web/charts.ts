import type { StrategyResult } from "../engine/index.ts";
import { compact, h, hideTip, percent, ratio, s, showTip, whole } from "./dom.ts";

function niceTop(max: number): { top: number; step: number } {
  const raw = max / 3 || 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((v) => v >= raw)!;
  return { top: Math.ceil(max / step) * step, step };
}

/** Columns of load per shard, with a dashed line at the average. All cards share one scale. */
export function shardBars(result: StrategyResult, max: number, width: number, measure: string): SVGElement {
  const { perShard, largestShard, maxToAverage } = result.load;
  const n = perShard.length;
  const total = perShard.reduce((a, b) => a + b, 0);
  const average = total / n;
  const height = 190;
  const box = { left: 44, right: 4, top: 20, bottom: 30 };
  const plotW = Math.max(10, width - box.left - box.right);
  const plotH = height - box.top - box.bottom;
  const { top, step } = niceTop(max);
  const y = (v: number) => box.top + plotH * (1 - v / top);
  const band = plotW / n;
  const bar = Math.min(24, Math.max(1, band - (band > 5 ? 2 : band > 2 ? 1 : 0)));
  const svg = s("svg", { width, height, role: "img", "aria-label": `${result.label}: load on ${n} shards. Largest is shard ${largestShard} at ${ratio(maxToAverage)} the average.` });
  for (let v = 0; v <= top * 1.0001; v += step) {
    svg.append(s("line", { x1: box.left, x2: width - box.right, y1: y(v), y2: y(v), stroke: "var(--line)" }));
    svg.append(s("text", { x: box.left - 6, y: y(v) + 4, "text-anchor": "end" }, compact(v)));
  }
  const labelEvery = Math.max(1, Math.ceil(24 / band));
  perShard.forEach((value, shard) => {
    const x = box.left + band * shard + (band - bar) / 2;
    const tall = y(0) - y(value);
    const r = Math.min(4, bar / 2, tall);
    if (value > 0) {
      svg.append(s("path", {
        d: `M${x},${y(0)}v${-(tall - r)}q0,${-r} ${r},${-r}h${bar - 2 * r}q${r},0 ${r},${r}v${tall - r}z`,
        fill: shard === largestShard && n > 1 ? "var(--largest)" : "var(--bar)",
      }));
    }
    if (shard % labelEvery === 0) svg.append(s("text", { x: x + bar / 2, y: height - 14, "text-anchor": "middle" }, String(shard)));
  });
  svg.append(s("text", { x: box.left + plotW / 2, y: height - 1, "text-anchor": "middle" }, "shard"));
  svg.append(s("line", { x1: box.left, x2: width - box.right, y1: y(average), y2: y(average), stroke: "var(--muted)", "stroke-width": 1.5, "stroke-dasharray": "6 4" }));
  if (n > 1) {
    const x = Math.min(width - 22, Math.max(box.left + 20, box.left + band * (largestShard + 0.5)));
    svg.append(s("text", { x, y: y(perShard[largestShard]!) - 6, "text-anchor": "middle", class: "value" }, ratio(maxToAverage)));
  }
  svg.addEventListener("pointermove", (event) => {
    const shard = Math.floor((event.clientX - svg.getBoundingClientRect().left - box.left) / band);
    if (shard < 0 || shard >= n) return hideTip();
    showTip(event, `Shard ${shard}\n${whole(perShard[shard]!)} ${measure} (${percent(total ? perShard[shard]! / total : 0)})\n${whole(result.rows.perShard[shard]!)} rows\nAverage ${whole(average)}`);
  });
  svg.addEventListener("pointerleave", hideTip);
  return svg;
}

const RAMP = ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0e3d7e"];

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
  g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--muted");
  g.font = "11px system-ui, sans-serif";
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
