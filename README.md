# shardscope

Test a shard key against your own data before you commit to it.

shardscope is a small tool for engineers who are choosing a shard or partition key, or planning to add shards. You give it a sample of the table as CSV or JSONL. It places every row on a shard under four strategies and shows what each one would do to balance, hot keys, resharding and your common queries.

**[Open the tool](https://ragnar-lothbrok.github.io/shardscope/)** · [Docs](https://ragnar-lothbrok.github.io/shardscope/docs/) · [Contributing](CONTRIBUTING.md)

It runs in your browser. Your file is read on your own machine and is never uploaded. There is also a command line version and a module you can import.

## Why

A shard key is hard to change later, and the usual advice ("high cardinality, no hot keys") is hard to judge without numbers. Articles explain the theory with made-up examples. shardscope runs the same reasoning on your rows.

## Features

- **Four strategies side by side**: hash modulo N, consistent hashing with virtual nodes, range with split points, and a compound key (the key plus a hash bucket or a time part).
- **Balance**: rows and load per shard, and the largest shard compared with the average. Load is a row count or the total of a numeric column you pick.
- **Hot keys**: the ten biggest keys, and a clear warning when one key alone is too big for any shard count to fix.
- **Hot shards over time**: a grid of shards against time. A key can look even in total while one shard takes all of today's writes.
- **Resharding**: how many rows move when you go from N to M shards, next to what theory predicts.
- **Query fit**: list your common queries by the columns they filter on, and see which reach one shard and which must ask them all.
- **A check against chance**: a rough estimate of how uneven random placement would be, so a small sample is not over-read.
- **Your data or made-up data**: load a CSV or JSONL file, or generate one of four seeded workloads (even, a few very large tenants, time-ordered ids, seasonal spikes).
- **Export** as Markdown or JSON.

The results are written as plain trade-offs for and against each strategy. The tool does not pick a winner, because that depends on which of these matters most to you.

## Requirements

- **The page**: a current browser. Nothing to install.
- **The command line and the module**: Node.js 22.18 or later, and npm.

There is no server, database or account.

## Quick start: the page

1. Open <https://ragnar-lothbrok.github.io/shardscope/>.
2. Open a CSV or JSONL file, or pick a workload and press Generate.
3. Choose the key columns, the shard count now and the count you might change to.
4. Optionally pick a load column and a time column, and list your common queries.

Results update as you change settings.

## Quick start: the command line

shardscope is not on the npm registry, so build it from the source:

```sh
git clone https://github.com/ragnar-lothbrok/shardscope.git
cd shardscope
npm install
```

`npm install` also builds `dist/`. Then make a sample, look at its columns and analyse it:

```sh
node dist/cli.js generate --workload big-tenants --rows 20000 --seed 1 --out sample.csv
node dist/cli.js columns sample.csv
node dist/cli.js analyze sample.csv --key tenant_id --shards 8 --reshard 10 \
  --weight bytes --time created_at --bucket id:16 \
  --query "Rows for a tenant: tenant_id" \
  --query "Recent rows: created_at (range)"
```

That sample gives (load is the total of `bytes`):

| Strategy | Largest shard / average | Biggest key | Rows moved, 8 to 10 |
| --- | --- | --- | --- |
| Hash modulo N | 4.05x | 28.9% (too big) | 82.7% |
| Consistent hashing | 4.07x | 28.9% (too big) | 24.3% |
| Range | 2.32x | 28.9% (too big) | 9.2% |
| Compound key | 1.54x | 2.2% | 78.5% |

followed by the query fit, the reasons for and against each strategy, the biggest keys and the numbers per shard.

Input can also be piped, and the report can be JSON:

```sh
node dist/cli.js generate --rows 1000 | node dist/cli.js analyze - --key tenant_id --format json
```

If something goes wrong, the command prints a one-line message to standard error and exits with code 1.

## Options

`node dist/cli.js --help` lists every option. The main ones for `analyze`:

| Option | Meaning | Default |
| --- | --- | --- |
| `--key a,b` | Key columns, in order | required |
| `--shards N` | Shard count | 8 |
| `--reshard M` | Also work out a move from N to M shards | not set |
| `--weight COLUMN` | Numeric column to add up as load | count rows |
| `--time COLUMN` | Time column, for load over time | not set |
| `--windows N` | Number of time windows | 24 |
| `--strategies LIST` | Any of `modulo,ring,range,compound` | all four |
| `--hash NAME` | `murmur3` or `fnv1a` | `murmur3` |
| `--vnodes N` | Virtual nodes per shard | 128 |
| `--splits a,b,c` | Your own range split points | divide the sample evenly |
| `--splits-from-oldest PCT` | Learn range split points from the oldest rows | not set |
| `--bucket COLUMN:N` | Compound key: hash COLUMN into N buckets | row number, 8 buckets |
| `--time-bucket COLUMN:UNIT` | Compound key: `hour`, `day` or `month` of COLUMN | not set |
| `--query "name: a, b"` | A query and the columns it filters on; repeat for more | none |
| `--format md\|json` | Output format | `md` |
| `--out FILE` | Write to a file | standard output |
| `--max-rows N` | Keep a random sample above this size | 500000 |
| `--seed N` | Seed for that sample | 1 |

There is no configuration file and no environment variable. The [command line page](https://ragnar-lothbrok.github.io/shardscope/docs/cli.html) of the docs has the full reference, including `generate` and the input formats.

## Using the engine in your own code

The engine has no UI code and no dependencies. After `npm install`, import the built module:

```js
import { analyze, parseText, toMarkdown } from "./dist/engine.js";

const csv = "tenant,bytes\nacme,120\nacme,300\nglobex,80\ninitech,45\n";
const table = parseText(csv);
const report = analyze(table, { key: ["tenant"], shards: 2, weight: "bytes" });

console.log(report.results[0].load.maxToAverage);
console.log(toMarkdown(report));
```

The [engine page](https://ragnar-lothbrok.github.io/shardscope/docs/api.html) of the docs lists every export, the settings and each field of the report.

## How it works

**Hash modulo N.** The key is hashed and the shard is `hash mod N`. Going from N to M shards moves `1 - min(N, M) / lcm(N, M)` of evenly sized keys, so 8 to 9 moves about 89% and 8 to 16 moves 50%.

**Consistent hashing.** Each shard owns several points (virtual nodes) on a ring of hash values, and a key belongs to the next point at or after its hash [1, 2]. Going from N to M moves about `|M - N| / max(N, M)`.

**Range.** Keys are sorted and cut at split points. Numbers sort as numbers when the whole column is numeric; anything else sorts by character code. Split points can divide the sample evenly (the best case), be learned from the oldest rows only (closer to a live table that keeps growing), or be your own list. Growing splits the largest range in two and moves its upper half to a new shard; shrinking merges the smallest neighbours.

**Compound key.** The key plus a second part: a hash bucket of another column, the row number in buckets, or the hour, day or month. The pair is hashed modulo N. This splits a large key across shards, and the cost is that reading the whole key means asking several shards.

**Too-big keys.** If one key has a share *s* of the load, the largest shard can never go below *s*, so shards beyond about `1 / s` do not help. The warning appears when *s* is more than an average shard's share.

**Load over time.** The time span is cut into equal windows, 24 by default. On the command line, `--windows` changes the number. For each window the busiest shard is compared with the average shard in that window, and the average of those ratios is weighted by load.

**Query fit.** A query reaches one shard when it gives exact values for the whole key. A partial key is worked out from your data where possible: for ranges, the shards a key prefix crosses; for compound keys, the shards its buckets hash to.

**Hash functions.** MurmurHash3 x86_32 [3] and FNV-1a 32 [4], over the UTF-8 text of the key.

## What is a model and what is real

- **Real**: the file reading, the arithmetic and the hash functions. The hashes are checked against published test values, and the moved-row counts against the formulas above.
- **A model**: where rows land. No database is contacted, and no product's placement is reproduced. Real systems use their own hash functions, chunk sizes, balancers and replica rules, so expect the overall pattern to carry over, not the exact shard numbers.
- **Made up**: the four generated workloads. They are there to try the tool and to show typical problems, and they describe nobody's real traffic.

## Limits

- **A sample may not represent the full table.** A tenant or busy period missing from the sample is missing from the results. Sample at random where you can: the first rows of an export are often one period or one tenant.
- With few rows or few distinct keys, some unevenness is chance. The tool says so when the result is close to a rough estimate of what chance gives (`1 + sqrt(2 ln N * (N - 1) * sum of squared key shares)`).
- Load is whatever you count: rows, or one numeric column. Replicas, caches, indexes and read traffic are not modelled unless your column includes them.
- Files over 500,000 rows are read to the end, but only a random sample of 500,000 is kept in memory. The CLI can change this with `--max-rows`.
- JSON files must have one object per line. Dates must be ISO 8601 or Unix time, and dates with no zone are read as UTC.
- One key is tested at a time, under four strategies. To compare two candidate keys, run it twice.
- Up to 1,024 shards.

## Project layout

```
src/engine/   the engine: reading data, placing rows, building the report
src/cli/      the command line
src/web/      the page's script and its background worker
site/         the page's HTML and CSS
docs/         the docs site (plain HTML and CSS)
test/         tests
scripts/      the build script
```

## Development and tests

```sh
npm run typecheck   # the TypeScript compiler
npm test            # all tests, with Node's own test runner
npm run build       # builds dist/
npm run dev         # builds and serves the page on http://127.0.0.1:4391, docs at /docs/
```

The tests check the hashes against published vectors, evenness on unique keys, a data set with a known heavy key, rows moved against the formulas above, range splits, quoted CSV fields, repeatable seeds, the command line from end to end, and that the docs still match the code. The page itself has no automated browser tests; it is checked by hand.

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to propose a change.

## Sources

1. D. Karger et al., [Consistent Hashing and Random Trees](https://doi.org/10.1145/258533.258660), STOC 1997.
2. G. DeCandia et al., [Dynamo: Amazon's Highly Available Key-value Store](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf), SOSP 2007, for virtual nodes.
3. A. Appleby, [SMHasher and MurmurHash3](https://github.com/aappleby/smhasher). Test values from its verification code and [Wikipedia](https://en.wikipedia.org/wiki/MurmurHash).
4. L. Noll et al., [RFC 9923: The FNV Non-Cryptographic Hash Algorithm](https://www.rfc-editor.org/rfc/rfc9923.txt), 2026.
5. MongoDB manual, [Choose a Shard Key](https://www.mongodb.com/docs/manual/core/sharding-choose-a-shard-key/), for cardinality, frequency and steadily increasing keys.
6. [RFC 4180](https://www.rfc-editor.org/rfc/rfc4180.txt), for CSV quoting.

## Licence

[MIT](LICENSE)
