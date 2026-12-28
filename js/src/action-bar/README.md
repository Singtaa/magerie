# action-bar/

Per-graph **Action Bar**: a persistent 10-slot hotkey bar pinned to the
bottom-center of the board. Each slot holds one of four heterogeneous payloads,
recalled with a bare number key (`1,2,...,9,0`):

| Kind | Payload | Assigned by | Recall does |
|------|---------|-------------|-------------|
| `nodeGroup` | node + connection + stroke ids | `Cmd+#` (node selection) | select + frame (zoom-to-fit on repeat) |
| `color` | `{r,g,b}` (0..1) | drag from a color control | set the active paint tool's color |
| `lasso` | a world-space `Selection` | `Cmd+#` (active lasso) | restore selection + switch to Lasso |
| `brush` | `presetId` or `assetRef` | `Cmd+#` with a brush-using tool active, or drag from the Brush picker / Omni Library | pick brush for the active brush tool |
| `command` | a `ReplayableCommand`: name, resolved params, no target ids | `Cmd+Alt+#`: the last board command still applied (`commandMemoryFor(log).last("board")`); none run, nothing bound | replay on the current selection as one undo step |
| `tool` | a tool id, its brush identity and colour | `Cmd+Alt+#` when the newest applied step (a slot edit aside) is a stroke (`lastStepWasStroke`) and a paint tool is in hand; the App captures it (`ToolSlotHost`, `app/usePaintRecall.ts`) | pick the tool, then load its brush into that tool and set the colour |

`command` and `tool` are Action Bar 2's (docs/design/action-bar-2.md).
The data model (schema 2.10.0), the capture, the board's replay, the cell
the board's Cmd+Alt+# and the tool bind after a stroke are in. The editors'
bars (phase 4) are not yet: a board press on a non-board command, or on a
tool with no `toolSlots` host, hands it to the optional `onRecallReplay`.

