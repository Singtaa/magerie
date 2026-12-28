/**
 * KeybindingsProvider: global shortcut interception, the scope walk,
 * text-input suppression and user overrides.
 *
 * State is split across three contexts so a consumer re-renders only for the
 * slice it reads:
 *
 *   1. Commands: stable callbacks, plus queries that read the latest state
 *      through refs. Never re-renders; use it to register and unregister.
 *   2. Labels: { keybindings, userOverrides }. Changes only when the
 *      definitions or a user remap change, so tooltip and menu labels follow a
 *      remap without re-rendering on every callback registration.
 *   3. Runtime: { callbackShortcuts, isTextInputFocused }. Changes on every
 *      text-input focus and transient registration; subscribe only to render
 *      on those (e.g. a hint bar that blanks while typing).
 *
 * A key walks the scope stack (scopeStack.ts) top-down with the callbacks and
 * the command on its chord: the first live one in the highest reachable scope
 * takes it, and inside one scope the callbacks go before the command. The
 * stack is a ref, read at the press: pushing never renders.
 */

import React, { createContext, useContext, useState, useCallback, useEffect, useRef, useMemo } from "react"
import { commandScopes, useCommands, useRegistryVersion } from "../commands"
import { onTextInputFocusChange, resetTextInputFocus, setTextInputFocused } from "./textInputFocus"
import { keyDiag } from "./keyDiag"
import { reachableScopes, scopeRank, setScopeProbe, walkOrder } from "./scopeStack"
import type { ScopeEntry } from "./scopeStack"
import type { KeybindingsState, KeybindingRegistration, CallbackShortcutRegistration, UserKeybinding, ShortcutMatch, NativeKeyboardEvent, PushScopeOptions, ScopeId, KeybindingsCommandsValue, KeybindingsLabelsValue, KeybindingsRuntimeValue } from "./types"
import { parseKeyboardEvent, normalizeShortcut, buildShortcutString, isPrintableKeyEvent, aliasCmdCtrl, platformUsesCtrlAsCmd, resolveCommandShortcut } from "./utils"

declare const magerie: {
    setGlobalKeyHandler: (handler: ((event: NativeKeyboardEvent) => boolean) | null) => void
    // Optional: present in the native build, absent in some test envs. Stops the
    // OS menu bar from eating Cmd+key chords while recording a keybinding.
    setShortcutCaptureMode?: (capturing: boolean) => void
}

const KeybindingsCommandsContext = createContext<KeybindingsCommandsValue | null>(null)
const KeybindingsLabelsContext = createContext<KeybindingsLabelsValue | null>(null)
const KeybindingsRuntimeContext = createContext<KeybindingsRuntimeValue | null>(null)

interface KeybindingsProviderProps {
    children: React.ReactNode
    /** The user overrides, followed: a new list (another window's change
     *  reaching the settings store, #808) replaces the provider's. */
    userOverrides?: UserKeybinding[]
    /** Called when this window sets (`override`) or removes (`null`) one
     *  command's override, for persistence. Per command, not the whole list:
     *  the persisted list is shared by every window (#808). */
    onUserOverrideChange?: (commandType: string, override: UserKeybinding | null) => void
    /** Runs a fanned-out key's callbacks so what they append is one undo
     *  step (the app passes actions' runAsOneStep). Default: runs them. */
    oneStep?: (run: () => void) => void
}

const NO_OVERRIDES: UserKeybinding[] = []
const RUN = (run: () => void) => run()

