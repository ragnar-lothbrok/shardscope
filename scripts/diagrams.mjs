// Writes docs/diagrams/*.drawio (edit these in draw.io) and the matching .svg files the README and docs show.
// Run with: npm run diagrams
import { mkdir, writeFile } from "node:fs/promises";

const COLOURS = {
  sand: ["#f3e0bd", "#b87a24"], glass: ["#d9e6e6", "#1f5a66"], clay: ["#f4d6ca", "#a3391c"], stone: ["#f1e9da", "#8a7b68"], plain: ["#fffdf7", "#8a7b68"],
};
const INK = "#2a2119";
const LINE = 18;
const xml = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/**
 * groups: [id, title, x, y, w, h]
 * boxes:  [id, colour, x, y, w, h, title, ...lines]
 * links:  [from, to, fromPoint, toPoint, label, labelX, labelY]; a point is [x, y] as a share of the box, like draw.io uses
 */
const DIAGRAMS = {
  architecture: {
    title: "Architecture of shardscope", width: 1060, height: 610,
    groups: [
      ["tab", "Your browser tab: your data never leaves it", 20, 20, 490, 420],
      ["machine", "Your machine: command line and module", 550, 20, 490, 420],
      ["outside", "Outside: static files only, no data", 20, 480, 1020, 110],
    ],
    boxes: [
      ["file", "stone", 40, 70, 150, 54, "File you open", "CSV, JSONL or .gz"],
      ["download", "stone", 40, 146, 150, 54, "Saved report", "Markdown or JSON"],
      ["page", "sand", 290, 70, 200, 130, "Page", "settings, tables, charts", "site/, src/web/app.ts"],
      ["worker", "sand", 340, 260, 150, 60, "Background worker", "src/web/worker.ts"],
      ["engine1", "glass", 340, 366, 150, 54, "Engine", "src/engine/"],
      ["input", "stone", 570, 70, 150, 54, "File or standard input", "CSV, JSONL or .gz"],
      ["output", "stone", 570, 146, 150, 54, "Report", "Markdown or JSON"],
      ["cli", "sand", 820, 70, 200, 130, "Command line", "options in, report out", "src/cli/cli.ts"],
      ["code", "stone", 570, 366, 150, 54, "Your own code", "imports dist/engine.js"],
      ["engine2", "glass", 820, 366, 200, 54, "Engine", "the same src/engine/"],
      ["pages", "clay", 290, 520, 200, 54, "GitHub Pages", "serves the page and docs"],
      ["actions", "clay", 820, 520, 200, 54, "GitHub Actions", "tests, then builds"],
    ],
    links: [
      ["file", "page", [1, 0.5], [0, 27 / 130], "opened in", 240, 88],
      ["page", "download", [0, 103 / 130], [1, 0.5], "download", 240, 164],
      ["page", "worker", [0.5, 1], [1 / 3, 0], "file, settings", 346, 234],
      ["worker", "page", [0.8, 0], [0.85, 1], "report", 483, 234],
      ["worker", "engine1", [0.5, 1], [0.5, 0], "runs", 436, 347],
      ["input", "cli", [1, 0.5], [0, 27 / 130], "read", 770, 88],
      ["cli", "output", [0, 103 / 130], [1, 0.5], "write", 770, 164],
      ["cli", "engine2", [0.5, 1], [0.5, 0], "runs", 940, 287],
      ["code", "engine2", [1, 0.5], [0, 0.5], "calls", 770, 384],
      ["actions", "pages", [0, 0.5], [1, 0.5], "built site, on each push to main", 655, 538],
      ["pages", "page", [0.05, 0], [0.05, 1], "page files, when it loads", 222, 340],
    ],
  },
  "how-it-works": {
    title: "What happens to your rows", width: 1060, height: 380,
    groups: [
      ["place", "Place each distinct key", 440, 20, 210, 340],
      ["measure", "Measure each strategy", 690, 20, 190, 340],
    ],
    boxes: [
      ["file", "stone", 20, 110, 160, 60, "Your file", "CSV, JSON, .gz, .zip"],
      ["made", "stone", 20, 220, 160, 60, "Made-up workload", "from a seed"],
      ["table", "sand", 220, 130, 180, 130, "Table in memory", "one list per column,", "random sample above", "500,000 rows"],
      ["modulo", "glass", 460, 60, 170, 46, "Hash modulo N"],
      ["ring", "glass", 460, 118, 170, 46, "Consistent hashing"],
      ["range", "glass", 460, 176, 170, 46, "Range"],
      ["compound", "glass", 460, 234, 170, 46, "Compound key"],
      ["redis", "plain", 460, 292, 170, 50, "Database presets", "only if asked"],
      ["balance", "sand", 710, 60, 150, 40, "Rows and load"],
      ["big", "sand", 710, 108, 150, 40, "Biggest keys"],
      ["time", "sand", 710, 156, 150, 40, "Hot shard over time"],
      ["moved", "sand", 710, 204, 150, 40, "Rows that move"],
      ["counts", "sand", 710, 252, 150, 40, "Other shard counts"],
      ["queries", "sand", 710, 300, 150, 40, "Query fit"],
      ["report", "clay", 920, 130, 120, 130, "Report", "page,", "Markdown", "or JSON"],
    ],
    links: [
      ["file", "table", [1, 0.5], [0, 10 / 130]],
      ["made", "table", [1, 0.5], [0, 120 / 130]],
      ["table", "place", [1, 0.5], [0, 175 / 340]],
      ["place", "measure", [1, 175 / 340], [0, 175 / 340]],
      ["measure", "report", [1, 175 / 340], [0, 0.5]],
    ],
  },
};

