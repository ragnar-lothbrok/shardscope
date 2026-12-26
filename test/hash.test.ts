import assert from "node:assert/strict";
import { test } from "node:test";
import { fnv1aBytes, hashString, murmur3Bytes } from "../src/engine/index.ts";

const utf8 = (s: string) => new TextEncoder().encode(s);

test("murmur3 x86_32 matches the vectors listed on Wikipedia", () => {
  const fox = "The quick brown fox jumps over the lazy dog";
  const vectors: [string, number, number][] = [
    ["", 0, 0], ["", 1, 0x514e28b7], ["", 0xffffffff, 0x81f16f39],
    ["test", 0, 0xba6bd213], ["test", 0x9747b28c, 0x704b81dc],
    ["Hello, world!", 0, 0xc0363e43], ["Hello, world!", 0x9747b28c, 0x24884cba],
    [fox, 0, 0x2e4ff723], [fox, 0x9747b28c, 0x2fa826cd],
  ];
  for (const [text, seed, want] of vectors) assert.equal(murmur3Bytes(utf8(text), seed), want, `${text} / ${seed}`);
});

test("murmur3 x86_32 matches the SMHasher verification value", () => {
  // SMHasher's VerificationTest: hash keys {0}, {0,1}, ... with seed 256-i, then hash the results.
  const hashes = new Uint8Array(256 * 4);
  const view = new DataView(hashes.buffer);
  const key = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    key[i] = i;
    view.setUint32(i * 4, murmur3Bytes(key.subarray(0, i), 256 - i), true);
  }
  assert.equal(murmur3Bytes(hashes, 0), 0xb0f57ee3);
});

test("FNV-1a 32 matches the vectors in RFC 9923", () => {
  assert.equal(fnv1aBytes(utf8("")), 0x811c9dc5);
  assert.equal(fnv1aBytes(utf8("a")), 0xe40c292c);
  assert.equal(fnv1aBytes(utf8("foobar")), 0xbf9cf968);
});

test("strings are hashed as UTF-8", () => {
  assert.equal(hashString("murmur3", "é"), murmur3Bytes(Uint8Array.of(0xc3, 0xa9)));
});
