// Each loaded extension command as a command of the app's registry (Part 8,
// "How a key and an Action Bar slot bind"): Settings > Keyboard Shortcuts
// lists it under its extension's name, and the person rebinds it there. A
// default key binds only when no app command and no person's binding holds
// it: an extension never takes a key.

import type { CommandContext, CommandRegistration, CommandRegistry, CommandScope } from "../commands"
import { createCommand } from "../commands"
import type { UserKeybinding } from "../keybindings"
import { normalizeShortcut } from "../keybindings"
import type { ExtensionHost } from "./host"
import type { ExtensionCommand, ExtensionKeys, ExtensionKeysOptions, HeldKey } from "./types"

/** Its commands act on the board, so they take keys where the board does. */
const SCOPE: CommandScope = "board"

/** Every extension's commands, together on the Shortcuts page (each row
 *  names its extension); the page lists this heading last. */
const EXTENSIONS_CATEGORY = "Extensions"
/** The scopes a default key may not shadow or be shadowed in. */
const SCOPES_HELD: readonly CommandScope[] = ["board", "app"]

/** Which command holds `key` already, or null when it is free. A person's
 *  binding counts (an off one holds nothing), and so do an earlier
 *  extension's commands, which are in the registry by then. */
function holderOf<T extends CommandContext>(registry: CommandRegistry<T>, users: readonly UserKeybinding[], key: string): string | null {
    const chord = normalizeShortcut(key)
    const user = users.find(u => !u.disabled && normalizeShortcut(u.shortcut) === chord)
    if (user) return user.commandType
    const unbound = registry.getByShortcut(key)
    if (unbound !== undefined) return unbound
    for (const scope of SCOPES_HELD) {
        const bound = registry.getBoundCommand(scope, key)
        if (bound !== undefined) return bound
    }
    return null
}

/** Keeps `registry` in step with `host`: a load or reload registers the
 *  extension's commands, a removal unregisters them. A person's rebind is
 *  stored under the command's id (`userKeybindings`), so it outlives a
 *  reload, a removal and a restart. */
export function bindExtensionKeys<T extends CommandContext>(host: ExtensionHost, options: ExtensionKeysOptions<T>): ExtensionKeys {
    const { registry, userBindings, run } = options
    const registered = new Map<string, string[]>()
    const held = new Map<string, HeldKey>()

    const nameOf = (type: string) => registry.get(type)?.label ?? type

    const registration = (command: ExtensionCommand, extensionName: string, key: string | undefined): CommandRegistration<T> => ({
        type: command.id,
        label: command.label,
        category: EXTENSIONS_CATEGORY,
        detail: extensionName,
        scope: SCOPE,
        ...(key ? { shortcut: key } : {}),
        factory: (json) => createCommand<T, Record<string, never>>({
            type: json.type,
            label: command.label,
            payload: {},
            execute: () => { run(command.id) },
            undo: () => {},
        }),
    })

    const sync = (extensionId: string, commands: readonly ExtensionCommand[], extensionName: string) => {
        for (const type of registered.get(extensionId) ?? []) {
            registry.unregister(type)
            held.delete(type)
        }
        const users = userBindings()
        const types: string[] = []
        for (const command of commands) {
            let key = command.key
            if (key) {
                const holder = holderOf(registry, users, key)
                if (holder !== null) {
                    held.set(command.id, { key, heldBy: nameOf(holder) })
                    key = undefined
                }
            }
            registry.register(registration(command, extensionName, key))
            types.push(command.id)
        }
        if (types.length > 0) registered.set(extensionId, types)
        else registered.delete(extensionId)
    }

    for (const info of host.list()) sync(info.id, info.commands, info.manifest?.name ?? info.id)
    const off = host.subscribe(({ kind, extension }) => {
        sync(extension.id, kind === "removed" ? [] : extension.commands, extension.manifest?.name ?? extension.id)
    })

    return {
        heldKey: (commandId) => held.get(commandId) ?? null,
        holder(commandId, key) {
            const holder = holderOf(registry, userBindings(), key)
            return holder === null || holder === commandId ? null : { key, heldBy: nameOf(holder) }
        },
        stop() {
            off()
            for (const types of registered.values()) for (const type of types) registry.unregister(type)
            registered.clear()
            held.clear()
        },
    }
}
