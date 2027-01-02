import { parseTime, type ColumnProfile } from "../engine/index.ts";

/** First choices for a file nobody has described yet. The reader can change all of them. */
export interface Guess { key: string; time: string; queries: string[] }

export function guessSetup(profile: readonly ColumnProfile[]): Guess {
  const time = profile.find((c) => c.kind === "time"
    || (c.kind === "number" && /(time|date|_at|ts|when)$/i.test(c.name) && parseTime(c.topValue) !== null))?.name ?? "";
  const key = (profile.find((c) => /(tenant|customer|account|org|user|client).*id$/i.test(c.name))
    ?? profile.find((c) => c.kind !== "time") ?? profile[0]!).name;
  return { key, time, queries: [`By ${key}: ${key}`, ...(time ? [`Recent rows: ${time} (range)`] : [])] };
}
