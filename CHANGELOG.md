# Changes

## 0.3.0

- PostgreSQL hash partitions: an optional strategy that puts each key in the partition PostgreSQL itself would pick. Checked against a running server.
- The page compares up to four other keys, and "Key on show" switches the charts between them.
- JSON arrays are read, as well as one object per line.
- Zip files that hold one file are read, as well as gzip.
- The command line runs straight from GitHub with `npx github:ragnar-lothbrok/shardscope`.
- A new look for the page and the docs: each shard is a jar of sand, and a scale shows how uneven the load is.
- Titles, descriptions, a preview picture and a sitemap for search engines and shared links.

## 0.2.1

- Empty options, an empty strategy list and `--rows 0` are refused with a clear message. File errors are in plain words.
- Old results are dimmed while a new file loads.
- "Chance alone" is mentioned only where placement is random and no key is too big.
- Values from rows left out of a sample no longer affect how a column sorts.
- Wide shard count sweeps reuse earlier work.

## 0.2.0

- Compare another key, try a range of shard counts, read gzip files, and place keys by Redis Cluster slot.

## 0.1.0

- First version.
