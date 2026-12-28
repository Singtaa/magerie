// Every keyboard-shortcut command in the app. Each is fire-and-forget: it
// calls a context callback that does the work. Undo lives in ActionLog.

import type { CommandRegistry } from "./CommandRegistry"
import type { CommandJSON, CommandRegistration, AppCommandContext, CommandScope } from "./types"
import { generateCommandId } from "./createCommand"
import { isWindowsPlatform } from "../utils"

export const CMD = {
    NEW_DOCUMENT: "app.newDocument",
    OPEN_DOCUMENT: "app.openDocument",
    CLOSE_TAB: "app.closeTab",
    SAVE_DOCUMENT: "app.saveDocument",
    SAVE_DOCUMENT_AS: "app.saveDocumentAs",
    SHOW_DOCUMENT_IN_FOLDER: "app.showDocumentInFolder",
    OPEN_SETTINGS: "app.openSettings",
    CONNECT_CLAUDE_CODE: "app.connectClaudeCode",
    DISCONNECT_CLAUDE_CODE: "app.disconnectClaudeCode",
    CONNECT_CODEX: "app.connectCodex",
    DISCONNECT_CODEX: "app.disconnectCodex",
    REMOVE_COMMAND: "app.removeCommand",
    SEND_FEEDBACK: "app.sendFeedback",
    GRAPH_UNDO: "graph.undo",
    GRAPH_REDO: "graph.redo",
    GRAPH_DELETE: "graph.delete",
    GRAPH_SELECT_ALL: "graph.selectAll",
    GRAPH_COPY: "graph.copy",
    GRAPH_CUT: "graph.cut",
    GRAPH_PASTE: "graph.paste",
    GRAPH_PASTE_AS_TEXT: "graph.pasteAsText",
    GRAPH_ZOOM_TO_FIT: "graph.zoomToFit",
    GRAPH_OPEN_OMNI_NODES: "graph.openOmniNodes",
    GRAPH_OPEN_LIBRARY: "graph.openLibrary",
    GRAPH_CANCEL: "graph.cancel",
    GRAPH_TOGGLE_MINIMAL: "graph.toggleMinimal",
    GRAPH_TOGGLE_SHOW_HIDDEN: "graph.toggleShowHidden",
    GRAPH_TOGGLE_RULERS: "graph.toggleRulers",
    GRAPH_TOGGLE_PIXEL_GRID: "graph.togglePixelGrid",
    GRAPH_REFRESH_WEBPAGES: "graph.refreshWebpages",
    VIEW_HIDE_UI: "view.hideUI",
    GRAPH_RENAME_SELECTED: "graph.renameSelected",
    GRAPH_CONVERT_TO_SUBGRAPH: "graph.convertToSubgraph",
    GRAPH_EXPORT_OPEN_PORTS: "graph.exportOpenPorts",
    INVERT_SELECTION: "graph.invertSelection",
    TOGGLE_HISTORY: "graph.toggleHistory",
    TOOL_SELECT: "tool.select",
    TOOL_BRUSH: "tool.brush",
    TOOL_ERASE: "tool.erase",
    TOOL_SMUDGE: "tool.smudge",
    TOOL_CLONE: "tool.clone",
    TOOL_HEAL: "tool.heal",
    TOOL_SPOT: "tool.spot",
    TOOL_PEN: "tool.pen",
    TOOL_LASER: "tool.laser",
    TOOL_LASSO: "tool.lasso",
    TOOL_PATH: "tool.path",
    TOOL_RECT: "tool.rect",
    TOOL_ELLIPSE: "tool.ellipse",
    TOOL_POLYGON: "tool.polygon",
    TOOL_STAR: "tool.star",
    TOOL_PEN_PATH: "tool.pen-path",
    TOOL_LINE: "tool.line",
    TOOL_ARROW: "tool.arrow",
    TOOL_TEXT: "tool.text",
    TOOL_TRANSFORM: "tool.transform",
    TOOL_EYEDROPPER: "tool.eyedropper",
    TOOL_COLOR_PICKER: "tool.colorPicker",
    BRUSH_SIZE_UP: "brush.sizeUp",
    BRUSH_SIZE_DOWN: "brush.sizeDown",
    // Kept so persisted keybindings that name them still resolve; no command
    // is registered for them.
    BRUSH_QUICK_1: "brush.quick1",
    BRUSH_QUICK_2: "brush.quick2",
    BRUSH_QUICK_3: "brush.quick3",
    BRUSH_QUICK_4: "brush.quick4",
    BRUSH_QUICK_5: "brush.quick5",
    BRUSH_QUICK_6: "brush.quick6",
    BRUSH_QUICK_7: "brush.quick7",
    BRUSH_QUICK_8: "brush.quick8",
    IMAGE_ZOOM_TO_FIT: "image.zoomToFit",
    IMAGE_FIT_RATIO: "image.fitRatio",
    IMAGE_REAL_SIZE: "image.realSize",
    ALIGN_LEFT: "frame.alignLeft",
    ALIGN_HCENTER: "frame.alignHorizontalCenter",
    ALIGN_RIGHT: "frame.alignRight",
    ALIGN_TOP: "frame.alignTop",
    ALIGN_VCENTER: "frame.alignVerticalCenter",
    ALIGN_BOTTOM: "frame.alignBottom",
    DISTRIBUTE_H: "frame.distributeHorizontal",
    DISTRIBUTE_V: "frame.distributeVertical",
    TIDY_UP: "frame.tidyUp",
    // The title bar menu's and the Mac app menu's items, commands so the
    // Omni menu finds them. The ids are the Mac menu's own.
    ABOUT: "app.about",
    OPEN_USER_LIBRARY: "app.openUserLibrary",
    IMPORT_AS_SUBGRAPH: "app.importAsSubgraph",
} as const

