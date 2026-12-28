// The commands the Omni menu finds by name (hide the UI, but
// anything can be found by searching for it). The rule is the Shortcuts
// page's, narrowed to what runs from the board: a label, listed on that page,
// not a bound node key, and in the app or board scope.

import { commandScopes } from "./CommandRegistry"
import type { CommandRegistry } from "./CommandRegistry"
import type { CommandContext, FindableCommand } from "./types"
import { CMD } from "./app-commands"

/** Add Node opens the Omni menu itself. */
const NOT_FINDABLE: ReadonlySet<string> = new Set([CMD.GRAPH_OPEN_OMNI_NODES])

export function findableCommands<TContext extends CommandContext>(
    registry: CommandRegistry<TContext>,
    context: TContext,
): FindableCommand[] {
    const found: FindableCommand[] = []
    for (const reg of registry.getAll()) {
        if (!reg.label || reg.hiddenFromShortcuts || reg.bound || NOT_FINDABLE.has(reg.type)) continue
        const scopes = commandScopes(reg)
        if (!scopes.includes("app") && !scopes.includes("board")) continue
        found.push({
            type: reg.type,
            label: reg.label,
            category: reg.category,
            keywords: reg.keywords ?? [],
            systemShortcut: reg.systemShortcut,
            enabled: registry.isMenuEnabled(reg.type, context),
        })
    }
    return found
}
