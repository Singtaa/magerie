# Terminal node (#561)

Board-hosted PTY terminal: the user's default login shell in a resizable node
on both platforms (forkpty via `platform/apple/shared/PosixPty.cpp`, ConPTY via
`platform/windows/ConPty.cpp`, #561 P3). The node body
is `js/src/node-graph/TerminalNode.tsx` hosting a native `<magerie-terminal>`
element; all engine architecture and the security posture (no JS write API,
native-only input path, ephemeral sessions) live in
`src/core/terminal/README.md`.

Zero ports in v1 - deliberately not a pipeline stage (wiring text in/out needs
its own authorization design first). Category OUTPUT, 560x360 default,
`userSized`. Params persist only display preferences (`fontSize`); sessions
are never serialized, and nothing saved starts one. A Terminal starts its
shell as it mounts only when the person just added it from the menu: the add
leaves an ask in the session (`node-graph/startAsks.ts`), never a param. Any
other Terminal shows Start: a file opened, an older file, a paste of copied
nodes, a clone, a Subgraph's interior, and one an AGENT adds (MCP
`graph_action` addNode, live or into a subgraph), so a person decides whether
a shell runs (agent plan item 11, #1384).

Files: `definition.ts` (schema; `parameters: {}`, fully custom body),
`index.ts`.

## AI board control (#618)

Every shell in a Terminal node has the `magerie` launcher on PATH:
`magerie board` / `tools` / `call` / `read`, plus `magerie claude`, `magerie codex`,
`magerie env`; plain `claude` / `codex` go through shims to the same (`assets/terminal/README.md`). The MCP server starts on demand while a shell runs (shell-only
while the Agent Server switch is off) (`js/src/board-control`), the endpoint reaches the
shell through the PTY environment, and nothing is written to the user's
profile or harness config. A saved document's shell starts
in the document's folder; drafts start at home. Details: `src/core/terminal/README.md` and
`js/src/mcp/README.md`.
