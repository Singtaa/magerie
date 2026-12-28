# assets/install

Files that ship in the app's install folder itself, next to the executable,
rather than under `Resources`.

- `AGENTS.txt` (Windows): a pointer for AI agents that browse the install
  folder, naming the `magerie` command relative to itself
  (`Resources\bin\magerie.cmd`) and the MCP header helper (agent plan item 19,
  review A4). Copied next to `Magerie.exe` by the Windows bundle copy in
  `CMakeLists.txt` (`AgentsTxt_win`, rerun when it changes); `scripts/release-windows.ps1` and
  `scripts/release-steam.ps1` refuse to cut a payload without it. Keep its
  wording in step with `agentServerPointer()` in `js/src/mcp/transport.ts`
  (P1), and claim nothing about runtime state beyond "Magerie must be
  running with its Agent Server on". User-facing copy: no em dashes.
