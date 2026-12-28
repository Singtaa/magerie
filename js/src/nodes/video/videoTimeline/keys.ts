// The keys a selected Video Timeline takes. Data only: the definition and the
// Handbook's keys table (scripts/gen-handbook-keys.mjs) both read it.
// Play is live while the Timeline is selected; the clip keys while a
// clip is selected, on that Timeline only.

import type { NodeKeyTable } from "../../types"

export const keyTable: NodeKeyTable = {
    name: "Video Timeline",
    keys: [
        { command: "videoTimeline.play", chord: "Enter", label: "Play or pause the Monitors it feeds", repeat: false, spaceTap: true },
        { command: "videoTimeline.deleteClip", chord: "Delete", label: "Delete clip", fanOut: false, fixed: true },
        { command: "videoTimeline.frameClip", chord: "F", label: "Frame clip", fanOut: false },
        { command: "videoTimeline.expandClip", chord: "Shift+Alt+F", label: "Expand clip to its full source", fanOut: false },
        { command: "videoTimeline.nudgeLeft", chord: "Left", label: "Nudge clip one frame left", fanOut: false },
        { command: "videoTimeline.nudgeRight", chord: "Right", label: "Nudge clip one frame right", fanOut: false },
        { command: "videoTimeline.nudgeLeftSecond", chord: "Shift+Left", label: "Nudge clip one second left", fanOut: false },
        { command: "videoTimeline.nudgeRightSecond", chord: "Shift+Right", label: "Nudge clip one second right", fanOut: false },
        { command: "videoTimeline.deselectClip", chord: "Escape", label: "Deselect clip", fanOut: false, fixed: true },
    ],
}
