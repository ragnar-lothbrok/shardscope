# Contributing to shardscope

Thanks for taking a look. shardscope is open source under the [MIT licence](LICENSE), and changes from outside are welcome: bug reports, fixes, clearer wording and new features alike. By sending a change you agree that it is released under the same licence.

## What you need

- Node.js 22.18 or later (the tests run TypeScript files directly, which needs that version). CI uses Node 24.
- npm, which comes with Node.
- A current browser, if you are changing the page.

Nothing else. There is no database, no server and no account to set up.

## Local setup

```sh
git clone https://github.com/ragnar-lothbrok/shardscope.git
cd shardscope
npm install
```

`npm install` also builds `dist/`.

## Checks to run

Run these before you send a change. CI runs the same ones.

```sh
npm run typecheck   # the TypeScript compiler, no output files
npm test            # every test in test/
npm run build       # builds the page, the CLI and the engine into dist/
npm run test:browser   # opens the built page in Chrome; needs npm run build first
```

To run one test file:

```sh
node --test test/parse.test.ts
```

| Test file | What it covers |
| --- | --- |
| `test/hash.test.ts` | Hash output against published test values |
| `test/parse.test.ts` | CSV quoting, input cut at any point, JSONL, sampling, dates |
| `test/placement.test.ts` | Modulo, the hash ring, range splits, and moved rows against theory |
| `test/analyze.test.ts` | Whole reports: balance, heavy keys, time view, resharding, query fit, errors |
| `test/cli.test.ts` | The command line from end to end |
| `test/features.test.ts` | Two keys side by side, the shard count sweep, gzip and zip input, Redis Cluster slots |
| `test/postgres.test.ts` | PostgreSQL hash partitions, against answers recorded from a real server |
| `test/edges.test.ts` | Odd input, refused settings, exit codes, and faults that were fixed once |
| `test/web.test.ts` | The page's background worker, its first choices for a file, and that every control is wired up |
| `test/docs.test.ts` | That the docs, README, diagrams and links still match the code |
| `test/browser/page.test.ts` | The built page in Chrome. Run with `npm run test:browser` |

The browser tests use the Chrome you already have. If it is in an unusual place, set `CHROME_PATH` to its program file.

If you change how the page looks, also run `npm run dev`, open the address it prints (http://127.0.0.1:4391) and look at it: at desktop and phone width, in light and dark mode. Then run `npm run screenshots` to take the pictures in `docs/screenshots/` again.

The two diagrams are draw.io files in `docs/diagrams/`. To change one, edit `scripts/diagrams.mjs` and run `npm run diagrams`, which writes the draw.io file and its picture together. If you edit a file in draw.io instead, export the SVG over the old one; a test compares their text.

## Code layout

```
src/engine/   the engine: reading data, placing rows, building the report. No browser or Node code.
src/cli/      the command line, a thin layer over the engine
src/web/      the page's script and its background worker
src/shared/   code the command line and the page both use. Web standard APIs only.
site/         the page's HTML and CSS; theme.css holds the colours, type and spacing
docs/         the docs site: plain HTML and CSS, no build step
test/         tests, run with Node's own test runner
scripts/      the build script and the diagram script
```

`npm run build` copies `site/` and `docs/` into `dist/site/`, which is what GitHub Pages serves.

## Conventions

- **No runtime dependencies.** The engine, the CLI and the page use only what the language, Node and the browser provide. Please do not add a package without discussing it in an issue first.
- **The engine stays free of browser and Node APIs**, so it runs in a worker, in Node and in tests alike.
- **TypeScript that Node can run directly.** Imports use the `.ts` extension, type imports are marked with `type`, and features that need compiling (enums, parameter properties, namespaces) are not used. The compiler is set to strict and will tell you.
- **The page never inserts data as HTML.** Build elements with the `h()` helper in `src/web/dom.ts`, which treats strings as text.
- **Messages are written for the person at the keyboard.** Say what is wrong and what to do, in plain words: "The shard count must be a whole number from 1 to 1024."
- **Honest claims.** The hashes are a model, not any database's own placement. Do not write that results match a product unless the code implements that product's method and a test checks it against the product's published documentation. Cite a public source for any new method.
- **Every behaviour change comes with a test.** A new formula is checked against theory or a published value, not only against its own output.
- **Docs move with the code.** A new CLI option, engine export or report field goes into `docs/` in the same change. `test/docs.test.ts` fails if it does not.
- **Commit messages** are one short line in the imperative that says what changed, for example "Detect Unix time columns". No trailers.

## Sample data

Use invented data only, in tests, docs, issues and screenshots. The built-in generators exist for this:

```sh
node dist/cli.js generate --workload big-tenants --rows 2000 --out sample.csv
```

Never commit or attach real customer or personal data, exports from a real system, secrets, keys, tokens or `.env` files. If a bug only shows up with your real data, reduce it to a small made-up file that shows the same problem.

## Proposing a change

1. For anything larger than a small fix, open an issue first and say what you want to change and why. It saves you from building something that does not fit.
2. Fork the repository and make a branch from `main`.
3. Make the change, with tests and docs.
4. Run the three checks above.
5. Open a pull request. Say what the change does, why, and how you tested it. For a change to the page, add before and after screenshots made with generated data.

A reviewer will check that:

- the three checks pass in CI;
- new behaviour has a test that would fail without the change;
- the docs and README still describe what the tool does;
- wording is plain and makes no claim the code does not back;
- no dependency, outside script, font or tracker was added;
- no real data or secret is in the change.

## Reporting a bug

Open an issue with the command or steps you used, what you expected and what happened. Include the smallest made-up input that shows the problem, and the output of `node dist/cli.js --version`.
