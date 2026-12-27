import { build, context } from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";

const serve = process.argv.includes("--serve");
await rm("dist", { recursive: true, force: true });
await mkdir("dist/site", { recursive: true });
await cp("site", "dist/site", { recursive: true });
// The docs are plain files; they are served next to the app at /docs/.
await cp("docs", "dist/site/docs", { recursive: true });

const common = { bundle: true, format: "esm", target: "es2022", logLevel: "warning" };
const web = {
  ...common, minify: !serve, sourcemap: serve,
  entryPoints: { app: "src/web/app.ts", worker: "src/web/worker.ts" },
  outdir: "dist/site",
};
await build({ ...common, platform: "node", entryPoints: ["src/cli/cli.ts"], outfile: "dist/cli.js" });
await build({ ...common, entryPoints: ["src/engine/index.ts"], outfile: "dist/engine.js" });
if (serve) {
  const ctx = await context(web);
  await ctx.watch();
  const { port } = await ctx.serve({ servedir: "dist/site", host: "127.0.0.1", port: 4391 });
  console.log(`http://127.0.0.1:${port}`);
} else {
  await build(web);
}
