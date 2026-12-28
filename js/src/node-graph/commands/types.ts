// node-graph/commands: the module's public types (#926 A8).

import type { CommandContext } from "../../commands"

export interface SelectionContext extends CommandContext {
    setSelectedNodeIds: (ids: Set<string>) => void
}
