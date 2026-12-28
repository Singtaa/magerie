# codexconfig

Magerie's entry in Codex: one `[mcp_servers.magerie]` table in Codex's
`config.toml` (`$CODEX_HOME`, else `~/.codex`), written when the person picks
Magerie > Connect Codex to Magerie or turns on Settings > Integrations >
Register with Codex. Codex's own `codex mcp add` has no
`http_headers_helper`, so Magerie writes the table itself.

The file is the person's, so the edit is careful:

- **Parsed before and after** (toml++): not TOML, nothing is written and the
  parse error is said; after the edit, every key outside `mcp_servers.magerie`
  must read the same, or nothing is written.
- **A text splice**: a Connect over Magerie's own table rewrites only its
  `url` and `http_headers_helper` lines, where they stand; keys, comments and
  sub-tables the person added stay, as does a comment after either value. A
  Disconnect takes the table out, with the one blank line Connect put before
  it, only when it holds nothing but Magerie's two keys: a table with keys or
  sub-tables of the person's stays (`Theirs`, named on the card). Comments, spacing, CRLF, a BOM and a missing final newline
  stay, and a Connect then Disconnect gives back the file byte for byte.
- **Only Magerie's own entry is touched**: the table is Magerie's when its URL
  is a loopback `/mcp` URL and its helper is exactly the command Magerie writes
  (`HelperCommand` of this agent dir's `mcp-auth-helper`). Anything else in that
  name (another helper, another URL, a command, an inline or dotted-key table)
  is named (`Foreign`) and left alone, in both directions. Magerie's own table
  on a port another live Magerie serves is that one's: `Kept`, on Connect and
  on Disconnect alike.
- **No Codex folder** means Codex is not installed: `NoCodex`, and the folder
  is not made. A missing `config.toml` in an existing folder is created.
- **Read, check, write**: the write goes through `fs::UpdateFileIfUnchanged`,
  a temp file beside it, then one replace, only while the file still holds
  what was read, and checked again after: the replace leaves the file it
  displaced (macOS: one atomic `renamex_np` swap; Windows: `ReplaceFileW`'s
  backup), which must be what was read, or it goes back. An edit Codex or the
  person made meanwhile is never lost: the edit is redone on the new text
  (five tries, then `Failed`). A symlink's target is written and the file's
  mode kept.
- **Nothing is deleted that is not Magerie's** (round 3): when the check
  finds someone's write displaced, Magerie puts it back. If a second write
  lands on Magerie's file before that, or putting it back fails, the write
  that cannot go back is kept beside the file
  (`config.toml.magerie-kept-<pid>-<n>`) and the card names it: nothing is
  lost, and the person merges the two by hand. There is no second restore.
  A file deleted meanwhile stays deleted: the deletion is the newest
  change, and the write before it is kept beside and named (round 4).
- **The window left** (Codex re-review high 2): a writer that opened
  `config.toml` before the replace and writes into that open file after it,
  at any time until it closes it. Its bytes go to the displaced copy, which
  Magerie deletes once it reads as what Magerie read (on the Mac the open
  file lives on, unseen, until the writer closes it), so that write is lost.
  There is no time bound: it lasts as long as the other writer keeps the
  file open. Codex and editors write by replacing the file, not into an
  open one. No file API closes it without the other writer's cooperation (a
  lock both take), which Codex does not offer.

The table names no secret: `http_headers_helper` runs Magerie's
`mcp-auth-helper` (the agent dir), which prints the Authorization header.

## Files

| File | What |
|------|------|
| `CodexConfig.h` | `EditConfig` (the text edit, no files), `Connect` / `Disconnect`, `HelperCommand`, `DefaultCodexDir` |
| `CodexConfig.cpp` | the splice, the before / after parse, the file I/O |
| `tomlplusplus/` | toml++ 3.4.0 (MIT), header-only, vendored; built with exceptions and formatters off |

## Dependencies

`fs/` (the checked atomic update), `os/` (the home folder). Layer: boundaries
(`scripts/check-native-layers.mjs`).

## Usage

Blocking file I/O: run it on a worker. The binding is `magerie.mcp.connectCodex(port, cb)` /
`disconnectCodex(cb)` in `scripting/bindings/MCPBindings.cpp`; JS drives it from
`js/src/mcp/codexConnection.ts`. Tests: `js/tests/codex-config.test.tsx` (the
file cases), `js/tests/app-menu-agent-connect.test.tsx` (the menu).
