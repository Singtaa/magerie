// The keys a selected Frame takes. Data only: the definition and the
// Handbook's keys table (scripts/gen-handbook-keys.mjs) both read it.
// The playhead keys work in Keyframes mode. Enter previews one Frame at
// a time, so it does not run on each selected Frame. The tool keys are
// Figma's inside a Frame: with the Frame, a member or a shape's points
// selected (one row over the three scopes); on the board P stays Marker and
// L stays Lasso. The members' own keys (the flip among them) are
// node-graph/keys.ts's.

import type { CommandScope } from "../../../commands"
import type { NodeKeyTable } from "../../types"

const IN_A_FRAME: CommandScope[] = ["node:vectorFrame", "members", "edit:path"]

export const keyTable: NodeKeyTable = {
    name: "Frame",
    keys: [
        { command: "vectorFrame.play", chord: "Enter", label: "Play or stop the preview", repeat: false, fanOut: false, spaceTap: true },
        { command: "vectorFrame.prevFrame", chord: ",", label: "Previous frame" },
        { command: "vectorFrame.nextFrame", chord: ".", label: "Next frame" },
        { command: "vectorFrame.start", chord: "Shift+,", label: "Go to start" },
        { command: "vectorFrame.end", chord: "Shift+.", label: "Go to end" },
        { command: "vectorFrame.prevKey", chord: "[", label: "Previous key" },
        { command: "vectorFrame.nextKey", chord: "]", label: "Next key" },
        { command: "vectorFrame.toolPen", chord: "P", label: "Pen tool", repeat: false, fanOut: false, scopes: IN_A_FRAME },
        { command: "vectorFrame.toolLine", chord: "L", label: "Line tool", repeat: false, fanOut: false, scopes: IN_A_FRAME },
        { command: "vectorFrame.toolArrow", chord: "Shift+L", label: "Arrow tool (a Line with an arrow end)", repeat: false, fanOut: false, scopes: IN_A_FRAME },
    ],
}
