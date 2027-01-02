#!/usr/bin/env node
import { createReadStream, realpathSync } from "node:fs";
import { unpackIfNeeded } from "../shared/unpack.ts";
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import {
  GENERATED_COLUMNS, PRESETS, STRATEGIES, VERSION, WORKLOADS, analyze, generateRows, parseQueries, profileColumns, readBytes, toJson, toMarkdown,
  type CompoundSuffix, type Config, type HashName, type RangeSplits, type StrategyName, type TimeUnit, type WorkloadName,
} from "../engine/index.ts";

export const HELP = `shardscope ${VERSION}

  shardscope columns <file>
  shardscope analyze <file> --key tenant_id --shards 8 [options]
  shardscope generate --workload big-tenants --rows 10000 --seed 1 > sample.csv

  shardscope --help | --version

<file> is a CSV, JSONL or JSON array file, or - to read standard input. Gzip
files, and zip files that hold one file, are unpacked as they are read.

Analyze options
  --key a,b                 key columns, in order (required)
  --shards N                shard count (default 8)
  --reshard M               also work out a move from N to M shards
  --compare-key a,b         another key to run the same way, for a side by side
                            table; repeat for more (up to 4)
  --sweep FROM:TO           largest shard and rows moved at each shard count
                            from FROM to TO
  --weight COLUMN           number to add up as load (default: count rows)
  --time COLUMN             show load over time (ISO dates or Unix time)
  --windows N               number of time windows (default 24)
  --strategies LIST         any of ${STRATEGIES.join(",")}
                            (default: all of those), and ${PRESETS.join(",")}
  --hash NAME               murmur3 or fnv1a (default murmur3)
  --vnodes N                virtual nodes per shard (default 128)
  --splits a,b,c            range split points on the first key column
  --splits-from-oldest PCT  choose range split points from the oldest PCT% of rows
  --bucket COLUMN:N         compound key: hash COLUMN into N buckets (":N" uses the row number)
  --time-bucket COLUMN:UNIT compound key: hour, day or month of COLUMN
  --query "name: a, b"      a query and the columns it filters on; repeat for more.
                            Write "created_at (range)" for a range filter.
  --format md|json          output format (default md)
  --out FILE                write to a file
  --max-rows N              keep a random sample above this size (default 500000)
  --seed N                  seed for that sample

Generate options
  --workload NAME           ${WORKLOADS.map((w) => w.name).join(", ")}
  --rows N, --seed N, --format csv|jsonl, --out FILE
`;

export const OPTIONS = {
  key: { type: "string" }, "compare-key": { type: "string", multiple: true }, sweep: { type: "string" }, shards: { type: "string" }, reshard: { type: "string" }, weight: { type: "string" }, time: { type: "string" },
  windows: { type: "string" }, strategies: { type: "string" }, hash: { type: "string" }, vnodes: { type: "string" }, splits: { type: "string" },
  "splits-from-oldest": { type: "string" }, bucket: { type: "string" }, "time-bucket": { type: "string" }, query: { type: "string", multiple: true },
  format: { type: "string" }, out: { type: "string" }, "max-rows": { type: "string" }, seed: { type: "string" }, workload: { type: "string" }, rows: { type: "string" },
  help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
} as const;

function count(text: string | undefined, name: string, fallback: number): number {
  if (text === undefined) return fallback;
  if (!/^\d+$/.test(text)) throw new Error(`--${name} needs a whole number.`);
  return Number(text);
}

const list = (text: string) => text.split(",").map((s) => s.trim()).filter(Boolean);

function pair(text: string, name: string): [string, string] {
  const at = text.lastIndexOf(":");
  if (at < 0) throw new Error(`--${name} needs a value like ${name === "sweep" ? "2:32" : "column:8"}.`);
  return [text.slice(0, at), text.slice(at + 1)];
}

const FILE_PROBLEMS: Record<string, string> = {
  ENOENT: "There is no such file or folder", EACCES: "No permission to open", EISDIR: "This is a folder, not a file",
};

/** File errors in words; everything else already has a message written for the reader. */
export function plainMessage(error: NodeJS.ErrnoException): string {
  const problem = error.code && FILE_PROBLEMS[error.code];
  return problem ? `${problem}${error.path ? `: ${error.path}` : "."}` : error.message;
}

const quote = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);

