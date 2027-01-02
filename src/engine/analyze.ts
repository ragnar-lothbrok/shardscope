import { HASH_NAMES, hashString, redisSlot, type HashName } from "./hash.ts";
import { PART, asCodes, columnsOf, comparatorFor, groupRows, readTimes, readWeights, sortedPlaces, valueAt, type Comparator, type Times, type Units } from "./keys.ts";
import { HashRing, evenRanges, evenSlots, expectedModuloMove, expectedRingMove, moduloShard, rebalanceSlots, reshardRanges, type Segment } from "./placement.ts";
import { postgresHash, postgresPartition, postgresType } from "./postgres.ts";
import type { Query } from "./queries.ts";
import { getColumn, type Column, type LoadInfo, type Table } from "./table.ts";

export type StrategyName = "modulo" | "ring" | "range" | "compound" | "redis-cluster" | "postgres-hash";
/** The strategies that run when none are named. */
export const STRATEGIES: readonly StrategyName[] = ["modulo", "ring", "range", "compound"];
/** Strategies that follow one product's published rule. They run only when asked for. */
export const PRESETS: readonly StrategyName[] = ["redis-cluster", "postgres-hash"];
export const STRATEGY_LABELS: Record<StrategyName, string> = {
  modulo: "Hash modulo N",
  ring: "Consistent hashing",
  range: "Range",
  compound: "Compound key",
  "redis-cluster": "Redis Cluster slots",
  "postgres-hash": "PostgreSQL hash partitions",
};

export type TimeUnit = "hour" | "day" | "month";
export type CompoundSuffix =
  /** hash(column) mod buckets, or the row number mod buckets when no column is given. */
  | { kind: "bucket"; column?: string; buckets: number }
  | { kind: "time"; column: string; unit: TimeUnit };

export type RangeSplits =
  /** Split points that divide this sample evenly: the best case. */
  | { mode: "even" }
  /** Split points chosen from the oldest part of the data, then left alone while the rest arrives. */
  | { mode: "history"; fraction: number }
  /** Lower bounds of the second shard, third shard and so on, on the first key column. */
  | { mode: "custom"; points: string[] };

export interface Config {
  key: string[];
  shards: number;
  /** Shard count to reshard to. */
  reshardTo?: number;
  hash?: HashName;
  virtualNodes?: number;
  weight?: string;
  time?: string;
  windows?: number;
  range?: RangeSplits;
  compound?: CompoundSuffix;
  queries?: Query[];
  strategies?: StrategyName[];
  /** Other candidate keys to run with the same settings, for a side by side table. */
  compareKeys?: string[][];
  /** Also work out the largest shard and the rows moved at each shard count in this range. */
  sweep?: { from: number; to: number };
}

export const MAX_SHARDS = 1024;
export const MAX_COMPARE_KEYS = 4;
export const MAX_SWEEP_COUNTS = 64;

/** The shard counts a sweep tries: every count in the range, or 64 evenly spaced ones when the range is wider. */
export function sweepCounts(from: number, to: number): number[] {
  wholeNumber(from, "The first shard count to try", 1, MAX_SHARDS);
  wholeNumber(to, "The last shard count to try", 1, MAX_SHARDS);
  if (from >= to) throw new Error("The last shard count to try must be larger than the first.");
  const step = Math.ceil((to - from + 1) / MAX_SWEEP_COUNTS);
  const counts: number[] = [];
  for (let n = from; n < to; n += step) counts.push(n);
  counts.push(to);
  return counts;
}

export interface SweepPoint {
  shards: number;
  /** Share of all load on the largest shard at this count. */
  largestShare: number;
  maxToAverage: number;
  /** Share of rows that change shard when going from the current count to this one. */
  rowsMovedShare: number;
}

export interface Spread {
  perShard: number[];
  /** Largest shard divided by the average shard. 1 is perfectly even. */
  maxToAverage: number;
  largestShard: number;
  largestShare: number;
}

export interface HeavyKey { key: string; rows: number; load: number; loadShare: number; shard: number }

export interface HotKeyCheck {
  /** Share of all load on the single biggest key. */
  topShare: number;
  /** Past this many shards, adding more cannot shrink the largest shard. */
  usefulShards: number;
  /** too-big: the key alone is more than an average shard. close: more than half of one. */
  level: "ok" | "close" | "too-big";
}

export interface TimeView {
  starts: number[];
  /** load[window][shard] */
  load: number[][];
  hotShard: number[];
  /** Hottest shard divided by the average shard, inside each window. */
  hotRatio: number[];
  /** Average of hotRatio, weighted by the load in each window. */
  averageHotRatio: number;
  /** The averageHotRatio you would expect if each row landed on a random shard. */
  chanceRatio: number;
  /** How many times the hottest shard changes from one window to the next. */
  changes: number;
  rowsWithoutTime: number;
}

export interface Reshard {
  from: number;
  to: number;
  rowsMovedShare: number;
  loadMovedShare: number;
  /** What theory predicts for many evenly sized keys, when there is a formula. */
  expectedShare: number | null;
  maxToAverageAfter: number;
  method: string;
}