/** `undo` always fails: the systems behind the callbacks own undo. */
function fireAndForget(
    type: string,
    label: string,
    getAction: (ctx: AppCommandContext) => (() => void) | undefined,
): (json: CommandJSON) => {
    id: string
    type: string
    label: string
    execute: (ctx: AppCommandContext) => { success: boolean }
    undo: () => { success: boolean; error: string }
} {
    return (_json: CommandJSON) => ({
        id: generateCommandId(),
        type,
        label,
        execute: (ctx: AppCommandContext) => {
            const action = getAction(ctx)
            if (!action) return { success: false }
            action()
            return { success: true }
        },
        undo: () => ({ success: false, error: "Not undoable" }),
    })
}

/** Like fireAndForget, but the action reports whether it did anything: a
 *  false declines the command (CommandResult.declined), so its key passes on
 *  to the focused element. */
function fireOrDecline(
    type: string,
    label: string,
    getAction: (ctx: AppCommandContext) => (() => boolean) | undefined,
): (json: CommandJSON) => {
    id: string
    type: string
    label: string
    execute: (ctx: AppCommandContext) => { success: boolean; declined?: boolean }
    undo: () => { success: boolean; error: string }
} {
    return (_json: CommandJSON) => ({
        id: generateCommandId(),
        type,
        label,
        execute: (ctx: AppCommandContext) => {
            const action = getAction(ctx)
            if (!action) return { success: false }
            return action() ? { success: true } : { success: false, declined: true }
        },
        undo: () => ({ success: false, error: "Not undoable" }),
    })
}

/** An agent's Connect / Disconnect: the Mac app menu's items run these, and
 *  on Windows, with no app menu, they are found by name. */
function agentConnectCommand(
    type: string,
    label: string,
    action: "connect" | "disconnect",
    agent: "claudeCode" | "codex",
): CommandRegistration<AppCommandContext> {
    return {
        type,
        label,
        category: "Integrations",
        factory: fireAndForget(type, label, (ctx) => ctx.connectAgent && (() => ctx.connectAgent!(action, agent))),
    }
}

/** The OS's own name for its file browser. */
const SHOW_IN_FOLDER_LABEL = isWindowsPlatform() ? "Show in Explorer" : "Show in Finder"

