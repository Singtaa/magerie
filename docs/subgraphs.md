# Subgraphs: one rule at every level

Dev-facing (2026-10-18, the #894 sweep). How a Subgraph's inside runs, and
the one rule every feature that reads or syncs the graph follows. The user
side is the Handbook page `website/content/docs/subgraphs.md`.

## How levels run

- **The level on screen** is the App's `graphRef`: the graph
  `setPipelineGraph` pushes. Entering a Subgraph swaps it
  (`useSubgraphNavigation`, a `LEVEL_SWAP` push); the levels above sit in
  the navigation frames (`subgraphPathRef`, root first), and
  `reconstructRootGraph` folds them back into the document for a save.
- **Every inside below it runs on the board's own pass**, entered or not.
  A Subgraph node runs its child graph natively (`childGraphShadow`), and
  a node inside emits no `nodeComplete` of its own: it completes as part
  of its Subgraph node.
- **Insides share the root's cache and instance state**, under bare node
  ids. Ids are unique across a document: a paste mints fresh interior ids
  at every depth (`js/tests/subgraph-interior-ids.test.tsx`).
- **Levels above the one on screen do not run** while you are inside.
- An instance of a Subgraph (`instanceOf`) has no stored inside of its
  own: it runs its source's child graph with its own inputs, and the
  walkers below do not descend into it.

A **path** is the chain of Subgraph node ids from a level down to the level
holding a node; `[]` is that level itself. Paths are from the root unless a
call names another starting level.

## The rule

**Anything that reads or syncs the graph walks every level by path, not the
level on screen.** A feature written against `graphRef.current.nodes` works
on the board and fails silently inside a Subgraph. The #894 sweep found that
class ten times: an Image instance showing white, a Timeline with no still,
a JavaScript node re-running its setup on every undo, an Audio Level whose
channel never filled, a moved video source nobody reported, and more.

1. **Walk with the shared walkers**, never a hand-rolled recursion:
   `forEachLevel(graph, (level, path) => ...)` when you need where a level
   is; `forEachInteriorLevel(nodes, level => ...)` for what resolves against
   its siblings (a layer's filter node, a clip's signal graph);
   `forEachNodeDeep` for every node (graph-model `walk.ts`).
2. **Read an inside's output by path**: `engine.getInteriorOutput(path,
   nodeId, portId)`, never `getNodeOutput`. Interior entries cache under
   bare ids that every run of a child graph shares.
3. **Re-run an inside node by path**: `engine.invalidateInteriorNode(path,
   nodeId)` (it, the wrappers between, and the wrapper on the board); on the
   board, `invalidateNodeOutput`. Instance state is not in the cache key, so
   an out-of-band change needs one of these.
4. **What a push does to its level, do to every inside.** Each native push
   gets `pipelineConnections` (the hidden instance and Frame wires);
   `childGraphShadow` does it per inside. The per-level syncs run for every
   inside on a push and on the add path: `mirrorInside` and `mirrorAdded` in
   `useGraphPipelineSync` (`syncInstanceSharedState`, then the layer-filter
   and signal mirrors).
5. **Runtime state lasts while its node is in the DOCUMENT, not the level.**
   Prune or delete against the whole document (`getDocumentGraph`, the
   App's rebuilt root, and every inside), and never carry it across
   documents: an open and a New move `timelapseDocumentEpoch` before they
   push. Examples: JavaScript arms (`pruneJavaScriptArms`), Timeline still
   files.
6. **Edit a node by its path from the root.** `planDocumentParamEdits`
   splits edits by where the user stands: the level on screen and below
   become one `setGraph`, one undo step (`withNodeParamsAt`, over
   `resolveStoredInterior` and `commitStoredInterior`); a level above or
   aside goes into the navigation frame that holds it (`updateFrameGraphs`,
   as a rename does).
7. **Test at depth.** Build the inside with `convertSelectionToSubgraph`,
   push the root as an open does, never enter, and assert at depth 0, 1 and
   2 by value (`js/tests/subgraph-image-instance.test.tsx`). A test that
   only drives the level on screen says nothing about the rule.

## The sweep's fixes

| Item | What broke inside a Subgraph | Fix |
|------|------------------------------|-----|
| Image instance | its source's pixels never reached it: white | rule 4: `pipelineConnections` per inside, `mirrorInside` |
| Timeline stills | no still; leaving a Subgraph deleted the files its state named | rules 1, 2, 3, 5 in `useTimelineStills` |
| JavaScript node | its arm pruned on every root push: setup ran again | rule 5 in `setPipelineGraph` |
| Audio envelope | an Audio Level kept its empty channel | rules 1, 3 in `useTimelineSignalGraphs` |
| Missing Media | not reported; a relink wrote nothing | rules 1, 6: `scanMissingMedia`, the App's relink |

Earlier fixes of the same sweep, on #894: the layer-filter and signal
mirrors for every inside, MCP `read_output` and document trust at every
level, and paste (references, a Subgraph's paint, Flipbook frames, a copy
pasted into another document).