export interface QueryFit {
  query: string;
  reach: "one" | "some" | "all" | "unknown";
  /** Average and largest number of shards asked, when it can be worked out from the data. */
  average: number | null;
  most: number | null;
  why: string;
}

export interface StrategyResult {
  strategy: StrategyName;
  label: string;
  how: string;
  shards: number;
  distinctKeys: number;
  emptyShards: number;
  rows: Spread;
  load: Spread;
  biggestKeys: HeavyKey[];
  hotKey: HotKeyCheck;
  /** The max to average you would expect from chance alone, given how the keys are sized. */
  chanceRatio: number;
  time: TimeView | null;
  reshard: Reshard | null;
  /** One point for each shard count tried, when a sweep was asked for. */
  sweep: SweepPoint[] | null;
  queries: QueryFit[];
  good: string[];
  watch: string[];
}

export interface KeyResult { key: string[]; results: StrategyResult[] }

export interface Report {
  tool: "shardscope";
  version: string;
  input: LoadInfo & { rowsUsed: number };
  config: Config;
  loadMeasure: string;
  results: StrategyResult[];
  /** The same strategies run on each key in compareKeys. */
  otherKeys: KeyResult[];
  notes: string[];
}

export const VERSION = "0.3.0";

const DEFAULTS = {
  hash: "murmur3" as HashName,
  virtualNodes: 128,
  windows: 24,
  range: { mode: "even" } as RangeSplits,
  compound: { kind: "bucket", buckets: 8 } as CompoundSuffix,
};

function wholeNumber(value: number, name: string, min: number, max: number): void {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
}

/** Where keys go: a shard for each unit, plus how to answer query and resharding questions. */
interface Placement {
  units: Units;
  label: (unit: number) => string;
  shards: number;
  shardOf: Int32Array;
  how: string;
  /** Shard of each unit after changing the shard count. Shard ids that mean the same machine match. */
  reshard: (to: number) => { shardOf: Int32Array; expected: number | null; method: string };
  fit: (query: Query) => Omit<QueryFit, "query">;
}