const APP_COMMANDS: CommandRegistration<AppCommandContext>[] = [
    // File
    // New / Open / Save / Save As / Close are not rebindable: the platform owns
    // the chords. macOS: the native menu bar (NSDocumentController /
    // NSDocument) fires them. Windows: a fixed handler in WinMain.cpp
    // dispatches the same chords (New / Open / Save through the menu-command
    // bridge, Close via SC_CLOSE). So each has a read-only `systemShortcut`
    // (display and reserved-chord flagging) and NO JS key, which would fire
    // twice or be shadowed. The commands still back the TitleBar "..." menu.
    {
        type: CMD.NEW_DOCUMENT,
        label: "New Document",
        keywords: ["new file", "blank board", "start over"],
        category: "File",
        systemShortcut: "Cmd+N",
        factory: fireAndForget(CMD.NEW_DOCUMENT, "New Document", (ctx) => ctx.newDocument),
    },
    {
        type: CMD.OPEN_DOCUMENT,
        label: "Open…",
        keywords: ["load", "open file"],
        category: "File",
        systemShortcut: "Cmd+O",
        factory: fireAndForget(CMD.OPEN_DOCUMENT, "Open…", (ctx) => ctx.openDocument),
    },
    {
        type: CMD.SAVE_DOCUMENT,
        label: "Save",
        keywords: ["store", "write file"],
        category: "File",
        systemShortcut: "Cmd+S",
        factory: fireAndForget(CMD.SAVE_DOCUMENT, "Save", (ctx) => ctx.saveDocument),
    },
    {
        type: CMD.SAVE_DOCUMENT_AS,
        label: "Save As…",
        keywords: ["save a copy", "duplicate file"],
        category: "File",
        systemShortcut: "Cmd+Shift+S",
        factory: fireAndForget(CMD.SAVE_DOCUMENT_AS, "Save As…", (ctx) => ctx.saveDocumentAs),
    },
    {
        // The board's .mage selected in its folder (the title bar menu has it
        // too). Off while untitled: there is no file yet.
        type: CMD.SHOW_DOCUMENT_IN_FOLDER,
        label: SHOW_IN_FOLDER_LABEL,
        keywords: ["reveal", "where is it saved", "file location", "open folder", "finder", "explorer"],
        category: "File",
        enabled: (ctx) => !!ctx.showDocumentInFolder,
        factory: fireAndForget(CMD.SHOW_DOCUMENT_IN_FOLDER, SHOW_IN_FOLDER_LABEL, (ctx) => ctx.showDocumentInFolder),
    },
    {
        // One window is one document, with no in-app tabs, so Cmd+W closes the
        // window; the label matches the native menu.
        type: CMD.CLOSE_TAB,
        label: "Close Window",
        category: "File",
        systemShortcut: "Cmd+W",
        factory: fireAndForget(CMD.CLOSE_TAB, "Close Window", (ctx) => ctx.closeActiveTab),
    },
    // The title bar menu's items with no key, so the Omni menu finds them
    // (hide the UI, but find anything by searching).
    {
        type: CMD.OPEN_USER_LIBRARY,
        label: "Open User Library…",
        category: "File",
        keywords: ["my library", "library folder", "saved assets"],
        factory: fireAndForget(CMD.OPEN_USER_LIBRARY, "Open User Library…", (ctx) => ctx.openUserLibrary),
    },
    {
        type: CMD.IMPORT_AS_SUBGRAPH,
        label: "Import .mage as Subgraph…",
        category: "File",
        keywords: ["import", "insert file", "place document", "merge document"],
        factory: fireAndForget(CMD.IMPORT_AS_SUBGRAPH, "Import .mage as Subgraph…", (ctx) => ctx.importAsSubgraph),
    },
    {
        type: CMD.ABOUT,
        label: "About Magerie",
        category: "Help",
        keywords: ["version", "license", "credits"],
        factory: fireAndForget(CMD.ABOUT, "About Magerie", (ctx) => ctx.showAbout),
    },

    // Edit (graph-scoped)
    {
        type: CMD.GRAPH_UNDO,
        label: "Undo",
        keywords: ["revert", "go back", "step back"],
        shortcut: "Cmd+Z",
        category: "Edit",
        scope: "board",
        factory: fireAndForget(CMD.GRAPH_UNDO, "Undo", (ctx) => ctx.graphUndo),
        menuEnabled: (ctx) => ctx.graphUndoState?.().canUndo === true,
    },
    {
        type: CMD.GRAPH_REDO,
        label: "Redo",
        keywords: ["again", "step forward"],
        shortcut: "Cmd+Shift+Z",
        category: "Edit",
        scope: "board",
        factory: fireAndForget(CMD.GRAPH_REDO, "Redo", (ctx) => ctx.graphRedo),
        menuEnabled: (ctx) => ctx.graphUndoState?.().canRedo === true,
    },
    {
        // A fixed key: it deletes the selected nodes OR the lasso selection (a
        // separate hardcoded handler in NodeGraph). Rebinding this half alone
        // would split the key, so it is hidden from the Shortcuts page.
        type: CMD.GRAPH_DELETE,
        label: "Delete Selected",
        shortcut: "Delete",
        category: "Edit",
        scope: "board",
        hiddenFromShortcuts: true,
        factory: fireAndForget(CMD.GRAPH_DELETE, "Delete Selected", (ctx) => ctx.graphDelete),
        enabled: (ctx) => !!ctx.hasDeletableSelection,
    },
    {
        type: CMD.GRAPH_SELECT_ALL,
        label: "Select All",
        keywords: ["everything"],
        shortcut: "Cmd+A",
        category: "Edit",
        scope: "board",
        factory: fireAndForget(CMD.GRAPH_SELECT_ALL, "Select All", (ctx) => ctx.graphSelectAll),
    },
    {
        // The handler gates itself (no live lasso, or not fully inside Image
        // nodes, is a no-op), so no `enabled` predicate.
        type: CMD.INVERT_SELECTION,
        label: "Invert Selection",
        shortcut: "Cmd+Shift+I",
        category: "Edit",
        scope: "board",
        factory: fireAndForget(CMD.INVERT_SELECTION, "Invert Selection", (ctx) => ctx.invertLassoSelection),
    },
    {
        // Cmd+C / X / V are fixed keys like Delete and Escape: nodes here, text
        // through TextInput's own clipboard handler when a field has focus.
        // Rebinding would split each key, so they are hidden from the Shortcuts
        // page. Select All (Cmd+A) has the same split and stays visible by
        // product decision.
        type: CMD.GRAPH_COPY,
        label: "Copy Nodes",
        shortcut: "Cmd+C",
        category: "Edit",
        scope: "board",
        hiddenFromShortcuts: true,
        factory: fireAndForget(CMD.GRAPH_COPY, "Copy Nodes", (ctx) => ctx.graphCopy),
        // A live lasso enables copy and cut too: the bridge routes them to the
        // pixel clipboard. Otherwise the key is dead with the ants up over an
        // unselected node.
        enabled: (ctx) => !!ctx.hasNodeSelection || !!ctx.hasLassoSelection || !!ctx.hasMemberSelection,
    },
    {
        type: CMD.GRAPH_CUT,
        label: "Cut Nodes",
        shortcut: "Cmd+X",
        category: "Edit",
        scope: "board",
        hiddenFromShortcuts: true,
        factory: fireAndForget(CMD.GRAPH_CUT, "Cut Nodes", (ctx) => ctx.graphCut),
        enabled: (ctx) => !!ctx.hasNodeSelection || !!ctx.hasLassoSelection || !!ctx.hasMemberSelection,
    },
    {
        type: CMD.GRAPH_PASTE,
        label: "Paste Nodes",
        shortcut: "Cmd+V",
        category: "Edit",
        scope: "board",
        hiddenFromShortcuts: true,
        factory: fireAndForget(CMD.GRAPH_PASTE, "Paste Nodes", (ctx) => ctx.graphPaste),
    },
    {
        // What every text app's Cmd+Shift+V is: the words, whatever else the
        // copy holds (a page address, a table, a file's name), as a Text node.
        type: CMD.GRAPH_PASTE_AS_TEXT,
        label: "Paste as Text",
        keywords: ["plain text"],
        shortcut: "Cmd+Shift+V",
        repeat: false,
        category: "Edit",
        scope: "board",
        factory: fireAndForget(CMD.GRAPH_PASTE_AS_TEXT, "Paste as Text", (ctx) => ctx.graphPasteAsText),
    },

    // Graph
    {
        type: CMD.GRAPH_OPEN_OMNI_NODES,
        label: "Add Node",
        shortcut: "Cmd+P",
        category: "Graph",
        scope: "board",
        factory: fireAndForget(CMD.GRAPH_OPEN_OMNI_NODES, "Add Node", (ctx) => ctx.graphOpenOmniNodes),
    },
    {
        // Opened now and then: its items are found by the Omni
        // search too, so it has no tab there.
        type: CMD.GRAPH_OPEN_LIBRARY,
        label: "Library",
        shortcut: "Shift+Tab",
        repeat: false,
        category: "Graph",
        keywords: ["assets", "brushes", "images", "subgraphs", "presets", "my library"],
        scope: "board",
        factory: fireAndForget(CMD.GRAPH_OPEN_LIBRARY, "Library", (ctx) => ctx.graphOpenLibrary),
    },
    {
        // A fixed key like Delete: many handlers dismiss on Escape (chat, color
        // picker, node rename, lasso transform, graph cancel) and this command
        // is only one, so rebinding it would split the key. Hidden from the
        // Shortcuts page.
        type: CMD.GRAPH_CANCEL,
        label: "Cancel",
        shortcut: "Escape",
        category: "Graph",
        scope: "board",
        hiddenFromShortcuts: true,
        // Declines when nothing was cancelled, so a node's popover or another
        // Escape handler up the focus chain still gets the key.
        factory: fireOrDecline(CMD.GRAPH_CANCEL, "Cancel", (ctx) => ctx.graphCancel),
    },
    {
        type: CMD.GRAPH_ZOOM_TO_FIT,
        label: "Frame Selection",
        keywords: ["zoom to selection", "zoom to fit", "center view", "focus"],
        shortcut: "F",
        category: "Graph",
        scope: "board",
        factory: fireAndForget(CMD.GRAPH_ZOOM_TO_FIT, "Frame Selection", (ctx) => ctx.graphZoomToFit),
    },
    {
        type: CMD.GRAPH_TOGGLE_MINIMAL,
        label: "Toggle Minimal Mode",
        keywords: ["collapse node", "compact", "shrink node"],
        shortcut: "X",
        repeat: false,
        category: "Graph",
        scope: "board",
        icon: "ui-minimal-toggle",
        factory: fireAndForget(CMD.GRAPH_TOGGLE_MINIMAL, "Toggle Minimal Mode", (ctx) => ctx.graphToggleMinimal),
        enabled: (ctx) => !!ctx.hasNodeSelection,
    },
    {
        // Shift+H, not H: H is the Healing Brush (#703).
        type: CMD.GRAPH_TOGGLE_SHOW_HIDDEN,
        label: "Show Hidden Nodes",
        keywords: ["reveal", "unhide"],
        shortcut: "Shift+H",
        repeat: false,
        category: "Graph",
        scope: "board",
        factory: fireAndForget(CMD.GRAPH_TOGGLE_SHOW_HIDDEN, "Show Hidden Nodes", (ctx) => ctx.graphToggleShowHidden),
    },
    {
        type: CMD.GRAPH_TOGGLE_RULERS,
        label: "Show Rulers",
        keywords: ["guides", "measure"],
        shortcut: "Shift+R",
        category: "Graph",
        scope: "board",
        factory: fireAndForget(CMD.GRAPH_TOGGLE_RULERS, "Show Rulers", (ctx) => ctx.graphToggleRulers),
    },
    {
        type: CMD.GRAPH_TOGGLE_PIXEL_GRID,
        label: "Show Pixel Grid",
        keywords: ["pixels", "grid"],
        shortcut: "Cmd+'",
        category: "Graph",
        scope: "board",
        factory: fireAndForget(CMD.GRAPH_TOGGLE_PIXEL_GRID, "Show Pixel Grid", (ctx) => ctx.graphTogglePixelGrid),
    },
    {
        type: CMD.GRAPH_REFRESH_WEBPAGES,
        label: "Refresh Web Pages",
        keywords: ["reload", "web page"],
        shortcut: "Cmd+Shift+R",
        repeat: false,
        category: "Graph",
        scope: "board",
        factory: fireAndForget(CMD.GRAPH_REFRESH_WEBPAGES, "Refresh Web Pages", (ctx) => ctx.graphRefreshWebpages),
    },
    {
        type: CMD.GRAPH_RENAME_SELECTED,
        label: "Rename Node",
        keywords: ["title", "name node"],
        shortcut: "F2",
        category: "Graph",
        scope: "board",
        factory: fireAndForget(CMD.GRAPH_RENAME_SELECTED, "Rename Node", (ctx) => ctx.graphRenameSelected),
        enabled: (ctx) => !!ctx.hasNodeSelection,
    },
    {
        type: CMD.GRAPH_CONVERT_TO_SUBGRAPH,
        label: "Convert to Subgraph",
        keywords: ["group", "nest", "combine nodes"],
        shortcut: "Cmd+G",
        category: "Graph",
        scope: "board",
        factory: fireAndForget(CMD.GRAPH_CONVERT_TO_SUBGRAPH, "Convert to Subgraph", (ctx) => ctx.graphConvertToSubgraph),
        enabled: (ctx) => !!ctx.hasNodeSelection,
    },
    {
        // Wired, exported interface primitives for every open primary port on
        // the selection (#471); inside a subgraph they become wrapper slots on
        // commit. Separate from Cmd+G so plain grouping never adds interface
        // nodes.
        type: CMD.GRAPH_EXPORT_OPEN_PORTS,
        label: "Export Open Ports",
        keywords: ["export", "expose ports", "interface", "publish inputs"],
        shortcut: "Cmd+Shift+G",
        category: "Graph",
        scope: "board",
        factory: fireAndForget(CMD.GRAPH_EXPORT_OPEN_PORTS, "Export Open Ports", (ctx) => ctx.graphExportOpenPorts),
        enabled: (ctx) => !!ctx.hasNodeSelection,
    },
    {
        // The per-node history (timelapse) popover. Gates itself: anything but
        // one selected Image node is a no-op.
        type: CMD.TOGGLE_HISTORY,
        label: "Toggle Image History",
        keywords: ["timelapse", "history", "replay painting"],
        shortcut: "Cmd+Shift+T",
        repeat: false,
        category: "Graph",
        scope: "board",
        factory: fireAndForget(CMD.TOGGLE_HISTORY, "Toggle Image History", (ctx) => ctx.toggleNodeHistory),
    },

    // Tools
    {
        type: CMD.TOOL_SELECT,
        label: "Pointer Tool",
        shortcut: "V",
        category: "Tools",
        repeat: false,
        scope: "board",
        factory: fireAndForget(CMD.TOOL_SELECT, "Pointer Tool", (ctx) => ctx.setToolSelect),
    },
    {
        type: CMD.TOOL_BRUSH,
        label: "Brush Tool",
        keywords: ["paint", "draw"],
        shortcut: "B",
        category: "Tools",
        repeat: false,
        scope: "board",
        enabled: (ctx) => !!ctx.hasAnyBrushPreset,
        factory: fireAndForget(CMD.TOOL_BRUSH, "Brush Tool", (ctx) => ctx.setToolBrush),
    },
    {
        type: CMD.TOOL_ERASE,
        label: "Eraser Tool",
        keywords: ["erase", "rubber"],
        shortcut: "E",
        category: "Tools",
        repeat: false,
        scope: "board",
        enabled: (ctx) => !!ctx.hasAnyBrushPreset,
        factory: fireAndForget(CMD.TOOL_ERASE, "Eraser Tool", (ctx) => ctx.setToolErase),
    },
    {
        type: CMD.TOOL_SMUDGE,
        label: "Smudge Tool",
        keywords: ["blend", "smear"],
        shortcut: "S",
        category: "Tools",
        repeat: false,
        scope: "board",
        enabled: (ctx) => !!ctx.hasAnyBrushPreset,
        factory: fireAndForget(CMD.TOOL_SMUDGE, "Smudge Tool", (ctx) => ctx.setToolSmudge),
    },
    {
        type: CMD.TOOL_CLONE,
        label: "Clone Stamp Tool",
        keywords: ["copy pixels", "stamp"],
        shortcut: "K",
        category: "Tools",
        repeat: false,
        scope: "board",
        enabled: (ctx) => !!ctx.hasAnyBrushPreset,
        factory: fireAndForget(CMD.TOOL_CLONE, "Clone Stamp Tool", (ctx) => ctx.setToolClone),
    },
    {
        type: CMD.TOOL_HEAL,
        label: "Healing Brush Tool",
        keywords: ["repair", "fix blemish", "retouch"],
        shortcut: "H",
        category: "Tools",
        repeat: false,
        scope: "board",
        enabled: (ctx) => !!ctx.hasAnyBrushPreset,
        factory: fireAndForget(CMD.TOOL_HEAL, "Healing Brush Tool", (ctx) => ctx.setToolHeal),
    },
    {
        type: CMD.TOOL_SPOT,
        label: "Spot Removal Tool",
        keywords: ["blemish", "dust", "retouch"],
        shortcut: "J",
        category: "Tools",
        repeat: false,
        scope: "board",
        enabled: (ctx) => !!ctx.hasAnyBrushPreset,
        factory: fireAndForget(CMD.TOOL_SPOT, "Spot Removal Tool", (ctx) => ctx.setToolSpot),
    },
    {
        type: CMD.TOOL_PEN,
        label: "Marker Tool",
        keywords: ["annotate", "highlighter"],
        shortcut: "P",
        category: "Tools",
        repeat: false,
        scope: "board",
        factory: fireAndForget(CMD.TOOL_PEN, "Marker Tool", (ctx) => ctx.setToolPen),
    },
    {
        type: CMD.TOOL_LASER,
        label: "Laser Pointer",
        keywords: ["present", "point at"],
        shortcut: "G",
        category: "Tools",
        repeat: false,
        scope: "board",
        factory: fireAndForget(CMD.TOOL_LASER, "Laser Pointer", (ctx) => ctx.setToolLaser),
    },
    {
        type: CMD.TOOL_PATH,
        label: "Path Tool",
        shortcut: "N",
        category: "Tools",
        repeat: false,
        scope: "board",
        factory: fireAndForget(CMD.TOOL_PATH, "Path Tool", (ctx) => ctx.setToolPath),
    },
    {
        type: CMD.TOOL_RECT,
        label: "Rectangle Tool",
        keywords: ["box", "square", "shape"],
        shortcut: "R",
        category: "Tools",
        repeat: false,
        scope: "board",
        factory: fireAndForget(CMD.TOOL_RECT, "Rectangle Tool", (ctx) => ctx.setToolRect),
    },
    {
        type: CMD.TOOL_ELLIPSE,
        label: "Ellipse Tool",
        keywords: ["circle", "oval", "shape"],
        shortcut: "O",
        category: "Tools",
        repeat: false,
        scope: "board",
        factory: fireAndForget(CMD.TOOL_ELLIPSE, "Ellipse Tool", (ctx) => ctx.setToolEllipse),
    },
    // No default key, as in Figma.
    {
        type: CMD.TOOL_POLYGON,
        label: "Polygon Tool",
        keywords: ["triangle", "hexagon", "shape"],
        category: "Tools",
        scope: "board",
        factory: fireAndForget(CMD.TOOL_POLYGON, "Polygon Tool", (ctx) => ctx.setToolPolygon),
    },
    {
        type: CMD.TOOL_STAR,
        label: "Star Tool",
        keywords: ["shape"],
        category: "Tools",
        scope: "board",
        factory: fireAndForget(CMD.TOOL_STAR, "Star Tool", (ctx) => ctx.setToolStar),
    },
    // No key yet: it comes through the key registry.
    {
        type: CMD.TOOL_PEN_PATH,
        label: "Pen Tool",
        category: "Tools",
        scope: "board",
        factory: fireAndForget(CMD.TOOL_PEN_PATH, "Pen Tool", (ctx) => ctx.setToolPenPath),
    },
    {
        type: CMD.TOOL_LINE,
        label: "Line Tool",
        keywords: ["stroke", "shape"],
        shortcut: "Y",
        category: "Tools",
        repeat: false,
        scope: "board",
        factory: fireAndForget(CMD.TOOL_LINE, "Line Tool", (ctx) => ctx.setToolLine),
    },
    // A Line with an arrow end. No board key: Shift+L is a Frame key.
    {
        type: CMD.TOOL_ARROW,
        label: "Arrow Tool",
        keywords: ["pointer arrow", "shape"],
        category: "Tools",
        repeat: false,
        scope: "board",
        factory: fireAndForget(CMD.TOOL_ARROW, "Arrow Tool", (ctx) => ctx.setToolArrow),
    },
    {
        type: CMD.TOOL_TEXT,
        label: "Text Tool",
        keywords: ["type", "words", "caption"],
        shortcut: "T",
        category: "Tools",
        repeat: false,
        scope: "board",
        factory: fireAndForget(CMD.TOOL_TEXT, "Text Tool", (ctx) => ctx.setToolText),
    },
    {
        type: CMD.TOOL_LASSO,
        label: "Lasso Tool",
        keywords: ["select pixels", "selection", "marquee"],
        shortcut: "L",
        category: "Tools",
        repeat: false,
        scope: "board",
        factory: fireAndForget(CMD.TOOL_LASSO, "Lasso Tool", (ctx) => ctx.setToolLasso),
    },
    {
        // A sub-state of the Lasso tool: a no-op unless the lasso is active
        // with a selection. The `tool.transform` id stays for persisted
        // keybindings.
        type: CMD.TOOL_TRANSFORM,
        label: "Toggle Lasso Transform",
        shortcut: "Cmd+T",
        category: "Tools",
        repeat: false,
        scope: "board",
        factory: fireAndForget(CMD.TOOL_TRANSFORM, "Toggle Lasso Transform", (ctx) => ctx.toggleLassoTransform),
    },
    {
        type: CMD.TOOL_EYEDROPPER,
        label: "Eyedropper",
        keywords: ["pick color", "sample color"],
        shortcut: "I",
        category: "Tools",
        repeat: false,
        icon: "ui-eyedropper",
        scope: "board",
        factory: fireAndForget(CMD.TOOL_EYEDROPPER, "Eyedropper", (ctx) => ctx.eyedropper),
    },
    {
        type: CMD.TOOL_COLOR_PICKER,
        label: "Color Picker",
        keywords: ["choose color", "swatch", "palette"],
        shortcut: "C",
        category: "Tools",
        repeat: false,
        scope: "board",
        factory: fireAndForget(CMD.TOOL_COLOR_PICKER, "Color Picker", (ctx) => ctx.toggleColorPicker),
    },

    // Brush
    {
        type: CMD.BRUSH_SIZE_UP,
        label: "Increase Brush Size",
        keywords: ["bigger brush"],
        shortcut: "]",
        category: "Brush",
        scope: "board",
        // And in the 3D editor, whose Paint tool paints with the board's brush.
        scopes: ["board", "edit:mesh"],
        factory: fireAndForget(CMD.BRUSH_SIZE_UP, "Increase Brush Size", (ctx) => ctx.brushSizeUp),
    },
    {
        type: CMD.BRUSH_SIZE_DOWN,
        label: "Decrease Brush Size",
        keywords: ["smaller brush"],
        shortcut: "[",
        category: "Brush",
        scope: "board",
        // And in the 3D editor, whose Paint tool paints with the board's brush.
        scopes: ["board", "edit:mesh"],
        factory: fireAndForget(CMD.BRUSH_SIZE_DOWN, "Decrease Brush Size", (ctx) => ctx.brushSizeDown),
    },
    // View
    {
        // The platform's Settings chord (#1334): Cmd+, on the Mac, Ctrl+, on
        // Windows. Neither the Mac app menu nor Windows has a Settings item.
        type: CMD.OPEN_SETTINGS,
        label: "Settings",
        keywords: ["preferences", "options", "keyboard shortcuts", "keybindings"],
        shortcut: "Cmd+,",
        category: "View",
        factory: fireAndForget(CMD.OPEN_SETTINGS, "Settings", (ctx) => ctx.openSettings),
    },
    // Integrations
    agentConnectCommand(CMD.CONNECT_CLAUDE_CODE, "Connect Claude Code to Magerie", "connect", "claudeCode"),
    agentConnectCommand(CMD.DISCONNECT_CLAUDE_CODE, "Disconnect Claude Code from Magerie", "disconnect", "claudeCode"),
    agentConnectCommand(CMD.CONNECT_CODEX, "Connect Codex to Magerie", "connect", "codex"),
    agentConnectCommand(CMD.DISCONNECT_CODEX, "Disconnect Codex from Magerie", "disconnect", "codex"),
    {
        type: CMD.IMAGE_ZOOM_TO_FIT,
        label: "Zoom to Fit (Image)",
        category: "View",
        factory: fireAndForget(CMD.IMAGE_ZOOM_TO_FIT, "Zoom to Fit (Image)", (ctx) => ctx.imageZoomToFit),
    },
    {
        type: CMD.IMAGE_FIT_RATIO,
        label: "Fit Node to Content",
        shortcut: "Alt+F",
        category: "View",
        scope: "board",
        factory: fireAndForget(CMD.IMAGE_FIT_RATIO, "Fit Node to Content", (ctx) => ctx.imageFitRatio),
    },
    {
        type: CMD.IMAGE_REAL_SIZE,
        label: "Image Real Size / Fit Code",
        shortcut: "Shift+Alt+F",
        category: "View",
        scope: "board",
        factory: fireAndForget(CMD.IMAGE_REAL_SIZE, "Image Real Size / Fit Code", (ctx) => ctx.imageRealSize),
    },
    // Arrange: Frame members, Figma's keys (Shift+Alt+H / V distribute)
    {
        type: CMD.ALIGN_LEFT,
        label: "Align Left",
        shortcut: "Alt+A",
        category: "Arrange",
        scope: "board",
        factory: fireAndForget(CMD.ALIGN_LEFT, "Align Left", (ctx) => ctx.alignMembers && (() => ctx.alignMembers!("left"))),
    },
    {
        type: CMD.ALIGN_HCENTER,
        label: "Align Horizontal Centers",
        shortcut: "Alt+H",
        category: "Arrange",
        scope: "board",
        factory: fireAndForget(CMD.ALIGN_HCENTER, "Align Horizontal Centers", (ctx) => ctx.alignMembers && (() => ctx.alignMembers!("hcenter"))),
    },
    {
        type: CMD.ALIGN_RIGHT,
        label: "Align Right",
        shortcut: "Alt+D",
        category: "Arrange",
        scope: "board",
        factory: fireAndForget(CMD.ALIGN_RIGHT, "Align Right", (ctx) => ctx.alignMembers && (() => ctx.alignMembers!("right"))),
    },
    {
        type: CMD.ALIGN_TOP,
        label: "Align Top",
        shortcut: "Alt+W",
        category: "Arrange",
        scope: "board",
        factory: fireAndForget(CMD.ALIGN_TOP, "Align Top", (ctx) => ctx.alignMembers && (() => ctx.alignMembers!("top"))),
    },
    {
        type: CMD.ALIGN_VCENTER,
        label: "Align Vertical Centers",
        shortcut: "Alt+V",
        category: "Arrange",
        scope: "board",
        factory: fireAndForget(CMD.ALIGN_VCENTER, "Align Vertical Centers", (ctx) => ctx.alignMembers && (() => ctx.alignMembers!("vcenter"))),
    },
    {
        type: CMD.ALIGN_BOTTOM,
        label: "Align Bottom",
        shortcut: "Alt+S",
        category: "Arrange",
        scope: "board",
        factory: fireAndForget(CMD.ALIGN_BOTTOM, "Align Bottom", (ctx) => ctx.alignMembers && (() => ctx.alignMembers!("bottom"))),
    },
    {
        type: CMD.DISTRIBUTE_H,
        label: "Distribute Horizontal Spacing",
        shortcut: "Shift+Alt+H",
        category: "Arrange",
        scope: "board",
        factory: fireAndForget(CMD.DISTRIBUTE_H, "Distribute Horizontal Spacing", (ctx) => ctx.distributeMembers && (() => ctx.distributeMembers!("horizontal"))),
    },
    {
        type: CMD.DISTRIBUTE_V,
        label: "Distribute Vertical Spacing",
        shortcut: "Shift+Alt+V",
        category: "Arrange",
        scope: "board",
        factory: fireAndForget(CMD.DISTRIBUTE_V, "Distribute Vertical Spacing", (ctx) => ctx.distributeMembers && (() => ctx.distributeMembers!("vertical"))),
    },
    {
        // Figma's key: Control+Option+T on Mac, Ctrl+Alt+T on Windows.
        type: CMD.TIDY_UP,
        label: "Tidy Up",
        keywords: ["arrange", "clean up", "layout"],
        shortcut: "Ctrl+Alt+T",
        category: "Arrange",
        scope: "board",
        factory: fireAndForget(CMD.TIDY_UP, "Tidy Up", (ctx) => ctx.tidyMembers),
    },
    {
        // A fixed key (#848). No context, so it answers anywhere in the window
        // and the UI can always come back; a focused text field or code
        // editor keeps the key, as with every unflagged command.
        type: CMD.VIEW_HIDE_UI,
        label: "Hide UI",
        keywords: ["full screen", "focus mode", "clean view", "distraction free"],
        shortcut: "Cmd+/",
        repeat: false,
        category: "View",
        factory: fireAndForget(CMD.VIEW_HIDE_UI, "Hide UI", (ctx) => ctx.toggleHideUI),
    },
]

