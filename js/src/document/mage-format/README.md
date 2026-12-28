# .mage graph shape + per-node migration

What is left of the old `graph.mage` text format: the `MageGraph` shape and the per-node migration the load path runs. The on-disk container is a SQLite blobstore (see `../README.md` and `src/core/storage/`) whose manifest blob stores the document, graph included, as JSON (`../io.ts`). The line-oriented `graph.mage` text writer and parser, the layout and manifest serializers and the `MagerieDocument` <-> (manifest, graph, layout) split were never on the save or load path and were removed on 2026-10-13 (HEALTH_REPORT.md item 17); round-trip tests save and reopen through the real path instead (`js/tests/test-helpers/documentRoundTrip.ts`).

## Module API

```typescript
import { migrateDocumentNodes } from "../document/mage-format"
import type { MageGraph, MageGraphNode, MageGraphConnection } from "../document/mage-format"
```

- `MageGraph` / `MageGraphNode` / `MageGraphConnection`: a JSON-shaped node list (id, type, label, params, `paramsVersion`, flags, nested `subgraph`). Used by subgraph sidecars (`../subgraphSidecar.ts`) and the node-graph container (`node-graph/graph-container.ts`); `../nodePackage/types.ts` mirrors it.
- `migrateDocumentNodes(doc, registry)`: see below.

### Per-Node Migration

`migrateDocumentNodes(doc, registry)` is the load path's per-node pass: `openDocumentCore` in `../io.ts` runs it after `migrateDocument` (schema) whenever the caller passes a registry, and returns its warnings with the document. It:
- applies the old type aliases (`imageInput` -> `image`, `canvas` -> `noise`, `ticker` -> `time`);
- runs `migrateParams()` for nodes whose saved `paramsVersion` < the definition's current version (subgraph sidecars too; there a missing version means current, see `migrateNodeList`), and inserts converter nodes on wires whose meaning a migration changed (`../wiredParamMigration.ts`);
- marks node types the registry lacks with `_unknownType: true` and leaves their params alone.

Node types the running build lacks (#615) are kept with their saved ports so the document round-trips unchanged.

See `js/src/nodes/README.md` for how to add `paramsVersion`/`migrateParams` to a node definition.

## Files

| File | Purpose |
|------|---------|
| `types.ts` | Shape file: `MageGraph`, `MageGraphNode`, `MageGraphConnection` |
| `convert.ts` | `migrateDocumentNodes` and its per-level pass `migrateNodeList` |

## Dependencies

- `../types`: `MagerieDocument`
- `../wiredParamMigration`: `migrateWiredNode`, `insertWireConverters`
- `../../node-types`: `NodeRegistryReader` (injected by the caller; its `getDefaultParams`/`getMigrationDefaults` fill defaults) for migration and unknown node detection