export function analyze(table: Table, input: Config): Report {
  const config = { ...DEFAULTS, ...input };
  if (table.rows === 0) throw new Error("There are no rows to analyse.");
  const checkKey = (key: readonly string[]) => {
    if (key.length === 0) throw new Error("Pick at least one key column.");
    if (new Set(key).size !== key.length) throw new Error("A key column is listed twice.");
  };
  checkKey(config.key);
  wholeNumber(config.shards, "The shard count", 1, MAX_SHARDS);
  if (config.reshardTo !== undefined) wholeNumber(config.reshardTo, "The new shard count", 1, MAX_SHARDS);
  wholeNumber(config.virtualNodes, "Virtual nodes", 1, 1024);
  wholeNumber(config.windows, "Time windows", 1, 200);
  if (!HASH_NAMES.includes(config.hash)) throw new Error(`Unknown hash "${config.hash}". Use ${HASH_NAMES.join(" or ")}.`);
  if (config.compound.kind === "bucket") wholeNumber(config.compound.buckets, "Buckets", 1, MAX_SHARDS);
  if (config.compound.kind === "time" && !["hour", "day", "month"].includes(config.compound.unit)) throw new Error("The time bucket must be hour, day or month.");
  const strategies = config.strategies ?? STRATEGIES;
  const wrong = strategies.find((s) => !STRATEGIES.includes(s) && !PRESETS.includes(s));
  if (strategies.length === 0) throw new Error("Pick at least one strategy.");
  if (new Set(strategies).size !== strategies.length) throw new Error("A strategy is listed twice.");
  if (wrong) throw new Error(`Unknown strategy "${wrong}". Use ${[...STRATEGIES, ...PRESETS].join(", ")}.`);
  const others = config.compareKeys ?? [];
  if (others.length > MAX_COMPARE_KEYS) throw new Error(`Compare at most ${MAX_COMPARE_KEYS} other keys in one run.`);
  const seen = new Set([config.key.join(PART)]);
  for (const key of others) {
    checkKey(key);
    if (seen.has(key.join(PART))) throw new Error(`The key ${key.join(", ")} is listed twice. Give each key to compare once.`);
    seen.add(key.join(PART));
  }
  const counts = config.sweep ? sweepCounts(config.sweep.from, config.sweep.to) : null;

  const weights = config.weight ? readWeights(table, config.weight) : null;
  const times = config.time ? readTimes(table, config.time) : null;
  const load = weights?.weights ?? new Float64Array(table.rows).fill(1);
  const loadMeasure = config.weight ? `total of ${config.weight}` : "row count";
  const notes = [
    "A sample may not represent the full table. Large keys and busy periods missing from the sample are missing here too.",
    "The hash functions are a model. Databases use their own hash and placement rules, so shard numbers here will not match a real cluster.",
    ...table.info.warnings,
  ];
  if (weights?.unusable) notes.push(`${weights.unusable.toLocaleString("en-US")} rows have a blank, negative or non-numeric ${config.weight} and count as zero load.`);
  if (weights && !load.some((w) => w > 0)) throw new Error(`No usable numbers were found in the load column "${config.weight}".`);
  if (times?.missing === table.rows) throw new Error(`No dates could be read from "${config.time}". Use ISO dates such as 2026-01-31T10:00:00Z, or Unix time.`);
  if (times?.missing) notes.push(`${times.missing.toLocaleString("en-US")} rows have no readable ${config.time} and are left out of the time view.`);

  const bucketColumn = config.compound.kind === "bucket" ? config.compound.column : undefined;
  if (bucketColumn && strategies.includes("compound")) {
    for (const key of [config.key, ...others]) {
      if (key.includes(bucketColumn)) notes.push(`The compound key takes its bucket from ${bucketColumn}, which is already in the key ${key.join(", ")}, so the bucket does not split any key further. Pick another column for it.`);
    }
  }
  if (strategies.includes("redis-cluster")) {
    notes.push("Redis Cluster slots: the slot of each key follows the published rule (CRC16 of the key, mod 16384, with hash tags), and key columns are joined with a colon. Which node holds a slot is set by whoever runs the cluster. Here the slots are split evenly across the nodes, so node numbers may differ from a real cluster.");
  }
  if (strategies.includes("postgres-hash")) {
    const types = [...new Set([config.key, ...others].flat())].map((name) => `${name} as ${postgresType(getColumn(table, name))}`);
    notes.push(`PostgreSQL hash partitions: each shard is one partition of a table made with PARTITION BY HASH, where every partition has the same modulus. The hash depends on the column type. This run read ${types.join(", ")}; smallint and integer give the same result as bigint. If a column has another type in your table, the partition numbers will differ.`);
  }
  if (others.length && config.range.mode === "custom" && strategies.includes("range")) {
    notes.push("The split points you gave belong to the first key. The other keys use split points that divide this sample evenly.");
  }
  if (counts) {
    notes.push("The shard count sweep starts from the shards in use now each time. For range, that means splitting or merging the ranges you have now, not drawing fresh ones.");
  }

  const runKey = (key: readonly string[], range: RangeSplits): StrategyResult[] => {
    const keyColumns = columnsOf(table, key);
    return strategies.map((strategy) => {
      let placement: Placement;
      if (strategy === "compound") placement = placeCompound(table, keyColumns, config.compound, config.shards, config.hash);
      else if (strategy === "range") placement = placeRange(table, keyColumns, range, config.shards, config.time ?? null, times);
      else if (strategy === "redis-cluster") placement = placeRedis(table, keyColumns, config.shards);
      else if (strategy === "postgres-hash") placement = placePostgres(table, keyColumns, config.shards);
      else placement = placeHash(table, keyColumns, strategy, config.shards, config.hash, config.virtualNodes);
      return measure(table, strategy, placement, load, times, config.windows, config.reshardTo, config.queries ?? [], counts);
    });
  };
  const results = runKey(config.key, config.range);
  const otherKeys = others.map((key) => ({ key, results: runKey(key, config.range.mode === "custom" ? { mode: "even" } : config.range) }));
  return { tool: "shardscope", version: VERSION, input: { ...table.info, rowsUsed: table.rows }, config, loadMeasure, results, otherKeys, notes };
}

const show = (value: string) => (value === "" ? "(blank)" : value);

function hashUnits(columns: readonly Column[], units: Units, hash: HashName): Uint32Array {
  return Uint32Array.from(units.sampleRow, (row) => hashString(hash, columns.map((c) => valueAt(c, row)).join(PART)));
}

/** Does an equality filter cover this column? */
const equals = (query: Query, name: string) => query.filters.some((f) => f.column === name && !f.range);
const ranged = (query: Query, name: string) => query.filters.some((f) => f.column === name && f.range);
const ONE = { reach: "one", average: 1, most: 1 } as const;

function placeHash(table: Table, columns: Column[], kind: "modulo" | "ring", shards: number, hash: HashName, virtualNodes: number): Placement {
  const units = groupRows(table.rows, columns.map(asCodes));
  const hashes = hashUnits(columns, units, hash);
  const place = (n: number): Int32Array => {
    if (kind === "modulo") return Int32Array.from(hashes, (h) => moduloShard(h, n));
    const ring = new HashRing(n, virtualNodes, hash);
    return Int32Array.from(hashes, (h) => ring.shard(h));
  };
  const names = columns.map((c) => c.name);
  return {
    units, shards, shardOf: place(shards),
    label: (u) => columns.map((c) => show(valueAt(c, units.sampleRow[u]!))).join(" | "),
    how: kind === "modulo" ? `${hash}(${names.join(", ")}) mod ${shards}` : `${hash}(${names.join(", ")}) on a ring, ${virtualNodes} virtual nodes per shard`,
    reshard: (to) => ({
      shardOf: place(to),
      expected: kind === "modulo" ? expectedModuloMove(shards, to) : expectedRingMove(shards, to),
      method: kind === "modulo" ? `Every key is placed again with mod ${to}.` : "Shards are added to or taken off the ring. Other points stay where they are.",
    }),
    fit: (query) => {
      const missing = names.filter((n) => !equals(query, n));
      if (missing.length === 0) return { ...ONE, why: "Every key column has an exact value, so the hash gives one shard." };
      const why = missing.some((n) => ranged(query, n))
        ? `A range on ${missing.join(", ")} cannot be hashed to one place.`
        : `No exact value for ${missing.join(", ")}, so the hash cannot be worked out.`;
      return { reach: "all", average: shards, most: shards, why };
    },
  };
}