/**
 * Mirrors `ACTION_BAR_SLOT_COUNT` in action-bar/types.ts, not imported:
 * the action-bar barrel would pull ActionBar -> components -> commands into a
 * cycle. A test pins the mapping against the real helpers.
 */
const ACTION_BAR_SLOT_COUNT = 10

/** Index 0..8 -> "1".."9", index 9 -> "0" (WoW order). Mirrors
 *  `slotKeyLabel` in action-bar/types.ts. */
function actionBarSlotKey(index: number): string {
    return index === ACTION_BAR_SLOT_COUNT - 1 ? "0" : String(index + 1)
}

/**
 * Each slot gets Recall (digit), Assign (Cmd+digit), Add (Shift+digit) and
 * Bind Last Command (Cmd+Alt+digit), so
 * every binding is listed in Settings and rebindable on its own. The ids
 * (`actionBar.recall.<i>` / `.assign.<i>` / `.add.<i>` / `.bindCommand.<i>`) stay out of `CMD`:
 * nothing names them. Without the active graph's bridge the context callback
 * is missing and the command does nothing. The 3D and Skeleton editors have
 * bars of their own (Action Bar 2): the same keys, in their scope too, and
 * the app's context runs the open editor's bar (MeshEditorProps.onBarKeys).
 */
