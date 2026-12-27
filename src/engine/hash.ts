// 32-bit string hashes. Input strings are hashed as UTF-8 bytes.
// These model how a hash spreads keys. They are not any database's own placement function.

const encoder = new TextEncoder();

/** MurmurHash3 x86_32 (Austin Appleby, public domain). */
export function murmur3Bytes(data: Uint8Array, seed = 0): number {
  const c1 = 0xcc9e2d51;
  const c2 = 0x1b873593;
  const blocks = data.length >>> 2;
  let h = seed | 0;
  let k: number;
  for (let i = 0; i < blocks; i++) {
    const p = i * 4;
    k = data[p]! | (data[p + 1]! << 8) | (data[p + 2]! << 16) | (data[p + 3]! << 24);
    k = Math.imul(k, c1);
    k = (k << 15) | (k >>> 17);
    h ^= Math.imul(k, c2);
    h = (h << 13) | (h >>> 19);
    h = (Math.imul(h, 5) + 0xe6546b64) | 0;
  }
  const tail = blocks * 4;
  const left = data.length & 3;
  if (left > 0) {
    k = data[tail]!;
    if (left > 1) k |= data[tail + 1]! << 8;
    if (left > 2) k |= data[tail + 2]! << 16;
    k = Math.imul(k, c1);
    k = (k << 15) | (k >>> 17);
    h ^= Math.imul(k, c2);
  }
  h ^= data.length;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** FNV-1a, 32 bit (RFC 9923). */
export function fnv1aBytes(data: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i++) h = Math.imul(h ^ data[i]!, 0x01000193);
  return h >>> 0;
}

export type HashName = "murmur3" | "fnv1a";
export const HASH_NAMES: readonly HashName[] = ["murmur3", "fnv1a"];

export function hashString(name: HashName, text: string): number {
  const bytes = encoder.encode(text);
  return name === "fnv1a" ? fnv1aBytes(bytes) : murmur3Bytes(bytes);
}

/** CRC16, XMODEM variant (polynomial 0x1021, start value 0), as the Redis Cluster specification names it. */
export function crc16(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

export const REDIS_SLOTS = 16384;
const utf8 = new TextEncoder();

/**
 * The Redis Cluster hash slot of a key: CRC16(key) mod 16384. When the key has a "{" with a "}"
 * after it and at least one character between them, only that part is hashed (a hash tag).
 */
export function redisSlot(key: string): number {
  const open = key.indexOf("{");
  if (open !== -1) {
    const close = key.indexOf("}", open + 1);
    if (close > open + 1) key = key.slice(open + 1, close);
  }
  return crc16(utf8.encode(key)) % REDIS_SLOTS;
}
