# Trae usage for magpie

**English** · [简体中文](README.md)

[![CI](https://github.com/yoshinosk/magpie-trae-usage/actions/workflows/ci.yml/badge.svg)](https://github.com/yoshinosk/magpie-trae-usage/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows-lightgrey.svg)](#requirements)

The new **Trae CN** client makes its own model calls and keeps their token usage in a local, encrypted database that magpie never reads. This plugin closes that gap: **one ledger record per Trae model call**, so Trae's usage appears beside the gateway's in **Usage → Requests**, **Usage → Sessions** and the **Sessions** page, by session, model and time. No new page, no sidebar item, no network.

> **Unofficial, Windows only, new Trae CN client only.** Not affiliated with, endorsed by, or supported by ByteDance or the Trae team. It reads a local database Trae does not document; check Trae's terms of service before using it, and use it at your own risk. Trae CN must be running for the first read.

## Requirements

- **Windows.** The key is read from a running process with `ReadProcessMemory`, through PowerShell and a little C#. The importer and the tests run on other platforms; the key read does not.
- **magpie 0.1.1273 or newer.** The package is a gateway hook, loaded by magpie's Bun host.
- No runtime dependencies, no sign-in.

## Install

```sh
git clone https://github.com/yoshinosk/magpie-trae-usage.git
magpie plugin add ./magpie-trae-usage
```

On Windows use `magpie plugin add "$PWD\magpie-trae-usage"` instead. The package is installed from a checkout or a release archive; it is not published to npm.

There is nothing to sign in to and no page to open: the hook loads at magpie's start, the first import runs about 4 seconds later, then every 5 minutes.

### First run

Keep **Trae CN running**: the first read takes the SQLCipher key from Trae's `ai` process, checks it against the database and caches it per salt. Later runs only decrypt the database when Trae has written to it. If Trae runs elevated, start magpie elevated too — a lower-privilege process cannot read an elevated process's memory.

## Where the data appears

| View | What you see |
|---|---|
| **Usage → Requests** | One row per Trae **model call**: time, agent, provider, model, tokens, cache and session. |
| **Usage → Sessions** | The Trae sessions, with their tokens, models and call counts, beside the agent sessions magpie already reads. |
| **Sessions** (sidebar) | The same sessions, grouped by `trae-cn` and folder. |
| **Usage → Overview** | The calls in the totals, the model/agent lists and the trend. |

- A user turn is not one request: a multi-step agent turn sends its context again for every tool call, so one turn becomes several rows, and its `chat_turn.token_usage` only describes the last one.
- Pages read the ledger when opened; a page that is already open has to be refreshed to see rows imported since it was drawn.

## What it does not do

- **Show a conversation.** Magpie reads Claude Code/Codex/OpenCode session files, not Trae's database, so a Trae session shows its token data but not its transcript.
- **Read prompt, reply or tool text.** Only the token and name fields below are selected and written; the package has no network code at all.
- **Price the calls.** Trae bills in credits, so the views show them as unpriced.
- **Read older or other Trae apps.** TRAE SOLO CN (the older app) and Trae Global keep their data elsewhere.

## What it counts

The importer reads `server_history_info` rows with `source = 'llm_default'` — the table where Trae records every provider call. A `chat_turn` row is used only when a turn has no such call (an older or canceled turn), so its tokens are not lost.

| Trae field | Ledger field | Meaning |
|---|---|---|
| `history_id` | `rid` | `trae-cn:call:<history_id>`, the dedup key |
| `conversation_id` | `session` | the session the Sessions views group by |
| `created_at` | `t` | the call's time, RFC 3339 |
| `token_usage`, `exact_total_tokens_v1` | total | the exact total wins when present |
| `exact_prompt_tokens_v1`, `exact_output_tokens_v1`, `exact_cache_read_input_tokens_v1` | `in`, `out`, `cache_read` | the call's split; `exact_reasoning_tokens_v1` becomes `reasoning`, included in `out` |
| `config_name` (else `auto_router_model_name_v1`) | `model`, `req`, `served` | the model the call used |
| `item_token_usage` | `out` | only for an older call with no exact output; an estimate |

- The total prefers `extra_info.exact_total_tokens_v1`; when it differs from `token_usage` the exact value is still used, recorded as `trae_total_source` and `trae_total_mismatch`.
- A missing cache field marks the row `cache_unknown`: its `Input` contains cache it cannot split out, and it stays out of the hit-rate denominator.
- A missing output count falls back to `item_token_usage` and marks `trae_out_estimated`.
- **No** `source: "reported"`: magpie deliberately keeps reported calls out of the Sessions views, and a record without a source counts as a local call.
- Deleted turns and calls are counted by default (`includeDeleted: true`) — their tokens were still spent.
- Dedup is by `rid`; when the state file is missing or missed a few rows, each run rescans the ledger and adds the missing `rid`s back instead of appending duplicates.
- Uninstalling stops future imports; rows already written stay in `usage.jsonl` until magpie's usage is cleared. To re-apply new rules to old rows, stop magpie and run `node tools/rewrite-trae-rows.mjs` — it backs up the ledger, removes this plugin's rows and resets the state.

## Why the totals differ from Trae Token Analyzer

Trae Token Analyzer's **总消耗** adds three sources, but they overlap: `server_history_info` records every provider call; `chat_turn` holds only the last call of each turn, already one of them; `history_v2` holds item tokens already part of the next call's prompt. Adding them counts the same tokens two or three times.

This plugin reads `server_history_info` only, so each call is counted once, and a multi-step turn contributes every call it made — which is why Requests is larger than a count of user turns. Cache and output follow the same rule: a per-turn view describes one call per turn, the per-call rows describe each call's own cache read and output. Trae's own consumer page is a different unit again: it counts credits or dollars.

## How it works

```text
Trae CN process memory ──(Windows PowerShell + C#)──> key
%APPDATA%\Trae CN\...\database.db ──(SQLCipher 4, WAL replay)──> %LOCALAPPDATA%\magpie\trae-usage\trae-cn.db
                                                                       │
                                                            token fields only
                                                                       │
                                              %USERPROFILE%\.config\magpie\usage.jsonl
                                                                       │
                                                Usage → Requests / Sessions, Sessions page
```

1. **Find the database** at `%APPDATA%\Trae CN\ModularData\ai-agent\database.db`; `sourcePath` points the plugin elsewhere.
2. **Read the key** — `tools/TraeKeyScan.ps1` finds SQLCipher's `x'<64 hex key><32 hex salt>'` string (or a quoted 64-hex key) in Trae's committed memory, checks it with page 1's HMAC, and caches it per salt in `keys.json`.
3. **Decrypt** the SQLCipher 4 pages (4096 bytes, AES-256-CBC, the IV in the last 80 bytes), then replay the current WAL generation's committed frames — the main file can be hours behind. The copy is cached by the source's size, mtime and WAL and is not decrypted again while unchanged.
4. **Read calls** — `llm_default` rows give each call's tokens, time, model and session. `extra_info` is parsed for the exact token fields only; `messages` and any text are never read.
5. **Append** one line per new call to `usage.jsonl`, deduped by `rid`. A turn with no server call is imported from `chat_turn` as `trae-cn:turn:<turn_id>`; on an older schema without `reply_to_message_id` the session is checked instead, so calls and a turn are not double counted.

The importer runs in magpie's Bun plugin host. It changes no request and adds no page.

## Reference projects

[**Oh-My-Trae/trae-db-decrypt**](https://github.com/Oh-My-Trae/trae-db-decrypt) (MIT, Python) extracts Trae CN's SQLCipher 4 key from process memory with the Windows API, decrypts the database page by page, and reports token usage by project and date. This package borrows its page layout, the idea of scanning committed memory for the key string, and the HMAC-SHA512 check, and implements them in Bun/Node and PowerShell; WAL replay, the per-call query, the dedup-aware ledger writer and the hook are added here. It is not bundled and not needed at runtime.

If all you want is a one-off export of Trae's data or a token report outside magpie, use that project directly.

## Privacy

- All processing is local. There is no network request to Trae or anywhere else, and the ledger gets no prompt text.
- `extra_info` is parsed for the exact token and model keys and nothing else is kept; prompt, reply, tool-call and tool-output text is never read, logged or sent.
- The decrypted database is a full copy of Trae's database, including conversation text, kept in `%LOCALAPPDATA%\magpie\trae-usage\`. Deleting that folder removes the copy and the key cache together.

### Where the files are

| Path | What it is | Notes |
|---|---|---|
| `%APPDATA%\Trae CN\ModularData\ai-agent\database.db` | Trae's own encrypted database | Read only; the plugin never writes to it |
| `%LOCALAPPDATA%\magpie\trae-usage\trae-cn.db` | The decrypted copy, including conversation text | Deleting it forces a fresh decrypt |
| `%LOCALAPPDATA%\magpie\trae-usage\trae-cn.json` | Cache metadata: source size, mtime, WAL, page count | Safe to delete with the copy |
| `%LOCALAPPDATA%\magpie\trae-usage\keys.json` | The database key per salt | Deleting it forces a new memory scan |
| `%LOCALAPPDATA%\magpie\trae-usage\imported.json` | The ids already appended to the ledger | Rebuilt from the ledger if lost |
| `%USERPROFILE%\.config\magpie\usage.jsonl` | Magpie's usage ledger | One line per call; `MAGPIE_USAGE_LOG` overrides |

With a custom `sourcePath`, the copy and its metadata are named `custom.db` and `custom.json`. To remove everything this plugin stores, delete `%LOCALAPPDATA%\magpie\trae-usage`; rows already in `usage.jsonl` stay until magpie's usage is cleared.

## Options

Set in magpie's **Plugins → Installed → Options** (the package's Options JSON):

| Option | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Turn the importer off or on |
| `intervalMinutes` | `5` | How often to read the database |
| `processName` | `Trae CN.exe` | The Trae process whose memory holds the key |
| `sourcePath` | empty | A database path other than the default |
| `agent` | `trae-cn` | The agent name the views show |
| `provider` | `trae-cn` | The provider name the views show |
| `host` | `api.trae.cn` | The host the Requests details show |
| `includeDeleted` | `true` | Count turns/calls Trae marked deleted |

Advanced: set `TRAE_DB_KEY` to a 64-hex key to skip the memory scan, and `MAGPIE_USAGE_LOG` to a log path when magpie is portable or its host folder isn't magpie's config folder.

## Troubleshooting

**No Trae rows appear** — Keep Trae CN open, wait one interval (5 minutes by default) and refresh. Log lines start with `[trae-usage]`; a write says `added N Trae usage records (M model calls)`.

**"no source" / "no database key" in magpie's log** — Open Trae CN once; set `sourcePath` if it stores its data elsewhere; start magpie with the same elevation as Trae.

**The rows are there but the session has no transcript** — Expected: magpie does not read Trae's conversation files, only token and session data.

**The counts or numbers don't match Trae's page** — Expected: this counts model calls where Trae counts user turns, and imports tokens where Trae's consumer page counts credits or dollars. See [Why the totals differ from Trae Token Analyzer](#why-the-totals-differ-from-trae-token-analyzer).

## Development

[Bun](https://bun.sh) runs the plugin host and the tests; the CLI tool needs Node 22.5+.

```sh
cd magpie-trae-usage
bun test
```

The tests cover the SQLCipher page format and WAL replay, the key cache, and the importer (record shape, exact-total preference, cache-unknown marking, estimated output, fallback turns, older schemas, append, dedup, rebuilding state from the ledger). CI runs the same suite on Windows and Ubuntu; read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

```text
trae-usage.hooks.mjs         gateway hook: starts the importer
lib/importer.mjs             scan → decrypt → read calls/turns → append ledger lines
lib/calls.mjs                per-model-call token query
lib/turns.mjs                fallback per-turn query
lib/ledger.mjs               usage.jsonl path, append, dedup state
lib/key.mjs                  key scan + cache
lib/decrypt.mjs              SQLCipher 4 + WAL replay
lib/sources.mjs              database detection and cache paths
lib/sqlite.mjs               bun:sqlite / node:sqlite adapter
lib/time.mjs                 timestamp and duration normalization
tools/TraeKeyScan.ps1        Windows memory scan (PowerShell + C#)
tools/rewrite-trae-rows.mjs  remove this plugin's ledger rows, with a backup
test/helpers.mjs             a SQLCipher-format database for the tests
```

## Contributing

Bug reports, fixes and tests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers the setup, the privacy rules a change must keep, and how to run the tests. By contributing you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

The plugin reads another process's memory, decrypts a local database and writes into magpie's ledger, so report problems privately: see [SECURITY.md](SECURITY.md). Do not open a public issue for a key leak, a path that escapes the cache folder, or anything that would send data off the machine.

## License

MIT — see [LICENSE](LICENSE). A personal, not affiliated with ByteDance or the Trae team.

---

**Read this in [简体中文](README.md).**
