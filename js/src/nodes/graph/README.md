# Graph Nodes

Nodes that operate on the graph itself, rather than on image / numeric data.

## Nodes

| Node | Type | Category | Description |
|------|------|----------|-------------|
| [Subgraph](./subgraph/) | `subgraph` | FILTERS (placement only) | A node whose body is another graph; ports are derived from the inner graph's exposed input / output nodes. |

## Files

| File | Purpose |
|------|---------|
| `index.ts` | Module entry. Registers `subgraphNode`. |
| `subgraph/definition.ts` | Subgraph node definition (tests live in `js/tests/subgraph-*.test.tsx`) |

## Subgraph contract

The subgraph node exposes its inner graph's exported primitives (any node declaring `getExportablePortInfo`: Number / Color / Boolean / Image / Text, plus the signal-domain Clip Media / Signal) as the outer node's ports, driven by `params.portSlots`. Exported-input interiors receive the outer inputs; exported-output interiors produce the outer outputs (below).

Subgraph interiors run on the native child-graph re-entry path, not a JS executor. The node-graph layer mirrors each subgraph's interior into a native child GraphCore (`childGraphShadow.ts`); the native scheduler re-enters it in place (`Pipeline::ExecuteSubgraphReentrantly`), seeding external inputs into the exported-input interiors and collecting the exported-output interiors. The `subgraph` node's own JS `execute()` is reached only in provider-less / pipeline-only contexts, where it returns empty outputs (there is no JS scheduler to fall back on; the old `executeSubgraph` mini-scheduler was deleted in #322). The Image node's per-layer filter graph rides the same path via `pipe.runFilterChildGraph(...)` (AGR P5.1.x, #322).
