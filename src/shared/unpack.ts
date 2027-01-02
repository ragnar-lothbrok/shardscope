/** True when the bytes start with the gzip signature. */
export function isGzip(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

const isZip = (b: Uint8Array) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && ((b[2] === 3 && b[3] === 4) || (b[2] === 5 && b[3] === 6));

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1; return n; });

/**
 * The one file inside a zip. The list of files is at the end of a zip, so the packed bytes are
 * held in memory; the unpacked ones are not.
 */
async function* unzip(source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of source) { parts.push(part); size += part.byteLength; }
  const zip = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { zip.set(part, at); at += part.byteLength; }
  const damaged = () => new Error("This file starts like a zip file but could not be unpacked. It may be cut short or damaged.");
  const view = new DataView(zip.buffer);
  const u16 = (i: number) => view.getUint16(i, true);
  const u32 = (i: number) => view.getUint32(i, true);
  const files: { name: string; flags: number; method: number; crc: number; packed: number; full: number; header: number }[] = [];
  try {
    let end = size - 22;
    while (end >= 0 && u32(end) !== 0x06054b50) end--;
    if (end < 0) throw damaged();
    at = u32(end + 16);
    for (let left = u16(end + 10); left > 0; left--) {
      if (u32(at) !== 0x02014b50) throw damaged();
      const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + u16(at + 28)));
      // Folders, and the notes macOS adds, are not data.
      if (!name.endsWith("/") && !/(^|\/)(__MACOSX\/|\.)/.test(name)) {
        files.push({ name, flags: u16(at + 8), method: u16(at + 10), crc: u32(at + 16), packed: u32(at + 20), full: u32(at + 24), header: u32(at + 42) });
      }
      at += 46 + u16(at + 28) + u16(at + 30) + u16(at + 32);
    }
  } catch { throw damaged(); }
  if (files.some((f) => f.name === "[Content_Types].xml")) throw new Error("This looks like an Excel or other Office file. Export the sheet as CSV and open that.");
  if (files.length !== 1) throw new Error(files.length ? `This zip holds ${files.length} files. Make one with only the file to read.` : "This zip has no file in it.");
  const file = files[0]!;
  if (file.flags & 1) throw new Error("This zip has a password. Unpack it first.");
  if (file.packed === 0xffffffff || file.full === 0xffffffff || (file.method !== 0 && file.method !== 8)) throw new Error("This kind of zip cannot be read here. Use gzip, or unpack it first.");
  let crc = -1;
  let full = 0;
  try {
    const from = file.header + 30 + u16(file.header + 26) + u16(file.header + 28);
    const packed = zip.subarray(from, from + file.packed);
    const body = new Blob([packed]).stream();
    const reader = (file.method === 8 ? body.pipeThrough(new DecompressionStream("deflate-raw")) : body).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const byte of value) crc = CRC[(crc ^ byte) & 255]! ^ (crc >>> 8);
      full += value.byteLength;
      yield value;
    }
  } catch { throw damaged(); }
  if (full !== file.full || (crc ^ -1) >>> 0 !== file.crc) throw damaged();
}

/**
 * Pass bytes through, unpacking them first when they are gzip or zip. The check looks at the first
 * bytes, not the file name, so it also works on standard input. Uses the DecompressionStream that
 * browsers and Node both have.
 */
export async function* unpackIfNeeded(source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const input = source[Symbol.asyncIterator]();
  const head: Uint8Array[] = [];
  let seen = 0;
  let ended = false;
  while (seen < 4) {
    const { done, value } = await input.next();
    if (done) { ended = true; break; }
    head.push(value);
    seen += value.byteLength;
  }
  const first = new Uint8Array(head.flatMap((chunk) => [...chunk.subarray(0, 4)]).slice(0, 4));
  async function* all(): AsyncGenerator<Uint8Array> {
    yield* head;
    if (ended) return;
    for (;;) {
      const { done, value } = await input.next();
      if (done) return;
      yield value;
    }
  }
  if (isZip(first)) return yield* unzip(all());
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
