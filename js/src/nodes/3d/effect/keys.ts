// The keys a selected Effect node takes. Data only: the definition and the
// Handbook's keys table (scripts/gen-handbook-keys.mjs) both read it.

import type { NodeKeyTable } from "../../types"

export const keyTable: NodeKeyTable = {
    name: "Effect",
    keys: [
        { command: "effect.play", chord: "Enter", label: "Play or stop the preview", repeat: false, spaceTap: true },
    ],
}
