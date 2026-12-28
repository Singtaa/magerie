import { useEffect, useCallback, useMemo, useRef } from "react"
import {
    useKeybindingsCommands,
    useKeybindingsCommandsOptional,
    useKeybindingsLabelsState,
    useKeybindingsLabelsStateOptional,
    useKeybindingsRuntimeState,
} from "./KeybindingsProvider"
import { commandScopes, useCommandsOptional } from "../commands"
import type { CommandRegistration } from "../commands"
import type { CallbackShortcutRegistration, ScopeId } from "./types"
import { normalizeShortcut, resolveCommandShortcut } from "./utils"
import { scopesMeeting } from "./scopeStack"
import { focusTextInputAhead } from "./textInputFocus"

/**
 * Marks a modal overlay (a dialog, a right-click menu, Settings) while
 * mounted and `active` (default true): the walk stops at it, so the board's
 * keys go quiet and its own Escape and Enter reach it. A panel
 * the board keeps working beside (a node's popover) does not call this.
 * With no KeybindingsProvider it does nothing.
 */
export function useModalKeys(active: boolean = true): void {
    const keybindings = useKeybindingsCommandsOptional()
    const initialKeybindings = useRef(keybindings)
    useEffect(() => {
        const kb = initialKeybindings.current
        if (active && kb) return kb.openModal()
    }, [active])
}

/**
 * Pushes the scope while mounted and `active` (default true): bindings in it
 * are live, ranked by the scope (types.ts `ScopeId`). `modal` stops the walk
 * below it, except for app. With no KeybindingsProvider it does nothing.
 *
 * @example
 * function PenPathOverlay({ draftOpen }) {
 *     useScope("edit:pen", draftOpen)
 *     useShortcut("Escape", finish, { scope: "edit:pen", enabled: draftOpen })
 * }
 */
export function useScope(id: ScopeId, active: boolean = true, options?: { modal?: boolean }): void {
    const keybindings = useKeybindingsCommandsOptional()
    const initialKeybindings = useRef(keybindings)
    const modal = options?.modal === true
    useEffect(() => {
        const kb = initialKeybindings.current
        if (active && kb) return kb.pushScope({ id, modal })
    }, [id, active, modal])
}

/**
 * For a text input's onFocus / onBlur: while it has focus, shortcuts with
 * `suppressInTextInput` (the default) do not fire.
 *
 * @example
 * function MyTextInput() {
 *     const { onFocus, onBlur } = useTextInputFocus()
 *     return <TextInput onFocus={onFocus} onBlur={onBlur} />
 * }
 */
export function useTextInputFocus(): {
    onFocus: () => void
    onBlur: () => void
} {
    const { setTextInputFocused } = useKeybindingsCommands()

    const onFocus = useCallback(() => {
        setTextInputFocused(true)
    }, [setTextInputFocused])

    const onBlur = useCallback(() => {
        setTextInputFocused(false)
    }, [setTextInputFocused])

    return { onFocus, onBlur }
}

/**
 * For a field editor that opens on a press: the returned call sets the
 * text-input flag before the editor's TextInput focuses, and the hook clears
 * that early flag if the editor unmounts before anything else wrote it (an
 * editor left open when its row goes away would otherwise leave every board
 * key dead).
 */
export function useTextInputFocusAhead(): () => void {
    const releaseRef = useRef<(() => void) | null>(null)
    useEffect(() => () => {
        releaseRef.current?.()
        releaseRef.current = null
    }, [])
    return useCallback(() => {
        releaseRef.current = focusTextInputAhead()
    }, [])
}

/**
 * The command's shortcut, a user override first; undefined if it has none or
 * its override is disabled.
 *
 * @example
 * function UndoButton() {
 *     const shortcut = useCommandShortcut("graph.undo")
 *     return <Button>Undo {shortcut && `(${formatShortcutForDisplay(shortcut)})`}</Button>
 * }
 */