/** Where the bar keys are live: the board, and the 3D and Scene editors'
 *  modal scopes. */
const BAR_SCOPES: CommandScope[] = ["board", "edit:mesh", "edit:scene"]

function buildActionBarCommands(): CommandRegistration<AppCommandContext>[] {
    const cmds: CommandRegistration<AppCommandContext>[] = []
    for (let i = 0; i < ACTION_BAR_SLOT_COUNT; i++) {
        const key = actionBarSlotKey(i)
        const human = i + 1 // 1..10, shown in the label
        const recallType = `actionBar.recall.${i}`
        const assignType = `actionBar.assign.${i}`
        const addType = `actionBar.add.${i}`
        const bindType = `actionBar.bindCommand.${i}`
        cmds.push({
            type: recallType,
            label: `Recall Slot ${human}`,
            shortcut: key,
            category: "Action Bar",
            scope: "board",
            scopes: BAR_SCOPES,
            factory: fireAndForget(recallType, `Recall Slot ${human}`,
                (ctx) => ctx.recallActionBarSlot ? () => ctx.recallActionBarSlot!(i) : undefined),
        })
        cmds.push({
            type: assignType,
            label: `Assign Slot ${human}`,
            shortcut: `Cmd+${key}`,
            category: "Action Bar",
            scope: "board",
            scopes: BAR_SCOPES,
            factory: fireAndForget(assignType, `Assign Slot ${human}`,
                (ctx) => ctx.assignActionBarSlot ? () => ctx.assignActionBarSlot!(i) : undefined),
        })
        cmds.push({
            type: addType,
            label: `Add to Slot ${human}`,
            shortcut: `Shift+${key}`,
            category: "Action Bar",
            scope: "board",
            scopes: BAR_SCOPES,
            factory: fireAndForget(addType, `Add to Slot ${human}`,
                (ctx) => ctx.addToActionBarSlot ? () => ctx.addToActionBarSlot!(i) : undefined),
        })
        cmds.push({
            type: bindType,
            label: `Bind Last Command to Slot ${human}`,
            shortcut: `Cmd+Alt+${key}`,
            category: "Action Bar",
            scope: "board",
            scopes: BAR_SCOPES,
            factory: fireAndForget(bindType, `Bind Last Command to Slot ${human}`,
                (ctx) => ctx.bindCommandSlot ? () => ctx.bindCommandSlot!(i) : undefined),
        })
    }
    return cmds
}

