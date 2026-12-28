// Declared keys (hotkeys review 6.2, Q1): a node definition declares the
// keys it takes while selected (`keyTable`, in node:<type>), and keys.ts the
// keys a Frame's members take (`keyTables`, in their scopes). Each key is a
// bound command in the one registry: the Shortcuts page, a remap and the key
// walk all read that command; the component only binds a handler.

import { createNoOpCommand } from "../commands"
import type { CommandRegistration, CommandRegistry, CommandScope, KeyDeclaration, KeyTable } from "../commands"
import { useCommandHandler } from "../keybindings"
import { getNodeRegistry } from "../nodes"
import type { NodeDefinition } from "../nodes"
import { isWindowsPlatform } from "../utils"
import { keyTables } from "./keys"

const byCommand = new Map<string, CommandRegistration>()

/** A node table's keys run on every selected node; a member table's on one
 *  live handler. */
function keyCommand(table: KeyTable, key: KeyDeclaration, nodeScope?: CommandScope): CommandRegistration {
    let reg = byCommand.get(key.command)
    if (!reg) {
        const scopes = key.scopes ?? table.scopes ?? [nodeScope ?? "app"]
        reg = {
            type: key.command,
            label: key.label,
            shortcut: isWindowsPlatform() && key.chordWindows ? key.chordWindows : key.chord,
            alsoShortcuts: key.alsoChords,
            category: nodeScope ? `${table.name}, while selected` : table.name,
            scope: scopes[0],
            scopes: scopes.length > 1 ? scopes : undefined,
            bound: true,
            fanOut: key.fanOut ?? (nodeScope ? undefined : false),
            fixed: key.fixed,
            repeat: key.repeat,
            // Never run: a bound command's key runs its handlers.
            factory: () => createNoOpCommand(key.label),
        }
        byCommand.set(key.command, reg)
    }
    return reg
}

function nodeKeyCommand(def: NodeDefinition, key: KeyDeclaration): CommandRegistration {
    return keyCommand(def.keyTable!, key, `node:${def.type}`)
}

const memberKeys = new Map<string, { table: KeyTable; key: KeyDeclaration }>()
for (const table of keyTables) for (const key of table.keys) memberKeys.set(key.command, { table, key })

/** The commands a definition's `keyTable` declares. */
export function nodeKeyCommands(def: NodeDefinition): CommandRegistration[] {
    return (def.keyTable?.keys ?? []).map((key) => nodeKeyCommand(def, key))
}

/** Registers every registered node type's keys and the member keys, for the
 *  Shortcuts page and remaps: the app calls it beside registerAppCommands. */
export function registerNodeKeys(registry: CommandRegistry<any>): void {
    const regs = getNodeRegistry().getAll().flatMap(nodeKeyCommands)
    for (const { table, key } of memberKeys.values()) regs.push(keyCommand(table, key))
    for (const reg of regs) {
        if (!registry.has(reg.type)) registry.register(reg)
    }
}

/** The node keys a Space tap on the board runs (`spaceTap`): the play keys. */
export function spaceTapCommands(): string[] {
    const out: string[] = []
    for (const def of getNodeRegistry().getAll()) {
        for (const key of def.keyTable?.keys ?? []) if (key.spaceTap) out.push(key.command)
    }
    return out
}

/**
 * Binds `handler` to the node key `command` that `nodeType`'s definition
 * declares: its live chord runs it while `enabled`, in node:<type>, on each
 * selected node of the type unless the key sets `fanOut: false`. A registry
 * without the app's catalog (a harness) gets the command on first use.
 */
export function useNodeKey(
    nodeType: string,
    command: string,
    handler: () => void,
    options: { enabled?: boolean; when?: () => boolean } = {},
): void {
    const def = getNodeRegistry().get(nodeType)
    const key = def?.keyTable?.keys.find((k) => k.command === command)
    if (!def || !key) throw new Error(`useNodeKey: ${nodeType} declares no key "${command}"`)
    useCommandHandler(command, handler, { ...options, declare: nodeKeyCommand(def, key) })
}

/**
 * Binds `handler` to the member or edit-mode key `command` keys.ts
 * declares: its chord runs it while `enabled` and one of its scopes is
 * pushed. A registry
 * without the app's catalog (a harness) gets the command on first use.
 */
export function useMemberKey(
    command: string,
    handler: () => void,
    options: { enabled?: boolean; when?: () => boolean } = {},
): void {
    const entry = memberKeys.get(command)
    if (!entry) throw new Error(`useMemberKey: keys.ts declares no key "${command}"`)
    useCommandHandler(command, handler, { ...options, declare: keyCommand(entry.table, entry.key) })
}