export function useCommandShortcut(commandType: string): string | undefined {
    // The labels slice re-renders on a remap only, not on every transient
    // callback-shortcut registration.
    const reg = useCommandsOptional()?.registry.get(commandType)
    return resolveCommandShortcut(useKeybindingsLabelsState(), commandType, reg?.bound ? reg.shortcut : undefined)
}

/**
 * Reads any command's live chord (its remap, else its registered one, a bound
 * command's included; none after a disabled override), for labels that name
 * several keys. Null without a KeybindingsProvider. Re-renders on a remap
 * only.
 */
export function useShortcutResolver(): ((commandType: string) => string | undefined) | null {
    const labels = useKeybindingsLabelsStateOptional()
    const registry = useCommandsOptional()?.registry
    return useMemo(() => {
        if (!labels) return null
        return (commandType: string) => {
            const reg = registry?.get(commandType)
            return resolveCommandShortcut(labels, commandType, reg?.bound ? reg.shortcut : undefined)
        }
    }, [labels, registry])
}

/**
 * The command that takes this command's live chord while its own scope is up
 * (a node selected): `chordMeeting` "over". For a tooltip that says N adds a
 * Flipbook frame while one is selected. Undefined when none does.
 */
export function useCommandShadow(commandType: string | undefined): { label: string; category?: string } | undefined {
    const resolve = useShortcutResolver()
    const registry = useCommandsOptional()?.registry
    return useMemo(() => {
        if (!commandType || !resolve || !registry) return undefined
        const chord = resolve(commandType)
        if (!chord) return undefined
        const norm = normalizeShortcut(chord)
        const own = registry.get(commandType)
        if (!own) return undefined
        for (const other of registry.getAll()) {
            if (other.type === commandType || !other.label) continue
            const theirs = resolve(other.type)
            if (!theirs || normalizeShortcut(theirs) !== norm) continue
            if (scopesMeeting(commandScopes(other), commandScopes(own)) === "over") return { label: other.label, category: other.category }
        }
        return undefined
    }, [commandType, resolve, registry])
}

/**
 * Binds a handler to a bound command (a node key; commands `bound`): its
 * live chord, the registered one or the user's remap, runs the handler while
 * mounted and `enabled`, in the command's scope, and every live handler of
 * the command runs unless the command sets `fanOut: false`. Like
 * useShortcut it always consumes the key: gate it with `enabled` or
 * `when`. `declare` registers the command first in a registry that lacks
 * it (a harness without the app's catalog). Without a KeybindingsProvider it
 * does nothing.
 *
 * @example
 * function FlipbookNode({ selected }) {
 *     useScope("node:flipbook", selected)
 *     useCommandHandler("flipbook.addFrame", addFrame, { enabled: selected })
 * }
 */
export function useCommandHandler(
    commandType: string,
    handler: () => void,
    options: { enabled?: boolean; when?: () => boolean; declare?: CommandRegistration<any> } = {},
): void {
    const registry = useCommandsOptional()?.registry
    if (registry && options.declare && !registry.has(commandType)) registry.register(options.declare)
    const reg = registry?.get(commandType)
    const labels = useKeybindingsLabelsStateOptional()
    const chord = labels && reg?.bound ? resolveCommandShortcut(labels, commandType, reg.shortcut) : undefined
    // With no chord (a disabled override) the handler still registers, on
    // "", which no key matches: runCommand still reaches it. A fixed key's
    // extra chords (Backspace beside Delete) register beside it.
    const chords = [chord ?? "", ...(chord && reg?.fixed ? reg.alsoShortcuts ?? [] : [])].join("\n")
    const scopes = reg ? commandScopes(reg).join("\n") : "app"
    const fanOut = reg?.fanOut === false ? undefined : commandType
    const enabled = options.enabled !== false && reg?.bound === true

    const kb = useKeybindingsCommandsOptional()
    const kbRef = useRef(kb)
    kbRef.current = kb
    const handlerRef = useRef(handler)
    handlerRef.current = handler
    const whenRef = useRef(options.when)
    whenRef.current = options.when
    const idRef = useRef(`command-${commandType}-${Math.random().toString(36).slice(2)}`)

    useEffect(() => {
        const provider = kbRef.current
        if (!provider || !enabled) return
        const scope = scopes.split("\n") as ScopeId[]
        const ids = chords.split("\n").map((shortcut, i) => {
            const id = `${idRef.current}-${i}`
            provider.registerCallbackShortcut({
                shortcut,
                id,
                callback: () => handlerRef.current(),
                when: () => whenRef.current?.() ?? true,
                scope: scope.length === 1 ? scope[0] : scope,
                fanOut,
                repeat: reg?.repeat,
                command: commandType,
            })
            return id
        })
        return () => {
            const current = kbRef.current
            if (current) for (const id of ids) current.unregisterCallbackShortcut(id)
        }
    }, [chords, scopes, fanOut, reg?.repeat, commandType, enabled])
}


