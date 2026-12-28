import type {
    Command,
    CommandContext,
    CommandJSON,
    CommandRegistration,
    CommandScope,
} from "./types"

export class CommandRegistry<TContext extends CommandContext = CommandContext> {
    private commands: Map<string, CommandRegistration<TContext>> = new Map()
    private shortcutMap: Map<string, string> = new Map()
    /** Bound commands' chords, keyed by scope and chord. */
    private boundShortcuts: Map<string, string> = new Map()
    /** Told after each change, for a command added or removed after mount
     *  (an extension's): the key walk and the Shortcuts page rebuild. */
    private listeners: Set<() => void> = new Set()
    private version = 0

    /** `listener` runs after each register, unregister and clear; the
     *  return stops it. */
    subscribe(listener: () => void): () => void {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
    }

    /** Moves on each change: what a hook re-renders on. */
    getVersion(): number {
        return this.version
    }

    private changed(): void {
        this.version++
        for (const listener of [...this.listeners]) listener()
    }

    /** A repeated type overwrites the earlier one, with a warning. A chord
     *  another type holds stays with that type: one default per chord (the
     *  KeybindingsProvider keeps the first too), and for a bound command one
     *  per chord in its scope. */
    register(registration: CommandRegistration<TContext>): void {
        if (this.commands.has(registration.type)) {
            console.warn(`Command type "${registration.type}" is already registered, overwriting`)
        }

        this.commands.set(registration.type, registration)

        if (registration.shortcut) {
            const map = registration.bound ? this.boundShortcuts : this.shortcutMap
            for (const key of this.chordKeys(registration)) {
                const holder = map.get(key)
                if (holder !== undefined && holder !== registration.type) {
                    console.error(`Shortcut "${registration.shortcut}" is already assigned to "${holder}"; "${registration.type}" gets none there`)
                } else {
                    map.set(key, registration.type)
                }
            }
        }
        this.changed()
    }

    /** A bound command's chord in each of its scopes (its fixed extra
     *  chords too); any other's one chord. */
    private chordKeys(registration: CommandRegistration<TContext>): string[] {
        if (!registration.bound) return [this.normalizeShortcut(registration.shortcut!)]
        const chords = [registration.shortcut!, ...(registration.fixed ? registration.alsoShortcuts ?? [] : [])]
        return commandScopes(registration).flatMap((scope) => chords.map((c) => `${scope} ${this.normalizeShortcut(c)}`))
    }

    unregister(type: string): boolean {
        const registration = this.commands.get(type)
        if (!registration) {
            return false
        }

        if (registration.shortcut) {
            const map = registration.bound ? this.boundShortcuts : this.shortcutMap
            for (const key of this.chordKeys(registration)) {
                if (map.get(key) === type) map.delete(key)
            }
        }

        this.commands.delete(type)
        this.changed()
        return true
    }

    get(type: string): CommandRegistration<TContext> | undefined {
        return this.commands.get(type)
    }

    has(type: string): boolean {
        return this.commands.has(type)
    }

    /** The command that is not bound on this chord. */
    getByShortcut(shortcut: string): string | undefined {
        const normalized = this.normalizeShortcut(shortcut)
        return this.shortcutMap.get(normalized)
    }

    /** The bound command that takes this chord in this scope. */
    getBoundCommand(scope: CommandScope, shortcut: string): string | undefined {
        return this.boundShortcuts.get(`${scope} ${this.normalizeShortcut(shortcut)}`)
    }

    getAll(): ReadonlyArray<CommandRegistration<TContext>> {
        return Array.from(this.commands.values())
    }

    getByCategory(category: string): ReadonlyArray<CommandRegistration<TContext>> {
        return Array.from(this.commands.values()).filter((r) => r.category === category)
    }

    getCategories(): string[] {
        const categories = new Set<string>()
        for (const reg of this.commands.values()) {
            if (reg.category) {
                categories.add(reg.category)
            }
        }
        return Array.from(categories).sort()
    }

    /** An unknown type is disabled; one without `enabled` is enabled. */
    isEnabled(type: string, context: TContext): boolean {
        const reg = this.commands.get(type)
        if (!reg) return false
        if (!reg.enabled) return true
        return reg.enabled(context)
    }

    /** Whether a menu item for the command is live: `enabled`, then
     *  `menuEnabled`. The OS menu greys by it, and so does the Omni menu. */
    isMenuEnabled(type: string, context: TContext): boolean {
        const reg = this.commands.get(type)
        if (!reg || !this.isEnabled(type, context)) return false
        return reg.menuEnabled ? reg.menuEnabled(context) : true
    }

    getAllWithState(context: TContext): Array<CommandRegistration<TContext> & { isEnabled: boolean }> {
        return Array.from(this.commands.values()).map(reg => ({
            ...reg,
            isEnabled: reg.enabled ? reg.enabled(context) : true,
        }))
    }

    deserialize(json: CommandJSON): Command<TContext> | null {
        const registration = this.commands.get(json.type)
        if (!registration) {
            console.warn(`Unknown command type: "${json.type}"`)
            return null
        }

        return registration.factory(json)
    }

    /** Normalized shortcut to command type. */
    getShortcuts(): ReadonlyMap<string, string> {
        return this.shortcutMap
    }

    hasShortcutConflict(shortcut: string): boolean {
        const normalized = this.normalizeShortcut(shortcut)
        return this.shortcutMap.has(normalized)
    }

    /** Lowercase, modifier aliases folded (command / meta to cmd, control to
     *  ctrl, option to alt) and modifiers sorted: "Shift+Cmd+Z" is "cmd+shift+z". */
    private normalizeShortcut(shortcut: string): string {
        const parts = shortcut.toLowerCase().split("+").map((p) => p.trim())

        const modifiers: string[] = []
        let key = ""

        for (const part of parts) {
            if (part === "cmd" || part === "command" || part === "meta") {
                modifiers.push("cmd")
            } else if (part === "ctrl" || part === "control") {
                modifiers.push("ctrl")
            } else if (part === "alt" || part === "option") {
                modifiers.push("alt")
            } else if (part === "shift") {
                modifiers.push("shift")
            } else {
                key = part
            }
        }

        modifiers.sort()

        return [...modifiers, key].join("+")
    }

    clear(): void {
        this.commands.clear()
        this.shortcutMap.clear()
        this.boundShortcuts.clear()
        this.changed()
    }
}

/** The scopes a command lives in: its `scopes`, else its `scope` (default
 *  `app`). */
export function commandScopes(registration: Pick<CommandRegistration<any>, "scope" | "scopes">): CommandScope[] {
    return registration.scopes && registration.scopes.length > 0 ? registration.scopes : [registration.scope ?? "app"]
}

let globalRegistry: CommandRegistry | null = null

export function getCommandRegistry<TContext extends CommandContext = CommandContext>(): CommandRegistry<TContext> {
    if (!globalRegistry) {
        globalRegistry = new CommandRegistry()
    }
    return globalRegistry as CommandRegistry<TContext>
}

/** Identity: gives an object literal the registration type. */
export function defineCommand<TContext extends CommandContext = CommandContext>(
    registration: CommandRegistration<TContext>
): CommandRegistration<TContext> {
    return registration
}
