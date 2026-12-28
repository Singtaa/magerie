# Editor Module

JS-driven text editing model for code editors. Owns the text buffer, cursor, selection, and undo/redo in JavaScript, while the native `TextInputElement` acts as a pure renderer.

## Architecture

```
┌─────────────────────────────────────────────────┐
│  CodeEditor (React component)                   │
│  ┌──────────────────┐  ┌─────────────────────┐  │
│  │  useEditorModel  │  │  Tokenizer (SL,     │  │
│  │  ┌────────────┐  │  │  JS, Python, etc.)  │  │
│  │  │ EditorModel│  │  └─────────────────────┘  │
│  │  │ • buffer   │  │           │               │
│  │  │ • cursor   │  │      styleRanges          │
│  │  │ • selection│  │           │               │
│  │  │ • undo/redo│  │           ▼               │
│  │  └────────────┘  │  ┌─────────────────────┐  │
│  │       │          │  │  Native TextInput   │  │
│  │  setText/cursor/ │  │  (renderer mode)    │  │
│  │  selection       │  │  • Draws text       │  │
│  │       ▼          │  │  • Draws cursor     │  │
│  │  Native element ◄───│  • Draws selection  │  │
│  │  (imperative)    │  │  • Hit-tests clicks │  │
│  └──────────────────┘  └─────────────────────┘  │
└─────────────────────────────────────────────────┘
```

## Key Concepts

### Renderer Mode
When `rendererMode` is enabled on the native `TextInputElement`:
- **Keyboard events** skip native `HandleKeyDown`: JS handles all keys via `EditorKeyHandler`
- **Pointer events** use `hitTestPosition(x, y)` to resolve coordinates to byte offsets without side effects
- **State flows one-way**: JS model → native element (via `setText`, `setCursorPosition`, `setSelection`)

### EditorModel (pure class)
The core editing engine with no React dependency:
- Buffer operations: `insert`, `deleteBackward`, `deleteForward`, `deleteWordBackward`, `newLine`, `tab`
- Cursor movement: `moveCursor("left"|"right"|"up"|"down"|"wordLeft"|"lineStart"|...)` with `extend` for selection
- Undo/redo with automatic grouping of consecutive single-char inserts
- Line index for O(log n) offset ↔ line/col conversion
- `getCursorContext()`: rich context for autocomplete (line, col, word-at-cursor, offset)
- `getWordRangeAt(pos)` / `selectWordAt(pos)` (double-click), `wordLeft` / `wordRight` / `deleteWordBackward` / `deleteWordForward`: from `utils/wordNav`, shared with StyledTextEdit (`tests/word-nav.test.tsx`). Left skips whitespace (line breaks included), then one run of word or punctuation characters; Right stops at the word end on macOS, the next word start on Windows. Double-click selects the clicked run, a line break and each of `( ) [ ] { } < > ' " \` . , ; :` its own token. `getCursorContext().wordAtCursor`: the word run ending at the caret (`wordStartBefore`).

### CodeEditor (React component)
Drop-in code editor built on `useEditorModel`: `value`/`onChangeText`/`onBlur`, `language` (`"plain" | "javascript" | "sl" | "python" | "json" | "markdown"`, tokenized via `../tokenizers` into native `styleRanges`), `showLineNumbers`, `fontSize`/`fontFamily`/`lineHeight` (omit = fontSize x 1.5, `0` = natural metrics), `completionProvider` (omit to disable autocomplete) + `onCompletionsChange` (hands the parent the popup element to render as an overlay), `caretRequest` (`{ offset, seq }`: place the caret and focus once per new `seq`, e.g. jump to an error), and `marks` (`{ text, ranges: [{ start, end, color }] }`: spans underlined in the text, such as an error's place, shown only while the editor's text is exactly `marks.text`; `withMarks` splits token ranges at the marks' edges because native style ranges must not overlap). Prefer it over wiring `useEditorModel` by hand.

### useEditorModel (React hook)
Wraps EditorModel and manages native sync (options: `value`, `onChangeText`, `testID`, `editable`, `tabSize`, `onBlur`):
- Creates and maintains the model instance
- Syncs external `value` prop changes into the model
- Handles keyboard events (including clipboard via native APIs)
- Handles pointer events (hit-testing via native, state in JS)
- Pushes state to native imperatively (bypasses React for drag performance)

## Usage

```tsx
import { useEditorModel } from "../editor"

function MyEditor({ value, onChangeText }: Props) {
    const editor = useEditorModel({
        value,
        onChangeText,
        testID: "my-editor",
    })

    // Access cursor context for autocomplete
    const { line, col, wordAtCursor } = editor.cursorContext

    return (
        <TextInput
            testID="my-editor"
            value={value}
            rendererMode
            multiline
            onKeyDown={editor.handleKeyDown}
            onPointerDown={editor.handlePointerDown}
            onPointerMove={editor.handlePointerMove}
            onPointerUp={editor.handlePointerUp}
        />
    )
}
```

## Files

| File | Purpose |
|------|---------|
| `types.ts` | Shape file: CursorContext, Selection, IEditorModel |
| `EditorModel.ts` | Core editing engine (pure class) |
| `EditorKeyHandler.ts` | Keyboard event → model operation mapping. `editorCaretCommand(chord, editable, platform)`: the pure caret keymap (`tests/caret-keymap.test.tsx`). macOS: Option = word, Cmd (or Ctrl) = line, Ctrl-Backspace / -Delete = word. Windows: Ctrl = word, Home/End = line, Alt edits nothing |
| `useEditorModel.ts` | React hook wrapping model + native sync |
| `CodeEditor.tsx` | Ready-made editor component: tokenizer cache, line-number gutter, autocomplete wiring |
| `AutocompletePopup.tsx` | Floating completion menu positioned at cursor, with the highlighted item's `documentation` (up to 3 lines) under the list; `isAutocompleteKey()` tells the key handler which keys the popup owns |
| `completions/` | `CompletionItem` / `CompletionProvider` types + `javascriptCompletionProvider`, `slCompletionProvider` |
