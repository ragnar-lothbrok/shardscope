// Takes the pictures in docs/screenshots/ from the built page, using a generated workload. Run with: npm run screenshots
import { mkdir, writeFile } from "node:fs/promises";
import { serveSite, startChrome } from "./chrome.ts";

const folder = new URL("../../docs/screenshots/", import.meta.url);
await mkdir(folder, { recursive: true });
const site = await serveSite();
const { page, close } = await startChrome();
try {
  await page.size(1280, 1000);
  await page.open(`${site.origin}/`);
  await page.until(`document.querySelector("#results h2") && !document.querySelector("#results.stale")`, "the results");
  await page.eval(`(() => { const e = document.getElementById("other-key-add"); e.value = "user_id"; e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await page.until(`document.querySelector("#keys")`, "the second key");
  const shot = async (name: string, from: string, to: string) => {
    const clip = await page.eval<{ x: number; y: number; width: number; height: number }>(`(() => {
      const a = ${from}.getBoundingClientRect(), b = ${to}.getBoundingClientRect();
      const x = Math.min(a.left, b.left) - 16, y = a.top + scrollY - 6;
      return { x: Math.max(0, x), y: Math.max(0, y), width: Math.max(a.right, b.right) + 16 - Math.max(0, x), height: b.bottom + scrollY + 16 - Math.max(0, y) };
    })()`);
    await writeFile(new URL(`${name}.png`, folder), await page.screenshot(clip, 1.5));
  };
  await writeFile(new URL("page.png", folder), await page.screenshot({ x: 0, y: 0, width: 1280, height: 800 }));
  await shot("load-per-shard", `document.querySelectorAll("#results .grid")[0].previousElementSibling`, `document.querySelectorAll("#results .grid")[0].children[1]`);
  await shot("shard-counts", `document.querySelector("#sweep .legend")`, `document.querySelector("#sweep .grid")`);
  await shot("hot-shard", `document.querySelector("#heat .tabs")`, `document.querySelector("#heat .card")`);
  // The pages at the sizes people use, and the 1200 x 630 picture that links to the site show.
  const settled = `document.querySelector("#results h2") && !document.querySelector("#results.stale") && !document.getAnimations().length`;
  for (const [name, width, height, dark] of [["desktop-light", 1440, 900, false], ["desktop-dark", 1440, 900, true], ["phone", 360, 800, false]] as const) {
    await page.size(width, height, dark);
    await page.open(`${site.origin}/?${name}`);
    await page.until(settled, "the results");
    await writeFile(new URL(`${name}.png`, folder), await page.screenshot({ x: 0, y: 0, width, height }, name === "phone" ? 2 : 1));
  }
  await page.size(1200, 630);
  await page.open(`${site.origin}/?preview`);
  await page.until(settled, "the results");
  await page.eval(`(() => {
    const card = document.querySelector("#results .card");
    const grow = (svg, scale) => {
      const [w, h] = [svg.getAttribute("width"), svg.getAttribute("height")].map(Number);
      svg.setAttribute("viewBox", "0 0 " + w + " " + h);
      svg.setAttribute("width", w * scale); svg.setAttribute("height", h * scale);
      return svg;
    };
    const title = document.createElement("h1"), line = document.createElement("p"), row = document.createElement("div"), side = document.createElement("div");
    title.textContent = "Which shard gets too much?";
    line.textContent = "shardscope tests a shard key on your own data, in your browser.";
    const jars = card.querySelector("svg[role=img]");
    side.append(grow(card.querySelector(".weigh svg"), 3), card.querySelector(".ratio"));
    row.append(grow(jars, 780 / jars.getAttribute("width")), side);
    Object.assign(title.style, { fontSize: "62px" });
    Object.assign(line.style, { fontSize: "27px", margin: "12px 0 22px" });
    Object.assign(row.style, { display: "flex", alignItems: "center", justifyContent: "space-between" });
    Object.assign(side.querySelector(".ratio").style, { font: "600 76px/1 var(--display)", textAlign: "center", marginTop: "18px" });
    Object.assign(side.querySelector("small").style, { font: "24px var(--body)", display: "block" });
    Object.assign(document.body.style, { padding: "40px 60px", height: "630px", overflow: "hidden" });
    document.body.replaceChildren(title, line, row);
  })()`);
  await writeFile(new URL("../../site/preview.png", import.meta.url), await page.screenshot({ x: 0, y: 0, width: 1200, height: 630 }));
} finally {
  await close();
  site.close();
}