/** Redis Cluster: CRC16 of the key picks one of 16384 slots, and each node holds a share of the slots. */
function placeRedis(table: Table, columns: Column[], shards: number): Placement {
  const units = groupRows(table.rows, columns.map(asCodes));
  const slots = Int32Array.from(units.sampleRow, (row) => redisSlot(columns.map((c) => valueAt(c, row)).join(":")));
  const owners = evenSlots(shards);
  const names = columns.map((c) => c.name);
  return {
    units, shards, shardOf: slots.map((slot) => owners[slot]!),
    label: (u) => columns.map((c) => show(valueAt(c, units.sampleRow[u]!))).join(" | "),
    how: `CRC16(${names.join(":")}) mod 16384 gives the slot, and the slots are split evenly over ${shards} nodes`,
    reshard: (to) => {
      const next = rebalanceSlots(owners, to);
      return {
        shardOf: slots.map((slot) => next[slot]!),
        expected: expectedRingMove(shards, to),
        method: to > shards ? "Each new node takes an equal share of slots from every node already there." : "The slots of the nodes taken away are shared out among the nodes that stay.",
      };
    },
    fit: (query) => {
      const missing = names.filter((n) => !equals(query, n));
      if (missing.length === 0) return { ...ONE, why: "Every key column has an exact value, so the slot is known." };
      return { reach: "all", average: shards, most: shards, why: `No exact value for ${missing.join(", ")}, so the slot cannot be worked out.` };
    },
  };
}

/** PostgreSQL hash partitions: the hash of the key, mod the number of partitions. */
function placePostgres(table: Table, columns: Column[], shards: number): Placement {
  const units = groupRows(table.rows, columns.map(asCodes));
  const types = columns.map(postgresType);
  const hashes = Array.from(units.sampleRow, (row) => postgresHash(columns.map((c) => valueAt(c, row)), types));
  const place = (n: number) => Int32Array.from(hashes, (h) => postgresPartition(h, n));
  const names = columns.map((c) => c.name);
  return {
    units, shards, shardOf: place(shards),
    label: (u) => columns.map((c) => show(valueAt(c, units.sampleRow[u]!))).join(" | "),
    how: `PARTITION BY HASH (${names.join(", ")}), modulus ${shards}`,
    reshard: (to) => ({ shardOf: place(to), expected: expectedModuloMove(shards, to), method: `Every key is placed again with modulus ${to}.` }),
    fit: (query) => {
      const missing = names.filter((n) => !equals(query, n));
      if (missing.length === 0) return { ...ONE, why: "Every key column has an exact value, so only one partition is read." };
      return { reach: "all", average: shards, most: shards, why: `No exact value for ${missing.join(", ")}, so no partition can be skipped.` };
    },
  };
}

