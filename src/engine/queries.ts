export interface QueryFilter { column: string; range: boolean }
export interface Query { name: string; filters: QueryFilter[] }

/**
 * One query per line: "Orders for a tenant: tenant_id, created_at (range)".
 * The name before the colon is optional.
 */
export function parseQueries(text: string): Query[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const colon = line.indexOf(":");
    const body = colon >= 0 ? line.slice(colon + 1) : line;
    const filters = body.split(",").map((part) => part.trim()).filter(Boolean).map((part) => {
      const range = /\s*\(range\)$/i.test(part);
      return { column: range ? part.replace(/\s*\(range\)$/i, "") : part, range };
    });
    return { name: (colon >= 0 ? line.slice(0, colon).trim() : "") || body.trim(), filters };
  });
}
