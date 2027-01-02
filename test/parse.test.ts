import assert from "node:assert/strict";
import { test } from "node:test";
import { TableReader, parseText, parseTime, profileColumns, readBytes, type Table } from "../src/engine/index.ts";

const rowsOf = (t: Table) => Array.from({ length: t.rows }, (_, r) => t.columns.map((c) => c.dict[c.codes[r]!]!));

const QUOTED = 'id,note,city\r\n1,"a, b","New\r\nYork"\r\n2,"say ""hi""",\r\n3,"",Pune\r\n';
const QUOTED_ROWS = [["1", "a, b", "New\r\nYork"], ["2", 'say "hi"', ""], ["3", "", "Pune"]];

test("quoted fields keep commas, quotes and line breaks", () => {
  assert.deepEqual(rowsOf(parseText(QUOTED)), QUOTED_ROWS);
});

test("the result is the same wherever the input is cut", () => {
  for (let cut = 1; cut < QUOTED.length; cut++) {
    const reader = new TableReader({ format: "csv" });
    reader.write(QUOTED.slice(0, cut));
    reader.write(QUOTED.slice(cut));
    assert.deepEqual(rowsOf(reader.finish()), QUOTED_ROWS, `cut at ${cut}`);
  }
});

test("bytes cut inside a UTF-8 character are joined", async () => {
  const bytes = new TextEncoder().encode("\uFEFFname\né€😀\n");
  async function* single() { for (const b of bytes) yield Uint8Array.of(b); }
  const table = await readBytes(single());
  assert.deepEqual(table.columns.map((c) => c.name), ["name"]);
  assert.deepEqual(rowsOf(table), [["é€😀"]]);
});

test("delimiters are detected, headers are made unique, uneven rows are counted", () => {
  const table = parseText("a;a;\n1;2;3\n4;5\n\n6;7;8;9");
  assert.deepEqual(table.columns.map((c) => c.name), ["a", "a_2", "column_3"]);
  assert.deepEqual(rowsOf(table), [["1", "2", "3"], ["4", "5", ""], ["6", "7", "8"]]);
  assert.equal(table.info.raggedRows, 2);
});

test("an unfinished quote is reported", () => {
  assert.match(parseText('a,b\n1,"oops').info.warnings.join(), /inside a quoted field/);
});

test("JSONL handles late columns, nesting and bad lines", () => {
  const table = parseText('{"a":1}\nnot json\n{"a":null,"b":{"c":true}}\n[1]\n');
  assert.deepEqual(rowsOf(table), [["1", ""], ["", '{"c":true}']]);
  assert.equal(table.info.badRows, 2);
});

test("a JSON array is read like JSONL, however it is cut", () => {
  const rows = [{ id: 1, name: 'a 6" pipe, ] and } \\ value' }, { id: 2, name: "two\nlines", tags: ["x", { y: 1 }] }, { id: 3, late: true }];
  const expected = parseText(rows.map((r) => JSON.stringify(r)).join("\n"));
  for (const text of [JSON.stringify(rows), ` \n${JSON.stringify(rows, null, 2)}\n`]) {
    for (const size of [1, 7, text.length]) {
      const reader = new TableReader();
      for (let i = 0; i < text.length; i += size) reader.write(text.slice(i, i + size));
      const table = reader.finish();
      assert.deepEqual(table, expected);
    }
  }
});

test("a JSON array that is cut short, has odd items or is followed by more text is reported", () => {
  const cut = parseText('[{"a":1},{"a":2},{"a":');
  assert.equal(cut.rows, 2);
  assert.match(cut.info.warnings.join(), /before the JSON array is closed/);
  const odd = parseText('[{"a":1},5,null,{"a":2}]{"a":3}');
  assert.deepEqual([odd.rows, odd.info.badRows], [2, 2]);
  assert.match(odd.info.warnings.join(), /more text after the JSON array/);
  assert.throws(() => parseText("[]"), /No data rows/);
});

test("an empty file gives a clear error", () => {
  assert.throws(() => parseText(""), /No data rows/);
  assert.throws(() => parseText("a,b\n"), /No data rows/);
});

test("large inputs keep a repeatable sample from the whole file", () => {
  const text = "n\n" + Array.from({ length: 20_000 }, (_, i) => i).join("\n");
  const one = parseText(text, { maxRows: 1000, seed: 5 });
  assert.equal(one.rows, 1000);
  assert.equal(one.info.rowsRead, 20_000);
  assert.ok(one.info.sampled);
  const mean = rowsOf(one).reduce((a, [v]) => a + Number(v), 0) / 1000;
  assert.ok(Math.abs(mean - 10_000) < 1000, `mean ${mean}`);
  assert.deepEqual(rowsOf(parseText(text, { maxRows: 1000, seed: 5 })), rowsOf(one));
  assert.notDeepEqual(rowsOf(parseText(text, { maxRows: 1000, seed: 6 })), rowsOf(one));
});

test("times: ISO, offsets and Unix time", () => {
  const want = Date.UTC(2026, 0, 31, 10);
  for (const text of ["2026-01-31T10:00:00Z", "2026-01-31 10:00:00", "2026-01-31T15:30:00+05:30", String(want), String(want / 1000), `${want}000`]) {
    assert.equal(parseTime(text), want, text);
  }
  for (const text of ["", "2026-02-30", "31/01/2026", "42", "soon"]) assert.equal(parseTime(text), null, text);
});

test("column profiles", () => {
  const [id, day] = profileColumns(parseText("id,day\n1,2026-01-01\n2,2026-01-01\n3,\n4,2026-01-02"));
  assert.equal(id!.kind, "number");
  assert.equal(id!.distinct, 4);
  assert.deepEqual({ ...day }, { name: "day", distinct: 2, blankShare: 0.25, topValue: "2026-01-01", topShare: 0.5, kind: "time" });
});
