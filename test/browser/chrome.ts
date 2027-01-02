import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

// A small driver for an installed Chrome, over its own debugging protocol, so the project needs no browser library.

const SITE = fileURLToPath(new URL("../../dist/site/", import.meta.url));
const TYPES: Record<string, string> = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png" };

function findChrome(): string {
  const places = [
    process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  ];
  const found = places.find((p) => p && existsSync(p));
  if (!found) throw new Error("Chrome was not found. Install it, or set CHROME_PATH to its program file.");
  return found;
}

/** Serves dist/site on a free port. */
export async function serveSite(): Promise<{ origin: string; close: () => void }> {
  if (!existsSync(join(SITE, "app.js"))) throw new Error("Run npm run build first: the browser tests use dist/site.");
  const server = createServer((request, response) => {
    let path = normalize(decodeURIComponent(new URL(request.url!, "http://x").pathname));
    if (path.endsWith("/")) path += "index.html";
    const file = join(SITE, path);
    if (!file.startsWith(SITE) || !existsSync(file)) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

type Message = { id?: number; method?: string; params?: any; result?: any; error?: { message: string }; sessionId?: string };

export interface Page {
  open(url: string): Promise<void>;
  /** Run an expression in the page and return its value. Promises are awaited. */
  eval<T>(expression: string): Promise<T>;
  /** Wait until an expression is true. */
  until(expression: string, what: string): Promise<void>;
  size(width: number, height: number, dark?: boolean): Promise<void>;
  screenshot(clip?: { x: number; y: number; width: number; height: number }, scale?: number): Promise<Buffer>;
  /** Console errors, uncaught errors and blocked requests so far. */
  problems: string[];
  /** Every address the page asked for. */
  requests: string[];
}

export async function startChrome(): Promise<{ page: Page; close: () => Promise<void> }> {
  const profile = await mkdtemp(join(tmpdir(), "shardscope-chrome-"));
  const chrome = spawn(findChrome(), [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--disable-extensions",
    "--disable-background-networking", "--hide-scrollbars", ...(process.env.CI ? ["--no-sandbox"] : []), "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const address = await new Promise<string>((resolve, reject) => {
    let text = "";
    const timer = setTimeout(() => reject(new Error(`Chrome did not start in 60 seconds. ${text}`)), 60_000);
    chrome.stderr.on("data", (data: Buffer) => {
      text += data;
      const found = /DevTools listening on (ws:\S+)/.exec(text);
      if (found) { clearTimeout(timer); resolve(found[1]!); }
    });
    chrome.on("exit", () => { clearTimeout(timer); reject(new Error(`Chrome stopped. ${text}`)); });
  });
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });

  let next = 1;
  let session: string | undefined;
  const waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  const problems: string[] = [];
  const requests: string[] = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data)) as Message;
    if (message.id) {
      const entry = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) entry?.reject(new Error(message.error.message));
      else entry?.resolve(message.result);
    } else if (message.method === "Runtime.exceptionThrown") problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    else if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") problems.push(message.params.args.map((a: any) => a.value ?? a.description).join(" "));
    else if (message.method === "Log.entryAdded" && message.params.entry.level === "error") problems.push(message.params.entry.text);
    else if (message.method === "Network.requestWillBeSent") requests.push(message.params.request.url);
  };
  const call = (method: string, params: object = {}): Promise<any> => new Promise((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, ...(session && { sessionId: session }) }));
  });
  const { targetId } = await call("Target.createTarget", { url: "about:blank" });
  session = (await call("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  await Promise.all(["Page.enable", "Runtime.enable", "Log.enable", "Network.enable"].map((m) => call(m)));

  const page: Page = {
    problems, requests,
    async eval<T>(expression: string) {
      const { result, exceptionDetails } = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value as T;
    },
    async until(expression, what) {
      const end = Date.now() + 60_000;
      while (!(await page.eval<boolean>(`Boolean(${expression})`).catch(() => false))) {
        if (Date.now() > end) throw new Error(`Waited 60 seconds for: ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
    async open(url) {
      await call("Page.navigate", { url });
      await page.until(`location.href === ${JSON.stringify(url)} && document.readyState === "complete"`, `${url} to load`);
    },
    async size(width, height, dark = false) {
      await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 768 });
      await call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }] });
    },
    async screenshot(clip, scale = 1) {
      const { data } = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, ...(clip && { clip: { ...clip, scale } }) });
      return Buffer.from(data, "base64");
    },
  };
  return {
    page,
    async close() {
      const gone = new Promise((resolve) => chrome.once("exit", resolve));
      await Promise.race([call("Browser.close").catch(() => {}), gone]);
      const timer = setTimeout(() => chrome.kill("SIGKILL"), 5000);
      await gone;
      clearTimeout(timer);
      socket.close();
      await rm(profile, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
