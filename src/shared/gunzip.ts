/** True when the bytes start with the gzip signature. */
export function isGzip(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * Pass bytes through, unpacking them first when they are gzip. The check looks at the first two
 * bytes, not the file name, so it also works on standard input. Uses the DecompressionStream that
 * browsers and Node both have.
 */
export async function* gunzipIfNeeded(source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const input = source[Symbol.asyncIterator]();
  const head: Uint8Array[] = [];
  let seen = 0;
  let ended = false;
  while (seen < 2) {
    const { done, value } = await input.next();
    if (done) { ended = true; break; }
    head.push(value);
    seen += value.byteLength;
  }
  const first = new Uint8Array(head.flatMap((chunk) => [...chunk.subarray(0, 2)]).slice(0, 2));
  async function* all(): AsyncGenerator<Uint8Array> {
    yield* head;
    if (ended) return;
    for (;;) {
      const { done, value } = await input.next();
      if (done) return;
      yield value;
    }
  }
  if (!isGzip(first)) return yield* all();

  const stream = new DecompressionStream("gzip");
  const writer = stream.writable.getWriter();
  let failed: unknown;
  // Write and read at the same time, or a large file would stall with both sides waiting.
  const feeding = (async () => {
    for await (const chunk of all()) await writer.write(chunk as Uint8Array<ArrayBuffer>);
    await writer.close();
  })().catch((error: unknown) => { failed = error; return writer.abort(error).catch(() => {}); });
  const reader = stream.readable.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      yield value;
    }
    await feeding;
    if (failed) throw failed;
  } catch {
    throw new Error("This file starts like a gzip file but could not be unpacked. It may be cut short or damaged.");
  }
}
