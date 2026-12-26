# shardscope

Test a shard key against your own data before you commit to it.

**[Open the tool](https://ragnar-lothbrok.github.io/shardscope/)**. It runs in your browser and does not upload your file.

A shard key is hard to change later, and the usual advice ("high cardinality, no hot keys") is hard to judge without numbers. shardscope takes a CSV or JSONL sample, places every row on a shard under four strategies, and shows what each one would do:

- **Balance**: rows and load per shard, and the largest shard compared with the average.
- **Hot keys**: the biggest keys, and a warning when one key alone is too big for any shard count to fix.
- **Hot shards over time**: a key can look even in total while one shard takes all of today's writes.
- **Resharding**: how many rows move when you go from N to M shards.
- **Query fit**: which of your common queries reach one shard and which must ask them all.

It lists the trade-offs in plain words. It does not pick a winner, because that depends on which of these matters most to you.

## Quick start

On the page, open a file or generate a made-up workload, then pick the key columns and shard count. Results update as you change settings and can be downloaded as Markdown or JSON.

On the command line (Node 22.18 or later):

```sh
git clone https://github.com/ragnar-lothbrok/shardscope.git
cd shardscope
npm install          # also builds dist/

node dist/cli.js generate --workload big-tenants --rows 20000 --seed 1 --out sample.csv
node dist/cli.js columns sample.csv
node dist/cli.js analyze sample.csv --key tenant_id --shards 8 --reshard 10 \
  --weight bytes --time created_at --bucket id:16 \
  --query "Rows for a tenant: tenant_id" \
  --query "Recent rows: created_at (range)"
```

That sample gives (load is the sum of `bytes`):

| Strategy | Largest shard / average | Biggest key | Rows moved, 8 to 10 |
| --- | --- | --- | --- |
| Hash modulo N | 4.05x | 28.9% (too big) | 82.7% |
| Consistent hashing | 4.07x | 28.9% (too big) | 24.3% |
| Range | 2.32x | 28.9% (too big) | 9.2% |
| Compound key | 1.54x | 2.2% | 78.5% |

`node dist/cli.js --help` lists every option. If something goes wrong, the command prints a message to standard error and exits with code 1.

The engine has no UI code and no dependencies, so you can also import it:

```js
import { analyze, parseText, toMarkdown } from "./dist/engine.js";

const table = parseText(csvText);
const report = analyze(table, { key: ["tenant_id"], shards: 8, reshardTo: 10 });
console.log(toMarkdown(report));
```

## How it works

**Hash modulo N.** The key is hashed and the shard is `hash mod N`. Going from N to M shards moves `1 - min(N, M) / lcm(N, M)` of evenly sized keys, so 8 to 9 moves about 89% and 8 to 16 moves 50%.

**Consistent hashing.** Each shard owns several points (virtual nodes) on a ring of hash values, and a key belongs to the next point at or after its hash [1, 2]. Going from N to M moves about `|M - N| / max(N, M)`.

**Range.** Keys are sorted and cut at split points. Numbers sort as numbers when the whole column is numeric; anything else sorts by character code. Split points can divide the sample evenly (the best case), be learned from the oldest rows only (closer to a live table that keeps growing), or be your own list. Growing splits the largest range in two and moves its upper half to a new shard; shrinking merges the smallest neighbours.

**Compound key.** The key plus a second part: a hash bucket of another column, the row number in buckets, or the hour, day or month. The pair is hashed modulo N. This splits a large key across shards, and the cost is that reading the whole key means asking several shards.

**Too-big keys.** If one key has a share *s* of the load, the largest shard can never go below *s*, so shards beyond about `1 / s` do not help. The warning appears when *s* is more than an average shard's share.

**Load over time.** The time span is cut into equal windows, 24 by default. On the command line, `--windows` changes the number. For each window the busiest shard is compared with the average shard in that window, and the average of those ratios is weighted by load.

**Query fit.** A query reaches one shard when it gives exact values for the whole key. A partial key is worked out from your data where possible: for ranges, the shards a key prefix crosses; for compound keys, the shards its buckets hash to.

**Hash functions.** MurmurHash3 x86_32 [3] and FNV-1a 32 [4], over the UTF-8 text of the key.

## Limits

- **A sample may not represent the full table.** A tenant or busy period missing from the sample is missing from the results. Sample at random where you can: the first rows of an export are often one period or one tenant.
- **This is a model, not your database.** Databases use their own hash functions, chunk sizes and balancers. Expect the overall pattern to carry over, not the exact shard numbers.
- With few rows or few distinct keys, some unevenness is chance. The tool says so when the result is close to a rough estimate of what chance gives (`1 + sqrt(2 ln N * (N - 1) * sum of squared key shares)`).
- Load is whatever you count: rows, or one numeric column. Replicas, caches, indexes and read traffic are not modelled unless your column includes them.
- Files over 500,000 rows are read to the end, but only a random sample of 500,000 is kept in memory. The CLI can change this with `--max-rows`.
- JSON files must have one object per line. Dates must be ISO 8601 or Unix time, and dates with no zone are read as UTC.
- Up to 1,024 shards.

## Development

```sh
npm test            # Node's own test runner
npm run typecheck
npm run dev         # builds and serves the page on http://127.0.0.1:4391
```

The tests check the hashes against published vectors, evenness on unique keys, a data set with a known heavy key, rows moved against the formulas above, range splits, quoted CSV fields and repeatable seeds.

## Sources

1. D. Karger et al., [Consistent Hashing and Random Trees](https://doi.org/10.1145/258533.258660), STOC 1997.
2. G. DeCandia et al., [Dynamo: Amazon's Highly Available Key-value Store](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf), SOSP 2007, for virtual nodes.
3. A. Appleby, [SMHasher and MurmurHash3](https://github.com/aappleby/smhasher). Test values from its verification code and [Wikipedia](https://en.wikipedia.org/wiki/MurmurHash).
4. L. Noll et al., [RFC 9923: The FNV Non-Cryptographic Hash Algorithm](https://www.rfc-editor.org/rfc/rfc9923.txt), 2026.
5. MongoDB manual, [Choose a Shard Key](https://www.mongodb.com/docs/manual/core/sharding-choose-a-shard-key/), for cardinality, frequency and steadily increasing keys.
6. [RFC 4180](https://www.rfc-editor.org/rfc/rfc4180.txt), for CSV quoting.

## Licence

[MIT](LICENSE)
