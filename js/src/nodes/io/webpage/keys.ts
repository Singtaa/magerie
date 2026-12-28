// The key a selected Webpage node takes. Data only: the definition and the
// Handbook's keys table (scripts/gen-handbook-keys.mjs) both read it. The
// board's Refresh Web Pages (every Webpage node) is an app command.

import type { NodeKeyTable } from "../../types"

export const keyTable: NodeKeyTable = {
    name: "Webpage",
    keys: [
        { command: "webpage.refresh", chord: "Cmd+R", label: "Draw the page again", repeat: false },
    ],
}
