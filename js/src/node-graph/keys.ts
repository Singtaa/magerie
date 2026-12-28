// The keys the board's edit modes take: a Frame's members selected, a
// shape's points open, a pen path drafting, a lasso selection transforming.
// Commands in the one registry, each in its scope, fixed but the flip
// (Figma's Shift+H / Shift+V, remappable). Data only:
// registerNodeKeys and the Handbook's keys tables
// (scripts/gen-handbook-keys.mjs) both read it. Arrange (align, distribute)
// are app commands. The arrow nudge is useMemberNudge's own raw key (its
// key-up commits a held arrow as one step): its two rows are declared for
// the Shortcuts page, the Handbook and the key overlaps gate, and nothing
// binds them. A raw key on the board root runs after every binding the
// provider holds, so its rows sit at the board's rank: a selected node's key
// on the same chord runs first.

import type { KeyTable } from "../commands"

export const keyTables: KeyTable[] = [
    {
        name: "Frame members",
        heading: "With members selected",
        scopes: ["members"],
        handbook: "members",
        keys: [
            // One Enter: a selected group selects its members, a sole shape
            // opens its points.
            { command: "members.selectInside", chord: "Enter", label: "Select inside: a group's members, a shape's points", fixed: true },
            { command: "members.selectParent", chord: "Shift+Enter", label: "Select the group it is in", fixed: true },
            { command: "members.group", chord: "Cmd+G", label: "Group", fixed: true },
            { command: "members.ungroup", chord: "Cmd+Shift+G", label: "Ungroup", fixed: true },
            { command: "members.forward", chord: "Cmd+]", label: "Bring forward", fixed: true },
            { command: "members.backward", chord: "Cmd+[", label: "Send backward", fixed: true },
            // Figma's to front / to back differ by platform.
            { command: "members.toFront", chord: "Cmd+Alt+]", chordWindows: "Cmd+Shift+]", label: "Bring to front", fixed: true },
            { command: "members.toBack", chord: "Cmd+Alt+[", chordWindows: "Cmd+Shift+[", label: "Send to back", fixed: true },
            { command: "members.hide", chord: "Cmd+Shift+H", label: "Hide the selected group", fixed: true },
            { command: "members.lock", chord: "Cmd+Shift+L", label: "Lock the selected group", fixed: true },
            // Only with members (a shape's points open counts): with the Frame
            // alone selected, the board's Shift+H stays Show Hidden Nodes.
            { command: "members.flipH", chord: "Shift+H", label: "Flip the selected members horizontally", repeat: false, scopes: ["members", "edit:path"] },
            { command: "members.flipV", chord: "Shift+V", label: "Flip the selected members vertically", repeat: false, scopes: ["members", "edit:path"] },
            { command: "members.duplicate", chord: "Cmd+D", alsoChords: ["Ctrl+D"], label: "Duplicate (again: the same step)", repeat: false, fixed: true },
            { command: "members.delete", chord: "Delete", alsoChords: ["Backspace"], label: "Delete the selected members, or the lasso's pixels", fixed: true },
            { command: "members.stepOut", chord: "Escape", label: "Select the group it is in; at the top, let go", fixed: true },
            { command: "members.nudge", chord: "Left", alsoChords: ["Right", "Up", "Down"], label: "Nudge by Small Nudge (Settings > Nudge, 1 unless changed)", fixed: true, scopes: ["board"] },
            { command: "members.nudgeBig", chord: "Shift+Left", alsoChords: ["Shift+Right", "Shift+Up", "Shift+Down"], label: "Nudge by Big Nudge (10 unless changed)", fixed: true, scopes: ["board"] },
        ],
    },
    {
        // A sole selected shape (VectorEditOverlay): edit:path ranks above
        // the members' and the lasso's Delete, so a selected point goes
        // before its shape.
        name: "Editing points",
        heading: "With a shape's points open",
        scopes: ["edit:path"],
        handbook: "members",
        keys: [
            { command: "points.close", chord: "Enter", alsoChords: ["Shift+Enter"], label: "Back to its box", fixed: true },
            { command: "points.selectAll", chord: "Cmd+A", label: "Select every point", fixed: true },
            { command: "points.lasso", chord: "Q", label: "Lasso the open points: on / off", fixed: true },
            { command: "points.delete", chord: "Delete", alsoChords: ["Backspace"], label: "Remove the selected point (none selected: the shape)", fixed: true },
            { command: "points.unwind", chord: "Escape", label: "Let go of the selected points, then the lasso, then the points, then the shape", fixed: true },
            { command: "points.bake", chord: "Cmd+Enter", label: "Bake the selected shape onto the Image node beneath", fixed: true },
        ],
    },
    {
        name: "Drawing a pen path",
        heading: "While a pen path is drawing",
        scopes: ["edit:pen"],
        handbook: "members",
        keys: [
            { command: "pen.finish", chord: "Enter", alsoChords: ["Escape"], label: "Finish the path", fixed: true },
            { command: "pen.stepBack", chord: "Cmd+Z", alsoChords: ["Backspace", "Delete"], label: "Take back the last point", fixed: true },
        ],
    },
    {
        // The lasso's free transform: any of its keys beats the board's
        // Cancel, Undo and Redo, which would corrupt the transform.
        name: "Transforming a selection",
        heading: "While a selection is transforming",
        scopes: ["edit:lasso"],
        handbook: "selection",
        keys: [
            { command: "lassoTransform.commit", chord: "Enter", label: "Commit", fixed: true },
            { command: "lassoTransform.cancel", chord: "Escape", label: "Cancel", fixed: true },
            { command: "lassoTransform.undo", chord: "Cmd+Z", label: "Undo the last handle move", fixed: true },
            { command: "lassoTransform.redo", chord: "Cmd+Shift+Z", label: "Redo it", fixed: true },
        ],
    },
]