export async function main(args: string[], write: (text: string) => void = (t) => { process.stdout.write(t); }): Promise<void> {
  const { values: o, positionals } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  for (const [name, value] of Object.entries(o)) {
    if ([value].flat().some((v) => typeof v === "string" && !v.trim())) throw new Error(`--${name} needs a value.`);
  }
  const [command, file, ...extra] = positionals;
  if (o.version) return write(`${VERSION}\n`);
  if (o.help || !command) return write(HELP);
  if (extra.length) throw new Error(`Unexpected argument "${extra[0]}".`);
  const emit = async (text: string) => { if (o.out) await writeFile(o.out, text); else write(text); };
  const seed = count(o.seed, "seed", 1);

  if (command === "generate") {
    const workload = (o.workload ?? "even") as WorkloadName;
    if (!WORKLOADS.some((w) => w.name === workload)) throw new Error(`Unknown workload "${workload}". Use ${WORKLOADS.map((w) => w.name).join(", ")}.`);
    const format = o.format ?? "csv";
    if (format !== "csv" && format !== "jsonl") throw new Error("--format must be csv or jsonl for generate.");
    const rows = count(o.rows, "rows", 10_000);
    if (rows < 1) throw new Error("--rows must be at least 1.");
    const lines: string[] = format === "csv" ? [GENERATED_COLUMNS.join(",")] : [];
    for (const row of generateRows({ workload, rows, seed })) {
      lines.push(format === "csv" ? row.map(quote).join(",") : JSON.stringify(Object.fromEntries(GENERATED_COLUMNS.map((c, i) => [c, row[i]]))));
    }
    return emit(lines.join("\n") + "\n");
  }
  if (command !== "analyze" && command !== "columns") throw new Error(`Unknown command "${command}". Run shardscope --help.`);
  if (!file) throw new Error("Give a file name, or - for standard input.");
  const maxRows = count(o["max-rows"], "max-rows", 500_000);
  if (maxRows < 1) throw new Error("--max-rows must be at least 1.");
  const table = await readBytes(unpackIfNeeded(file === "-" ? process.stdin : createReadStream(file)), { maxRows, seed });

  if (command === "columns") {
    const rows = profileColumns(table).map((c) => `${c.name}\t${c.kind}\t${c.distinct}\t${(c.topShare * 100).toFixed(1)}%\t${c.topValue || "(blank)"}`);
    return emit(["column\ttype\tdistinct\tbiggest value\tvalue", ...rows].join("\n") + "\n");
  }

  if (!o.key) throw new Error("--key is required.");
  const format = o.format ?? "md";
  if (format !== "md" && format !== "json") throw new Error("--format must be md or json.");
  if (o.splits && o["splits-from-oldest"]) throw new Error("Use --splits or --splits-from-oldest, not both.");
  if (o.bucket && o["time-bucket"]) throw new Error("Use --bucket or --time-bucket, not both.");
  const range: RangeSplits | undefined = o.splits ? { mode: "custom", points: list(o.splits) }
    : o["splits-from-oldest"] ? { mode: "history", fraction: count(o["splits-from-oldest"], "splits-from-oldest", 50) / 100 } : undefined;
  let compound: CompoundSuffix | undefined;
  if (o.bucket) {
    const [column, n] = pair(o.bucket, "bucket");
    compound = { kind: "bucket", buckets: count(n, "bucket", 8), ...(column && { column }) };
  } else if (o["time-bucket"]) {
    const [column, unit] = pair(o["time-bucket"], "time-bucket");
    compound = { kind: "time", column, unit: unit as TimeUnit };
  }
  const strategies = o.strategies ? (list(o.strategies) as StrategyName[]) : undefined;
  let sweep: Config["sweep"];
  if (o.sweep !== undefined) {
    const [from, to] = pair(o.sweep, "sweep");
    if (!/^\d+$/.test(from) || !/^\d+$/.test(to)) throw new Error("--sweep needs two whole numbers, like 2:32.");
    sweep = { from: Number(from), to: Number(to) };
  }
  const compareKeys = (o["compare-key"] ?? []).map(list);
  const config: Config = {
    key: list(o.key), shards: count(o.shards, "shards", 8), windows: count(o.windows, "windows", 24), virtualNodes: count(o.vnodes, "vnodes", 128),
    hash: (o.hash ?? "murmur3") as HashName, queries: parseQueries((o.query ?? []).join("\n")),
    ...(o.reshard && { reshardTo: count(o.reshard, "reshard", 0) }), ...(o.weight && { weight: o.weight }), ...(o.time && { time: o.time }),
    ...(range && { range }), ...(compound && { compound }), ...(strategies && { strategies }),
    ...(compareKeys.length && { compareKeys }), ...(sweep && { sweep }),
  };
  const report = analyze(table, config);
  await emit(format === "json" ? toJson(report) : toMarkdown(report));
}

if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) {
  process.stdout.on("error", (e: NodeJS.ErrnoException) => { if (e.code === "EPIPE") process.exit(0); throw e; });
  main(process.argv.slice(2)).catch((error: Error) => {
    process.stderr.write(`shardscope: ${plainMessage(error)}\n`);
    process.exitCode = 1;
  });
}
