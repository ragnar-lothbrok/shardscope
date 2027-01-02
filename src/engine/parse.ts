import { TableBuilder, DEFAULT_MAX_ROWS, type Table } from "./table.ts";

const QUOTE = 34;
const LF = 10;
const CR = 13;

/** Incremental CSV reader following RFC 4180, with LF or CRLF line ends. Text may be cut anywhere between writes. */
export class CsvParser {
  #delimiter: number;
  #onRow: (fields: string[]) => void;
  #row: string[] = [];
  #field = "";
  #state: "start" | "plain" | "quoted" | "afterQuote" = "start";
  #skipLf = false;

  constructor(delimiter: string, onRow: (fields: string[]) => void) {
    this.#delimiter = delimiter.charCodeAt(0);
    this.#onRow = onRow;
  }

  write(text: string): void {
    let i = 0;
    const n = text.length;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (this.#skipLf) {
        this.#skipLf = false;
        if (c === LF) { i++; continue; }
      }
      if (this.#state === "quoted") {
        const end = text.indexOf('"', i);
        if (end === -1) { this.#field += text.slice(i); return; }
        this.#field += text.slice(i, end);
        this.#state = "afterQuote";
        i = end + 1;
        continue;
      }
      if (c === QUOTE && this.#state === "start") { this.#state = "quoted"; i++; continue; }
      if (c === QUOTE && this.#state === "afterQuote") { this.#field += '"'; this.#state = "quoted"; i++; continue; }
      if (c === this.#delimiter) { this.#endField(); i++; continue; }
      if (c === LF || c === CR) { this.#skipLf = c === CR; this.#endRow(); i++; continue; }
      let j = i + 1;
      while (j < n) {
        const d = text.charCodeAt(j);
        if (d === this.#delimiter || d === LF || d === CR) break;
        j++;
      }
      this.#field += text.slice(i, j);
      this.#state = "plain";
      i = j;
    }
  }

  /** Returns false when the input stopped inside a quoted field. */
  end(): boolean {
    const complete = this.#state !== "quoted";
    if (this.#row.length || this.#field || this.#state !== "start") this.#endRow();
    return complete;
  }

  #endField(): void {
    this.#row.push(this.#field);
    this.#field = "";
    this.#state = "start";
  }

  #endRow(): void {
    const blank = this.#row.length === 0 && this.#field === "" && this.#state === "start";
    this.#endField();
    const row = this.#row;
    this.#row = [];
    if (!blank) this.#onRow(row);
  }
}

/** json is one array of objects. */
export type InputFormat = "csv" | "jsonl" | "json";

export interface LoadOptions {
  maxRows?: number;
  seed?: number;
  /** Leave out to detect from the first characters. */
  format?: InputFormat;
}

function guessDelimiter(line: string): string {
  const bare = line.replace(/"[^"]*"/g, "");
  let best = ",";
  let most = 0;
  for (const d of [",", "\t", ";", "|"]) {
    const count = bare.split(d).length - 1;
    if (count > most) { most = count; best = d; }
  }
  return best;
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** Cuts one JSON array into the text of its items, so a large file is never held or parsed whole. */
class ArraySplitter {
  #onItem: (text: string) => void;
  #item = "";
  #depth = 0;
  #quoted = false;
  #escaped = false;
  #closed = false;
  /** Something other than white space came after the array. */
  extra = false;

  constructor(onItem: (text: string) => void) { this.#onItem = onItem; }

  write(text: string): void {
    let from = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      if (this.#closed) { if (c.trim()) this.extra = true; continue; }
      if (this.#quoted) {
        if (this.#escaped) this.#escaped = false;
        else if (c === "\\") this.#escaped = true;
        else if (c === '"') this.#quoted = false;
      } else if (c === '"') this.#quoted = true;
      else if (c === "{" || c === "[") { if (this.#depth++ === 0) from = i + 1; }
      else if (c === "}" || c === "]") { if (--this.#depth === 0) { this.#end(text.slice(from, i)); this.#closed = true; } }
      else if (c === "," && this.#depth === 1) { this.#end(text.slice(from, i)); from = i + 1; }
    }
    if (!this.#closed) this.#item += text.slice(from);
  }

  /** Returns false when the input stopped before the closing bracket. */
  end(): boolean {
    if (this.#closed) return true;
    this.#end("");
    return false;
  }

  #end(last: string): void {
    this.#onItem(this.#item + last);
    this.#item = "";
  }
}

/** Feed text in pieces with write(), then call finish(). */
export class TableReader {
  #builder: TableBuilder;
  #format: InputFormat | undefined;
  #pending = "";
  #started = false;
  #csv: CsvParser | undefined;
  #array: ArraySplitter | undefined;
  #columns: number[] | undefined;
  #line = "";

  constructor(options: LoadOptions = {}) {
    this.#builder = new TableBuilder(options.maxRows ?? DEFAULT_MAX_ROWS, options.seed ?? 1);
    this.#format = options.format;
  }

  get rowsRead(): number { return this.#builder.info.rowsRead; }

  write(text: string): void {
    if (this.#started) return this.#feed(text);
    this.#pending += text;
    // Wait for one whole line so the format and the delimiter can be worked out.
    if (/\S[^\n\r]*[\n\r]/.test(this.#pending)) this.#start();
  }

  finish(): Table {
    if (!this.#started) this.#start();
    if (this.#csv) {
      if (!this.#csv.end()) this.#builder.info.warnings.push("The file ends inside a quoted field, so the last row may be wrong.");
    } else if (this.#array) {
      if (!this.#array.end()) this.#builder.info.warnings.push("The file ends before the JSON array is closed, so rows may be missing.");
      if (this.#array.extra) this.#builder.info.warnings.push("The file has more text after the JSON array. It was not read.");
    } else {
      this.#jsonLine(this.#line);
    }
    const table = this.#builder.finish();
    if (table.rows === 0) throw new Error("No data rows were found. A CSV needs a header line and at least one row; JSON needs one object per line, or an array of objects.");
    return table;
  }

  #start(): void {
    this.#started = true;
    const text = this.#pending.replace(/^\uFEFF/, "").replace(/^\s*[\n\r]/, "");
    this.#pending = "";
    const first = text.trimStart()[0];
    this.#format ??= first === "{" ? "jsonl" : first === "[" ? "json" : "csv";
    if (this.#format === "json") this.#array = new ArraySplitter((item) => this.#jsonLine(item));
    if (this.#format === "csv") {
      this.#csv = new CsvParser(guessDelimiter(text.split(/[\n\r]/, 1)[0]!), (row) => this.#csvRow(row));
    }
    this.#feed(text);
  }

  #feed(text: string): void {
    if (this.#csv) return this.#csv.write(text);
    if (this.#array) return this.#array.write(text);
    const lines = (this.#line + text).split("\n");
    this.#line = lines.pop()!;
    for (const line of lines) this.#jsonLine(line);
  }

  #csvRow(row: string[]): void {
    if (!this.#columns) {
      const used = new Set<string>();
      this.#columns = row.map((raw, i) => {
        const base = raw.trim() || `column_${i + 1}`;
        let name = base;
        for (let k = 2; used.has(name); k++) name = `${base}_${k}`;
        used.add(name);
        return this.#builder.column(name);
      });
      return;
    }
    if (row.length !== this.#columns.length) this.#builder.info.raggedRows++;
    this.#builder.add(this.#columns, row);
  }

  #jsonLine(line: string): void {
    if (!line.trim()) return;
    let value: unknown;
    try { value = JSON.parse(line); } catch { value = null; }
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      this.#builder.info.badRows++;
      return;
    }
    const entries = Object.entries(value);
    this.#builder.add(entries.map(([k]) => this.#builder.column(k)), entries.map(([, v]) => cell(v)));
  }
}

export function parseText(text: string, options: LoadOptions = {}): Table {
  const reader = new TableReader(options);
  reader.write(text);
  return reader.finish();
}

/** Read bytes from a File stream, a fetch body or a Node stream. */
export async function readBytes(
  chunks: AsyncIterable<Uint8Array>,
  options: LoadOptions = {},
  onProgress?: (bytes: number, rows: number) => void,
): Promise<Table> {
  const reader = new TableReader(options);
  const decoder = new TextDecoder();
  let bytes = 0;
  for await (const chunk of chunks) {
    bytes += chunk.byteLength;
    reader.write(decoder.decode(chunk, { stream: true }));
    onProgress?.(bytes, reader.rowsRead);
  }
  reader.write(decoder.decode());
  return reader.finish();
}
