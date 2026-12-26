import assert from "node:assert/strict";
import { test } from "node:test";
import { HashRing, evenRanges, expectedModuloMove, expectedRingMove, hashString, moduloShard, reshardRanges } from "../src/engine/index.ts";

const KEYS = 50_000;
const hashes = Array.from({ length: KEYS }, (_, i) => hashString("murmur3", `key-${i}`));
const moved = (a: (h: number) => number, b: (h: number) => number) => hashes.filter((h) => a(h) !== b(h)).length / KEYS;

test("modulo formula agrees with counting every remainder", () => {
  for (const [n, m] of [[8, 10], [8, 16], [5, 7], [12, 8], [4, 4]] as const) {
    const span = n * m;
    let changed = 0;
    for (let h = 0; h < span; h++) if (h % n !== h % m) changed++;
    assert.ok(Math.abs(expectedModuloMove(n, m) - changed / span) < 1e-12, `${n} to ${m}`);
  }
  assert.equal(expectedModuloMove(8, 16), 0.5);
});

test("rows moved by modulo match theory", () => {
  for (const [n, m] of [[8, 9], [8, 16], [10, 8]] as const) {
    const got = moved((h) => moduloShard(h, n), (h) => moduloShard(h, m));
    assert.ok(Math.abs(got - expectedModuloMove(n, m)) < 0.01, `${n} to ${m}: ${got}`);
  }
});

test("rows moved by consistent hashing are near |M-N|/max(M,N)", () => {
  for (const [n, m] of [[8, 9], [8, 16], [10, 8]] as const) {
    const a = new HashRing(n, 512, "murmur3");
    const b = new HashRing(m, 512, "murmur3");
    const got = moved((h) => a.shard(h), (h) => b.shard(h));
    assert.ok(Math.abs(got - expectedRingMove(n, m)) < 0.03, `${n} to ${m}: ${got}`);
  }
});

test("adding shards to a ring only moves keys to the new shards", () => {
  const a = new HashRing(8, 64, "murmur3");
  const b = new HashRing(11, 64, "murmur3");
  for (const h of hashes) if (a.shard(h) !== b.shard(h)) assert.ok(b.shard(h) >= 8);
});

test("more virtual nodes make a ring more even", () => {
  const worst = (v: number) => {
    const ring = new HashRing(16, v, "murmur3");
    const counts = new Array<number>(16).fill(0);
    for (const h of hashes) counts[ring.shard(h)]!++;
    return Math.max(...counts) / (KEYS / 16);
  };
  assert.ok(worst(512) < worst(1));
  assert.ok(worst(512) < 1.25);
});

test("ring lookup wraps round and accepts exact positions", () => {
  const ring = new HashRing(4, 8, "murmur3");
  assert.equal(ring.shard(hashString("murmur3", "shard-2#3")), 2);
  assert.equal(ring.shard(0xffffffff), ring.shard(0));
});

test("ranges divide rows evenly and never split a key", () => {
  assert.deepEqual(evenRanges([1, 1, 1, 1, 1, 1], 3).map((s) => [s.from, s.to]), [[0, 2], [2, 4], [4, 6]]);
  assert.deepEqual(evenRanges([1, 1, 100, 1, 1], 3).map((s) => [s.from, s.to]), [[0, 2], [2, 3], [3, 5]]);
  assert.equal(evenRanges([5, 5], 4).length, 2);
});

test("range resharding splits the largest range and leaves the rest alone", () => {
  const sizes = [1, 1, 1, 1, 4, 4, 4, 4];
  const start = [{ from: 0, to: 4, shard: 0 }, { from: 4, to: 8, shard: 1 }];
  assert.deepEqual(reshardRanges(sizes, start, 2, 3), [{ from: 0, to: 4, shard: 0 }, { from: 4, to: 6, shard: 1 }, { from: 6, to: 8, shard: 2 }]);
  assert.deepEqual(reshardRanges(sizes, start, 2, 1), [{ from: 0, to: 8, shard: 1 }]);
});