Recall **switches the active tool to match** the slot. `Cmd+#` capture is
**active-tool-driven** (audit stage 2): a brush-using tool (Brush / Smudge /
Erase) captures its active brush (a library brush by its `assetRef`); the Lasso
tool or a live lasso captures the lasso; otherwise the node selection. Colors
stay drag-only. **`Shift+#` adds** to a slot (StarCraft's add-to-group): a node
group merges ids, a lasso unions shapes (exact while the added lasso only
replaces or unions; one that subtracts replaces the slot), anything else is
replaced. Every slot edit (assign, add, drop, Clear) is **one undo step** in the
graph's `ActionLog`. It writes the bar of the board mounted when it is undone
or redone (#823), which is always the level it was made at: a step applies only
at its own level, and a document switch empties the history. An assign
**pulses** the chip with an accent glow, distinct from the recall flash. The bar
draws **all ten cells** (Action Bar 2), the empty ones as faint
wells, so a slot never moves and an empty one shows where a bind can go.
**Bound or not, one rule**: down by
default, and the pointer resting at the bottom raises it, ten empty cells when
nothing is bound. This replaces the 2026-10-17 rule "nothing bound, no bar",
whose reason was an always-up bar covering the board's bottom edge and eating
clicks: a bar that is down takes no clicks, so the reason is gone. A group's or
a lasso's repeat press zooms to fit it.
**Right-click a chip and pick "Clear"** to empty a slot. A brush slot
holding the **active brush** gets a subtle accent background wash; the highlight
follows whichever brush-using tool (Brush / Smudge / Erase) is active and its own
current preset. Recalling any slot (click or number key) **flashes** the whole
chip bright for an instant, as trigger feedback.

**A cell is a 44 pt square** (the mock's 80 x 62 pt cells
made an 816 x 78 pt slab), a 40 pt rounded tile 4 pt from the next, so the
bar is 448 x 52 pt, about a toolbar's height. Hover, press, the drop target,
the active-brush wash and the recall flash fill the tile; an empty cell is a
well (`overlay.actionBarWell` with a hairline, `actionBarWellBorder`), so
the bar reads as ten slots with nothing bound. The key is a plain digit in
the top left corner, as a game's action bar has it; the middle is what the
slot holds (a command's or tool's icon from `slotIcons.ts`, a group's
silhouette, a lasso's outline, a brush's stroke, a colour's swatch); a
group's live count sits at the top right and a command's main parameter
along the bottom, in the accent (`overlay.actionBarAccentText`, AA on the
tile), a colour parameter (Fill's) as a bar in that colour. A long parameter
ends in an ellipsis. The name (the command, the tool, the brush the ref
names, read from the library at render so a rename follows, a colour's hex)
is the tooltip's. Pinned in `js/tests/action-bar-cells.test.tsx`.

**The bar rises from the window's bottom edge** (`reveal.ts` holds the rules
and numbers, `useBarReveal.ts` the timers). Down, the pill sits below the
window, translated by its height, so nothing of it is drawn and it takes no
clicks; the container keeps its place, so the board never shifts and the zones
hold still. It rises (160 ms) when the pointer stays 120 ms in the reveal zone,
the window's bottom 24 pt across the bar and 120 pt either side, so a sweep
past the bottom does not flash it. Up, the bar's rect grown by 48 pt (and
everything below it) holds it; it falls 400 ms after the pointer leaves, over
200 ms. It also stays up during a colour or brush drag (its drop targets), with
its own context menu open, 800 ms after a bind (the assign pulse), and 900 ms
after a recall (a digit peeks, the slot flashing), then falls unless the
pointer is near. A press that does nothing says why above the bar for
the peek (`ActionBarTrigger.refusal`, drawn with `NoticeBubble`): a refused
replay ("Flip Horizontal needs a selected Image node.") or a bind with
nothing to bind ("Move node can't be replayed. ⌘⌥5 binds a command such as
Align Left."); the press peeks the bar, so the notice sits above it, and the
next press that does something takes it down. A drag that reaches the bottom
does not raise the bar under the pointer (`ActionBarPointer.pressed`); a rest
there after the release does. Over a timeline docked at the bottom an
editor passes `revealZone={REVEAL.edgeZone}` (the window's last 6 pt, under
the last row's keys) and `heldDown` while a scrub or key drag is under way,
so working on the bottom row never raises the bar over it (pinned in
`js/tests/action-bar-scene.test.tsx`). Pinned in
`js/tests/action-bar-board-commands.test.tsx`. NodeGraph feeds it the pointer
from its capture-phase move and its leave (`createActionBarPointerFeed`); an
internal drag reports through `subscribeDragMove`. The bar renders only when
it rises or falls. Without a `pointerFeed` (examples) it is always up. Pinned
in `js/tests/action-bar-look.test.tsx`; tests raise it with `raiseActionBar()`
(`js/tests/node-graph-utils.ts`).

**Chips describe the live board** (audit stage 1, docs/ux/action-bar-audit.md).
A node-group chip draws the group's **silhouette** (its members' boxes, fitted
into the chip) with a **live count** badge; a lasso chip draws its selection's
outline. NodeGraph computes each group's `NodeGroupSlotView` from the live
nodes / connections / strokes (`nodeGroupView`) and passes `nodeGroupViews`;
the bar never reads graph state. A group whose members are all gone is dimmed
(not cleared: undo can bring them back), and its recall does nothing, so it does
not flash. Every chip has a tooltip saying what it holds. On a colour chip the
key digit sits on the tile in its corner, clear of the swatch, since no single
ink clears AA on every swatch.

## Persistence (per graph, and per editor)

**Editors** (Action Bar 2): one bar per kind of editor per document, shared by
every node that opens it, in `DocumentWorkspace.viewBars[view]`
(`ActionBarView`: `mesh`, `skeleton`, `scene`). `createViewBarStore`
(`viewBarStore.ts`) reads and writes one view's bar through the document
handle and records each edit as one `action-bar-slot` step on the log the
editor shares with the board. `viewActionBar` / `withViewActionBar` read and
replace a bar; an emptied bar leaves no `viewBars` behind. Asset
reachability walks every view bar. Boards:

There is no shared per-graph store. The bar follows the existing root-vs-subgraph
split:

- **Main Board (root graph):** `DocumentWorkspace.actionBar` (`js/src/document/types.ts`).
- **Subgraphs:** `SubgraphInternalGraph.actionBar`, stored in the `node.subgraph`
  sidecar alongside `layout` (`js/src/node-graph/graph-container.ts`). Carried
  through `runtimeGraphToSubgraph` / `commitSubgraph`; read back with
  `getSubgraphActionBar`.
- **Runtime navigation:** the App tracks the active level's live bar in a ref
  and seeds NodeGraph per mount (`app/App.tsx`). Each `SubgraphFrame` captures its
  level's bar on descent; `commitFramesWithActionBars` folds every level's bar
  into the right sidecar on exit / save (`reconstructRootGraph`).

`slots` is always a fixed length of `ACTION_BAR_SLOT_COUNT` (10); `null` = empty.
Index `0..8` maps to keys `"1".."9"`, index `9` to `"0"` (see
`slotKeyLabel`). Those are the defaults of `actionBar.recall.<i>`: a slot's
keycap shows that command's live chord, so a remap moves it and a disabled
Recall shows none. Use `normalizeActionBar` on the load path so a corrupt
slot never blocks document load.

## Files

- `types.ts`: the types. The slot shapes (`ActionBarData`, `ActionBarSlot`, the
  four slot kinds) are persisted document data, so they live in
  `document/types.ts`; `types.ts` re-exports them (#926 A3).
- `slots.ts`: the slot model (`ACTION_BAR_SLOT_COUNT`, `createEmptyActionBar`,
  `slotKeyLabel`, `isActionBarSlot`, `normalizeActionBar`,
  `isActionBarEmpty`, `liveNodeGroup`, `isNodeGroupEmpty`). `liveNodeGroup` filters
  stale ids lazily on recall so a group survives delete + undo.
- `ActionBar.tsx`: the bar UI (`ActionBar`, `ActionBarProps`); chips, drop targets, recall flash, tooltips.
- `slotView.ts`: pure chip views from the live board: `nodeGroupView`, `silhouettePath`, `lassoOutlinePath`. Structural inputs only, so it never imports node-graph.
- `InternalDragGhost.tsx`: cursor ghost rendered during an internal brush/color drag.
- `pointerFeed.ts`: `createActionBarPointerFeed`, the board's pointer for show-on-approach.
- `reveal.ts`: `REVEAL` (the design's numbers), the reveal and hold zones.
- `useBarReveal.ts`: `useBarReveal`, whether the bar is up: the dwell, the fall, and what holds it.
- `useViewBar.ts`: `useViewBar`, an editor's bar: recall, Cmd+digit, Shift+digit, Cmd+Alt+digit, and the refusals.
- `useEditorBarPointer.ts`: `useEditorBarPointer`, an editor bar's pointer: the editor root's capture move and leave feed the bar, where the pointer last was (a menu opens there), and how far up the raised bar reaches in a narrow editor. The 3D, Skeleton and Scene editors use it.
- `viewBarStore.ts`: `createViewBarStore`, an editor's bar in `workspace.viewBars` with undo.
- `commandMemory.ts`: `commandMemoryFor(log)`, the last command per view. Each command is noted with the undo step it made, and the last is the newest whose step is still applied, so it follows undo and redo. The board notes its commands in `node-graph/boardCommands.ts`, the 3D editor in `mesh-editor/meshCommands.ts`, the Scene editor in `scene-editor/sceneCommands.ts`. `lastStepWasStroke(log)`: after a stroke Cmd+Alt+# binds the tool, not a command.
- `slotCommands.ts`: `SlotCommandsProvider`, `useSlotCommands`: the App's `SlotCommandHost` for a slot command the board does not run (an extension's, `extension:<id>`): `replay` runs it, `unavailable` dims its chip and is the press's refusal.
- Hooks live in `node-graph/hooks/` (`useActionBar`, `useActionBarSession`), not here.

## Dependencies

- `../lasso`: `Selection` (the `lasso` slot payload), type-only.
- `../assets`: `AssetRef` (the `brush` slot payload via the Omni Library), type-only.
- `../actions`: `ActionLog` and `Action` (a view bar's undo steps, a command's step), type-only.
- `../document`: the slot shapes and `DocumentWorkspace`, type-only.

## Status

- **Phase 0 (done):** this shape file + persistence fields + subgraph conversion plumbing.
- **Phase 1 (done):** `useActionBar` (`node-graph/hooks/`) + `ActionBar.tsx`; node-group
  parity (replaces the old selection-group hooks); schema `2.4.0` migration that
  folds `DocumentWorkspace.selectionGroups` into `actionBar`; **per-graph bars in
  subgraphs** (the old subgraph gate is gone, each level carries its own bar).
  The recall/assign **keys** (digits + Cmd+digits) are registry-backed commands
  (`actionBar.recall.*` / `actionBar.assign.*` in `commands/app-commands.ts`),
  reaching the active graph via `GraphCommandBridge.recallActionBarSlot` /
  `assignActionBarSlot`, so they are listed + rebindable in Settings rather than
  hardcoded in a hook.
- **Phase 2 (done):** color slots + the reusable internal drag-and-drop substrate
  (`js/src/context/InternalDragContext.tsx`). The Paint-toolbar swatch is a drag
  source; the bar reveals empty slots + accepts a color drop; recall sets the
  active paint tool's color (activating Brush if none is active). Bare digits are
  claimed globally (recall works while painting).
- **Phase 3 (done):** lasso slots. `Cmd+#` captures the live lasso when the Lasso
  tool is active; recall restores the world-space selection + switches to the
  Lasso tool, and a repeat press zooms to fit it (AB-13; it recentered at the
  default zoom before stage 3).
- **Phase 4 (done):** brush slots. Drag a brush from the Brush picker dropdown onto
  the bar (picker items are `View` drag sources); recall picks the preset
  (activating Brush if no paint tool is active); a cursor ghost (`InternalDragGhost`)
  shows the brush thumbnail mid-drag; the *stored chip* renders the resolved stroke
  thumbnail (`GraphContentArea.tsx` threads a stable `resolveBrushThumbnail` preset-id →
  `getBrushThumbnail` resolver down to the chip; a `ui-brush` icon is the fallback
  when nothing resolves). Asset-reachability (`document/assetReachability.ts`) walks
  the root `workspace.actionBar` + each subgraph sidecar bar so a brush slot's
  doc-embedded `assetRef` survives `gcOrphanAssets` (`node:*` presets are reachable
  via their node; builtin shape blobs are bundled, not in the doc BlobStore).
- **Phase 5 (done, #259):** Omni Menu items (nodes + image/subgraph assets +
  brushes) are drag sources; dropping on the Board instantiates at the cursor's
  world position (the Board is the InternalDrag substrate's bounds-less *fallback*
  drop zone). An Omni-Library brush can additionally drop onto the bar to fill a
  slot by `assetRef`; recall resolves it (`embedded` uses its `node:<id>` preset;
  cross-library `mal`/`userLib` go through `handleRecallBrushAsset` (`GraphContentArea.tsx`), which
  resolves the library brush to settings + shape and applies it). The chip
  thumbnail resolver also takes an `assetRef` and renders the same silhouette via
  `brushNodeToPreset` + `getBrushThumbnail`.
  - **Portability (#273):** an `embedded` slot names a brush node on this board and a
    `mal` slot resolves on any install (MAL ships with the app). A **`userLib`** ref
    is per-machine, so a User Library brush is copied into the document when it
    fills a slot (a drop, Cmd+#, Shift+#, or a tool slot's brush bound by
    Cmd+Alt+# after a stroke; all pass through `recordSlotEdit`):
    `node-graph/portableBrushSlot.ts`, one builder for both kinds, builds the
    brush's `snapshot` (the brush's
    params plus its shape / grain refs) with the Board-drop cloner
    (`cloneBrushWithDeps`), and the host copies the texture bytes into the doc's
    BlobStore. No nodes land on the board. Recall and the chip draw the snapshot
    (`brush-library` `resolveSlotBrush`), falling back to the live library when a
    snapshot texture is missing (a subgraph pasted into another document). The
    snapshot's `assets/` refs are pinned by assetReachability's string walk. The
    `assetRef` stays as the slot's identity (active-brush highlight). With no
    writable doc handle the bare ref is stored, as before. Pinned end to end in
    `js/tests/action-bar-portable-brush.test.tsx` (save, remove the library,
    reopen, recall).

See #256 and #259.