function placeRange(table: Table, columns: Column[], splits: RangeSplits, wanted: number, timeName: string | null, times: Times | null): Placement {
  const units = groupRows(table.rows, columns.map(asCodes));
  const places = columns.map(sortedPlaces);
  const compareRows = (a: number, b: number): number => {
    for (let i = 0; i < columns.length; i++) {
      const d = places[i]![columns[i]!.codes[a]!]! - places[i]![columns[i]!.codes[b]!]!;
      if (d !== 0) return d;
    }
    return 0;
  };
  // order[i] is the unit in sorted place i.
  const order = Int32Array.from({ length: units.count }, (_, i) => i).sort((a, b) => compareRows(units.sampleRow[a]!, units.sampleRow[b]!));
  const rank = new Int32Array(units.count);
  order.forEach((u, i) => { rank[u] = i; });
  const count = (keep: (row: number) => boolean) => {
    const out = new Float64Array(units.count);
    for (let r = 0; r < table.rows; r++) if (keep(r)) out[rank[units.ofRow[r]!]!]!++;
    return out;
  };
  const sizes = count(() => true);

  let shards = wanted;
  let segments: Segment[];
  let how: string;
  const names = columns.map((c) => c.name).join(", ");
  if (splits.mode === "custom") {
    const first = columns[0]!;
    const points = splits.points.map((p) => p.trim()).filter(Boolean);
    if (points.length === 0) throw new Error("Give at least one split point, or pick another way to choose them.");
    if (points.length >= MAX_SHARDS) throw new Error(`Give fewer than ${MAX_SHARDS} split points.`);
    const cmp: Comparator = comparatorFor({ ...first, dict: [...first.dict, ...points] });
    for (let i = 1; i < points.length; i++) if (cmp(points[i - 1]!, points[i]!) >= 0) throw new Error(`Split points must go upwards with no repeats: "${points[i - 1]}" comes before "${points[i]}".`);
    shards = points.length + 1;
    segments = [];
    let from = 0;
    for (let s = 0; s < shards; s++) {
      let to = from;
      while (to < units.count && (s === shards - 1 || cmp(valueAt(first, units.sampleRow[order[to]!]!), points[s]!) < 0)) to++;
      segments.push({ from, to, shard: s });
      from = to;
    }
    how = `${names} cut at ${points.length} split points you gave (${shards} shards)`;
  } else if (splits.mode === "history") {
    if (!times) throw new Error("Choosing split points from the oldest data needs a time column.");
    if (!(splits.fraction > 0 && splits.fraction < 1)) throw new Error("The share of old data must be between 0 and 1.");
    const sorted = times.ms.filter((t) => !Number.isNaN(t)).sort();
    const cutoff = sorted[Math.max(0, Math.ceil(sorted.length * splits.fraction) - 1)]!;
    const early = count((r) => times.ms[r]! <= cutoff);
    const known: number[] = [];
    early.forEach((n, i) => { if (n > 0) known.push(i); });
    const cuts = evenRanges(known.map((i) => early[i]!), shards);
    // A range starts at the first key it was given, so later keys fall into the range below them.
    segments = cuts.map((c, i) => ({ from: i === 0 ? 0 : known[c.from]!, to: i === cuts.length - 1 ? units.count : known[c.to]!, shard: i }));
    how = `${names}, split points from the oldest ${Math.round(splits.fraction * 100)}% of rows by ${timeName}`;
  } else {
    segments = evenRanges(sizes, shards);
    how = `${names}, split points that divide this sample evenly`;
  }

  const spread = (list: readonly Segment[]): Int32Array => {
    const out = new Int32Array(units.count);
    for (const s of list) for (let i = s.from; i < s.to; i++) out[order[i]!] = s.shard;
    return out;
  };
  const shardOf = spread(segments);

  return {
    units, shards, shardOf, how,
    label: (u) => columns.map((c) => show(valueAt(c, units.sampleRow[u]!))).join(" | "),
    reshard: (to) => ({
      shardOf: spread(reshardRanges(sizes, segments, shards, to)),
      expected: null,
      method: to > shards ? "The largest range is cut in two again and again, and each new half moves to a new shard." : "The smallest neighbouring ranges are merged again and again.",
    }),
    fit: (query) => {
      let prefix = 0;
      while (prefix < columns.length && equals(query, columns[prefix]!.name)) prefix++;
      if (prefix === columns.length) return { ...ONE, why: "Every key column has an exact value, so it falls in one range." };
      const next = columns[prefix]!.name;
      if (prefix === 0) {
        if (ranged(query, next)) return { reach: "some", average: null, most: null, why: `A range on ${next} reads neighbouring shards. How many depends on how wide it is.` };
        return { reach: "all", average: shards, most: shards, why: `There is no filter on ${next}, the first key column.` };
      }
      // Keys that share the prefix are neighbours, so they sit in a run of shards.
      const groups = groupRows(table.rows, columns.slice(0, prefix).map(asCodes));
      const low = new Int32Array(groups.count).fill(MAX_SHARDS);
      const high = new Int32Array(groups.count).fill(-1);
      const rows = new Float64Array(groups.count);
      const position = new Map(segments.map((s, i) => [s.shard, i]));
      for (let r = 0; r < table.rows; r++) {
        const g = groups.ofRow[r]!;
        const p = position.get(shardOf[units.ofRow[r]!]!)!;
        if (p < low[g]!) low[g] = p;
        if (p > high[g]!) high[g] = p;
        rows[g]!++;
      }
      const reach = Float64Array.from(low, (l, g) => high[g]! - l + 1);
      return { ...summariseReach(reach, rows), why: `Keys with the same ${columns.slice(0, prefix).map((c) => c.name).join(", ")} sit next to each other, so only large ones cross a split point.` };
    },
  };
}

function summariseReach(reach: Float64Array, rows: Float64Array): { reach: "one" | "some"; average: number; most: number } {
  let sum = 0;
  let total = 0;
  let most = 0;
  for (let g = 0; g < reach.length; g++) {
    sum += reach[g]! * rows[g]!;
    total += rows[g]!;
    if (reach[g]! > most) most = reach[g]!;
  }
  return { reach: most <= 1 ? "one" : "some", average: total ? sum / total : 0, most };
}

