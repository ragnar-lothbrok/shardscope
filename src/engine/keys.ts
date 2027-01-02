import { getColumn, isNumeric, parseTime, type Column, type Table } from "./table.ts";

/** Separates the parts of a multi-column key before hashing. */
export const PART = "\u001f";

/** Rows grouped by key: unit u is one distinct key value. */
export interface Units {
  count: number;
  /** Unit of each row. */
  ofRow: Int32Array;
  /** A row that has this unit, used to look its values up. */
  sampleRow: Int32Array;
}

/** Group rows by the combination of the given code arrays. */
export function groupRows(rows: number, codeArrays: readonly { codes: Int32Array; size: number }[]): Units {
  let ofRow = new Int32Array(rows);
  let count = rows > 0 ? 1 : 0;
  for (const { codes, size } of codeArrays) {
    const next = new Int32Array(rows);
    const seen = new Map<number, number>();
    for (let r = 0; r < rows; r++) {
      const pair = ofRow[r]! * size + codes[r]!;
      let unit = seen.get(pair);
      if (unit === undefined) { unit = seen.size; seen.set(pair, unit); }
      next[r] = unit;
    }
    ofRow = next;
    count = seen.size;
  }
  const sampleRow = new Int32Array(count).fill(-1);
  for (let r = 0; r < rows; r++) if (sampleRow[ofRow[r]!] === -1) sampleRow[ofRow[r]!] = r;
  return { count, ofRow, sampleRow };
}

export function asCodes(column: Column): { codes: Int32Array; size: number } {
  return { codes: column.codes, size: column.dict.length };
}

export function columnsOf(table: Table, names: readonly string[]): Column[] {
  return names.map((name) => getColumn(table, name));
}

export function valueAt(column: Column, row: number): string {
  return column.dict[column.codes[row]!]!;
}

export type Comparator = (a: string, b: string) => number;

/** Numbers compare as numbers when every value is one; anything else by code unit. Blanks come first. */
export function comparatorFor(column: Column): Comparator {
  const numeric = column.dict.every((v) => v === "" || isNumeric(v));
  const text: Comparator = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  if (!numeric) return text;
  return (a, b) => {
    if (a === "" || b === "") return a === b ? 0 : a === "" ? -1 : 1;
    // Long ids can lose precision as numbers, so fall back to the text when they tie.
    if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
      const x = a.replace(/^0+(?=\d)/, "");
      const y = b.replace(/^0+(?=\d)/, "");
      return x.length - y.length || text(x, y);
    }
    return Number(a) - Number(b);
  };
}

/** Place of each dictionary entry in sorted order, so rows can be compared by number. Equal values share a place. */
export function sortedPlaces(column: Column): Int32Array {
  const compare = comparatorFor(column);
  const order = Array.from(column.dict, (_, i) => i).sort((a, b) => compare(column.dict[a]!, column.dict[b]!));
  const places = new Int32Array(order.length);
  order.forEach((code, i) => {
    const before = order[i - 1];
    places[code] = before === undefined ? 0 : places[before]! + (compare(column.dict[before]!, column.dict[code]!) === 0 ? 0 : 1);
  });
  return places;
}

export interface Times { ms: Float64Array; missing: number; min: number; max: number }

export function readTimes(table: Table, name: string): Times {
  const column = getColumn(table, name);
  const parsed = column.dict.map((v) => parseTime(v) ?? NaN);
  const ms = new Float64Array(table.rows);
  let missing = 0;
  let min = Infinity;
  let max = -Infinity;
  for (let r = 0; r < table.rows; r++) {
    const t = parsed[column.codes[r]!]!;
    ms[r] = t;
    if (Number.isNaN(t)) missing++;
    else { if (t < min) min = t; if (t > max) max = t; }
  }
  return { ms, missing, min, max };
}

export function readWeights(table: Table, name: string): { weights: Float64Array; unusable: number } {
  const column = getColumn(table, name);
  const parsed = column.dict.map((v) => (isNumeric(v) && Number(v) >= 0 && Number.isFinite(Number(v)) ? Number(v) : NaN));
  const weights = new Float64Array(table.rows);
  let unusable = 0;
  for (let r = 0; r < table.rows; r++) {
    const w = parsed[column.codes[r]!]!;
    if (Number.isNaN(w)) unusable++;
    else weights[r] = w;
  }
  return { weights, unusable };
}