/**
 * @example
 * function ShortcutOverlay() {
 *     const isTyping = useIsTextInputFocused()
 *     if (isTyping) return null
 *     return <ShortcutHints />
 * }
 */
export function useIsTextInputFocused(): boolean {
    const runtime = useKeybindingsRuntimeState()
    return runtime.isTextInputFocused
}

/**
 * A callback shortcut, registered while mounted. It always consumes the key:
 * gate it with `enabled`, never with an early return inside the callback.
 * With no KeybindingsProvider at mount it does nothing for the component's
 * life.
 *
 * @example
 * function PenPathOverlay() {
 *     useScope("edit:pen", draftOpen)
 *     useShortcut("Escape", finish, { scope: "edit:pen", enabled: draftOpen })
 * }
 */
export function useShortcut(
    shortcut: string,
    callback: () => void,
    options: {
        /** Default true. */
        suppressInTextInput?: boolean
        /** Live only while this scope is pushed and reached, and ranked by
         *  it; `app` is always reached. */
        scope: ScopeId
        /** False unregisters the shortcut, so a callback that would do
         *  nothing does not swallow the key from a lower registration on the
         *  same shortcut. Default true. */
        enabled?: boolean
        /** Read at the press: false passes the key on, like `enabled`
         *  false, for a condition this component does not render from. */
        when?: () => boolean
        /** Run with every other live registration of this group name on the
         *  chord (a node key on every selected node of its type), as one
         *  undo step. */
        fanOut?: string
        /** False skips the held key's repeats. Default true. */
        repeat?: boolean
        /** The bound command it serves; set by useCommandHandler. */
        command?: string
    }
): void {
    const keybindings = useKeybindingsCommandsOptional()

    const idRef = useRef(`callback-${shortcut}-${Math.random().toString(36).slice(2)}`)

    // Refs, so a new callback or context value does not re-register: the
    // context value changes on every state update, register/unregister do not.
    const callbackRef = useRef(callback)
    callbackRef.current = callback
    const whenRef = useRef(options.when)
    whenRef.current = options.when

    const keybindingsRef = useRef(keybindings)
    keybindingsRef.current = keybindings

    const initialKeybindings = useRef(keybindings)

    const enabled = options.enabled !== false

    useEffect(() => {
        const kb = initialKeybindings.current
        if (!kb || !enabled) return

        const id = idRef.current
        const registration: CallbackShortcutRegistration = {
            shortcut,
            id,
            callback: () => callbackRef.current(),
            when: () => whenRef.current?.() ?? true,
            suppressInTextInput: options.suppressInTextInput,
            scope: options.scope,
            fanOut: options.fanOut,
            repeat: options.repeat,
            command: options.command,
        }

        kb.registerCallbackShortcut(registration)

        return () => {
            // The current provider, in case it was swapped.
            const currentKb = keybindingsRef.current
            if (currentKb) {
                currentKb.unregisterCallbackShortcut(id)
            }
        }
    }, [
        shortcut,
        options.suppressInTextInput,
        options.scope,
        options.fanOut,
        options.repeat,
        options.command,
        enabled,
        // keybindings deliberately left out: read through the ref.
    ])
}
