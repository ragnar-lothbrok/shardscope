import {
  analyze, generateTable, profileColumns, readBytes, toJson, toMarkdown,
  type ColumnProfile, type Config, type GenerateOptions, type LoadInfo, type Report, type Table,
} from "../engine/index.ts";
import { gunzipIfNeeded } from "../shared/gunzip.ts";

export type Request =
  | { type: "file"; file: File; seed: number }
  | { type: "generate"; options: GenerateOptions }
  | { type: "analyze"; config: Config };

export type Response =
  | { type: "progress"; bytes: number; rows: number }
  | { type: "table"; profile: ColumnProfile[]; rows: number; info: LoadInfo }
  | { type: "report"; report: Report; markdown: string; json: string }
  | { type: "error"; message: string; during: Request["type"] };

const send = (message: Response) => (self as unknown as Worker).postMessage(message);
let table: Table | null = null;

async function* chunks(file: File): AsyncGenerator<Uint8Array> {
  const reader = file.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    yield value;
  }
}

async function handle(request: Request): Promise<void> {
  if (request.type === "analyze") {
    if (!table) throw new Error("Load some data first.");
    const report = analyze(table, request.config);
    return send({ type: "report", report, markdown: toMarkdown(report), json: toJson(report) });
  }
  if (request.type === "generate") table = generateTable(request.options);
  else {
    let last = 0;
    table = await readBytes(gunzipIfNeeded(chunks(request.file)), { seed: request.seed }, (bytes, rows) => {
      if (bytes - last > 4_000_000) { last = bytes; send({ type: "progress", bytes, rows }); }
    });
  }
  send({ type: "table", profile: profileColumns(table), rows: table.rows, info: table.info });
}

// One at a time and in order, so an analysis never sees a half-loaded table.
let queue = Promise.resolve();
self.onmessage = (event: MessageEvent<Request>) => {
  queue = queue.then(() => handle(event.data)).catch((error: Error) => send({ type: "error", message: error.message, during: event.data.type }));
};
