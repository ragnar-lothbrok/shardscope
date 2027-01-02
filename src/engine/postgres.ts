import { isNumeric, type Column } from "./table.ts";

// PostgreSQL's own hash for hash partitioned tables, checked against a running PostgreSQL (see test/postgres.test.ts).
// 64-bit values are kept as two unsigned 32-bit halves.

export interface Hash64 { hi: number; lo: number }

/** HASH_PARTITION_SEED in PostgreSQL's src/include/catalog/partition.h. */
const SEED: Hash64 = { hi: 0x7a5b2236, lo: 0x7996dcfd };
const START = 0x9e3779b9 + 3923095;
const utf8 = new TextEncoder();

const rot = (x: number, k: number) => (x << k) | (x >>> (32 - k));

/** Bob Jenkins' lookup3, with a 64-bit seed and result, as hash_bytes_extended() uses it. */
export function hashBytes(bytes: Uint8Array, seed: Hash64 = SEED): Hash64 {
  let a = (START + bytes.length) | 0, b = a, c = a;
  const mix = () => {
    a = (a - c) | 0; a ^= rot(c, 4); c = (c + b) | 0;
    b = (b - a) | 0; b ^= rot(a, 6); a = (a + c) | 0;
    c = (c - b) | 0; c ^= rot(b, 8); b = (b + a) | 0;
    a = (a - c) | 0; a ^= rot(c, 16); c = (c + b) | 0;
    b = (b - a) | 0; b ^= rot(a, 19); a = (a + c) | 0;
    c = (c - b) | 0; c ^= rot(b, 4); b = (b + a) | 0;
  };
  if (seed.hi || seed.lo) { a = (a + seed.hi) | 0; b = (b + seed.lo) | 0; mix(); }
  const at = (i: number) => bytes[i] ?? 0;
  const word = (i: number) => at(i) | (at(i + 1) << 8) | (at(i + 2) << 16) | (at(i + 3) << 24);
  let i = 0;
  for (; bytes.length - i >= 12; i += 12) {
    a = (a + word(i)) | 0; b = (b + word(i + 4)) | 0; c = (c + word(i + 8)) | 0;
    mix();
  }
  // The lowest byte of c is kept for the length, so the last bytes start one place higher.
  a = (a + word(i)) | 0;
  b = (b + word(i + 4)) | 0;
  c = (c + ((at(i + 8) << 8) | (at(i + 9) << 16) | (at(i + 10) << 24))) | 0;
  c ^= b; c = (c - rot(b, 14)) | 0;
  a ^= c; a = (a - rot(c, 11)) | 0;
  b ^= a; b = (b - rot(a, 25)) | 0;
  c ^= b; c = (c - rot(b, 16)) | 0;
  a ^= c; a = (a - rot(c, 4)) | 0;
  b ^= a; b = (b - rot(a, 14)) | 0;
  c ^= b; c = (c - rot(b, 24)) | 0;
  return { hi: b >>> 0, lo: c >>> 0 };
}

export type PostgresType = "bigint" | "uuid" | "text";

/** Leading zeros rule a number out: an integer column could not have kept them. */
const INTEGER = /^(0|-?[1-9]\d{0,18})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fits = (text: string) => { const n = BigInt(text); return BigInt.asIntN(64, n) === n; };

/** The type a column most likely has. A text column of digits cannot be told from a number column. */
export function postgresType(column: Column): PostgresType {
  const values = column.dict.filter((v) => v !== "");
  if (values.length === 0) return "text";
  if (values.every((v) => isNumeric(v) && INTEGER.test(v) && fits(v))) return "bigint";
  return values.every((v) => UUID.test(v)) ? "uuid" : "text";
}

function hashValue(text: string, type: PostgresType): Hash64 {
  if (type === "text") return hashBytes(utf8.encode(text));
  if (type === "uuid") return hashBytes(Uint8Array.from(text.replaceAll("-", "").match(/../g)!, (pair) => parseInt(pair, 16)));
  // smallint, integer and bigint give the same hash for the same number.
  const n = BigInt.asUintN(64, BigInt(text));
  const hi = Number(n >> 32n);
  const word = (Number(n & 0xffffffffn) ^ (hi >>> 31 ? ~hi : hi)) >>> 0;
  return hashWord(word);
}

/** hash_bytes_uint32_extended(): one 32-bit number, which goes into the first word only. */
function hashWord(word: number): Hash64 {
  return hashBytes(Uint8Array.of(word, word >>> 8, word >>> 16, word >>> 24));
}

/** hash_combine64() */
function combine(a: Hash64, b: Hash64): Hash64 {
  const lo = b.lo + 0x15e5a8e3 + (((a.lo >>> 7) | (a.hi << 25)) >>> 0);
  const hi = b.hi + 0x49a0f4dd + ((a.lo << 22) >>> 0) + (a.hi >>> 7) + Math.floor(lo / 2 ** 32);
  return { hi: (a.hi ^ hi) >>> 0, lo: (a.lo ^ lo) >>> 0 };
}

/** The remainder that picks the partition. Blank values count as NULL, which PostgreSQL leaves out of the hash. */
export function postgresHash(values: readonly string[], types: readonly PostgresType[]): Hash64 {
  let row: Hash64 = { hi: 0, lo: 0 };
  values.forEach((value, i) => { if (value !== "") row = combine(row, hashValue(value, types[i]!)); });
  return row;
}

export function postgresPartition(hash: Hash64, modulus: number): number {
  return ((hash.hi % modulus) * (2 ** 32 % modulus) + (hash.lo % modulus)) % modulus;
}
