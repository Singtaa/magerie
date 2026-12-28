// The recorder's command registry (gap J).
//
// The harness used to mount `new CommandRegistry<{}>()` with a `getContext`
// returning `{}`. That is not a small omission: `KeybindingsProvider`
// initialises its keybindings from `registry.getAll()`, so an empty registry
// means NO keybinding exists for any command shortcut. Every tool letter and
// app combo - B, L, V, E, H, J, O, R, T, Cmd+T, Cmd+G, Cmd+Shift+T - is a
// command registration in `js/src/commands/app-commands.ts`, so all of them
// were delivered to the app and received by nothing.
//
// That is why gap A (the `key` step) unblocked none of the seven clips the
// shot list credited to it: the keystroke was never the missing piece.
//
// Pinned both ways in js/tests/video-recorder-commands.test.tsx.

import { CommandRegistry, registerAppCommands } from "../../src/commands"
import { selectedDesignToolFor, effectiveDesignToolFor } from "../../src/app"
import type { AppCommandContext } from "../../src/commands"
import type { ActiveTool } from "../../src/document"
import type { ToolMode, GraphCommandBridge } from "../../src/node-graph"
import type { DesignTool } from "../../src/components"

/** What the Stage has to hand the commands. Deliberately small: a shot drives
 *  the app, so the context is the app's own state setters, not a shadow copy
 *  of them. */
export interface RecorderCommandApi {
    setActiveTool: (t: ActiveTool) => void
    toggleLassoTransform: () => void
    bridge: () => GraphCommandBridge | null
    /** `]` / `[`. The recorder OWNS the brush (it arms one per paint step), so
     *  unlike the app-shell commands this is something the harness can serve
     *  honestly. The step rule is the app's own `nextBrushSize`, not a number
     *  the recorder picked. */
    nudgeBrushSize: (dir: 1 | -1) => void
}

/** The SAME registry the app builds (`js/src/index.tsx` does exactly this).
 *  Built here rather than imported so a take cannot be polluted by another
 *  suite's registrations. */
export function createRecorderRegistry(): CommandRegistry<AppCommandContext> {
    const registry = new CommandRegistry<AppCommandContext>()
    registerAppCommands(registry)
    return registry
}

/** ToolMode is the NodeGraph prop; ActiveTool is what the app actually holds.
 *  `select` is `pointer` - the one name that differs, and the one that would
 *  silently no-op if it were passed through unmapped. */
export function activeToolFor(mode: ToolMode): ActiveTool {
    return mode === "select" ? "pointer" : mode
}

/** The GraphContentArea derivation, reproduced because the recorder does not
 *  mount GraphContentArea. Kept in one place so a shot and the app agree on
 *  what "the lasso tool is active" means. */
export function toolModeFor(tool: ActiveTool): ToolMode {
    return tool === "brush" || tool === "smudge" || tool === "eraser"
        || tool === "clone" || tool === "heal" || tool === "spot"
        ? tool
        : "select"
}

/** Design tool, by the APP's own rule (app/designTool.ts), not a copy of it.
 *  The copy that lived here mapped Pointer to null and Laser to "laser"
 *  where the app gives "pointer" and "laser-pointer"; with null, a take's
 *  `V` left vector members non-interactive and VectorEditOverlay off, so a
 *  click on an ellipse selected the Frame node (seen in `frames`). */
export function designToolFor(tool: ActiveTool): DesignTool | null {
    return effectiveDesignToolFor(toolModeFor(tool), selectedDesignToolFor(tool))
}

/** Context for the commands a recorded clip can reach. Tool switching, brush
 *  size, and the graph verbs the bridge already exposes; anything needing the
 *  app shell (TitleBar, the library, the code editor) stays absent on purpose
 *  rather than being stubbed into looking available.
 *
 *  `]` was the one that looked wired and was not: the command IS registered
 *  (gap J put the app's whole registry in), but its factory resolves
 *  `ctx.brushSizeUp`, so with the key absent from this object the keystroke
 *  arrived, found its binding, and ran nothing. A registry entry is not a
 *  working shortcut until the context serves its handler. */
export function recorderCommandContext(api: RecorderCommandApi): AppCommandContext {
    const b = () => api.bridge()
    return {
        setToolSelect: () => api.setActiveTool("pointer"),
        setToolBrush: () => api.setActiveTool("brush"),
        setToolErase: () => api.setActiveTool("eraser"),
        setToolSmudge: () => api.setActiveTool("smudge"),
        setToolClone: () => api.setActiveTool("clone"),
        setToolHeal: () => api.setActiveTool("heal"),
        setToolSpot: () => api.setActiveTool("spot"),
        setToolPen: () => api.setActiveTool("pen"),
        setToolLaser: () => api.setActiveTool("laser"),
        setToolLasso: () => api.setActiveTool("lasso"),
        setToolPath: () => api.setActiveTool("path"),
        setToolRect: () => api.setActiveTool("rect"),
        setToolEllipse: () => api.setActiveTool("ellipse"),
        setToolLine: () => api.setActiveTool("line"),
        setToolText: () => api.setActiveTool("text"),
        toggleLassoTransform: () => api.toggleLassoTransform(),
        brushSizeUp: () => api.nudgeBrushSize(1),
        brushSizeDown: () => api.nudgeBrushSize(-1),
        graphSelectAll: () => b()?.selectAll(),
        graphDelete: () => b()?.deleteSelected(),
        graphCopy: () => b()?.copy(),
        graphCut: () => b()?.cut(),
        graphPaste: () => b()?.paste(),
        graphZoomToFit: () => b()?.zoomToFit(),
        graphOpenOmniNodes: () => b()?.openOmniNodes(),
        graphOpenLibrary: () => b()?.openLibrary(),
        graphCancel: () => b()?.cancel(),
        graphRenameSelected: () => b()?.renameSelected(),
        graphConvertToSubgraph: () => b()?.convertSelectionToSubgraph(),
        graphExportOpenPorts: () => b()?.exportOpenPorts(),
        graphToggleShowHidden: () => b()?.toggleShowHidden(),
        // The `enabled` gates, read the way App builds them: a command whose
        // gate is false does not run on its key. A take always holds a brush
        // (a Shot's `brush` defaults), so the brush tools are live.
        hasAnyBrushPreset: true,
        hasNodeSelection: b()?.hasSelection() ?? false,
        hasDeletableSelection: b()?.hasDeletableSelection() ?? false,
        hasMemberSelection: b()?.hasMemberSelection() ?? false,
    } as AppCommandContext
}
