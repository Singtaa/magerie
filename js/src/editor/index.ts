// Editor module — JS-driven text editing model.
//
// The editor model owns the text buffer, cursor, selection, and undo/redo
// in JavaScript. The native TextInputElement acts as a pure renderer.
//
// Public API:
//   EditorModel    — core editing engine (pure class, no React)
//   useEditorModel — React hook wrapping EditorModel + native sync
//   Types          — CursorContext, Selection, IEditorModel, etc.

export { EditorModel } from "./EditorModel"
export { CodeEditor, withMarks } from "./CodeEditor"
export type { CodeEditorProps } from "./CodeEditor"
export { useEditorModel } from "./useEditorModel"
export { editorCaretCommand } from "./EditorKeyHandler"
export { AutocompletePopup, isAutocompleteKey } from "./AutocompletePopup"
export type { AutocompletePopupProps } from "./AutocompletePopup"
export type { IEditorModel, CursorContext, Selection, LineCol, UndoEntry, CodeEditorMarks, EditorCaretCommand, UseEditorModelOptions, UseEditorModelReturn } from "./types"

// Completions
export type { CompletionItem, CompletionProvider } from "./completions"
export { javascriptCompletionProvider, slCompletionProvider } from "./completions"