function placeCompound(table: Table, columns: Column[], suffix: CompoundSuffix, shards: number, hash: HashName): Placement {
  const names = columns.map((c) => c.name);
  const source = suffix.kind === "time" ? getColumn(table, suffix.column) : suffix.column ? getColumn(table, suffix.column) : null;
  const labels: string[] = [];
  let codes: Int32Array;
  if (suffix.kind === "time") {
    const { ms } = readTimes(table, suffix.column);
    const length = { hour: 13, day: 10, month: 7 }[suffix.unit];
    const seen = new Map<string, number>();
    codes = Int32Array.from(ms, (t) => {
      const text = Number.isNaN(t) ? "" : new Date(t).toISOString().slice(0, length);
      let code = seen.get(text);
      if (code === undefined) { code = seen.size; seen.set(text, code); labels.push(text); }
      return code;
    });
  } else {
    const { buckets } = suffix;
    for (let b = 0; b < buckets; b++) labels.push(String(b));
    if (source) {
      const bucketOf = source.dict.map((v) => hashString(hash, v) % buckets);
      codes = Int32Array.from(source.codes, (c) => bucketOf[c]!);
    } else {
      codes = Int32Array.from({ length: table.rows }, (_, r) => r % buckets);
    }
  }
  const units = groupRows(table.rows, [...columns.map(asCodes), { codes, size: labels.length }]);
  const prefixOf = (row: number) => columns.map((c) => valueAt(c, row)).join(PART);
  const hashes = Uint32Array.from(units.sampleRow, (row) => hashString(hash, prefixOf(row) + PART + labels[codes[row]!]!));
  const place = (n: number) => Int32Array.from(hashes, (h) => moduloShard(h, n));
  const suffixName = suffix.kind === "time" ? `${suffix.unit} of ${suffix.column}` : source ? `${source.name} in ${suffix.buckets} buckets` : `row number in ${suffix.buckets} buckets`;

  return {
    units, shards, shardOf: place(shards),
    label: (u) => {
      const row = units.sampleRow[u]!;
      const end = labels[codes[row]!]!;
      return [...columns.map((c) => show(valueAt(c, row))), suffix.kind === "time" ? show(end) : `bucket ${end}`].join(" | ");
    },
    how: `${hash}(${names.join(", ")} + ${suffixName}) mod ${shards}`,
    reshard: (to) => ({ shardOf: place(to), expected: expectedModuloMove(shards, to), method: `Every key is placed again with mod ${to}.` }),
    fit: (query) => {
      const missing = names.filter((n) => !equals(query, n));
      if (missing.length) return { reach: "all", average: shards, most: shards, why: `No exact value for ${missing.join(", ")}.` };
      if (source && equals(query, source.name)) return { ...ONE, why: "The key and its extra part are both known." };
      // Count the shards a router must ask: one for each possible bucket of the key.
      const groups = groupRows(table.rows, columns.map(asCodes));
      const step = Math.max(1, Math.ceil((groups.count * labels.length) / 1_000_000));
      const reach: number[] = [];
      const rows: number[] = [];
      const sizes = new Float64Array(groups.count);
      for (const g of groups.ofRow) sizes[g]!++;
      const touched = new Int32Array(shards).fill(-1);
      for (let g = 0; g < groups.count; g += step) {
        const prefix = prefixOf(groups.sampleRow[g]!) + PART;
        let n = 0;
        for (const end of labels) {
          const s = moduloShard(hashString(hash, prefix + end), shards);
          if (touched[s] !== g) { touched[s] = g; n++; }
        }
        reach.push(n);
        rows.push(sizes[g]!);
      }
      const sum = summariseReach(Float64Array.from(reach), Float64Array.from(rows));
      if (source && suffix.kind === "time" && ranged(query, source.name)) {
        return { reach: sum.reach, average: null, most: sum.most, why: `One shard for each ${suffix.unit} in the range, so a short range stays cheap.` };
      }
      return { ...sum, why: `The key is spread over ${labels.length} ${suffix.kind === "time" ? `${suffix.unit}s in this sample` : "buckets"}, and all of them must be read.` };
    },
  };
}

function spreadOf(perShard: Float64Array): Spread {
  let total = 0;
  let largest = 0;
  perShard.forEach((v, i) => { total += v; if (v > perShard[largest]!) largest = i; });
  return {
    perShard: [...perShard],
    maxToAverage: total ? (perShard[largest]! * perShard.length) / total : 1,
    largestShard: largest,
    largestShare: total ? perShard[largest]! / total : 0,
  };
}

