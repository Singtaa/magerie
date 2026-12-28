# board-control

Demand store for the board's MCP server (#618). A leaf module with no
imports, so both `node-graph` (consumers: Terminal-node shells) and `app`
(the provider: `useMCPServer`) can use it without the node-graph <-> mcp
value-import cycle that kept the Terminal node from touching `mcp` directly.

## Contract

- Consumers call `acquire()` while they need the server and call the
  returned release when done. The provider keeps the MCP transport running
  while `demand > 0` OR the Settings toggle is on. With the toggle off it
  runs shell-only: only the app's own shells can use it (A0, `mcp/README.md`).
- The provider calls `setProviderMounted(true)` on mount and
  `publishEndpoint(port)` after every start attempt (0 = failed or stopped).
- A consumer that will inherit the server's environment (a PTY spawn reads
  `MAGERIE_MCP_URL` natively at spawn time) awaits `whenResolved()` first.
  With no provider mounted (bare harnesses, examples) it resolves at once.

## Files

- `types.ts` - shape (`BoardControlState`, `BoardControlStore`)
- `store.ts` - implementation + the process-wide `boardControl` instance
