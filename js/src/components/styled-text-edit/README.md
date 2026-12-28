# StyledTextEdit

Multi-line text editor with pluggable tokenization for syntax highlighting and semi-WYSIWYG markdown rendering.

## Usage

```tsx
import { StyledTextEdit } from "../components/styled-text-edit"
import { createCodeTokenizer, getLanguage } from "../tokenizers"

// Plain text editor
<StyledTextEdit value={text} onAction={handleAction} />

// With syntax highlighting
const tokenizer = createCodeTokenizer(getLanguage("javascript")!)
<StyledTextEdit value={code} tokenizer={tokenizer} onAction={handleAction} />

// With markdown WYSIWYG
import { createMarkdownTokenizer } from "../tokenizers"
const mdTokenizer = createMarkdownTokenizer()
<StyledTextEdit value={markdown} tokenizer={mdTokenizer} onAction={handleAction} />
```

## Props

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `value` | `string` | required | Controlled text content |
| `onAction` | `(action) => void` | - | Callback for all editor events |
| `tokenizer` | `Tokenizer \| null` | `null` | Tokenizer for syntax highlighting |
| `editable` | `boolean` | `true` | Whether editor accepts input |
| `showLineNumbers` | `boolean` | `true` | Show gutter line numbers |
| `fontSize` | `number` | `13` | Base font size |
| `fontFamily` | `string` | `MONOSPACE_FONT_FAMILY` (theme stack: ui-monospace, Menlo, Cascadia Code, Consolas, ...) | Monospace font |
| `tabSize` | `number` | `4` | Spaces per tab |
| `testID` | `string` | - | Test element ID |
| `style` | `ViewStyle` | - | Root container styles |

## Actions

```typescript
type StyledTextEditAction =
    | { type: "change"; text: string }       // Text content changed
    | { type: "cursorChange"; cursor; selection }  // Cursor/selection moved
    | { type: "save" }                       // Cmd+S pressed
    | { type: "escape" }                     // Escape pressed
```

## Architecture

- **useTextEditModel**: Core editing engine (cursor, selection, undo/redo, keyboard, pointer)
- **useTokenCache**: Incremental tokenization with line-state caching
- **useLineMetrics**: Variable line height via prefix-sum array
- **StyledTextEdit**: React component combining the above

## Caret keys

`textEditCaretCommand(chord, platform)`: the pure keymap for arrows, Home/End, Backspace, Delete (`tests/caret-keymap.test.tsx`). macOS: Option = word, Cmd (or Ctrl) = line. Windows: Ctrl = word, Home/End = line, Alt edits nothing. Cmd/Ctrl+Home/End = document. Shift extends.

## Word selection (double-click + hold-drag)

Word moves and selection: `utils/wordNav` (`wordLeftInLines` / `wordRightInLines` / `wordRangeInLines`), shared with `EditorModel` (`tests/word-nav.test.tsx`). Left skips whitespace (line breaks included, so it crosses lines), then one run of one class (word or punctuation). Right: word end on macOS, next word start on Windows (`platformWordStop`). Word Backspace / Delete remove what that move spans. Double-click selects the clicked class's run; a line break and each of `( ) [ ] { } < > ' " \` . , ; :` is its own token (`(` selects `(`; past a line's end selects the break).

## Constraints

Caret and selection geometry is **pure monospace column math**: an X position is `column * charWidth` (see `getColumnX` in `StyledTextEdit.tsx`, and the reverse `Math.round(x / charWidth)` mapping in `useTextEditModel.ts`). Per-token font-size changes scale the advance, but every glyph in a run is still assumed to occupy exactly one `charWidth` cell. This is correct only for **ASCII in the monospace font**. It breaks for:

- **Tabs** (advanced as a single cell, not to a tab stop).
- **CJK / full-width characters** (occupy two cells visually, one in the math).
- **Emoji and combining sequences** (one cluster, variable advance).
- **Font fallback** (any glyph the monospace font lacks is substituted at a different advance).

In all of these the caret and selection X drift from the actual glyph boundaries.

`charWidth` itself is **async-measured**: a hidden probe renders `MEASURE_STRING` (`"MMMMMMMMMM"`) and sets `charWidth = probeWidth / 10`. Until that measurement lands, the first frames use a `7.8px` guess (`DEFAULT_CHAR_WIDTH`), so the caret can jump slightly on the first layout pass.

There is also **no IME composition path** (no marked-text / composition handling). Combined with the monospace assumption, this component is intended for **code editing, not prose or non-Latin input**.

## Dependencies

- `../../tokenizers`: Tokenizer interface and implementations
- `../../theme`: `useColors`, `MONOSPACE_FONT_FAMILY`
- `../../styles`: Style types