function measure(
  table: Table, strategy: StrategyName, placement: Placement, load: Float64Array, times: Times | null,
  windows: number, reshardTo: number | undefined, queries: readonly Query[], counts: readonly number[] | null,
): StrategyResult {
  const { units, shardOf, shards } = placement;
  const unitRows = new Float64Array(units.count);
  const unitLoad = new Float64Array(units.count);
  for (let r = 0; r < table.rows; r++) {
    unitRows[units.ofRow[r]!]!++;
    unitLoad[units.ofRow[r]!]! += load[r]!;
  }
  const sumBy = (values: Float64Array, owner: Int32Array, n: number) => {
    const out = new Float64Array(n);
    for (let u = 0; u < values.length; u++) out[owner[u]!]! += values[u]!;
    return out;
  };
  const rows = spreadOf(sumBy(unitRows, shardOf, shards));
  const loads = spreadOf(sumBy(unitLoad, shardOf, shards));
  const totalLoad = unitLoad.reduce((a, b) => a + b, 0);

  const biggest = topIndexes(unitLoad, 10);
  const biggestKeys = biggest.map((u) => ({ key: placement.label(u), rows: unitRows[u]!, load: unitLoad[u]!, loadShare: unitLoad[u]! / totalLoad, shard: shardOf[u]! }));
  const topShare = biggestKeys[0]!.loadShare;
  const hotKey: HotKeyCheck = {
    topShare,
    usefulShards: Math.max(1, Math.floor(1 / topShare + 1e-9)),
    level: shards > 1 && topShare * shards > 1 + 1e-9 ? "too-big" : shards > 1 && topShare * shards > 0.5 ? "close" : "ok",
  };
  let squares = 0;
  for (const w of unitLoad) squares += (w / totalLoad) ** 2;
  const chanceRatio = largestByChance(shards, squares);

  const time = times ? timeView(table, placement, load, times, windows) : null;
  let reshard: Reshard | null = null;
  if (reshardTo !== undefined && reshardTo !== shards) {
    const next = placement.reshard(reshardTo);
    let rowsMoved = 0;
    let loadMoved = 0;
    for (let u = 0; u < units.count; u++) {
      if (next.shardOf[u] !== shardOf[u]) { rowsMoved += unitRows[u]!; loadMoved += unitLoad[u]!; }
    }
    const after = spreadOf(sumBy(unitLoad, next.shardOf, Math.max(shards, reshardTo)));
    reshard = {
      from: shards, to: reshardTo, rowsMovedShare: rowsMoved / table.rows, loadMovedShare: loadMoved / totalLoad,
      expectedShare: next.expected, maxToAverageAfter: after.largestShare * reshardTo, method: next.method,
    };
  }

  const sweep = counts && counts.map((n): SweepPoint => {
    if (n === shards) return { shards: n, largestShare: loads.largestShare, maxToAverage: loads.maxToAverage, rowsMovedShare: 0 };
    const next = placement.reshard(n).shardOf;
    let moved = 0;
    for (let u = 0; u < units.count; u++) if (next[u] !== shardOf[u]) moved += unitRows[u]!;
    const { largestShare } = spreadOf(sumBy(unitLoad, next, Math.max(shards, n)));
    return { shards: n, largestShare, maxToAverage: largestShare * n, rowsMovedShare: moved / table.rows };
  });

  const known = new Set(table.columns.map((c) => c.name));
  const fits = queries.map((query): QueryFit => {
    const unknown = query.filters.filter((f) => !known.has(f.column)).map((f) => f.column);
    if (unknown.length) return { query: query.name, reach: "unknown", average: null, most: null, why: `There is no column called ${unknown.join(", ")}.` };
    return { query: query.name, ...placement.fit(query) };
  });

  const result: StrategyResult = {
    strategy, label: STRATEGY_LABELS[strategy], how: placement.how, shards,
    distinctKeys: units.count, emptyShards: rows.perShard.filter((n) => n === 0).length,
    rows, load: loads, biggestKeys, hotKey, chanceRatio, time, reshard, sweep, queries: fits, good: [], watch: [],
  };
  describe(result);
  return result;
}

/**
 * Rough largest-to-average ratio when items are placed at random. `squares` is the sum of each
 * item's squared share. Takes the spread of the shard totals, then sqrt(2 ln N) of them for the largest of N.
 */
function largestByChance(shards: number, squares: number): number {
  return shards > 1 ? 1 + Math.sqrt(2 * Math.log(shards) * (shards - 1) * squares) : 1;
}

function topIndexes(values: Float64Array, n: number): number[] {
  const top: number[] = [];
  for (let i = 0; i < values.length; i++) {
    if (top.length === n && values[i]! <= values[top[n - 1]!]!) continue;
    let at = top.length;
    while (at > 0 && values[top[at - 1]!]! < values[i]!) at--;
    top.splice(at, 0, i);
    if (top.length > n) top.pop();
  }
  return top;
}