export function KeybindingsProvider({
    children,
    userOverrides = NO_OVERRIDES,
    onUserOverrideChange,
    oneStep = RUN,
}: KeybindingsProviderProps): React.ReactElement {
    const { execute, registry, getContext } = useCommands()
    const registryRef = useRef(registry)
    registryRef.current = registry
    // A command added or removed after mount (an extension's) rebuilds the
    // chords below.
    const registryVersion = useRegistryVersion(registry)

    // Two states for the two reactive contexts; the commands context reads
    // both through the refs below.
    const [labels, setLabels] = useState<KeybindingsLabelsValue>(() => ({
        keybindings: new Map(),
        userOverrides,
    }))

    const [runtime, setRuntime] = useState<KeybindingsRuntimeValue>(() => {
        // Before any child mounts (a field may focus in its mount effect).
        resetTextInputFocus()
        return {
            callbackShortcuts: new Map(),
            isTextInputFocused: false,
        }
    })

    // Refs mirror the latest state so every callback below can stay stable.
    const labelsRef = useRef(labels)
    labelsRef.current = labels
    const runtimeRef = useRef(runtime)
    runtimeRef.current = runtime

    // Registration order: inside one scope the newest runs first, so a layer
    // opened over another takes the key before it. Re-registering (a changed
    // `enabled`) counts as new.
    const registrationSeqRef = useRef(new WeakMap<CallbackShortcutRegistration, number>())
    const nextSeqRef = useRef(0)

    // The scope stack, one entry per push: a menu can open over a dialog,
    // and two nodes of a type can push its scope.
    const scopesRef = useRef<ScopeEntry[]>([])
    const nextScopeSeqRef = useRef(0)
    const pushScope = useCallback(({ id, modal = false }: PushScopeOptions) => {
        if (scopeRank(id) === undefined) throw new Error(`pushScope: "${id}" names no scope kind`)
        const entry: ScopeEntry = { id, modal, seq: ++nextScopeSeqRef.current }
        scopesRef.current = [...scopesRef.current, entry]
        let open = true
        return () => {
            if (!open) return
            open = false
            scopesRef.current = scopesRef.current.filter((e) => e !== entry)
        }
    }, [])
    const getScopes = useCallback(() => walkOrder(scopesRef.current).map((e) => e.id), [])
    useEffect(() => setScopeProbe(getScopes), [getScopes])
    const openModal = useCallback(() => pushScope({ id: "overlay:modal", modal: true }), [pushScope])
    const modalOpen = useCallback(() => scopesRef.current.some((e) => e.modal), [])

    const oneStepRef = useRef(oneStep)
    oneStepRef.current = oneStep

    const recordingInterceptorRef = useRef<((event: NativeKeyboardEvent) => void) | null>(null)
    const setRecordingInterceptor = useCallback((cb: ((event: NativeKeyboardEvent) => void) | null) => {
        recordingInterceptorRef.current = cb
        // So Cmd+N records the chord instead of firing New Document. The
        // binding is absent in some test envs.
        if (typeof magerie !== "undefined") {
            magerie.setShortcutCaptureMode?.(cb !== null)
        }
    }, [])

    useEffect(() => {
        const registrations = registry.getAll()
        const keybindings = new Map<string, KeybindingRegistration>()

        for (const reg of registrations) {
            // A bound command's key is its handlers' registration
            // (useCommandHandler), on its live chord.
            if (reg.shortcut && !reg.bound) {
                const normalized = normalizeShortcut(reg.shortcut)
                // One default per chord: a second would silently replace the
                // first. The app-commands test fails on one.
                const taken = keybindings.get(normalized)
                if (taken) {
                    console.error(`Duplicate default shortcut ${reg.shortcut}: ${taken.commandType} keeps it, ${reg.type} gets none`)
                    continue
                }
                keybindings.set(normalized, {
                    shortcut: reg.shortcut,
                    commandType: reg.type,
                    suppressInTextInput: true,
                })
            }
        }

        setLabels((s) => ({ ...s, keybindings }))
    }, [registry, registryVersion])

    // On Windows parseKeyboardEvent folds Ctrl into cmd, so the aliased form
    // is tried too: "Ctrl+X" and "Cmd+X" both fire on Ctrl-X.
    const findMatchingKeybinding = useCallback(
        (eventShortcut: string): ShortcutMatch | null => {
            const l = labelsRef.current
            const aliased = platformUsesCtrlAsCmd() ? aliasCmdCtrl(eventShortcut) : eventShortcut
            const candidates = aliased !== eventShortcut ? [eventShortcut, aliased] : [eventShortcut]

            for (const override of l.userOverrides) {
                if (override.disabled) continue
                if (registryRef.current.get(override.commandType)?.bound) continue
                const normalized = normalizeShortcut(override.shortcut)
                if (candidates.includes(normalized)) {
                    return {
                        commandType: override.commandType,
                        registration: {
                            shortcut: override.shortcut,
                            commandType: override.commandType,
                            isUserDefined: true,
                        },
                    }
                }
            }

            for (const candidate of candidates) {
                const registration = l.keybindings.get(candidate)
                if (registration) {
                    // Any override, even a disabled one, retires the
                    // default chord.
                    const userOverride = l.userOverrides.find(
                        (o) => o.commandType === registration.commandType
                    )
                    if (userOverride) {
                        return null
                    }

                    return {
                        commandType: registration.commandType,
                        registration,
                    }
                }
            }

            return null
        },
        []
    )

    const handleGlobalKeyDown = useCallback(
        (event: NativeKeyboardEvent): boolean => {
            if (recordingInterceptorRef.current) {
                keyDiag(event, () => "recording interceptor", getScopes, true)
                recordingInterceptorRef.current(event)
                return true
            }

            const r = runtimeRef.current

            if (event.isComposing) {
                keyDiag(event, () => "declined: an IME is composing", getScopes, r.isTextInputFocused)
                return false
            }

            const parsed = parseKeyboardEvent(event)

            const eventShortcut = buildShortcutString(parsed)

            const isPrintable = isPrintableKeyEvent(parsed)

            // One walk over the callbacks and the command on this chord, by
            // their scope's place; `app`, pushed or not, is always reached
            // and last. Inside one place the callbacks go before the command.
            // Same Windows cmd/ctrl aliasing as findMatchingKeybinding.
            const place = reachableScopes(walkOrder(scopesRef.current))
            const appPlace = place.get("app") ?? place.size
            const placeOfScope = (scope: ScopeId | readonly ScopeId[]): number =>
                typeof scope !== "string" ? Math.min(...scope.map(placeOfScope))
                    : scope === "app" ? appPlace : place.get(scope) ?? Number.POSITIVE_INFINITY

            const match = findMatchingKeybinding(eventShortcut)
            const commandReg = match ? registry.get(match.commandType) : undefined
            // The nearest of its scopes (`scopes`, else `scope`).
            const commandPlace = match ? placeOfScope(commandReg ? commandScopes(commandReg) : "app") : Number.POSITIVE_INFINITY
            let commandTried = false

            // True when the command took the key; false passes it on.
            const tryCommand = (): boolean => {
                commandTried = true
                if (!match) return false
                if (r.isTextInputFocused && match.registration.suppressInTextInput !== false) {
                    keyDiag(event, () => `dropped: text-input focused (${match.commandType})`, getScopes, r.isTextInputFocused)
                    return false
                }
                if (!commandReg) {
                    console.warn(`Keybinding registered for unknown command type: ${match.commandType}`)
                    return false
                }
                if (commandPlace === Number.POSITIVE_INFINITY) {
                    const why = modalOpen() ? "a modal overlay is open" : "scope not reached"
                    keyDiag(event, () => `dropped: ${why} (${match.commandType} lives in ${commandReg.scope})`, getScopes, r.isTextInputFocused)
                    return false
                }
                // A command the menu would grey out does not run on its key
                // either: the key passes on.
                if (!registry.isEnabled(match.commandType, getContext())) {
                    keyDiag(event, () => `dropped: ${match.commandType} not enabled`, getScopes, r.isTextInputFocused)
                    return false
                }
                // The command's own policy, so a remapped chord keeps it.
                if (event.repeat && commandReg.repeat === false) {
                    keyDiag(event, () => `passed: ${match.commandType} (repeat)`, getScopes, r.isTextInputFocused)
                    return false
                }
                try {
                    const cmd = commandReg.factory({
                        type: match.commandType,
                        id: `shortcut-${Date.now()}-${Math.random().toString(36).slice(2)}`,
                        label: match.commandType,
                        payload: {},
                        timestamp: Date.now(),
                    })
                    const result = execute(cmd)
                    keyDiag(event, () => `command ${match.commandType} ${result.success ? "ok" : result.declined ? "declined" : "failed"}`, getScopes, r.isTextInputFocused)
                    return result.success
                } catch (error) {
                    console.error(`Error executing command ${match.commandType}:`, error)
                    return false
                }
            }

            const aliasedShortcut = platformUsesCtrlAsCmd() ? aliasCmdCtrl(eventShortcut) : eventShortcut
            const directRegs = r.callbackShortcuts.get(eventShortcut)
            const aliasRegs = aliasedShortcut !== eventShortcut ? r.callbackShortcuts.get(aliasedShortcut) : undefined
            const callbackRegistrations = [...(directRegs ?? []), ...(aliasRegs ?? [])]
            if (callbackRegistrations.length > 0) {
                const seq = registrationSeqRef.current
                const placeOf = (reg: CallbackShortcutRegistration) => placeOfScope(reg.scope)
                const sorted = [...callbackRegistrations].sort((a, b) =>
                    placeOf(a) - placeOf(b) || (seq.get(b) ?? 0) - (seq.get(a) ?? 0)
                )

                // Once per registration per press: a `when` is asked once.
                const liveSeen = new Map<CallbackShortcutRegistration, boolean>()
                const live = (reg: CallbackShortcutRegistration): boolean => {
                    let is = liveSeen.get(reg)
                    if (is === undefined) {
                        is = liveNow(reg)
                        liveSeen.set(reg, is)
                    }
                    return is
                }
                const liveNow = (reg: CallbackShortcutRegistration): boolean => {
                    if (r.isTextInputFocused && (isPrintable || reg.suppressInTextInput !== false)) return false
                    if (placeOf(reg) === Number.POSITIVE_INFINITY) {
                        keyDiag(event, () => `passed: ${reg.id} (scope ${reg.scope} not reached)`, getScopes, r.isTextInputFocused)
                        return false
                    }
                    if (reg.when && !reg.when()) {
                        keyDiag(event, () => `passed: ${reg.id} (when)`, getScopes, r.isTextInputFocused)
                        return false
                    }
                    return true
                }

                for (const reg of sorted) {
                    // The command's place comes before this callback's.
                    if (!commandTried && placeOf(reg) > commandPlace && tryCommand()) return true
                    if (!live(reg)) continue
                    if (event.repeat && reg.repeat === false) {
                        keyDiag(event, () => `passed: ${reg.id} (repeat)`, getScopes, r.isTextInputFocused)
                        continue
                    }

                    // A fan-out key runs every live registration of its group
                    // (a node key, on every selected node of the type), and
                    // what they append is one undo step.
                    const group = reg.fanOut
                        ? sorted.filter((o) => o === reg || (o.fanOut === reg.fanOut && live(o) && !(event.repeat && o.repeat === false)))
                        : [reg]

                    // Consumes the key even if the callback does nothing: gate
                    // with `enabled` or `when`. A throw falls through to the next one.
                    let ran = false
                    oneStepRef.current(() => {
                        for (const one of group) {
                            try {
                                keyDiag(event, () => `callback ${one.id} in ${[one.scope].flat().join("/")}`, getScopes, r.isTextInputFocused)
                                one.callback()
                                ran = true
                            } catch (error) {
                                console.error(`Error executing callback shortcut ${one.id}:`, error)
                            }
                        }
                    })
                    if (ran) return true
                }
            }

            if (!commandTried) {
                if (!match) {
                    keyDiag(event, () => `no binding for ${eventShortcut}`, getScopes, r.isTextInputFocused)
                    return false
                }
                return tryCommand()
            }
            return false
        },
        [execute, registry, getContext, findMatchingKeybinding, modalOpen, getScopes]
    )

    useEffect(() => {
        if (typeof magerie !== "undefined" && magerie.setGlobalKeyHandler) {
            magerie.setGlobalKeyHandler(handleGlobalKeyDown)
            return () => {
                magerie.setGlobalKeyHandler(null)
            }
        }
    }, [handleGlobalKeyDown])

    // The module flag is the truth; this mirrors it into the runtime state.
    // A focused field is the text scope, on top of the stack.
    const textScopePopRef = useRef<(() => void) | null>(null)
    const applyTextInputFocus = useCallback(
        (focused: boolean) => {
            if (focused && !textScopePopRef.current) {
                textScopePopRef.current = pushScope({ id: "text" })
            } else if (!focused && textScopePopRef.current) {
                textScopePopRef.current()
                textScopePopRef.current = null
            }
            setRuntime((s) => ({ ...s, isTextInputFocused: focused }))
        },
        [pushScope]
    )

    useEffect(() => {
        onTextInputFocusChange(applyTextInputFocus)
        return () => {
            onTextInputFocusChange(null)
        }
    }, [applyTextInputFocus])

    const registerCallbackShortcut = useCallback((registration: CallbackShortcutRegistration) => {
        const normalized = normalizeShortcut(registration.shortcut)
        registrationSeqRef.current.set(registration, ++nextSeqRef.current)
        setRuntime((s) => {
            const callbackShortcuts = new Map(s.callbackShortcuts)
            const existing = callbackShortcuts.get(normalized) || []
            const filtered = existing.filter((r) => r.id !== registration.id)
            callbackShortcuts.set(normalized, [...filtered, registration])
            return { ...s, callbackShortcuts }
        })
    }, [])

    const unregisterCallbackShortcut = useCallback((id: string) => {
        setRuntime((s) => {
            const callbackShortcuts = new Map(s.callbackShortcuts)
            for (const [shortcut, registrations] of callbackShortcuts) {
                const filtered = registrations.filter((r) => r.id !== id)
                if (filtered.length !== registrations.length) {
                    if (filtered.length === 0) {
                        callbackShortcuts.delete(shortcut)
                    } else {
                        callbackShortcuts.set(shortcut, filtered)
                    }
                    break
                }
            }
            return { ...s, callbackShortcuts }
        })
    }, [])

    const onUserOverrideChangeRef = useRef(onUserOverrideChange)
    onUserOverrideChangeRef.current = onUserOverrideChange

    // Advances labelsRef itself: an input handler's setState renders only at
    // the end of its dispatch (#784), so a second call in the same handler
    // (Settings' Reset all loops removeUserOverride) must build on the first
    // call's result, not on the last render's. The state update is
    // functional so a keybinding registered in the same batch survives it.
    const applyUserOverrides = useCallback((overrides: UserKeybinding[]) => {
        labelsRef.current = { ...labelsRef.current, userOverrides: overrides }
        setLabels((s) => ({ ...s, userOverrides: overrides }))
    }, [])

    // Follow the prop: another window's change arrives as a new list.
    const followedOverridesRef = useRef(userOverrides)
    useEffect(() => {
        if (userOverrides === followedOverridesRef.current) return
        followedOverridesRef.current = userOverrides
        applyUserOverrides(userOverrides)
    }, [userOverrides, applyUserOverrides])

    const setUserOverride = useCallback((override: UserKeybinding) => {
        const overrides = labelsRef.current.userOverrides.filter((o) => o.commandType !== override.commandType)
        overrides.push(override)
        applyUserOverrides(overrides)
        onUserOverrideChangeRef.current?.(override.commandType, override)
    }, [applyUserOverrides])

    const removeUserOverride = useCallback((commandType: string) => {
        applyUserOverrides(labelsRef.current.userOverrides.filter((o) => o.commandType !== commandType))
        onUserOverrideChangeRef.current?.(commandType, null)
    }, [applyUserOverrides])

    const getUserOverrides = useCallback(() => labelsRef.current.userOverrides, [])

    const getActiveKeybindings = useCallback(
        () => Array.from(labelsRef.current.keybindings.values()),
        []
    )

    const runCommand = useCallback((commandType: string): boolean => {
        const r = runtimeRef.current
        const place = reachableScopes(walkOrder(scopesRef.current))
        const appPlace = place.get("app") ?? place.size
        const placeOfScope = (scope: ScopeId | readonly ScopeId[]): number =>
            typeof scope !== "string" ? Math.min(...scope.map(placeOfScope))
                : scope === "app" ? appPlace : place.get(scope) ?? Number.POSITIVE_INFINITY
        const placeOf = (reg: CallbackShortcutRegistration): number => placeOfScope(reg.scope)
        const seq = registrationSeqRef.current
        const live: CallbackShortcutRegistration[] = []
        for (const regs of r.callbackShortcuts.values()) {
            for (const reg of regs) {
                if (reg.command !== commandType || placeOf(reg) === Number.POSITIVE_INFINITY) continue
                if (r.isTextInputFocused && reg.suppressInTextInput !== false) continue
                if (reg.when && !reg.when()) continue
                live.push(reg)
            }
        }
        if (live.length === 0) return false
        live.sort((a, b) => (seq.get(b) ?? 0) - (seq.get(a) ?? 0))
        const group = registryRef.current.get(commandType)?.fanOut === false ? [live[0]] : live
        oneStepRef.current(() => {
            for (const one of group) {
                try {
                    one.callback()
                } catch (error) {
                    console.error(`Error running ${commandType} (${one.id}):`, error)
                }
            }
        })
        return true
    }, [])

    const getKeybindingForCommand = useCallback((commandType: string) => {
        const reg = registryRef.current.get(commandType)
        return resolveCommandShortcut(labelsRef.current, commandType, reg?.bound ? reg.shortcut : undefined)
    }, [])

    // Every callback inside is stable, so this identity never changes.
    const commandsValue = useMemo<KeybindingsCommandsValue>(() => ({
        openModal,
        pushScope,
        getScopes,
        setTextInputFocused,
        registerCallbackShortcut,
        unregisterCallbackShortcut,
        setUserOverride,
        removeUserOverride,
        getUserOverrides,
        getActiveKeybindings,
        runCommand,
        getKeybindingForCommand,
        setRecordingInterceptor,
    }), [
        openModal,
        pushScope,
        getScopes,
        registerCallbackShortcut,
        unregisterCallbackShortcut,
        setUserOverride,
        removeUserOverride,
        getUserOverrides,
        getActiveKeybindings,
        runCommand,
        getKeybindingForCommand,
        setRecordingInterceptor,
    ])

    return (
        <KeybindingsCommandsContext.Provider value={commandsValue}>
            <KeybindingsLabelsContext.Provider value={labels}>
                <KeybindingsRuntimeContext.Provider value={runtime}>
                    {children}
                </KeybindingsRuntimeContext.Provider>
            </KeybindingsLabelsContext.Provider>
        </KeybindingsCommandsContext.Provider>
    )
}