function points(d, [from, to, a, b, , , , via = []]) {
  const place = (id) => {
    const g = d.groups.find((x) => x[0] === id);
    return g ? g.slice(2) : d.boxes.find((x) => x[0] === id).slice(2, 6);
  };
  const at = (id, [fx, fy]) => { const [x, y, w, h] = place(id); return [x + w * fx, y + h * fy]; };
  return [at(from, a), ...via, at(to, b)];
}

function drawio(name, d) {
  const cell = (id, value, style, x, y, w, h) => `<mxCell id="${id}" value="${xml(value)}" style="${style}" vertex="1" parent="1"><mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/></mxCell>`;
  const out = [];
  for (const [id, title, x, y, w, h] of d.groups) out.push(cell(id, title, `rounded=1;arcSize=3;whiteSpace=wrap;html=1;fillColor=none;strokeColor=#8a7b68;dashed=1;verticalAlign=top;align=left;spacingLeft=10;spacingTop=4;fontStyle=1;fontSize=14;fontColor=${INK};`, x, y, w, h));
  for (const [id, colour, x, y, w, h, title, ...lines] of d.boxes) {
    const [fill, stroke] = COLOURS[colour];
    out.push(cell(id, [`<b>${xml(title)}</b>`, ...lines.map(xml)].join("<br>"), `rounded=1;arcSize=10;whiteSpace=wrap;html=1;fillColor=${fill};strokeColor=${stroke};fontSize=13;fontColor=${INK};`, x, y, w, h));
  }
  d.links.forEach((link, i) => {
    const [from, to, a, b, label, lx, ly, via = []] = link;
    const bends = via.length ? `<Array as="points">${via.map(([x, y]) => `<mxPoint x="${x}" y="${y}"/>`).join("")}</Array>` : "";
    out.push(`<mxCell id="link${i}" style="endArrow=block;endFill=1;html=1;rounded=0;strokeWidth=1.5;strokeColor=#2a2119;exitX=${a[0]};exitY=${a[1]};entryX=${b[0]};entryY=${b[1]};exitDx=0;exitDy=0;entryDx=0;entryDy=0;" edge="1" parent="1" source="${from}" target="${to}"><mxGeometry relative="1" as="geometry">${bends}</mxGeometry></mxCell>`);
    if (label) out.push(cell(`label${i}`, label, `text;html=1;align=center;verticalAlign=middle;fontSize=12;fontColor=#65584a;`, lx - 100, ly - 10, 200, 20));
  });
  return `<mxfile host="app.diagrams.net"><diagram id="${name}" name="${xml(d.title)}"><mxGraphModel dx="${d.width}" dy="${d.height}" grid="1" gridSize="10" guides="1" page="1" pageWidth="${d.width}" pageHeight="${d.height}"><root><mxCell id="0"/><mxCell id="1" parent="0"/>\n${out.join("\n")}\n</root></mxGraphModel></diagram></mxfile>\n`;
}

function svg(d) {
  const text = (x, y, size, value, more = "") => `<text x="${x}" y="${y}" font-size="${size}" ${more}>${xml(value)}</text>`;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${d.width} ${d.height}" width="${d.width}" height="${d.height}" role="img" font-family="Helvetica, Arial, sans-serif" fill="${INK}">`,
    `<title>${xml(d.title)}</title>`,
    `<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#2a2119"/></marker></defs>`,
    `<rect width="${d.width}" height="${d.height}" fill="#fbf6ea"/>`,
  ];
  for (const [, title, x, y, w, h] of d.groups) {
    out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="none" stroke="#8a7b68" stroke-dasharray="6 4"/>`, text(x + 12, y + 22, 14, title, 'font-weight="bold"'));
  }
  for (const link of d.links) {
    out.push(`<polyline points="${points(d, link).map((p) => p.map((v) => Math.round(v * 10) / 10).join(",")).join(" ")}" fill="none" stroke="#2a2119" stroke-width="1.5" marker-end="url(#arrow)"/>`);
    if (link[4]) out.push(text(link[5], link[6] + 4, 12, link[4], 'text-anchor="middle" fill="#65584a"'));
  }
  for (const [, colour, x, y, w, h, title, ...lines] of d.boxes) {
    const [fill, stroke] = COLOURS[colour];
    out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${fill}" stroke="${stroke}"/>`);
    const top = y + h / 2 - (lines.length * LINE) / 2 + 5;
    out.push(text(x + w / 2, top, 13, title, 'text-anchor="middle" font-weight="bold"'), ...lines.map((l, i) => text(x + w / 2, top + LINE * (i + 1), 13, l, 'text-anchor="middle"')));
  }
  return [...out, "</svg>", ""].join("\n");
}

const folder = new URL("../docs/diagrams/", import.meta.url);
await mkdir(folder, { recursive: true });
for (const [name, d] of Object.entries(DIAGRAMS)) {
  await writeFile(new URL(`${name}.drawio`, folder), drawio(name, d));
  await writeFile(new URL(`${name}.svg`, folder), svg(d));
}