function timeView(table: Table, { units, shardOf, shards }: Placement, load: Float64Array, times: Times, wanted: number): TimeView {
  const windows = times.max > times.min ? wanted : 1;
  const width = (times.max - times.min) / windows || 1;
  const grid = Array.from({ length: windows }, () => new Float64Array(shards));
  const squares = new Float64Array(windows);
  for (let r = 0; r < table.rows; r++) {
    const t = times.ms[r]!;
    if (Number.isNaN(t)) continue;
    const w = Math.min(windows - 1, Math.floor((t - times.min) / width));
    grid[w]![shardOf[units.ofRow[r]!]!]! += load[r]!;
    squares[w]! += load[r]! ** 2;
  }
  const spreads = grid.map(spreadOf);
  const totals = grid.map((g) => g.reduce((a, b) => a + b, 0));
  const total = totals.reduce((a, b) => a + b, 0);
  let changes = 0;
  let last = -1;
  spreads.forEach((s, i) => {
    if (!totals[i]) return;
    if (last !== -1 && s.largestShard !== last) changes++;
    last = s.largestShard;
  });
  return {
    starts: grid.map((_, i) => Math.round(times.min + i * width)),
    load: grid.map((g) => [...g]),
    hotShard: spreads.map((s) => s.largestShard),
    hotRatio: spreads.map((s) => s.maxToAverage),
    averageHotRatio: total ? spreads.reduce((a, s, i) => a + s.maxToAverage * totals[i]!, 0) / total : 1,
    chanceRatio: total ? totals.reduce((a, t, i) => a + (t ? largestByChance(shards, squares[i]! / t ** 2) * t : 0), 0) / total : 1,
    changes,
    rowsWithoutTime: times.missing,
  };
}

const percent = (x: number) => (x > 0 && x < 0.001 ? "under 0.1%" : `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`);
const times2 = (x: number) => `${x.toFixed(2)}x`;

function describe(r: StrategyResult): void {
  const { good, watch } = r;
  const ratio = r.load.maxToAverage;
  if (r.shards > 1) {
    // Range does not place keys at random, and a key that is too big is a cause of its own, so chance explains neither.
    const byChance = r.strategy !== "range" && r.hotKey.level !== "too-big" && ratio <= r.chanceRatio * 1.1;
    if (ratio <= 1.25) good.push(`Load is close to even: the largest shard has ${times2(ratio)} the average.`);
    else watch.push(`Load is uneven: shard ${r.load.largestShard} has ${times2(ratio)} the average, or ${percent(r.load.largestShare)} of all load.${byChance ? ` With keys of these sizes, chance alone gives about ${times2(r.chanceRatio)}.` : ""}`);
  }
  if (r.hotKey.level === "too-big") {
    watch.push(`One key alone (${r.biggestKeys[0]!.key}) has ${percent(r.hotKey.topShare)} of the load, more than an average shard. Adding shards cannot get the largest shard below that. ${r.hotKey.usefulShards === 1 ? "No shard count fixes this" : `Going past ${r.hotKey.usefulShards} shards does not help`} unless the key itself is split.`);
  } else if (r.hotKey.level === "close") {
    watch.push(`The biggest key (${r.biggestKeys[0]!.key}) fills more than half of an average shard by itself. It becomes the limit at about ${r.hotKey.usefulShards} shards.`);
  }
  if (r.distinctKeys < r.shards) watch.push(`There are only ${r.distinctKeys} distinct keys for ${r.shards} shards, so some shards must stay empty.`);
  else if (r.emptyShards) watch.push(`${r.emptyShards} of ${r.shards} shards got no rows.`);

  if (r.time && r.time.load.length > 1 && r.shards > 1) {
    const hot = r.time.averageHotRatio;
    if (hot > 1.5 && r.time.chanceRatio > 1.5 && hot <= r.time.chanceRatio * 1.3) {
      watch.push(`There are too few rows in each time window to judge hot spots over time: the busiest shard has ${times2(hot)} the average, and chance alone gives about ${times2(r.time.chanceRatio)}.`);
    } else if (hot > 2 && hot > ratio * 1.5) {
      watch.push(`Load is concentrated in time: within a time window the busiest shard has ${times2(hot)} the average, and the busiest shard changes ${r.time.changes === 1 ? "once" : `${r.time.changes} times`}. The totals hide this.`);
    } else if (hot <= 1.5) {
      good.push(`Load also stays spread within each time window (busiest shard ${times2(hot)} the average).`);
    }
  }
  if (r.reshard) {
    const moved = `Going from ${r.reshard.from} to ${r.reshard.to} shards moves ${percent(r.reshard.rowsMovedShare)} of rows`;
    const minimum = Math.abs(r.reshard.to - r.reshard.from) / Math.max(r.reshard.to, r.reshard.from);
    const after = `leaves the largest shard at ${times2(r.reshard.maxToAverageAfter)} the average`;
    if (r.reshard.rowsMovedShare > minimum * 1.5 + 0.02) watch.push(`${moved}, against about ${percent(minimum)} for an ideal move, and ${after}.`);
    else good.push(`${moved}, and ${after}.`);
  }
  const usable = r.queries.filter((q) => q.reach !== "unknown");
  if (usable.length && r.shards > 1) {
    const names = (reach: QueryFit["reach"]) => usable.filter((q) => q.reach === reach).map((q) => q.query);
    const one = names("one");
    const some = names("some");
    const all = names("all");
    if (one.length) good.push(`Reaches one shard: ${one.join("; ")}.`);
    if (some.length) watch.push(`Reaches several shards: ${some.join("; ")}.`);
    if (all.length) watch.push(`Must ask every shard: ${all.join("; ")}.`);
  }
}