/** Never re-renders on keybindings state changes. Throws without a provider. */
export function useKeybindingsCommands(): KeybindingsCommandsValue {
    const context = useContext(KeybindingsCommandsContext)
    if (!context) {
        throw new Error("useKeybindingsCommands must be used within a KeybindingsProvider")
    }
    return context
}

/** Null without a provider. */
export function useKeybindingsCommandsOptional(): KeybindingsCommandsValue | null {
    return useContext(KeybindingsCommandsContext)
}

/**
 * Re-renders when the shortcut definitions or user remaps change, not on
 * callback registrations. For shortcut labels and the shortcut editor.
 */
export function useKeybindingsLabelsState(): KeybindingsLabelsValue {
    const context = useContext(KeybindingsLabelsContext)
    if (!context) {
        throw new Error("useKeybindingsLabelsState must be used within a KeybindingsProvider")
    }
    return context
}

export function useKeybindingsLabelsStateOptional(): KeybindingsLabelsValue | null {
    return useContext(KeybindingsLabelsContext)
}

/**
 * Re-renders on every text-input focus and callback registration; use only
 * to render on those.
 */
export function useKeybindingsRuntimeState(): KeybindingsRuntimeValue {
    const context = useContext(KeybindingsRuntimeContext)
    if (!context) {
        throw new Error("useKeybindingsRuntimeState must be used within a KeybindingsProvider")
    }
    return context
}

