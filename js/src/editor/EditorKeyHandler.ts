// EditorKeyHandler: maps keyboard events to EditorModel operations.
//
// Extracted as a separate module so the model stays pure and keybindings
// can be customized in the future.

import type { EditorModel } from "./EditorModel"
import { keymapPlatform, windowsCaretModifier, commandKeyHeld } from "../utils"
import type { CaretCommand, KeyChord, KeymapPlatform } from "../utils"
import type { EditorCaretCommand } from "./types"

interface KeyEvent extends KeyChord {
    code: string
    preventDefault: () => void
    stopPropagation: () => void
}

interface KeyHandlerOptions {
    editable: boolean
    tabSize: number
}

export interface KeyHandlerResult {
    /** True if the key was consumed by the editor */
    handled: boolean
    /** True if the text content changed */
    textChanged: boolean
}

/** Null: not a caret key, or a chord left unhandled. */
export function editorCaretCommand(
    event: KeyChord,
    editable: boolean,
    platform: KeymapPlatform = keymapPlatform(),
): EditorCaretCommand | null {
    const { key, metaKey, altKey, ctrlKey } = event
    const cmd = metaKey || ctrlKey

    switch (key) {
    case "ArrowUp": return cmd ? "docStart" : "up"
    case "ArrowDown": return cmd ? "docEnd" : "down"
    case "Home": return cmd ? "docStart" : "lineStart"
    case "End": return cmd ? "docEnd" : "lineEnd"
    }

    if (platform === "windows") {
        const mod = windowsCaretModifier(event)
        if (mod === null) return null
        switch (key) {
        case "ArrowLeft": return mod === "word" ? "wordLeft" : mod === "line" ? "lineStart" : "left"
        case "ArrowRight": return mod === "word" ? "wordRight" : mod === "line" ? "lineEnd" : "right"
        }
        if (!editable) return null
        switch (key) {
        case "Backspace": return mod === "word" ? "deleteWordBackward" : mod === "line" ? "deleteToLineStart" : "deleteBackward"
        case "Delete": return mod === "word" ? "deleteWordForward" : "deleteForward"
        }
        return null
    }

    // macOS: Ctrl moves like Cmd, but Ctrl-Backspace / -Delete delete a word.
    switch (key) {
    case "ArrowLeft": return cmd && !altKey ? "lineStart" : altKey ? "wordLeft" : "left"
    case "ArrowRight": return cmd && !altKey ? "lineEnd" : altKey ? "wordRight" : "right"
    }
    if (!editable) return null
    switch (key) {
    case "Backspace": return metaKey ? "deleteToLineStart" : ctrlKey || altKey ? "deleteWordBackward" : "deleteBackward"
    case "Delete": return (ctrlKey && !metaKey) || altKey ? "deleteWordForward" : "deleteForward"
    }
    return null
}

function applyCaretCommand(model: EditorModel, command: EditorCaretCommand, extend: boolean): void {
    switch (command) {
    case "deleteBackward": model.deleteBackward(); break
    case "deleteForward": model.deleteForward(); break
    case "deleteWordBackward": model.deleteWordBackward(); break
    case "deleteWordForward": model.deleteWordForward(); break
    case "deleteToLineStart": model.deleteToLineStart(); break
    default: model.moveCursor(command, extend)
    }
}

/**
 * Handle a keyboard event, applying the appropriate operation to the model.
 * Returns whether the event was consumed and whether text changed.
 */
export function handleEditorKeyDown(
    model: EditorModel,
    event: KeyEvent,
    options: KeyHandlerOptions,
): KeyHandlerResult {
    const { key, shiftKey, metaKey, ctrlKey } = event
    const { editable, tabSize } = options

    // Platform command key (Cmd on Mac, Ctrl elsewhere)
    const cmd = commandKeyHeld({ metaKey, ctrlKey })
    const textBefore = model.getText()
    const caret = editorCaretCommand(event, editable)

    let handled = true

    if (caret) {
        applyCaretCommand(model, caret, shiftKey)

    // Selection

    } else if (key === "a" && cmd) {
        model.selectAll()

    // Undo / Redo

    } else if (key === "z" && cmd && !shiftKey && editable) {
        model.undo()
    } else if (key === "z" && cmd && shiftKey && editable) {
        model.redo()
    } else if (key === "y" && cmd && editable) {
        model.redo()

    // Delete line (Cmd+Shift+K)

    } else if (key === "k" && cmd && shiftKey && editable) {
        model.deleteLine()

    // Editing

    } else if (key === "Enter" && editable) {
        model.newLine()
    } else if (key === "Tab" && editable) {
        event.preventDefault()
        if (shiftKey) {
            model.outdent(tabSize)
        } else {
            model.tab(tabSize)
        }

    // Printable character insertion

    } else if (key.length === 1 && !cmd && !ctrlKey && editable) {
        model.insert(key)

    // Not handled

    } else {
        handled = false
    }

    if (handled) {
        event.preventDefault()
        event.stopPropagation()
    }

    const textChanged = model.getText() !== textBefore

    return { handled, textChanged }
}