/** Send Feedback… (docs/design/feedback-tool.md). feedback/ registers it
 *  (`registerFeedbackCommand`) once the api route is live (feedback/live.ts).
 *  Found by search (the Omni menu lists app commands). Its keywords, once
 *  CommandRegistration has the field: "report a bug", "bug report",
 *  "feature request", "suggestion", "feedback", "contact", "support". */
export const SEND_FEEDBACK_COMMAND: CommandRegistration<AppCommandContext> = {
    type: CMD.SEND_FEEDBACK,
    label: "Send Feedback…",
    category: "View",
    factory: fireAndForget(CMD.SEND_FEEDBACK, "Send Feedback", (ctx) => ctx.sendFeedback),
}

/** The magerie command's Remove: no menu item since Connect does the install,
 *  so it is found by name. Only where the binding is (macOS;
 *  Windows' installer owns PATH). */
const REMOVE_COMMAND_LINE: CommandRegistration<AppCommandContext> = {
    type: CMD.REMOVE_COMMAND,
    label: "Remove magerie Command from PATH",
    category: "Integrations",
    factory: fireAndForget(CMD.REMOVE_COMMAND, "Remove magerie Command from PATH", (ctx) => ctx.removeCommandLine),
}

export function registerAppCommands(registry: CommandRegistry<AppCommandContext>): void {
    for (const cmd of APP_COMMANDS) {
        registry.register(cmd)
    }
    if (typeof magerie !== "undefined" && magerie.commandLine) registry.register(REMOVE_COMMAND_LINE)
    for (const cmd of buildActionBarCommands()) {
        registry.register(cmd)
    }
}
