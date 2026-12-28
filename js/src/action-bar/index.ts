// Action Bar module: a per-graph 10-slot hotkey bar (nodes / color /
// lasso / brush). Entry point: re-exports only, no implementation.
//
// See ./README.md and #256 for the design. Phase 0 ships the type
// surface + persistence plumbing; the UI, hooks, and drag-and-drop land in
// later phases.

export {
    ACTION_BAR_SLOT_COUNT,
    viewActionBar,
    withViewActionBar,
    createEmptyActionBar,
    slotKeyLabel,
    isActionBarSlot,
    normalizeActionBar,
    isActionBarEmpty,
    liveNodeGroup,
    isNodeGroupEmpty,
} from "./slots"

export type { ActionBarData, ActionBarSlot, ActionBarSlotKind, ActionBarView, CommandView, CommandNeeds, ReplayableCommand, CommandSlot, ToolSlot, NodeGroupSlot, ColorSlot, LassoSlot, BrushSlot, BrushSlotSnapshot, SlotRect, NodeGroupSlotView, SlotViewNode, SlotViewStroke, ActionBarPointer, ActionBarPointerFeed, ActionBarPointerSource, ViewBarStore, ViewBarStoreOptions, CommandMemory, ToolSlotHost, ActionBarTrigger, ViewBarKeys, UseViewBarOptions, ViewBar, EditorBarPointer, EditorBarPointerOptions, SlotCommandHost } from "./types"

export { nodeGroupView, silhouettePath, lassoOutlinePath } from "./slotView"

export { ActionBar } from "./ActionBar"
export { createActionBarPointerFeed } from "./pointerFeed"
export type { ActionBarProps } from "./ActionBar"

export { InternalDragGhost } from "./InternalDragGhost"

export { createViewBarStore } from "./viewBarStore"
export { useViewBar } from "./useViewBar"
export { useEditorBarPointer } from "./useEditorBarPointer"
export { REVEAL } from "./reveal"
export { commandMemoryFor, lastStepWasStroke, bindRefusal } from "./commandMemory"
export { SlotCommandsProvider, useSlotCommands } from "./slotCommands"
