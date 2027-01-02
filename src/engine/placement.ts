import { REDIS_SLOTS, hashString, type HashName } from "./hash.ts";

export function moduloShard(hash: number, shards: number): number {
  return hash % shards;
}

// A shard's points do not depend on how many shards there are, so a sweep over shard counts can reuse them.
let known: { hash: HashName; virtualNodes: number; points: Float64Array } | undefined;
/** Position and owner share one number, so a typed array can sort them together: by position, then by shard. */
const OWNER = 2 ** 20;

function ringPoints(shards: number, virtualNodes: number, hash: HashName): Float64Array {
  const size = shards * virtualNodes;
  const same = known?.hash === hash && known.virtualNodes === virtualNodes ? known.points : new Float64Array(0);
  if (same.length >= size) return same.slice(0, size);
  const points = new Float64Array(size);
  points.set(same);
  for (let i = same.length; i < size; i++) {
    const shard = Math.floor(i / virtualNodes);
    points[i] = hashString(hash, `shard-${shard}#${i % virtualNodes}`) * OWNER + shard;
  }
  known = { hash, virtualNodes, points };
  return points.slice();
}

/** Consistent hashing ring (Karger et al. 1997) with several points per shard. */
export class HashRing {
  #positions: Float64Array;
  #owners: Int32Array;

  constructor(shards: number, virtualNodes: number, hash: HashName) {
    const points = ringPoints(shards, virtualNodes, hash).sort();
    this.#positions = points.map((p) => Math.floor(p / OWNER));
    this.#owners = Int32Array.from(points, (p) => p % OWNER);
  }

  /** The first point at or after the hash owns it, wrapping round at the end. */
  shard(hash: number): number {
    let lo = 0;
    let hi = this.#positions.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.#positions[mid]! < hash) lo = mid + 1;
      else hi = mid;
    }
    return this.#owners[lo === this.#positions.length ? 0 : lo]!;
  }
}

/** A run of neighbouring keys, [from, to) in sorted order, held by one shard. */
export interface Segment { from: number; to: number; shard: number }

/**
 * Cut sorted keys into up to `shards` ranges with about the same number of rows.
 * A key is never split, so a very large key gets a range of its own.
 */
export function evenRanges(rowsPerKey: ArrayLike<number>, shards: number): Segment[] {
  const n = rowsPerKey.length;
  let left = 0;
  for (let i = 0; i < n; i++) left += rowsPerKey[i]!;
  const segments: Segment[] = [];
  let from = 0;
  for (let s = 0; s < shards && from < n; s++) {
    const target = left / (shards - s);
    let to = from;
    let sum = 0;
    while (to < n) {
      const next = rowsPerKey[to]!;
      if (to > from && s < shards - 1 && sum + next - target > target - sum) break;
      sum += next;
      to++;
    }
    segments.push({ from, to, shard: s });
    left -= sum;
    from = to;
  }
  return segments;
}

/**
 * Grow by splitting the largest range in two and moving its upper half to a new shard,
 * or shrink by merging the smallest neighbouring pair. Other ranges stay where they are.
 */
export function reshardRanges(rowsPerKey: ArrayLike<number>, start: readonly Segment[], from: number, to: number): Segment[] {
  const prefix = new Float64Array(rowsPerKey.length + 1);
  for (let i = 0; i < rowsPerKey.length; i++) prefix[i + 1] = prefix[i]! + rowsPerKey[i]!;
  const size = (s: Segment) => prefix[s.to]! - prefix[s.from]!;
  let segments = start.map((s) => ({ ...s }));
  for (let shard = from; shard < to; shard++) {
    let big: Segment | undefined;
    for (const s of segments) if (s.to - s.from > 1 && (!big || size(s) > size(big))) big = s;
    if (!big) break;
    const half = prefix[big.from]! + size(big) / 2;
    let cut = big.from + 1;
    while (cut < big.to - 1 && Math.abs(prefix[cut + 1]! - half) <= Math.abs(prefix[cut]! - half)) cut++;
    segments.push({ from: cut, to: big.to, shard });
    big.to = cut;
    segments.sort((a, b) => a.from - b.from || a.to - b.to);
  }
  while (segments.length > to) {
    let at = 0;
    for (let i = 1; i < segments.length - 1; i++) {
      if (size(segments[i]!) + size(segments[i + 1]!) < size(segments[at]!) + size(segments[at + 1]!)) at = i;
    }
    const a = segments[at]!;
    const b = segments[at + 1]!;
    const merged = { from: a.from, to: b.to, shard: size(a) >= size(b) ? a.shard : b.shard };
    segments = [...segments.slice(0, at), merged, ...segments.slice(at + 2)];
  }
  // Shard numbers left over after a merge are closed up, without counting as movement.
  return segments;
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** Share of evenly hashed keys whose shard changes when "hash mod from" becomes "hash mod to". */
export function expectedModuloMove(from: number, to: number): number {
  const lcm = (from / gcd(from, to)) * to;
  return 1 - Math.min(from, to) / lcm;
}

/** The same for consistent hashing: only the added or removed shards' share moves. */
export function expectedRingMove(from: number, to: number): number {
  return Math.abs(to - from) / Math.max(from, to);
}

/** Owner of each slot when the slots are cut into equal runs, one run per node. */
export function evenSlots(nodes: number, slots: number = REDIS_SLOTS): Int32Array {
  return Int32Array.from({ length: slots }, (_, slot) => Math.floor((slot * nodes) / slots));
}

/**
 * Change the number of nodes while moving as few slots as possible: nodes with more than an even
 * share give up their highest slots, and nodes numbered `to` or above give up all of them.
 */
export function rebalanceSlots(owners: Int32Array, to: number): Int32Array {
  const total = owners.length;
  const target = (node: number) => Math.floor(total / to) + (node < total % to ? 1 : 0);
  const next = Int32Array.from(owners);
  const have = new Int32Array(Math.max(to, owners.reduce((a, b) => Math.max(a, b), 0) + 1));
  for (const owner of owners) have[owner]!++;
  const free: number[] = [];
  for (let slot = total - 1; slot >= 0; slot--) {
    const owner = next[slot]!;
    if (owner >= to) free.push(slot);
    else if (have[owner]! > target(owner)) { have[owner]!--; free.push(slot); }
  }
  let node = 0;
  for (const slot of free) {
    while (have[node]! >= target(node)) node++;
    next[slot] = node;
    have[node]!++;
  }
  return next;
}
