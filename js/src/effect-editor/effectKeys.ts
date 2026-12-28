// Binds the keys keys.ts declares: each is a bound command in the one
// registry (the Shortcuts page lists it), live while edit:effect is pushed.

import { createNoOpCommand } from "../commands"
import type { CommandRegistration, CommandRegistry, KeyDeclaration, KeyTable } from "../commands"
import { useCommandHandler } from "../keybindings"
import { keyTables } from "./keys"

const declared = new Map<string, CommandRegistration>()
for (const table of keyTables) for (const key of table.keys) declared.set(key.command, registration(table, key))

function registration(table: KeyTable, key: KeyDeclaration): CommandRegistration {
    const scopes = key.scopes ?? table.scopes ?? ["edit:effect"]
    return {
        type: key.command,
        label: key.label,
        shortcut: key.chord,
        alsoShortcuts: key.alsoChords,
        category: table.name,
        scope: scopes[0],
        scopes: scopes.length > 1 ? scopes : undefined,
        bound: true,
        fanOut: false,
        fixed: key.fixed,
        repeat: key.repeat,
        // Never run: a bound command's key runs its handlers.
        factory: () => createNoOpCommand(key.label),
    }
}

/** Registers the editor's keys for the Shortcuts page and remaps. */
export function registerEffectEditorKeys(registry: CommandRegistry<any>): void {
    for (const reg of declared.values()) if (!registry.has(reg.type)) registry.register(reg)
}

/** Binds `handler` to the editor key `command`. */
export function useEffectKey(command: string, handler: () => void, options: { when?: () => boolean } = {}): void {
    const reg = declared.get(command)
    if (!reg) throw new Error(`useEffectKey: keys.ts declares no key "${command}"`)
    useCommandHandler(command, handler, { ...options, declare: reg })
}
