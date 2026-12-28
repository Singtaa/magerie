# Keybindings System

Global keyboard shortcut handling by scope, with command integration.

## Features

- **Command Integration** - Shortcuts execute registered commands (undo is not here: it lives in ActionLog, `js/src/actions`)
- **Scoped** - A key walks the pushed scopes (a field, overlays, edit modes, members, nodes, the board, the app), and the innermost live binding takes it
- **Text Input Suppression** - Shortcuts automatically disabled while typing in TextInput
- **User Customization** - Override default shortcuts with user preferences

## Quick Start

```tsx
import { CommandProvider } from "../commands"
import { KeybindingsProvider, useKeybindings } from "../keybindings"

function App() {
    const getContext = useCallback(() => ({
        timestamp: Date.now(),
        graph: graphRef.current,
    }), [])

    return (
        <CommandProvider getContext={getContext}>
            <KeybindingsProvider>
                <Editor />
            </KeybindingsProvider>
        </CommandProvider>
    )
}
```

## Registering Shortcuts

Shortcuts are registered alongside commands in the CommandRegistry:

```tsx
import { getCommandRegistry, createCommand } from "../commands"

const registry = getCommandRegistry()

registry.register({
    type: "edit.undo",
    factory: (json) => createUndoCommand(json.payload),
    shortcut: "Cmd+Z",  // Shortcut registered here
    category: "Edit",
})

registry.register({
    type: "node.delete",
    factory: (json) => createDeleteCommand(json.payload),
    shortcut: "Backspace",
    category: "Edit",
})
```

## Scoped Shortcuts

A component pushes a scope while its mode lasts, and its keys name that scope:

```tsx
import { useScope, useShortcut } from "../keybindings"

function PenPathOverlay({ draftOpen }: { draftOpen: boolean }) {
    useScope("edit:pen", draftOpen)
    // Live only while the draft is open, and over every board and node key.
    useShortcut("Escape", finish, { scope: "edit:pen", enabled: draftOpen })
}
```

### Modal overlays stop the walk

