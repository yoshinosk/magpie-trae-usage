# Contributing

Thanks for helping. This is a small plugin with one rule that everything else follows: **nothing leaves the machine, and no prompt or reply text is ever read.** A change that breaks that is not merged.

## Before you start

- Open an issue for anything larger than a typo or a one-line fix, so the approach is agreed before you write it.
- Read [SECURITY.md](SECURITY.md) first if your change touches the key scan, the decryptor, or file paths. Report a suspected vulnerability privately, not in a pull request.
- This plugin is Windows-only by design: the key comes from a Windows process and the tooling is PowerShell + C#. The importer and decryptor still run anywhere for tests.

## Development setup

Requirements: [Bun](https://bun.sh) (the plugin host and test runner) and Node 22.5+ for `tools/rewrite-trae-rows.mjs`.

```sh
git clone https://github.com/yoshinosk/magpie-trae-usage.git
cd magpie-trae-usage
bun test
```

Run one file with `bun test importer.test.mjs`. There is no build step and there are no runtime dependencies; the plugin is plain ESM loaded by magpie's Bun host.

To try a change in magpie:

```sh
magpie plugin add /path/to/magpie-trae-usage
```

then restart magpie, or delete the cached decrypted copy in `%LOCALAPPDATA%\magpie\trae-usage` to force a fresh read.

## What a change must keep

- **No network.** No `fetch`, no HTTP client, no analytics. The plugin has never sent anything anywhere.
- **Only token fields.** `lib/calls.mjs` and `lib/turns.mjs` may read token counts, timestamps, model names, session ids and effort. Prompt, reply, tool-call and tool-output text must not be selected, returned, logged or written to the ledger.
- **`extra_info` is parsed by key, not kept.** Only the `exact_*` token fields and the model keys may be used.
- **The ledger is append-only.** Records are one JSON line, dedup is by `rid`, and `lib/ledger.mjs` is the only module that writes magpie's state. A repair must back up the log first.
- **No `source: "reported"`.** Those records are kept out of the Sessions views, which is where this data has to appear.
- **Fail soft.** The importer never throws into magpie's host: it warns once and retries on the next interval.

## Tests

Every behavior change needs a test in one of the root `*.test.mjs` files. Tests build their own SQLCipher-format database (`test/helpers.mjs`), so they need neither a Trae install nor Windows. They set `MAGPIE_USAGE_LOG` and `XDG_CACHE_HOME` to temporary folders; never point a test at a real `usage.jsonl` or at Trae's database.

`icon.test.mjs` keeps `magpie.icon` identical to `icon.svg`: magpie only accepts an https URL or a `data:image` URI there, so the file is embedded. Change both together (or re-encode after editing `icon.svg`).

CI runs `bun test` on Windows and Ubuntu for every push and pull request.

## Style

- Plain ESM `.mjs`, two-space indentation, double quotes, semicolons. Match the surrounding file.
- No new dependencies without a reason that fits in one sentence; the plugin currently has none.
- Comments explain *why* a non-obvious line is there. Timings, field names and the numbers in the README are evidence, not decoration — if you change a count, an option or the file layout, update `README.md` and `README.en.md` in the same pull request.
- Keep the ledger record shape identical to magpie's `usage.Record`; add Trae-specific detail only under `trae_*` keys.

## Pull requests

1. One change per pull request, with a test.
2. Update both READMEs (`README.md` and `README.en.md`) when a count, option or file layout changes.
3. Say what you ran (`bun test`) and, if you could, what you saw in magpie's log.
4. Do not commit `usage.jsonl`, decrypted databases, `keys.json`, `plugins.json`, or anything from `%LOCALAPPDATA%\magpie\trae-usage`.

By contributing you agree that your work is licensed under the repository's MIT license and that you will follow the [Code of Conduct](CODE_OF_CONDUCT.md).