/**
 * @deprecated Prefer useKeybindingsCommands() for register/unregister or
 * useKeybindingsLabelsState() when rendering shortcut labels. This combined
 * hook subscribes to all three contexts and re-renders consumers on any
 * keybinding state change — which is exactly the cascade the split fixes.
 */
export interface KeybindingsContextValue extends KeybindingsCommandsValue {
    state: KeybindingsState
}

export function useKeybindings(): KeybindingsContextValue {
    const commands = useContext(KeybindingsCommandsContext)
    const labels = useContext(KeybindingsLabelsContext)
    const runtime = useContext(KeybindingsRuntimeContext)
    if (!commands || !labels || !runtime) {
        throw new Error("useKeybindings must be used within a KeybindingsProvider")
    }
    return {
        ...commands,
        state: {
            keybindings: labels.keybindings,
            userOverrides: labels.userOverrides,
            callbackShortcuts: runtime.callbackShortcuts,
            isTextInputFocused: runtime.isTextInputFocused,
        },
    }
}

export function useKeybindingsOptional(): KeybindingsContextValue | null {
    const commands = useContext(KeybindingsCommandsContext)
    const labels = useContext(KeybindingsLabelsContext)
    const runtime = useContext(KeybindingsRuntimeContext)
    if (!commands || !labels || !runtime) return null
    return {
        ...commands,
        state: {
            keybindings: labels.keybindings,
            userOverrides: labels.userOverrides,
            callbackShortcuts: runtime.callbackShortcuts,
            isTextInputFocused: runtime.isTextInputFocused,
        },
    }
}
