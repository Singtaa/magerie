// The keys a selected Flipbook takes. Data only: the definition and the
// Handbook's keys table (scripts/gen-handbook-keys.mjs) both read it.
// Bare Delete stays "delete node": too destructive to shadow. [ and ]
// are the brush size in the paint tools, where the node takes no keys.

import type { NodeKeyTable } from "../../types"

export const keyTable: NodeKeyTable = {
    name: "Flipbook",
    keys: [
        { command: "flipbook.prevFrame", chord: ",", label: "Previous frame" },
        { command: "flipbook.nextFrame", chord: ".", label: "Next frame" },
        { command: "flipbook.firstFrame", chord: "Shift+,", label: "First frame" },
        { command: "flipbook.lastFrame", chord: "Shift+.", label: "Last frame" },
        { command: "flipbook.addFrame", chord: "N", label: "Add frame", repeat: false },
        { command: "flipbook.addFrameOther", chord: "Shift+N", label: "Add frame, the other mode", repeat: false },
        { command: "flipbook.deleteFrame", chord: "Shift+Delete", label: "Delete frame", repeat: false },
        { command: "flipbook.holdShorter", chord: "[", label: "Hold frame shorter" },
        { command: "flipbook.holdLonger", chord: "]", label: "Hold frame longer" },
        { command: "flipbook.toggleOnion", chord: "O", label: "Onion skin on or off", repeat: false },
        { command: "flipbook.play", chord: "Enter", label: "Play or pause", repeat: false, spaceTap: true },
    ],
}
