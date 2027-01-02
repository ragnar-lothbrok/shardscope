import { seededRandom } from "./random.ts";

/** One column, dictionary encoded: value of row r is dict[codes[r]]. Code 0 is always "". */
export interface Column {
  name: string;
  dict: string[];
  codes: Int32Array;
}

export interface LoadInfo {
  /** Rows found in the input. */
  rowsRead: number;
  /** True when the input was larger than the row limit and a random sample was kept. */
  sampled: boolean;
  /** Rows that could not be read (bad JSON lines). */
  badRows: number;
  /** CSV rows with more or fewer fields than the header. */
  raggedRows: number;
  warnings: string[];
}

export interface Table {
  rows: number;
  columns: Column[];
  info: LoadInfo;
}

export const DEFAULT_MAX_ROWS = 500_000;

/**
 * Collects rows into columns. Past maxRows it keeps a uniform random sample
 * (Vitter's reservoir algorithm R) so a time-ordered file is not cut to its oldest rows.
 */
export class TableBuilder {
  readonly info: LoadInfo = { rowsRead: 0, sampled: false, badRows: 0, raggedRows: 0, warnings: [] };
  #names: string[] = [];
  #index = new Map<string, number>();
  #dicts: string[][] = [];
  #lookups: Map<string, number>[] = [];
  #codes: Int32Array[] = [];
  #capacity = 1024;
  #rows = 0;
  #maxRows: number;
  #random: () => number;

  constructor(maxRows = DEFAULT_MAX_ROWS, seed = 1) {
    this.#maxRows = maxRows;
    this.#random = seededRandom(seed);
  }

  column(name: string): number {
    const known = this.#index.get(name);
    if (known !== undefined) return known;
    const at = this.#names.length;
    this.#names.push(name);
    this.#index.set(name, at);
    this.#dicts.push([""]);
    this.#lookups.push(new Map([["", 0]]));
    this.#codes.push(new Int32Array(this.#capacity));
    return at;
  }

  /** Add a row. values[i] belongs to columns[i]; columns not given are blank. */
  add(columns: readonly number[], values: readonly string[]): void {
    this.info.rowsRead++;
    let at = this.#rows;
    if (at >= this.#maxRows) {
      this.info.sampled = true;
      at = Math.floor(this.#random() * this.info.rowsRead);
      if (at >= this.#maxRows) return;
      for (const codes of this.#codes) codes[at] = 0;
    } else {
      this.#rows++;
      if (at >= this.#capacity) {
        this.#capacity *= 2;
        this.#codes = this.#codes.map((old) => {
          const bigger = new Int32Array(this.#capacity);
          bigger.set(old);
          return bigger;
        });
      }
    }
    for (let i = 0; i < columns.length; i++) {
      const c = columns[i]!;
      const value = values[i] ?? "";
      const lookup = this.#lookups[c]!;
      let code = lookup.get(value);
      if (code === undefined) {
        code = this.#dicts[c]!.length;
        this.#dicts[c]!.push(value);
        lookup.set(value, code);
      }
      this.#codes[c]![at] = code;
    }
  }

  finish(): Table {
    const { info } = this;
    if (info.sampled) info.warnings.push(`The input has ${info.rowsRead.toLocaleString("en-US")} rows. A random sample of ${this.#rows.toLocaleString("en-US")} was kept.`);
    if (info.badRows) info.warnings.push(`${info.badRows.toLocaleString("en-US")} lines were not valid JSON objects and were skipped.`);
    if (info.raggedRows) info.warnings.push(`${info.raggedRows.toLocaleString("en-US")} rows had a different number of fields from the header. Missing fields were treated as blank and extra ones ignored.`);
    return {
      rows: this.#rows,
      columns: this.#names.map((name, i) => {
        const column = { name, dict: this.#dicts[i]!, codes: this.#codes[i]!.subarray(0, this.#rows) };
        return info.sampled ? dropUnused(column) : column;
      }),
      info,
    };
  }
}

/** Sampling replaces rows, which can leave values in the dictionary that no row has any more. */
function dropUnused({ name, dict, codes }: Column): Column {
  const next = new Int32Array(dict.length).fill(-1);
  next[0] = 0;
  const kept = [""];
  const moved = codes.map((code) => {
    if (next[code] === -1) { next[code] = kept.length; kept.push(dict[code]!); }
    return next[code]!;
  });
  return { name, dict: kept, codes: moved };
}

export function getColumn(table: Table, name: string): Column {
  const found = table.columns.find((c) => c.name === name);
  if (!found) throw new Error(`There is no column called "${name}". Columns: ${table.columns.map((c) => c.name).join(", ")}`);
  return found;
}

export interface ColumnProfile {
  name: string;
  distinct: number;
  blankShare: number;
  topValue: string;
  topShare: number;
  kind: "number" | "time" | "text";
}

export function profileColumns(table: Table): ColumnProfile[] {
  return table.columns.map((column) => {
    const counts = new Uint32Array(column.dict.length);
    for (const code of column.codes) counts[code]!++;
    let distinct = 0;
    let top = 0;
    let numbers = 0;
    let times = 0;
    for (let i = 0; i < counts.length; i++) {
      if (!counts[i]) continue;
      if (i > 0) {
        distinct++;
        const value = column.dict[i]!;
        if (isNumeric(value)) numbers++;
        else if (parseTime(value) !== null) times++;
      }
      if (counts[i]! > counts[top]!) top = i;
    }
    const total = table.rows || 1;
    return {
      name: column.name,
      distinct,
      blankShare: counts[0]! / total,
      topValue: column.dict[top]!,
      topShare: counts[top]! / total,
      kind: distinct > 0 && numbers === distinct ? "number" : distinct > 0 && times === distinct ? "time" : "text",
    };
  });
}

export function isNumeric(text: string): boolean {
  return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text.trim());
}

const ISO = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:[.,](\d{1,9}))?)?\s*(Z|[+-]\d\d(?::?\d\d)?)?)?$/i;

/** Milliseconds since 1970, or null. Reads ISO dates and Unix time. No zone means UTC. */
export function parseTime(text: string): number | null {
  const value = text.trim();
  const m = ISO.exec(value);
  if (m) {
    const [, y, mo, d, h = "0", mi = "0", s = "0", frac = "", zone] = m;
    const date = Date.UTC(+y!, +mo! - 1, +d!);
    const check = new Date(date);
    if (check.getUTCMonth() !== +mo! - 1 || check.getUTCDate() !== +d! || +h > 24 || +mi > 59 || +s > 60) return null;
    let offset = 0;
    if (zone && zone.toUpperCase() !== "Z") {
      const digits = zone.slice(1).replace(":", "");
      offset = (zone[0] === "-" ? -1 : 1) * (+digits.slice(0, 2) * 60 + +(digits.slice(2) || 0));
    }
    return date + ((+h * 60 + +mi - offset) * 60 + +s) * 1000 + Math.floor(+`0.${frac || 0}` * 1000);
  }
  if (!isNumeric(value)) return null;
  const n = Number(value);
  // Seconds, milliseconds, microseconds or nanoseconds, told apart by size (years 1973 to 5138).
  if (n >= 1e8 && n < 1e11) return n * 1000;
  if (n >= 1e11 && n < 1e14) return n;
  if (n >= 1e14 && n < 1e17) return n / 1e3;
  if (n >= 1e17 && n < 1e20) return n / 1e6;
  return null;
}
