// Global keyboard shortcuts: command- or callback-backed, active per context,
// suppressed while a text input has focus, and overridable by the user.

export {
    KeybindingsProvider,
    useKeybindings,
    useKeybindingsOptional,
    useKeybindingsCommands,
    useKeybindingsCommandsOptional,
    useKeybindingsLabelsState,
    useKeybindingsLabelsStateOptional,
    useKeybindingsRuntimeState,
} from "./KeybindingsProvider"


export {
    useModalKeys,
    useScope,
    useTextInputFocus,
    useTextInputFocusAhead,
    useCommandShortcut,
    useCommandHandler,
    useShortcutResolver,
    useCommandShadow,
    useIsTextInputFocused,
    useShortcut,
} from "./hooks"

export { setTextInputFocused, onTextInputFocusChange, isTextInputFocused } from "./textInputFocus"
export { subscribeModifiers } from "./modifierObserver"

export {
    parseKeyboardEvent,
    normalizeShortcut,
    buildShortcutString,
    formatShortcutForDisplay,
    formatModifierGlyphs,
    shortcutsConflict,
    isPrintableKeyEvent,
    parseShortcutString,
    resolveCommandShortcut,
} from "./utils"

export type { KeyOutcome, KeybindingRegistration, CallbackShortcutRegistration, ParsedShortcut, ShortcutMatch, UserKeybinding, KeybindingsState, NativeKeyboardEvent, GlobalKeyHandler, ScopeId, PushScopeOptions, KeybindingsCommandsValue, KeybindingsLabelsValue, KeybindingsRuntimeValue, ModifierState } from "./types"

// Dev-build key log (#767): the app entry starts it; tests never do.
export { startKeyDiagLog, setKeyOutcomeSink } from "./keyDiag"

// How two scopes meet on one chord (the Shortcuts page).
export { chordMeeting, scopesMeeting } from "./scopeStack"
