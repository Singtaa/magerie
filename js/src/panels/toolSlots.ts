// Tool-slot model for the TitleBar tools pill.
//
// The pill renders an ordered list of "slots". A slot is either a single tool
// or a *group* that collapses several related tools behind one face + flyout.
// Grouping keeps the pill width fixed as the tool count grows: adding a future
// paint/retouch tool means appending it to a group's `members`, not widening
// the bar. See TitleBar.tsx for the render + interaction.

import type { ActiveTool } from "../document"
import { CMD } from "../commands"

export interface ToolDef {
    id: ActiveTool
    icon: string
    iconSize: number
    label: string
}

// Per-tool presentation metadata, keyed by tool id so both standalone slots
// and group members resolve through the same table. Shortcut display lives in
// the tooltip registry (resolved via command), not here.
export const TOOL_DEFS: Record<ActiveTool, ToolDef> = {
    pointer: { id: "pointer", icon: "ui-select",        iconSize: 20, label: "Pointer" },
    brush:   { id: "brush",   icon: "ui-paint",         iconSize: 22, label: "Brush" },
    smudge:  { id: "smudge",  icon: "ui-smudge",        iconSize: 22, label: "Smudge" },
    clone:   { id: "clone",   icon: "ui-clone",         iconSize: 22, label: "Clone" },
    heal:    { id: "heal",    icon: "ui-heal",          iconSize: 22, label: "Heal" },
    spot:    { id: "spot",    icon: "ui-spot",          iconSize: 22, label: "Spot" },
    eraser:  { id: "eraser",  icon: "ui-eraser",        iconSize: 22, label: "Eraser" },
    pen:     { id: "pen",     icon: "ui-pen",           iconSize: 22, label: "Marker" },
    laser:   { id: "laser",   icon: "ui-laser-pointer", iconSize: 22, label: "Laser" },
    lasso:   { id: "lasso",   icon: "ui-lasso",         iconSize: 20, label: "Lasso" },
    path:    { id: "path",    icon: "ui-vector-pen",    iconSize: 22, label: "Path" },
    rect:    { id: "rect",    icon: "ui-shape-rect",    iconSize: 20, label: "Rectangle" },
    ellipse: { id: "ellipse", icon: "ui-shape-ellipse", iconSize: 20, label: "Ellipse" },
    polygon: { id: "polygon", icon: "ui-shape-polygon", iconSize: 20, label: "Polygon" },
    star:    { id: "star",    icon: "ui-shape-star",    iconSize: 20, label: "Star" },
    "pen-path": { id: "pen-path", icon: "ui-pen-path",   iconSize: 20, label: "Pen" },
    line:    { id: "line",    icon: "ui-shape-line",    iconSize: 20, label: "Line" },
    arrow:   { id: "arrow",   icon: "ui-shape-arrow",   iconSize: 20, label: "Arrow" },
    text:    { id: "text",    icon: "ui-text",          iconSize: 20, label: "Text" },
}

/** A tool's name as the tools pill shows it ("Eraser"). */
export function toolLabel(tool: ActiveTool): string {
    return TOOL_DEFS[tool].label
}

// Tool id -> command id. Lets UI surfaces (e.g. the group flyout) resolve a
// tool's current shortcut through the keybindings state. Naming isn't 1:1
// (pointer -> tool.select, eraser -> tool.erase), so the map is explicit. The
// pill face tooltips resolve the same shortcut via the tooltip registry.
export const TOOL_COMMANDS: Record<ActiveTool, string> = {
    pointer: CMD.TOOL_SELECT,
    brush:   CMD.TOOL_BRUSH,
    eraser:  CMD.TOOL_ERASE,
    smudge:  CMD.TOOL_SMUDGE,
    clone:   CMD.TOOL_CLONE,
    heal:    CMD.TOOL_HEAL,
    spot:    CMD.TOOL_SPOT,
    pen:     CMD.TOOL_PEN,
    laser:   CMD.TOOL_LASER,
    lasso:   CMD.TOOL_LASSO,
    path:    CMD.TOOL_PATH,
    rect:    CMD.TOOL_RECT,
    ellipse: CMD.TOOL_ELLIPSE,
    polygon: CMD.TOOL_POLYGON,
    star:    CMD.TOOL_STAR,
    "pen-path": CMD.TOOL_PEN_PATH,
    line:    CMD.TOOL_LINE,
    arrow:   CMD.TOOL_ARROW,
    text:    CMD.TOOL_TEXT,
}

// A group collapses several related tools into one pill slot with a flyout.
// `members[0]` is the default face.
export interface ToolGroupDef {
    groupId: string
    label: string
    members: ActiveTool[]
}

// A slot is either a single tool or a group. The pill renders these in order.
export type ToolSlot =
    | { kind: "tool"; tool: ActiveTool }
    | { kind: "group"; group: ToolGroupDef }

// Pen/Laser are grouped into Annotate. Their color + size controls live in the
// left-rail PenLaserToolbar (not a titlebar dropdown), so the re-tap gesture is
// free to open the flyout like every other group.
// The Vector group: Path (freehand bezier), the Pen (click to place) and the
// primitive shape tools (rect / ellipse / polygon / star / line). Grouping here
// is visual only — each tool has its own command (registered in
// commands/app-commands.ts).
export const TOOL_SLOTS: ToolSlot[] = [
    { kind: "tool", tool: "pointer" },
    { kind: "group", group: { groupId: "paint",    label: "Paint",    members: ["brush", "eraser", "smudge"] } },
    { kind: "group", group: { groupId: "retouch",  label: "Retouch",  members: ["clone", "heal", "spot"] } },
    { kind: "group", group: { groupId: "annotate", label: "Annotate", members: ["pen", "laser"] } },
    { kind: "group", group: { groupId: "vector",   label: "Vector",   members: ["path", "pen-path", "rect", "ellipse", "polygon", "star", "line", "arrow"] } },
    { kind: "tool", tool: "text" },
    { kind: "tool", tool: "lasso" },
]

// Reverse index: tool id -> the group it belongs to (undefined for standalone).
export const GROUP_OF_TOOL: Partial<Record<ActiveTool, string>> = (() => {
    const m: Partial<Record<ActiveTool, string>> = {}
    for (const slot of TOOL_SLOTS) {
        if (slot.kind === "group") for (const t of slot.group.members) m[t] = slot.group.groupId
    }
    return m
})()
