# shardscope

shardscope is a shard key tester. It checks a shard key, also called a partition key, against your own data, so you can find hot shards and uneven load before you commit to it.

It is for engineers who are choosing a key for a sharded database, or planning to add shards. You give it a sample of the table as CSV or JSON. It places every row on a shard under four strategies and shows what each one would do to balance, hot keys, resharding and your common queries.

**[Open the tool](https://ragnar-lothbrok.github.io/shardscope/)** · [Docs](https://ragnar-lothbrok.github.io/shardscope/docs/) · [Contributing](CONTRIBUTING.md) · [Changes](CHANGELOG.md)

It runs in your browser. Your file is read on your own machine and is never uploaded. There is also a command line version and a module you can import.

![The shardscope page: settings on the left, and a jar of sand per shard for hash modulo N, consistent hashing, range and a compound key](docs/screenshots/page.png)

## Contents

- [Why](#why)
- [Features](#features)
- [Architecture and design](#architecture-and-design)
- [Requirements](#requirements)
- [How to use the page](#how-to-use-the-page)
- [How to read the results](#how-to-read-the-results)
- [How to use the command line](#how-to-use-the-command-line)
- [Options](#options)
- [Using the engine in your own code](#using-the-engine-in-your-own-code)
- [How it works](#how-it-works)
- [What is a model and what is real](#what-is-a-model-and-what-is-real)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)
- [Project layout](#project-layout)
- [Development and tests](#development-and-tests)
- [Sources](#sources)
- [Decisions made for the owner to confirm](#decisions-made-for-the-owner-to-confirm)
- [Licence](#licence)

Just want to try it? Go to [How to use the page](#how-to-use-the-page).

## Why

A shard key is hard to change later, and the usual advice ("high cardinality, no hot keys") is hard to judge without numbers. Articles explain the theory with made-up examples. shardscope runs the same reasoning on your rows.

## Features

- **Four strategies side by side**: hash modulo N, consistent hashing with virtual nodes, range with split points, and a compound key (the key plus a hash bucket or a time part).
- **Balance**: rows and load per shard, and the largest shard compared with the average. Load is a row count or the total of a numeric column you pick.
- **Hot keys**: the ten biggest keys, and a clear warning when one key alone is too big for any shard count to fix.
- **Hot shards over time**: a grid of shards against time. A key can look even in total while one shard takes all of today's writes.
- **Resharding**: how many rows move when you go from N to M shards, next to what theory predicts.
- **Query fit**: list your common queries by the columns they filter on, and see which reach one shard and which must ask them all.
- **Keys side by side**: name up to four other candidate keys and get them all in one table, run with the same settings. On the page you can switch the charts between keys.
- **Shard count sweep**: the largest shard's share of load at every shard count in a range, against an even split, with the rows that would move. It shows where adding shards stops helping.
- **Redis Cluster slots** (optional): place keys by the slot rule in the Redis Cluster specification.
- **PostgreSQL hash partitions** (optional): place keys in the partition PostgreSQL itself would pick for a table made with `PARTITION BY HASH`.
- **A check against chance**: a rough estimate of how uneven random placement would be, so a small sample is not over-read. It is shown only where placement is random and no single key is too big.
- **Your data or made-up data**: load a CSV file, a JSONL file or a JSON array (gzip and zip files are unpacked), or generate one of four seeded workloads (even, a few very large tenants, time-ordered ids, seasonal spikes).
- **Export** as Markdown or JSON.

The results are written as plain trade-offs for and against each strategy. The tool does not pick a winner, because that depends on which of these matters most to you.

## Architecture and design

shardscope has no server and no database. There are three ways in (the page, the command line and the importable module), and all three run the same engine on the machine where the data already is.

### Architecture diagram

![Architecture: the page, its background worker and the engine run in the browser tab; the command line and your own code run the same engine on your machine; GitHub Pages only serves the page files](docs/diagrams/architecture.svg)

Editable file: [architecture.drawio](docs/diagrams/architecture.drawio). Open it in draw.io.

The only network traffic is the browser fetching the page's own static files. The page's content security policy sets `connect-src 'none'`, so its scripts cannot send a request anywhere, and the file you open is read inside the tab.

- **Page**: the form, the result tables, the charts and the downloads. `site/index.html`, `site/style.css`, `site/theme.css`, `src/web/app.ts`, `src/web/charts.ts`, `src/web/dom.ts`.
- **Background worker**: holds the loaded table and runs the engine, so the page stays responsive on large files. `src/web/worker.ts`.
- **Engine**: reads CSV and JSONL, makes the sample workloads, places rows under each strategy and builds the report. No browser or Node code. `src/engine/`.
- **Unpacking**: reads gzip and zip input for both the page and the command line. `src/shared/unpack.ts`.
- **Command line**: reads a file or standard input, turns options into engine settings, and prints the report. `src/cli/cli.ts`.
- **Built engine module**: the engine as one file to import from your own code. Built to `dist/engine.js` by `scripts/build.mjs`.
- **Docs site**: plain HTML and CSS, copied next to the page at build time. `docs/`.
- **GitHub Actions**: on each push to `main`, runs the type check, the tests and the build, then hands the built page and docs to GitHub Pages. `.github/workflows/ci.yml`.
- **GitHub Pages**: serves the built static files. It runs no code of ours and receives no data.

### Main flows

What happens to your rows, wherever you start from:

![Rows go into a table in memory, each distinct key is placed under every strategy, each strategy is measured, and the result is a report](docs/diagrams/how-it-works.svg)

Editable file: [how-it-works.drawio](docs/diagrams/how-it-works.drawio).

Opening a file on the page:

```mermaid
sequenceDiagram
  actor User
  participant Page
  participant Worker as Background worker
  participant Engine
  User->>Page: Pick or drop a file
  Page->>Worker: file
  Worker->>Worker: Unpack if the file is gzip
  loop each piece of the file
    Worker->>Engine: Read rows into columns
    Worker-->>Page: progress
  end
  Worker-->>Page: column list and row count
  Page->>Page: Guess a key and a time column
  Page->>Worker: analyze with the settings
  Worker->>Engine: analyze the table
  Engine-->>Worker: report
  Worker-->>Page: report, Markdown and JSON
  Page-->>User: Tables and charts
  User->>Page: Change a setting
  Page->>Worker: analyze with the new settings
  Worker-->>Page: new report
  User->>Page: Download Markdown or JSON
```

The table stays in the worker, so changing a setting reruns the analysis without reading the file again.

Running `analyze` on the command line:

```mermaid
sequenceDiagram
  actor User
  participant CLI as Command line
  participant Engine
  User->>CLI: analyze sample.csv.gz with a key and options
  CLI->>CLI: Check the options
  CLI->>CLI: Open the file, unpack if gzip
  CLI->>Engine: Read rows into a table
  Engine-->>CLI: table
  CLI->>Engine: analyze the table with the settings
  Engine->>Engine: Place every key under each strategy
  Engine->>Engine: Measure balance, big keys, time, moved rows, query fit
  Engine-->>CLI: report
  CLI->>Engine: Turn the report into Markdown or JSON
  CLI-->>User: Report on standard output or in a file
  Note over CLI,User: On a mistake, one line on standard error and exit code 1
```

### Data model

There is no database. These are the structures the engine works with: the table it reads into, the settings it is given and the report it returns.

```mermaid
erDiagram
  Table ||--|{ Column : has
  Table ||--|| LoadInfo : describes
  Config ||--o{ Query : lists
  Query ||--o{ QueryFilter : has
  Report ||--|| Config : echoes
  Report ||--|| LoadInfo : includes
  Report ||--|{ StrategyResult : results
  Report ||--o{ KeyResult : otherKeys
  KeyResult ||--|{ StrategyResult : results
  StrategyResult ||--|| Spread : rows
  StrategyResult ||--|| Spread : load
  StrategyResult ||--|{ HeavyKey : biggestKeys
  StrategyResult ||--|| HotKeyCheck : hotKey
  StrategyResult ||--o| TimeView : time
  StrategyResult ||--o| Reshard : reshard
  StrategyResult ||--o{ SweepPoint : sweep
  StrategyResult ||--o{ QueryFit : queries

  Table {
    number rows
    list columns
    object info
  }
  Column {
    text name
    list dict
    list codes
  }
  LoadInfo {
    number rowsRead
    flag sampled
    number badRows
    number raggedRows
    list warnings
  }
  Config {
    list key
    number shards
    number reshardTo
    text hash
    number virtualNodes
    text weight
    text time
    number windows
    object range
    object compound
    list queries
    list strategies
    list compareKeys
    object sweep
  }
  Query {
    text name
    list filters
  }
  QueryFilter {
    text column
    flag range
  }
  Report {
    text tool
    text version
    object input
    object config
    text loadMeasure
    list results
    list otherKeys
    list notes
  }
  KeyResult {
    list key
    list results
  }
  StrategyResult {
    text strategy
    text label
    text how
    number shards
    number distinctKeys
    number emptyShards
    number chanceRatio
    list good
    list watch
  }
  Spread {
    list perShard
    number maxToAverage
    number largestShard
    number largestShare
  }
  HeavyKey {
    text key
    number rows
    number load
    number loadShare
    number shard
  }
  HotKeyCheck {
    number topShare
    number usefulShards
    text level
  }
  TimeView {
    list starts
    list load
    list hotShard
    list hotRatio
    number averageHotRatio
    number chanceRatio
    number changes
    number rowsWithoutTime
  }
  Reshard {
    number from
    number to
    number rowsMovedShare
    number loadMovedShare
    number expectedShare
    number maxToAverageAfter
    text method
  }
  SweepPoint {
    number shards
    number largestShare
    number maxToAverage
    number rowsMovedShare
  }
  QueryFit {
    text query
    text reach
    number average
    number most
    text why
  }
```

A `Column` is dictionary encoded: `dict` holds each distinct value once, and `codes` holds one small number per row that points into it. `StrategyResult` also carries the nested parts drawn above (`rows`, `load`, `biggestKeys`, `hotKey`, `time`, `reshard`, `sweep`, `queries`). The types are in `src/engine/table.ts`, `src/engine/queries.ts` and `src/engine/analyze.ts`, and the [engine page](https://ragnar-lothbrok.github.io/shardscope/docs/api.html) of the docs describes every field.

**Where state is kept.** In memory only.

- On the page, the loaded table lives in the background worker, and the settings, the last report and the light or dark choice live in the page. Nothing is written to local storage, cookies or the address bar, so a reload starts again.
- The command line keeps nothing between runs.

**Files read.**

- CSV with a header line. Comma, tab, semicolon and pipe delimiters are detected from the header.
- JSONL, one object per line, or one JSON array of objects.
- Any of those inside a gzip file, or a zip that holds one file.

**Files written.**

- The report as Markdown or as JSON (the `Report` structure above).
- From `generate`, a sample workload as CSV or JSONL.

### Design decisions

- **Everything runs where the data is.** A table sample is often something you may not upload, so there is no server to send it to, and the page's content security policy blocks outgoing requests.
- **One engine, three ways in.** The page, the command line and the module share `src/engine/`, so the same input gives the same numbers everywhere.
- **The engine uses no browser or Node features.** That keeps it usable in a worker, in Node and in other people's code, and lets the tests run without a browser.
- **Analysis runs in a background worker.** Half a million rows take seconds, and the page must stay usable while that happens.
- **Columns are dictionary encoded.** Key columns repeat the same values many times, so storing each value once and a number per row keeps large samples in memory.
- **Large files are sampled at random, not cut off.** Past the row limit, each new row replaces a random kept row, so a time-ordered file is not reduced to its oldest rows. A seed makes the sample repeatable.
- **Keys are grouped before they are placed.** Every strategy places each distinct key once and then adds up its rows, which is why the sweep and the second key cost little extra.
- **Hash placement is a stated model.** No database's own placement is copied, except the Redis Cluster slot rule, which is tested against published values, and PostgreSQL hash partitions, which are tested against answers from a running PostgreSQL.
- **No winner is picked.** Each strategy gets points in its favour and points to watch, because the right trade-off depends on the workload.
- **No runtime dependencies.** Only the build and type check tools are installed, so there is little to audit or keep up to date.

## Requirements

- **The page**: a current browser. Nothing to install.
- **The command line and the module**: Node.js 22.18 or later, and npm.

There is no server, database or account.

## How to use the page

1. **Open <https://ragnar-lothbrok.github.io/shardscope/>.** It starts with a made-up workload, so there is something to look at straight away.
2. **Load your data.** Open or drop a CSV, JSONL or JSON array file (a `.gz` or `.zip` of one works too). To get a sample, export some rows of your table with the columns you might shard by, a time column and, if you have one, a size or cost column. Pick rows at random if you can. No file? Pick a workload and press Generate.
3. **Choose the key.** Add the column, or columns, you are thinking of sharding by. Order matters for range and for queries.
4. **Add other keys to compare**, up to four, if you are choosing between several. "Key on show" above the charts switches them from one key to another.
5. **Set the shard counts.** "Now" is how many shards you have or plan. "Change to" is the count you might move to. "Try counts from" and "to" draw the charts over a range of counts; clear both to skip them.
6. **Say what load is.** Leave "Load column" on "Count rows", or pick a number to add up, such as bytes. Pick a time column to see hot spots over time.
7. **List your common queries**, one per line: a name, a colon, then the columns the query filters on. Write `created_at (range)` for a range.
8. **Read the results**, which update as you change settings, and download the report as Markdown or JSON at the bottom of the page.

"Strategy settings" holds the rest: the hash function, virtual nodes, how range split points are chosen, what the compound key adds, and the boxes for Redis Cluster slots and PostgreSQL hash partitions.

## How to read the results

**Start with the jars.** Each jar is a shard and the sand in it is its load. Even levels are good. The red jar is the largest shard, the dashed line is the average, and the scale tips further the more uneven the load is.

**Then read "Side by side".** Each row is a strategy.

| Column | What it tells you | Look closer when |
| --- | --- | --- |
| Largest shard / average | 1.00x is perfectly even. 2.00x means one shard does twice the average work | it is above about 1.25x |
| Biggest single key | The share of all load on one key value | it says "Too big for one shard". More shards will not fix that; only splitting the key will |
| Busiest shard within a time window | The same ratio inside each slice of time | it is much higher than the first column: the totals look fine, but new work keeps landing on one shard |
| Rows moved | How much data a change of shard count would move | it is far above the share the new shards take |

**Then "For and against".** A plus is a point in the strategy's favour and an exclamation mark is something to watch.

![Load per shard under hash modulo N and consistent hashing: one shard has about four times the average because a single tenant holds 30% of the load](docs/screenshots/load-per-shard.png)

**Next, the shard count charts.** The line is the largest shard's share of load, and the dashed line is a perfectly even split. Where the line goes flat, adding shards no longer helps.

![The largest shard's share of load at 2 to 16 shards for four strategies. Range goes flat at 30%, the size of the biggest tenant](docs/screenshots/shard-counts.png)

**Last, the hot shard grid.** Each column is a slice of time and each row is a shard. One dark row means the same shard is always busy. A dark cell that moves from row to row means the hot spot moves with time.

![A grid of shards against time in which shard 7 is dark in every time window](docs/screenshots/hot-shard.png)

What people usually try next:

| What you see | What to try |
| --- | --- |
| One key is too big | A compound key that adds a bucket of another column. Check what it does to "Which queries reach one shard" |
| Range is even in total but hot in each time window | The key probably grows with time. Put another column first, or use a hash |
| Hash modulo N moves most rows | Consistent hashing, or going to a multiple of the count you have now |
| Common queries must ask every shard | A key that those queries always give an exact value for |
| "Chance alone gives about" the same ratio | More rows, or a column with more distinct values, before you judge |

## How to use the command line

You can run it without cloning anything. npm fetches the source from GitHub and builds it, so the first run takes a little longer:

```sh
npx github:ragnar-lothbrok/shardscope --help
```

shardscope is not on the npm registry, so `npx shardscope` does not work. To keep a copy, build it from the source:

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

To compare a second key and see a range of shard counts, on a gzip file:

```sh
gzip -k sample.csv
node dist/cli.js analyze sample.csv.gz --key tenant_id --shards 8 --reshard 10 \
  --weight bytes --compare-key user_id --sweep 4:16
```

The report gains a "Keys side by side" table, which for this sample starts:

| Key | Strategy | Distinct keys | Load, largest / average | Biggest key |
| --- | --- | --- | --- | --- |
| tenant\_id | Hash modulo N | 1,000 | 4.05x | 28.9% (too big) |
| user\_id | Hash modulo N | 9,736 | 1.10x | 0.5% |

and an "As the shard count changes" table with one line for each count from 4 to 16.

If something goes wrong, the command prints a one-line message to standard error and exits with code 1.

## Options

`node dist/cli.js --help` lists every option. The main ones for `analyze`:

| Option | Meaning | Default |
| --- | --- | --- |
| `--key a,b` | Key columns, in order | required |
| `--shards N` | Shard count | 8 |
| `--reshard M` | Also work out a move from N to M shards | not set |
| `--compare-key a,b` | Another key to run the same way; repeat for more, up to 4 | not set |
| `--sweep FROM:TO` | Largest shard and rows moved at each shard count in the range | not set |
| `--weight COLUMN` | Numeric column to add up as load | count rows |
| `--time COLUMN` | Time column, for load over time | not set |
| `--windows N` | Number of time windows | 24 |
| `--strategies LIST` | Any of `modulo,ring,range,compound`, and `redis-cluster` or `postgres-hash` | the first four |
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

For `generate`: `--workload NAME` (`even`, `big-tenants`, `time-ids` or `seasonal`), `--rows N`, `--seed N`, `--format csv|jsonl` and `--out FILE`. `--help` and `--version` work on their own.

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

**Two keys.** Each extra key is run through the same strategies with the same shard count, load column and queries. Split points you typed for range belong to the first key, so the other keys get an even split.

**Shard count sweep.** For each count in the range, the tool reshards from the current count and records the largest shard's share of load and the rows moved. For the hash strategies this is the same placement as starting with that count. For range it means splitting or merging the ranges you have now. A range wider than 64 counts is sampled at even steps.

**Redis Cluster slots.** The slot is `CRC16(key) mod 16384`, and when the key contains `{...}` with something inside, only that part is hashed [7]. Slots are split evenly across the nodes, and a change of node count moves as few slots as possible. Key columns are joined with a colon.

**PostgreSQL hash partitions.** Each shard is one partition of a table made with `PARTITION BY HASH`, with every partition at the same modulus [9]. The tool runs PostgreSQL's own hash on each key column, combines them, and takes the remainder. The hash depends on the column type, so the type is read from the values: whole numbers that fit are `bigint` (the same as `integer` and `smallint`), UUIDs are `uuid`, and the rest is `text`. Blank values count as NULL. The report says which types it used.

**Gzip and zip.** A file that starts with the gzip signature is unpacked with the platform's own decompressor, in the browser tab or in Node, and then read as usual. A zip must hold one file, and its packed bytes are held in memory while it is read.

**Hash functions.** MurmurHash3 x86_32 [3] and FNV-1a 32 [4], over the UTF-8 text of the key.

## What is a model and what is real

- **Real**: the file reading, the arithmetic and the hash functions. The hashes are checked against published test values, and the moved-row counts against the formulas above. The Redis Cluster slot of a key follows the published rule and is checked against the values in the Redis documentation [7, 8]. The PostgreSQL partition of a key is checked against 26 answers from PostgreSQL 18.3, covering numbers, text, UUIDs, NULLs and a two-column key.
- **A model**: where rows land. No database is contacted, and no product's placement is reproduced. That includes the Redis Cluster strategy beyond the slot number: which node holds a slot, and which slots move in a rebalance, are decided by whoever runs the cluster. Real systems use their own hash functions, chunk sizes, balancers and replica rules, so expect the overall pattern to carry over, not the exact shard numbers.
- **Made up**: the four generated workloads. They are there to try the tool and to show typical problems, and they describe nobody's real traffic.

## Limits

- **A sample may not represent the full table.** A tenant or busy period missing from the sample is missing from the results. Sample at random where you can: the first rows of an export are often one period or one tenant.
- With few rows or few distinct keys, some unevenness is chance. The tool says so when the result is close to a rough estimate of what chance gives (`1 + sqrt(2 ln N * (N - 1) * sum of squared key shares)`).
- Load is whatever you count: rows, or one numeric column. Replicas, caches, indexes and read traffic are not modelled unless your column includes them.
- Files over 500,000 rows are read to the end, but only a random sample of 500,000 is kept in memory. The CLI can change this with `--max-rows`.
- JSON files hold one object per line, or one array of objects. Dates must be ISO 8601 or Unix time, and dates with no zone are read as UTC.
- At most four other keys in one run. In the command line report, the details are for the first key.
- Zip files that hold several files, have a password or are over 4 GB are not read, and neither are other archive formats or Excel files.
- The PostgreSQL strategy guesses column types from the values. Digits stored in a text column are read as numbers, which gives other partitions. `numeric`, `timestamp` and other types are hashed as text, which PostgreSQL does not do.
- The Redis Cluster strategy needs the key column to hold the key as Redis stores it.
- Up to 1,024 shards.

## Troubleshooting

| Message or problem | What to do |
| --- | --- |
| "No data rows were found" | The file needs a header line and at least one row, or one JSON object per line |
| "This zip holds 3 files" | Make a zip, or a gzip, with only the file to read |
| "This looks like an Excel or other Office file" | Export the sheet as CSV and open that |
| "There is no column called ..." | The message lists the columns. Names are case sensitive |
| "No dates could be read from ..." | Use ISO dates such as 2026-01-31T10:00:00Z, or Unix time |
| "could not be unpacked" | The gzip or zip file is cut short or damaged. Make it again |
| The page looks dimmed | It is working on new results, or there is a message in red above them |
| `node dist/cli.js` is missing | Run `npm install` or `npm run build` |
| Results are slow with hundreds of thousands of distinct keys | Try a smaller sample with `--max-rows 100000`, or a shorter range of shard counts |

## Project layout

```
src/engine/   the engine: reading data, placing rows, building the report
src/cli/      the command line
src/web/      the page's script and its background worker
src/shared/   code the command line and the page both use (gzip and zip reading)
site/         the page's HTML and CSS; theme.css holds the colours, type and spacing
docs/         the docs site (plain HTML and CSS), diagrams and pictures
test/         unit tests, and browser tests in test/browser/
scripts/      the build script and the diagram script
```

## Development and tests

```sh
npm run typecheck      # the TypeScript compiler
npm test               # unit tests, with Node's own test runner
npm run build          # builds dist/
npm run test:browser   # opens the built page in Chrome; run the build first
npm run dev            # builds and serves the page on http://127.0.0.1:4391, docs at /docs/
npm run diagrams       # writes the draw.io files and their pictures
npm run screenshots    # takes the pictures in docs/screenshots/ from the built page
```

The unit tests check:

- the hashes against published values, and rows moved against the formulas above;
- evenness on unique keys, a data set with a known heavy key, range splits and repeatable seeds;
- quoted CSV fields, input cut at any point, JSON arrays, gzip and zip files, and damaged or empty input;
- two keys, the shard count sweep and Redis Cluster slots;
- PostgreSQL hash partitions, against answers from a real server;
- the command line from end to end, its exit codes, and the settings it refuses;
- the page's background worker and its first choices for a file;
- that the docs, this README, the diagrams and the links still match the code.

The browser tests open the built page at desktop and phone width, in light and dark. They load plain, gzip and damaged files, change settings, and fail on any console error or any request to another site. They use the Chrome already on your machine and add no library. Set `CHROME_PATH` if it is in an unusual place.

CI runs all of this on every push and pull request.

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to propose a change.

## Sources

1. D. Karger et al., [Consistent Hashing and Random Trees](https://doi.org/10.1145/258533.258660), STOC 1997.
2. G. DeCandia et al., [Dynamo: Amazon's Highly Available Key-value Store](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf), SOSP 2007, for virtual nodes.
3. A. Appleby, [SMHasher and MurmurHash3](https://github.com/aappleby/smhasher). Test values from its verification code and [Wikipedia](https://en.wikipedia.org/wiki/MurmurHash).
4. L. Noll et al., [RFC 9923: The FNV Non-Cryptographic Hash Algorithm](https://www.rfc-editor.org/rfc/rfc9923.txt), 2026.
5. MongoDB manual, [Choose a Shard Key](https://www.mongodb.com/docs/manual/core/sharding-choose-a-shard-key/), for cardinality, frequency and steadily increasing keys.
6. [RFC 4180](https://www.rfc-editor.org/rfc/rfc4180.txt), for CSV quoting.
7. Redis, [Redis Cluster specification](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/), for key slots, the CRC16 variant and hash tags.
8. Redis, [Scale with Redis Cluster](https://redis.io/docs/latest/operate/oss_and_stack/management/scaling/), for example keys and their slots.
9. PostgreSQL manual, [Table Partitioning](https://www.postgresql.org/docs/current/ddl-partitioning.html), for hash partitioning, modulus and remainder.

## Decisions made for the owner to confirm

These were choices with more than one reasonable answer. Each is easy to change.

- **Database presets: Redis Cluster and PostgreSQL hash partitions.** The first has published test values, and the second could be checked against a running server. A preset for another database should meet the same bar.
- **Both presets are off by default.** They run when named in `--strategies`, or ticked under "Strategy settings" on the page, so existing reports do not change.
- **Slots are split evenly across nodes**, and a change of node count moves the fewest slots possible. A real cluster's slot map is set by its operator.
- **Several key columns are joined with a colon** for the Redis Cluster strategy.
- **Option names**: `--compare-key` (repeatable) and `--sweep FROM:TO`.
- **Limits**: up to 4 other keys in one run, and up to 64 shard counts in one sweep (a wider range is sampled at even steps).
- **The page's shard count charts** are on by default for 2 to 16 shards. The command line runs a sweep only when asked.
- **Sweep charts show the largest shard's share of load**, with the rows moved in the hover text and the table, not as a second chart.
- **Gzip is detected from the first two bytes of the file**, not from its name.
- **Version 0.2.0** was given when the JSON report gained fields (`otherKeys`, and `sweep` on each result).

## Licence

[MIT](LICENSE)
