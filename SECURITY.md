# Security policy

## What this plugin does with your machine

Trae's database is encrypted with SQLCipher 4. To count tokens, the plugin has to:

1. read the `ai` process's committed memory with `ReadProcessMemory` to find the database key (`tools/TraeKeyScan.ps1`, started by `lib/key.mjs`);
2. decrypt a copy of `%APPDATA%\Trae CN\ModularData\ai-agent\database.db` into `%LOCALAPPDATA%\magpie\trae-usage` (`lib/decrypt.mjs`);
3. append one line per model call to magpie's `usage.jsonl` (`lib/ledger.mjs`).

Consequences worth knowing:

- The decrypted copy is a full copy of Trae's database, including conversation text, even though the importer reads only token fields.
- The key is cached in `keys.json` beside the decrypted copy, per database salt. Its access follows the profile folder's ACL; a POSIX file mode is not applied on Windows.
- If Trae runs elevated, magpie must run elevated too; a lower-privilege process cannot read an elevated process's memory. Running magpie elevated also raises the privileges of everything else magpie hosts.
- Nothing is ever sent over the network. The plugin has no network code at all.

To remove everything this plugin stores, stop magpie and delete `%LOCALAPPDATA%\magpie\trae-usage`. Rows it already wrote to `usage.jsonl` stay until magpie's usage is cleared, or until `tools/rewrite-trae-rows.mjs` removes them.

## Reporting a vulnerability

Please report privately, not in a public issue: use GitHub's **Security → Report a vulnerability** on this repository, or contact the maintainer ([@yoshinosk](https://github.com/yoshinosk)) directly if advisories are unavailable.

Include the version, the operating system, and the smallest reproduction you can. A report that a change makes the plugin read prompt text, write outside the cache/log paths, log a key, or make a network request is a vulnerability here, and so is any way the key or decrypted copy can be exposed to another user or process.

Do not include a real database key, a decrypted database, or `usage.jsonl` contents in a report; redact them.

## Scope

In scope: this package's code in `lib/`, `tools/TraeKeyScan.ps1`, the hook module, and the files it writes.

Out of scope: vulnerabilities in Trae or magpie themselves (report those to their projects), the fact that the plugin needs elevated privileges to read an elevated Trae, and Trae changing its database format or terms of service.

## Supported versions

Fixes go to the latest released version on the `main` branch. Older versions are not patched.
