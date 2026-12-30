// The Effect editor's keys (docs/design/effect-node.md 3), in the modal
// edit:effect scope, the Scene editor's own where they mean the same.
// Space plays or stops the preview, Home takes it to the start, Left and
// Right step it a frame; Escape leaves. Undo and Redo run the
// board's history (each edit is a step in it). Data only: useEffectKey
// (effectKeys.ts) binds them; the Handbook's keys table
// (scripts/gen-handbook-keys.mjs) reads them. The camera's mouse moves are
// the viewport's own (native).

import type { KeyTable } from "../commands"

export const keyTables: KeyTable[] = [
    {
        name: "Effect editor",
        heading: "In the Effect editor",
        scopes: ["edit:effect"],
        handbook: "effect",
        keys: [
            // Its own id: effect.play is the selected node's Enter.
            { command: "effect.playPreview", chord: "Space", label: "Play or stop the preview", fixed: true, repeat: false },
            { command: "effect.start", chord: "Home", label: "Back to the start (stops the preview)", fixed: true },
            { command: "effect.stepBack", chord: "Left", label: "A frame back (stops the preview)", fixed: true },
            { command: "effect.stepForward", chord: "Right", label: "A frame on (stops the preview)", fixed: true },
            { command: "effect.frame", chord: "F", label: "Frame the effect", fixed: true, repeat: false },
            { command: "effect.undo", chord: "Cmd+Z", label: "Undo (one history with the board)", fixed: true },
            { command: "effect.redo", chord: "Cmd+Shift+Z", label: "Redo", fixed: true },
            { command: "effect.escape", chord: "Escape", label: "Cancel the drag, else leave the editor", fixed: true },
        ],
    },
]
