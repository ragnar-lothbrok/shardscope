import { seededRandom } from "./random.ts";
import { TableBuilder, type Table } from "./table.ts";

export type WorkloadName = "even" | "big-tenants" | "time-ids" | "seasonal";

export const WORKLOADS: readonly { name: WorkloadName; label: string; about: string }[] = [
  { name: "even", label: "Even traffic", about: "1,000 tenants of similar size, random ids, steady over 30 days." },
  { name: "big-tenants", label: "A few very large tenants", about: "1,000 tenants, but three of them hold 30%, 15% and 8% of the rows." },
  { name: "time-ids", label: "Time-ordered ids", about: "Ids count upwards with time, like an auto-increment column." },
  { name: "seasonal", label: "Seasonal spikes", about: "Three short busy periods, each driven by a different group of 5 tenants." },
];

export const GENERATED_COLUMNS = ["id", "tenant_id", "user_id", "region", "created_at", "bytes"] as const;

const START = Date.UTC(2026, 0, 1);
const DAY = 86_400_000;
const DAYS = 30;
const TENANTS = 1000;
const SPIKES = [6, 15, 24];

export interface GenerateOptions { workload: WorkloadName; rows: number; seed: number }

const pad = (n: number, width: number) => String(n).padStart(width, "0");

export function* generateRows({ workload, rows, seed }: GenerateOptions): Generator<string[]> {
  const random = seededRandom(seed);
  const pick = (n: number) => Math.floor(random() * n);
  for (let i = 0; i < rows; i++) {
    let when = START + Math.floor(((i + random()) / rows) * DAYS * DAY);
    let tenant = pick(TENANTS);
    if (workload === "big-tenants") {
      const roll = random();
      tenant = roll < 0.3 ? 0 : roll < 0.45 ? 1 : roll < 0.53 ? 2 : 3 + pick(TENANTS - 3);
    }
    if (workload === "seasonal" && random() < 0.45) {
      const spike = pick(SPIKES.length);
      when = START + SPIKES[spike]! * DAY + pick(DAY);
      if (random() < 0.7) tenant = spike * 5 + pick(5);
    }
    const id = workload === "time-ids"
      ? String(1_000_001 + i)
      : pick(2 ** 32).toString(16).padStart(8, "0") + pick(2 ** 32).toString(16).padStart(8, "0");
    const region = ["eu", "us", "in", "br"][pick(4)]!;
    // Mostly small rows with a few large ones.
    const bytes = 200 + pick(800) + (pick(50) === 0 ? pick(20_000) : 0);
    yield [id, `t${pad(tenant + 1, 4)}`, `u${pad(tenant + 1, 4)}-${pad(pick(200), 3)}`, region, new Date(when).toISOString(), String(bytes)];
  }
}

export function generateTable(options: GenerateOptions): Table {
  const builder = new TableBuilder(Math.max(1, options.rows), options.seed);
  const columns = GENERATED_COLUMNS.map((name) => builder.column(name));
  for (const row of generateRows(options)) builder.add(columns, row);
  return builder.finish();
}
