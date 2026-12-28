import type { CommandScope } from "../commands"

export interface KeybindingRegistration {
    shortcut: string
    commandType: string
    /** Default true. */
    suppressInTextInput?: boolean
    /** A user override, not a built-in. */
    isUserDefined?: boolean
}

/** A key scope: the commands module's CommandScope, which says how the walk
 *  ranks them. */
export type ScopeId = CommandScope

export interface PushScopeOptions {
    id: ScopeId
    /** Stops the walk below this scope, except for app: a dialog, a menu,
     *  Settings. */
    modal?: boolean
}

/** A shortcut that runs a callback instead of a command. */
export interface CallbackShortcutRegistration {
    shortcut: string
    /** The key unregistration uses. */
    id: string
    callback: () => void
    /** Default true. */
    suppressInTextInput?: boolean
    /** The scope it lives in: live only while that scope is pushed and
     *  reachable, and ranked by the scope; inside one scope the newest
     *  registration runs first. `app` is always reached. A list (a bound
     *  command's `scopes`) is live while any is reached, ranked by the
     *  highest reached. */
    scope: ScopeId | readonly ScopeId[]
    /** Read at the press: false passes the key to the next registration, as
     *  if this one were not there. For a condition a render does not track. */
    when?: () => boolean
    /** A group name (a node type): the press runs every live registration
     *  of the group on this chord, not only the first, as one undo step. */
    fanOut?: string
    /** False skips the held key's repeats, so a press that adds or toggles
     *  runs once per press. Default true: held arrows keep stepping. */
    repeat?: boolean
    /** The bound command this handler serves (useCommandHandler), so the
     *  command can run without its key (runCommand). */
    command?: string
}

export interface ParsedShortcut {
    /** Lowercase; Backspace arrives as "delete", Escape as "esc". */
    key: string
    modifiers: {
        cmd: boolean   // Meta on Mac; Ctrl on Windows
        ctrl: boolean  // Ctrl on Mac; always false on Windows
        alt: boolean   // Alt / Option
        shift: boolean
        /** The Windows key, on Windows only. It is the OS's (#1030): a chord
         *  on it matches no binding, types nothing and records nothing. */
        win?: boolean
    }
}

export interface ShortcutMatch {
    commandType: string
    registration: KeybindingRegistration
}

export interface UserKeybinding {
    /** Undefined for a new binding. */
    originalShortcut?: string
    shortcut: string
    commandType: string
    disabled?: boolean
}

export interface KeybindingsState {
    isTextInputFocused: boolean
    /** Keyed by normalized shortcut. */
    keybindings: Map<string, KeybindingRegistration>
    /** Keyed by normalized shortcut. */
    callbackShortcuts: Map<string, CallbackShortcutRegistration[]>
    userOverrides: UserKeybinding[]
}

export interface NativeKeyboardEvent {
    key: string
    code: string
    shiftKey: boolean
    ctrlKey: boolean
    altKey: boolean
    metaKey: boolean
    repeat: boolean
    /** Fired during an IME composition: the key is the IME's. */
    isComposing?: boolean
    /** Event time in seconds on the pointer events' clock (macOS: since boot,
     *  the `magerie.systemUptime()` epoch). 0 = not stamped. */
    timestamp?: number
    preventDefault: () => void
    stopPropagation: () => void
}

export type GlobalKeyHandler = (event: NativeKeyboardEvent) => boolean

export interface KeybindingsCommandsValue {
    /** A modal overlay (dialog, right-click menu, Settings) opened: until the
     *  returned close runs, the walk stops at it, so the board's keys go
     *  quiet and the overlay's own keys get them. Not reactive: the
     *  dispatcher reads it at the press. A modal scope, "overlay:modal". */
    openModal: () => () => void

    /** Pushes a scope until the returned pop runs. Not reactive: the
     *  dispatcher reads the stack at the press. */
    pushScope: (options: PushScopeOptions) => () => void

    /** The pushed scopes in walk order, one per id. Snapshot read. */
    getScopes: () => ScopeId[]

    /** Writes the one text-input flag (isTextInputFocused()) and pushes or
     *  pops the text scope. */
    setTextInputFocused: (focused: boolean) => void

    /** Replaces a registration with the same id on the same shortcut. */
    registerCallbackShortcut: (registration: CallbackShortcutRegistration) => void

    /** Removes the id from the first shortcut that holds it. */
    unregisterCallbackShortcut: (id: string) => void

    /** Replaces the command's override; reports it to onUserOverrideChange. */
    setUserOverride: (override: UserKeybinding) => void

    /** Reports `null` to onUserOverrideChange. */
    removeUserOverride: (commandType: string) => void

    /** Snapshot read, not reactive. */
    getUserOverrides: () => UserKeybinding[]

    /** Snapshot read, not reactive. */
    getActiveKeybindings: () => KeybindingRegistration[]

    /** Runs a bound command's live handlers as its key would, whatever its
     *  chord: the ones whose scope the walk reaches, newest first, each one
     *  unless the command sets `fanOut: false`, as one undo step. False when
     *  none is live. A Space tap runs the play keys this way. */
    runCommand: (commandType: string) => boolean

    /** An enabled override's shortcut, else the registered one; none for a
     *  disabled override (resolveCommandShortcut).
     *  Snapshot read: to re-render on a remap, use
     *  useKeybindingsLabelsState(). */
    getKeybindingForCommand: (commandType: string) => string | undefined

    /** While set, every key event goes to the callback instead of the
     *  shortcuts, and the OS menu bar stops eating Cmd chords. */
    setRecordingInterceptor: (callback: ((event: NativeKeyboardEvent) => void) | null) => void
}

export interface KeybindingsLabelsValue {
    keybindings: Map<string, KeybindingRegistration>
    userOverrides: UserKeybinding[]
}

export interface KeybindingsRuntimeValue {
    callbackShortcuts: Map<string, CallbackShortcutRegistration[]>
    isTextInputFocused: boolean
}

export interface ModifierState {
    altKey: boolean
    ctrlKey: boolean
    shiftKey: boolean
    metaKey: boolean
}

/** Who took a key, as a sink hears it: the key and its modifiers, and the
 *  outcome ("command graph.zoomToFit ok"). */
export interface KeyOutcome {
    key: string
    code: string
    shiftKey: boolean
    ctrlKey: boolean
    altKey: boolean
    metaKey: boolean
    outcome: string
}
