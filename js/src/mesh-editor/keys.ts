// The 3D editor's keys (docs/design/3d-mesh.md section 14): Maya's and
// Unity's defaults, save the modes: Tab and Shift+Tab step through Object,
// Vertex, Edge and Face, the only mode keys, in the modal edit:mesh scope, so the board's tool letters
// are not reached while the editor is up and app keys (Save, Hide UI) still
// are. Undo and Redo are the board's keys, so the editor binds its own and
// runs the board's history with them. Data only: useMeshKey (meshKeys.ts)
// binds them, and the Handbook's keys table (scripts/gen-handbook-keys.mjs)
// and the key overlaps gate read them. The camera's mouse moves, fly and the
// held snaps are the viewport's own (native): the Handbook lists them by hand.
// V and G are the board's: V is Select, the laser off (Q too), and held in a
// gizmo drag the vertex snap (usePointerKey); G is the laser. The modeling
// ops' keys are Maya's where it has one (Cmd+E Extrude, Cmd+B Bevel,
// Cmd+Delete for Delete Edge/Vertex); Enter applies a live op (native).
// Cmd+D, Cmd+C and Cmd+V are Unity's Duplicate, Copy and Paste: a copy is a
// part of its own (useMeshCopies.ts). Selection:
// Cmd+A all (Unity), Cmd+Shift+I invert, > and < grow and shrink (Maya);
// a double-click on an edge selects its loop (native). Soft Select has no
// key: B is the Paint tool, as on the board; its panel's On row turns it on.
// The digits are the Action Bar's in every view (Action Bar 2
// section 4): the views and the shading are each one key that opens a
// small menu at the pointer, the old keys picking inside it. Backtick: the
// View menu (1 Front, 3 Side, 7 Top, 5 Flat). Z: the Shading menu (8 Lit,
// 9 Unlit, 0 Value, M Slots, P Pixels, X X-ray; mesh/viewLook.ts holds the
// words), Blender's View and Shading pies. Alt-click picks the model's paint
// colour (native, with no key here).

import type { KeyTable } from "../commands"

export const keyTables: KeyTable[] = [
    {
        name: "3D editor",
        heading: "In the 3D editor",
        scopes: ["edit:mesh"],
        handbook: "mesh",
        keys: [
            { command: "mesh.tool.select", chord: "Q", label: "Select tool", fixed: true, repeat: false },
            { command: "mesh.tool.pointer", chord: "V", label: "Select tool, the laser off, as on the board; held while a gizmo drags, V snaps to vertices", fixed: true, repeat: false },
            { command: "mesh.tool.move", chord: "W", label: "Move tool", fixed: true, repeat: false },
            { command: "mesh.tool.rotate", chord: "E", label: "Rotate tool", fixed: true, repeat: false },
            { command: "mesh.tool.scale", chord: "R", label: "Scale tool", fixed: true, repeat: false },
            { command: "mesh.tool.paint", chord: "B", label: "Paint tool: the board's brush on the model", fixed: true, repeat: false },
            { command: "mesh.tool.laser", chord: "G", label: "Laser: drag to point; hold Alt to keep the strokes, let go to copy the window", fixed: true, repeat: false },
            { command: "mesh.frame", chord: "F", label: "Frame the selection (the orbit centre moves to it)", fixed: true, repeat: false },
            { command: "mesh.frameAll", chord: "A", label: "Frame the whole mesh", fixed: true, repeat: false },
            { command: "mesh.menu.view", chord: "`", label: "View menu: 1 Front, 3 Side (Right), 7 Top, flat on; 5 Flat (orthographic) on or off", fixed: true, repeat: false },
            { command: "mesh.tool.joint", chord: "J", label: "Joint tool (Skeleton editor): click on the body to add a joint", fixed: true, repeat: false },
            { command: "mesh.menu.shading", chord: "Z", label: "Shading menu: 8 Lit; 9 Unlit, the picture's own colours; 0 Value, the picture in grey; M Slots, each material slot in its colour (again: the view before); P Pixels, each texel a square; X X-ray", fixed: true, repeat: false },
            { command: "mesh.mode.next", chord: "Tab", label: "Next mode: Object, Vertex, Edge, Face, then Object again; in the Skeleton editor, Build or Animate", fixed: true, repeat: false },
            { command: "mesh.mode.previous", chord: "Shift+Tab", label: "The mode before", fixed: true, repeat: false },
            { command: "mesh.pose.reset", chord: "Shift+R", label: "Reset the picked joints to rest (Skeleton editor, Animate); none picked: the whole pose", fixed: true, repeat: false },
            { command: "mesh.select.all", chord: "Cmd+A", label: "Select all", fixed: true, repeat: false },
            { command: "mesh.select.invert", chord: "Cmd+Shift+I", label: "Invert the selection", fixed: true, repeat: false },
            { command: "mesh.select.grow", chord: "Shift+.", label: "Grow the selection (>): what touches it joins", fixed: true },
            { command: "mesh.select.shrink", chord: "Shift+,", label: "Shrink the selection (<): its rim leaves", fixed: true },
            { command: "mesh.op.extrude", chord: "Cmd+E", label: "Extrude the selected faces (the pointer sets the distance)", fixed: true, repeat: false },
            { command: "mesh.op.bevel", chord: "Cmd+B", label: "Bevel the selected edges (the pointer sets the width)", fixed: true, repeat: false },
            { command: "mesh.op.dissolve", chord: "Cmd+Delete", alsoChords: ["Cmd+Backspace"], label: "Dissolve: remove the selection and merge the faces round it", fixed: true, repeat: false },
            { command: "mesh.op.duplicate", chord: "Cmd+D", label: "Duplicate the selection as a part of its own (Cube 2), selected, ready to move", fixed: true, repeat: false },
            { command: "mesh.copy", chord: "Cmd+C", label: "Copy the selected faces (Object Mode: the whole mesh)", fixed: true, repeat: false },
            { command: "mesh.paste", chord: "Cmd+V", label: "Paste the copy as a part of its own, in this mesh or another node's", fixed: true, repeat: false },
            { command: "mesh.op.delete", chord: "Delete", alsoChords: ["Backspace"], label: "Delete the selection and the faces using it", fixed: true, repeat: false },
            { command: "mesh.undo", chord: "Cmd+Z", label: "Undo (one history with the board)", fixed: true },
            { command: "mesh.redo", chord: "Cmd+Shift+Z", label: "Redo", fixed: true },
            { command: "mesh.parts.rename", chord: "F2", label: "Rename the part or folder selected, in the Hierarchy", fixed: true, repeat: false },
            { command: "mesh.escape", chord: "Escape", label: "Turn the laser off, else cancel the drag, else clear the selection, else leave the editor", fixed: true },
        ],
    },
]
