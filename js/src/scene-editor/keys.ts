// The Scene editor's keys (docs/design/3d-scene-node.md 8.1, phase 1: look
// only), in the modal edit:scene scope, the 3D editor's own where they
// mean the same: F and A frame, W moves the selection and Q puts the
// gizmo away; V and G are the board's pointer and laser keys, as in the 3D
// editor. Space plays the timeline, backtick opens the View menu (1 3 7 5 pick
// inside it: the number row is the Action Bar's), Escape clears the
// selection (the laser goes off first), then leaves. Undo and Redo run the board's history
// (an eye is a step in it). Data only: useSceneKey (sceneKeys.ts) binds
// them; the Handbook's keys table (scripts/gen-handbook-keys.mjs) reads
// them. The camera's mouse moves and fly are the viewport's own (native).

import type { KeyTable } from "../commands"

export const keyTables: KeyTable[] = [
    {
        name: "Scene editor",
        heading: "In the Scene editor",
        scopes: ["edit:scene"],
        handbook: "scene",
        keys: [
            { command: "scene.frame", chord: "F", label: "Frame the selection (the orbit centre moves to it)", fixed: true, repeat: false },
            { command: "scene.frameAll", chord: "A", label: "Frame the whole scene", fixed: true, repeat: false },
            { command: "scene.menu.view", chord: "`", label: "View menu: 1 Front, 3 Side (Right), 7 Top, flat on; 5 Flat (orthographic) on or off", fixed: true, repeat: false },
            { command: "scene.tool.move", chord: "W", label: "Move: the gizmo on the selection; a drag is one undo step", fixed: true, repeat: false },
            { command: "scene.tool.select", chord: "Q", alsoChords: ["V"], label: "Select: put the gizmo or the laser away", fixed: true, repeat: false },
            { command: "scene.tool.laser", chord: "G", label: "Laser: drag to point; hold Alt to keep the strokes, let go to copy the window", fixed: true, repeat: false },
            { command: "scene.play", chord: "Space", label: "Play or stop the timeline", fixed: true, repeat: false },
            { command: "scene.hierarchy", chord: "H", label: "Show or hide the Hierarchy", fixed: true, repeat: false },
            { command: "scene.undo", chord: "Cmd+Z", label: "Undo (one history with the board)", fixed: true },
            { command: "scene.redo", chord: "Cmd+Shift+Z", label: "Redo", fixed: true },
            { command: "scene.escape", chord: "Escape", label: "Turn the laser off, else cancel the drag, else clear the selection, else leave the editor", fixed: true },
        ],
    },
]