A dialog, a right-click menu or Settings calls `useModalKeys()`. It is a modal scope (`overlay:modal`, see [The scope stack](#the-scope-stack)): the walk stops at it, except for `app`, so the board's commands and every edit, members, node and board key stop acting on the board behind the dialog, and the overlay's own Escape and Enter (raw handlers on its focused element, or keys in its own scope) reach it. The stack is read at the press and re-renders nothing.

```tsx
function ConfirmDialog(props: ConfirmDialogProps) {
    useOverlayFocus("confirm-dialog", { refreshHover: true })
    useModalKeys()
    // ...
}
```

A panel the board keeps working beside (a node's popover, the Frame's panel) does not call it, so its node's keys keep working while it is open. Its own Escape still reaches it: a command whose execute fails passes the key on to the focused element, and `graph.cancel` fails when it cancelled nothing.

### The scope stack

The model of the hotkeys review (24 Oct, section 6.1), landing in slices: a component pushes a scope with `useScope(id, active)` and its keys name it with `scope`. A key walks the pushed scopes top-down, and the first live binding takes it.

| Top first | Scope | Pushed by |
|---|---|---|
| 1 | `text` | a focused field |
| 2 | `overlay:<name>` | dialogs, menus, popovers, Settings, Omni |
| 3 | `edit:<name>` | lasso transform, path points, text edit, gizmo drag |
| 4 | `members` | a Frame member, entered-group or lasso selection |
| 5 | `node:<type>` | a selection holding that node type |
| 6 | `board` | NodeGraph |
| 7 | `app` | App |

Pushed today: `text` by the text-input flag (every `TextInput` while focused) and by each field editor from the press that opens it (`NodeSliderRow`, `NumberControl`, `BrushRangeSlider`, `NodeListRowLabel`, `EditableLabel`: their Escape lives there; a number field's Tab, Shift+Tab and Enter too, and while it holds the keys after Enter or Escape, `components/nodes/fieldKeys.tsx`); `overlay:color-picker`, `overlay:dropdown`, `overlay:omni`, `overlay:inspector` (pick mode) while open, each one's Escape; `edit:gradient-stops` while a stop is selected (Delete, Backspace, Escape), under any overlay so an open picker closes first. The edit modes: `edit:lasso` while a lasso transform lasts (Escape, Enter, Cmd+Z, Cmd+Shift+Z), `edit:path` while the path editor holds a selection (Delete, Backspace, Escape, Enter, Shift+Enter, Cmd+Enter), `edit:pen` while a pen draft is open (Enter, Escape, Cmd+Z, Delete, Backspace), `edit:gizmo` while a Monitor gizmo drags (Escape), `edit:drag` while a board drag is in flight (a V-drag, an instance drag or a wire drag: Escape cancels it, over any node key). `members` while Frame members or a lasso selection are selected (`useMemberSelection`): the members' and the lasso's Delete, the text deselect Escape, a group's Enter / Shift+Enter, points mode's Enter, order, hide / lock, Cmd+G / Cmd+Shift+G, Cmd+D duplicate. `node:flipbook` and `node:vectorFrame` while that node is selected, `node:videoTimeline` while a Timeline clip is selected: their own keys, declared on the node definition (bound commands, below). `board` while NodeGraph is mounted: its commands (Shift+Tab: the Library, `graph.openLibrary`), Tab (Omni), Cmd+D (lasso deselect) and the Right / Left glide. Space and the member arrow nudge stay raw keys on the board element: their key-up ends the gesture, and a binding never sees a key-up. A Space tap runs the node keys declared `spaceTap` (the play keys) through `runCommand`, so it plays what Enter plays. Pinned by `tests/key-scopes-widgets.test.tsx`, `tests/key-scopes-edit.test.tsx`, `tests/key-scopes-members.test.tsx`, `tests/key-scopes-nodes.test.tsx`, `tests/key-scopes-board.test.tsx`, `tests/lasso-delete-member-precedence.test.tsx` and `tests/timeline-clip-keyboard.test.tsx` (a wire drag over a selected clip).

- Scopes rank by kind, whatever order they were pushed in; within a kind the newest push is on top, so a menu opened over a dialog takes its Escape.
- A `modal` scope (`useScope(id, true, { modal: true })`, or `useModalKeys()`) stops the walk below it, except for `app`.
- A binding whose scope is not pushed, or sits below a modal, is not there: the key goes on to the next one.
- Every binding names its scope. `app` needs no push: every walk reaches it, last.
- A binding's `when` is asked at most once per press.
- The stack is a ref: pushing and popping never render. `getScopes()` reads it in walk order. The rule itself is `scopeStack.ts`; pinned by `tests/key-scopes-stack.test.tsx`.

```tsx
function PenPathOverlay({ draftOpen }: { draftOpen: boolean }) {
    useScope("edit:pen", draftOpen)
    useShortcut("Escape", finish, { scope: "edit:pen", enabled: draftOpen })
}
```

### Dispatch rules

- One walk over the callback shortcuts and the command on the chord, by their scope's place in the walk above, `app` last. Inside one scope the callbacks go before the command, and the **newest** registration runs first (re-registering, as a changed `enabled` does, counts as new), so a layer opened over another takes the key before it.
- A registration with `fanOut: "<group>"` runs together with every other live registration of that group on the chord. A bound command's handlers are one group (the command type), so a node key runs on every selected node of the type unless the command sets `fanOut: false`. The provider runs the group through its `oneStep` prop, and the app passes `runAsOneStep` (`actions/`, a higher tier), so the press is one undo step.
- A **bound** command (registration `bound: true`: every node key, hotkeys review 6.2) runs the handlers components bind with `useCommandHandler`, not its factory. Its handlers register on its live chord (its default, or the user's remap; a disabled override leaves none), in its scope, so a remap moves the key and the walk is the same as for any callback. Its chord is one per scope: Flipbook's `,` and Frame's `,` are two commands, and Flipbook's `N` shares its letter with the Path tool's command in `board`. Pinned by `tests/node-key-declarations.test.tsx`.
- A bound command with several `scopes` registers each chord once over all of them: the registration's `scope` is a list, live while any listed scope is reached and ranked by the highest reached. A fixed command's `alsoShortcuts` register beside its chord. Pinned by `tests/member-key-declarations.test.tsx`.
- A command's shortcut lives in its registration's `scope` (`board`, pushed by NodeGraph, or `app` by default), and a remapped chord keeps it. A command whose `enabled(ctx)` is false, or whose scope the walk does not reach, does not run on its key, and the walk goes on, as it does when a command declines (`CommandResult.declined`). Pinned by `tests/key-scopes-commands.test.tsx`.
- One default command per chord (for a bound command, per chord in its scope): a second registration on a taken chord gets no key (the registry and the provider log it, and `key-dispatch-rules.test.tsx` fails on the app commands).
- One chord in two scopes that meet (one scope, board and app, or two kinds that stack) is an overlap, and each one is listed with its reason in `scripts/key-overlaps.json`: the `key-overlaps` gate (`scripts/check-key-overlaps.mjs`) reads every command, declared key and callback key and fails on an unlisted one. Who takes each key in the review's ten common moments is pinned by `tests/key-scopes.test.tsx`, which reads the walk's own record (`recordKeyOutcomesForTests`, `keybindings/testing.ts`).

```tsx
// Every selected Flipbook adds a frame; one Cmd+Z takes all of them back.
// "flipbook.addFrame" is declared (chord N) on the Flipbook definition.
useScope("node:flipbook", isSelected)
useCommandHandler("flipbook.addFrame", addFrame, { enabled: isSelected })
```

## Text Input Suppression

By default, shortcuts are suppressed when a TextInput has focus. This prevents
shortcuts like "Cmd+Z" from firing while the user is typing.

To allow a shortcut in text input (like "Cmd+A" for select all):

```tsx
useShortcut("Cmd+A", selectAll, {
    scope: "app",
    suppressInTextInput: false,  // Allow in text input
})
```

## Footgun: callbacks always consume the event

The dispatcher treats **callback execution as event consumption**: any
`useShortcut` callback that runs returns `true` to the dispatcher and
short-circuits both the rest of the callback list and the fallback to
command-based shortcuts. There is no way for a callback to say "I
declined this event, try the next handler".

This bites when a callback is conditional on component state:

```tsx
// ❌ Wrong: silently consumes Escape for every other handler whenever
//    pickMode is false. The dispatcher doesn't know the body no-op'd.
useShortcut("Escape", () => {
    if (pickMode) setPickMode(false)
}, { scope: "app", suppressInTextInput: false })
```

The Inspector originally had this shape and ate Escape app-wide whenever
its picker was idle (which was always), blocking other Escape handlers
such as graph cancel. The fix:

```tsx
// ✅ Right: `enabled` skips registration entirely when the condition
//    is false, so the dispatcher slot is free for other handlers.
useScope("overlay:inspector", pickMode)
useShortcut("Escape", () => setPickMode(false), {
    scope: "overlay:inspector",
    suppressInTextInput: false,
    enabled: pickMode,
})
```

**Rule of thumb**: if your callback would no-op when its condition is
false, don't register it. Use `enabled` for state-driven gates, `when`
for a condition the component does not render from (a getter read at the
press; false passes the key on exactly as `enabled` false does), or wrap
the registration in a `useEffect` guarded on a condition for cases that
need imperative setup/teardown (see `GradientStopsEditor`,
`NumberControl`).

```tsx
// A Frame's play Enter yields while a member or group is selected, so the
// member level's Enter (step into a group) gets the key. The member
// selection is board state the node does not render from.
useCommandHandler("vectorFrame.play", togglePlay, {
    enabled: isSelected,
    when: () => !hasMemberSelection(),
})
```

## User Customization

The Shortcuts page (`settings/SettingsPage.tsx`) flags a chord two commands share by how their scopes meet (`chordMeeting`, over scope lists `scopesMeeting`): a clash (one scope, or board and app) is a conflict, since one never fires; a scope pushed only at times (a node selected) over a lower one gets a note on the lower row naming the upper command, muted for a default pair and in the warning colour once a remap made it. Pinned by `tests/shortcuts-by-scope.test.tsx`.

Load and save user shortcut overrides. There is no `localStorage` in QuickJS; production persists them in `AppSettings.userKeybindings` via `settings/`: `app/`'s `SettingsKeybindingsProvider` wraps the provider. Every window shares that one list (#808), so the provider follows its `userOverrides` prop (another window's change arrives as a new list) and reports each change per command; the bridge rewrites only that command in the store's current list:

```tsx
function SettingsKeybindingsProvider({ children }) {
    const { settings, updateSettings } = useSettings()
    const handleOverrideChange = useCallback((commandType: string, override: UserKeybinding | null) => {
        const others = loadSettings().userKeybindings.filter((o) => o.commandType !== commandType)
        updateSettings({ userKeybindings: override ? [...others, override] : others }, { immediate: true })
    }, [updateSettings])
    return (
        <KeybindingsProvider userOverrides={settings.userKeybindings} onUserOverrideChange={handleOverrideChange}>
            {children}
        </KeybindingsProvider>
    )
}
```

## API Reference

### KeybindingsProvider

Provides keybindings context to the component tree.

```tsx
<KeybindingsProvider
    userOverrides={UserKeybinding[]}      // User shortcut overrides, followed
    onUserOverrideChange={(commandType, override | null) => void}  // One command set or removed
>
    {children}
</KeybindingsProvider>
```

### useKeybindings() / useKeybindingsOptional()

Access the full keybindings API. Use `useKeybindingsOptional()` when the provider may not be present (returns `null` instead of throwing).

The provider is split into three contexts so consumers re-render only for what they read; prefer the narrow hook over `useKeybindings()` (which joins all three and re-renders on every runtime change):

| Hook (+ `...Optional` variant) | Value | Changes |
|---|---|---|
| `useKeybindingsCommands()` | `KeybindingsCommandsValue`: stable action callbacks (`pushScope`, `registerCallbackShortcut`, `setUserOverride`, `setRecordingInterceptor`, ...) | never |
| `useKeybindingsLabelsState()` | `KeybindingsLabelsValue`: `keybindings` map + `userOverrides` | on (re)mapping |
| `useKeybindingsRuntimeState()` | `KeybindingsRuntimeValue`: `callbackShortcuts`, `isTextInputFocused` | frequently |

```tsx
const {
    pushScope,             // Push a scope; returns its pop
    getScopes,             // The pushed scopes in walk order (snapshot)
    openModal,             // A modal scope until the returned close runs
    setTextInputFocused,   // Manually set text input focus state
    registerCallbackShortcut,   // Callback-based shortcut (what useShortcut uses)
    unregisterCallbackShortcut,
    setRecordingInterceptor,    // Settings "record a shortcut" mode: swallow the next key event
    setUserOverride,       // Set a user override
    removeUserOverride,    // Remove a user override
    getUserOverrides,      // Get all user overrides
    getActiveKeybindings,  // Get all active keybindings
    getKeybindingForCommand,  // Get shortcut for a command type
    state,                 // Current keybindings state
} = useKeybindings()
```

### useScope(id, active?, { modal? })

Pushes the scope while mounted and `active` (default true): see [The scope stack](#the-scope-stack). With no KeybindingsProvider it does nothing.

### useModalKeys(active?)

Marks a modal overlay while mounted and `active` (default true): see [Modal overlays stop the walk](#modal-overlays-stop-the-walk).

### useIsTextInputFocused()

A reactive boolean over the text-input flag (subscribe only where the render depends on it). The scope stack has no reactive read: it is a ref, read at the press.

### useShortcut(shortcut, callback, options)

Callback-based shortcut, no command needed. Options: `scope` (required: live while that scope is pushed and reached, ranked by it; `app` is always reached), `suppressInTextInput` (default true), `enabled` (default true; see the footgun above), `when` (a getter read at the press; false passes the key on), `fanOut` (a group name: the press runs every live registration of the group on the chord, as one undo step). The callback ref is kept current so the registration never churns.

### useTextInputFocus()

Get focus/blur callbacks for custom text input components:

```tsx
function CustomInput() {
    const { onFocus, onBlur } = useTextInputFocus()
    return <input onFocus={onFocus} onBlur={onBlur} />
}
```

Note: The built-in `TextInput` component automatically integrates with keybindings through `textInputFocus.ts` (`setTextInputFocused` / `onTextInputFocusChange`), a module-level holder that breaks the components <-> keybindings import cycle. `isTextInputFocused()` reads it, for raw key handlers a field's keys bubble to: the board's Tab and Space yield to a focused field, as the shortcuts do.

It is the one truth: the provider's `setTextInputFocused` (and so `useTextInputFocus`) writes the same flag and mirrors it into its runtime state, and a mounting provider resets it, before its children mount. A flag that outlives its writer drops every board shortcut and the board's Tab and Space, so whoever sets it clears it when it goes away: `TextInput` on unmount while focused, and an editor that opens on a press through `useTextInputFocusAhead()` (pinned by `tests/text-input-flag-lifetime.test.tsx`).

### useTextInputFocusAhead()

For a field editor that opens on a press (`NodeSliderRow`, `NumberControl`, `BrushRangeSlider`, `NodeListRowLabel`): the returned call sets the flag before the editor's `TextInput` focuses, and the hook clears that early flag on unmount unless something wrote the flag since. Blur and commit still clear it with `setTextInputFocused(false)`.

### useCommandHandler(commandType, handler, { enabled?, when?, declare? })

Binds a handler to a bound command: its live chord runs the handler while mounted and `enabled`, in the command's scope; every live handler of the command runs unless it sets `fanOut: false`. Like `useShortcut` it always consumes the key. `declare` registers the command first in a registry that lacks it (a harness without the app's catalog). Node components call it through node-graph's `useNodeKey(nodeType, command, handler)`, which reads the declaration off the node definition.

### runCommand(commandType)

On `useKeybindings()`: runs a bound command's live handlers as its key would, whatever its chord (none, after a disabled override, still runs): the ones whose scope the walk reaches, newest first, each one unless the command sets `fanOut: false`, as one undo step. False when none is live. Pinned by `tests/space-tap-play.test.tsx`.

### useCommandShortcut(commandType)

Get the shortcut for a command (for display in UI), a bound one included. A disabled override returns none: every shortcut label resolves through `resolveCommandShortcut`, so none shows a key that never fires.

### useShortcutResolver() / useCommandShadow(commandType)

`useShortcutResolver()` returns one `(commandType) => chord | undefined` over the live labels, for a component that names several commands (the tooltip HUD fills `{key:<command>}` tokens with it; the Action Bar reads each slot's Recall chord). Null outside a `KeybindingsProvider`. `useCommandShadow(commandType)` names the command a pushed-at-times scope runs on the same chord instead (`chordMeeting` is `"under"`), as `{ label, category? }`, or undefined: the tooltip's "Flipbook, while selected: Add frame" line. Pinned by `tests/tooltip-live-keys.test.tsx`.

```tsx
function UndoButton() {
    const shortcut = useCommandShortcut("edit.undo")
    return (
        <Button>
            Undo {shortcut && `(${formatShortcutForDisplay(shortcut)})`}
        </Button>
    )
}
```

### Utility Functions

```tsx
import {
    normalizeShortcut,         // "Cmd+Z" -> "cmd+z"
    buildShortcutString,       // ParsedShortcut -> normalized string
    formatShortcutForDisplay,  // "Cmd+Z" -> "⌘Z" (Mac) or "Ctrl+Z" (Windows)
    formatModifierGlyphs,      // Replace modifier words in arbitrary text with glyphs
    shortcutsConflict,         // Check if two shortcuts are equivalent
    parseShortcutString,       // Parse "Cmd+Z" into { key, modifiers }
    parseKeyboardEvent,        // NativeKeyboardEvent -> ParsedShortcut (cmd = ctrlKey on Windows; the Windows key is modifiers.win, which no binding names)
    isPrintableKeyEvent,       // Would this key insert text?
    resolveCommandShortcut,    // A labels snapshot + command -> the chord that fires it; none for a disabled override
} from "../keybindings"
```

## Shortcut Format

Shortcuts use a simple `Modifier+Key` format:

**Modifiers:**
- `Cmd` / `Command` / `Meta` - the platform command modifier: Cmd on Mac, **Ctrl on Windows** (`parseKeyboardEvent` maps `cmd = ctrlKey` there, and the matcher tries the cmd/ctrl-aliased form so `Ctrl+X` registrations also fire). The Windows key is the OS's: no shortcut fires on it (#1030). Write shortcuts as `Cmd+...`; a handler that reads the event checks `commandKeyHeld(e)` (`utils`), never bare `event.metaKey`
- `Ctrl` / `Control` - Control key
- `Alt` / `Option` - Alt/Option key
- `Shift` - Shift key

**Examples:**
- `Cmd+Z` - Undo
- `Cmd+Shift+Z` - Redo
- `Ctrl+S` - Save (Windows-style)
- `Backspace` - Delete (no modifier)
- `Cmd+Alt+K` - Multiple modifiers

## Architecture

```
Native Keyboard Event
        ↓
magerie.setGlobalKeyHandler(handler)   (installed by KeybindingsProvider)
        ↓
┌────────────────────────────┐
│ Global Key Handler         │
│ - Parse keyboard event     │
│ - Check text input focus   │
│ - Match against shortcuts  │
│ - Walk the scopes          │
│ - Execute command          │
└────────────────────────────┘
        ↓ (if not handled)
Focused Element Dispatch
```

The global key handler intercepts keyboard events before they reach the focused element.
If a shortcut matches in a scope the walk reaches, it runs and stops propagation. Otherwise, the event continues to the focused element.

## Files

| File | Purpose |
|------|---------|
| `types.ts` | Shape file: `KeybindingRegistration`, `CallbackShortcutRegistration`, `ParsedShortcut`, `UserKeybinding`, `KeybindingsState`, `NativeKeyboardEvent`, `GlobalKeyHandler` |
| `KeybindingsProvider.tsx` | Provider + the three split contexts; installs the global key handler and dispatches (one walk over the callback shortcuts and the command, by scope place); owns the scope stack (`pushScope`, `getScopes`) |
| `scopeStack.ts` | The scope stack's order: `walkOrder` (by kind, newest push first), `reachableScopes` (a modal stops the walk, except for app), `chordMeeting` (how two scopes meet on one chord: clash, over / under, apart; the Shortcuts page), `scopesMeeting` (the same over two scope lists) |
| `hooks.ts` | `useScope`, `useModalKeys`, `useTextInputFocus`, `useTextInputFocusAhead`, `useCommandShortcut`, `useShortcutResolver`, `useCommandShadow`, `useIsTextInputFocused`, `useShortcut` |
| `textInputFocus.ts` | The one module-level focus flag, shared with `components/TextInput`; `focusTextInputAhead` and the provider's mount reset |
| `modifierObserver.ts` | `subscribeModifiers`: shares the native modifier observer's one slot (tooltip Alt detail mode, the paint tools' Alt eyedropper cursor) |
| `keyDiag.ts` | One line per key-down: who took it or why nobody did (text-input flag, a scope not reached, a callback, the recorder) and the pushed scopes and how late it arrived (`age`). stderr with `MAGERIE_KEY_DIAG=1`; in a dev build also `~/Library/Logs/Magerie/key-diag.log` (Windows: `%USERPROFILE%\AppData\Local\Magerie\Logs`), last 2000 lines, previous launch kept as `.prev`, off with `MAGERIE_KEY_DIAG=0`. Keys typed into a text input / Terminal are withheld. |
| `utils.ts` | Parsing, normalization, cmd/ctrl aliasing, display formatting |
