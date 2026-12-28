// StyledTextEdit Component Tests
// Tests multi-line styled editor: typing, selection, undo/redo, clipboard, tokenization

import React, { useState } from "react"
import { View, Text } from "magerie-react"
import {
    describe,
    describeIf,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    getElement,
    pressKey,
    advanceFrames,
    elementExists,
    flushAll,
    getText,
    primaryModifier,
    pointerSequence,
} from "./framework"
import { StyledTextEdit } from "../src/components/styled-text-edit"
import { createCodeTokenizer, createMarkdownTokenizer, getLanguage } from "../src/tokenizers"
import { ThemeProvider } from "../src/theme"
import { isWindowsPlatform } from "../src/utils"

// bare Meta: the macOS keymap's Cmd, for the blocks that run only there
const MAC_CMD = magerie.Modifier.Meta

// Wrapper that manages controlled state
function EditorHarness({
    initialValue = "",
    tokenizer,
    editable,
    showLineNumbers,
}: {
    initialValue?: string
    tokenizer?: any
    editable?: boolean
    showLineNumbers?: boolean
}) {
    const [value, setValue] = useState(initialValue)
    const [lastAction, setLastAction] = useState("")
    const [selectedText, setSelectedText] = useState("")
    const [cursorCol, setCursorCol] = useState(0)

    return (
        <View testID="harness-root" style={{ width: 800, height: 600 }}>
            <StyledTextEdit
                value={value}
                tokenizer={tokenizer}
                editable={editable}
                showLineNumbers={showLineNumbers}
                testID="styled-editor"
                onAction={(action) => {
                    if (action.type === "change") {
                        setValue(action.text)
                    }
                    if (action.type === "cursorChange") {
                        const sel = action.selection
                        if (sel) {
                            // Compute selected text from the value and ordered selection
                            const lines = value.split("\n")
                            const ordered = (sel.start.line < sel.end.line ||
                                (sel.start.line === sel.end.line && sel.start.col <= sel.end.col))
                                ? sel : { start: sel.end, end: sel.start }
                            if (ordered.start.line === ordered.end.line) {
                                setSelectedText((lines[ordered.start.line] ?? "").slice(ordered.start.col, ordered.end.col))
                            } else {
                                const parts: string[] = []
                                parts.push((lines[ordered.start.line] ?? "").slice(ordered.start.col))
                                for (let l = ordered.start.line + 1; l < ordered.end.line; l++) {
                                    parts.push(lines[l] ?? "")
                                }
                                parts.push((lines[ordered.end.line] ?? "").slice(0, ordered.end.col))
                                setSelectedText(parts.join("\n"))
                            }
                        } else {
                            setSelectedText("")
                        }
                        // Cursor col tracks the caret position regardless of
                        // whether the click created a selection — used by the
                        // paren test to derive char width from click-to-col
                        // mapping (see "double-click on a paren" test).
                        if (action.cursor) setCursorCol(action.cursor.col)
                    }
                    setLastAction(action.type)
                }}
            />
            <Text testID="debug-value" style={{ position: "absolute", left: -9999 }}>
                {value}
            </Text>
            <Text testID="debug-action" style={{ position: "absolute", left: -9999 }}>
                {lastAction}
            </Text>
            <Text testID="debug-selected" style={{ position: "absolute", left: -9999 }}>
                {selectedText}
            </Text>
            <Text testID="debug-cursor-col" style={{ position: "absolute", left: -9999 }}>
                {String(cursorCol)}
            </Text>
        </View>
    )
}

function themed(element: React.ReactNode) {
    return <ThemeProvider>{element}</ThemeProvider>
}

function mountEditor(initialValue = "", opts?: { tokenizer?: any; editable?: boolean; showLineNumbers?: boolean }) {
    mountTestHarness(themed(
        <EditorHarness
            initialValue={initialValue}
            tokenizer={opts?.tokenizer}
            editable={opts?.editable}
            showLineNumbers={opts?.showLineNumbers}
        />
    ))
    advanceFrames(1)
    magerie.setFocusByTestId("styled-editor")
    flushAll()
}

function getEditorValue(): string {
    return getText("debug-value")
}

function getLastAction(): string {
    return getText("debug-action")
}

// Basic Editing

describe("StyledTextEdit", () => {
    describe("Text Input", () => {
        test("typing characters inserts text", () => {
            mountEditor("")

            magerie.injectKey("H", "KeyH")
            magerie.injectKey("i", "KeyI")
            flushAll()

            expect(getEditorValue()).toBe("Hi")
        })

        test("Enter creates a new line", () => {
            mountEditor("Hello")

            pressKey("End", "End")
            pressKey("Enter", "Enter")

            expect(getEditorValue()).toBe("Hello\n")
        })

        test("Tab inserts spaces", () => {
            mountEditor("")

            pressKey("Tab", "Tab")

            expect(getEditorValue()).toBe("    ")
        })

        test("Backspace deletes character", () => {
            mountEditor("ABC")

            pressKey("End", "End")
            pressKey("Backspace", "Backspace")

            expect(getEditorValue()).toBe("AB")
        })

        test("Backspace at line start merges lines", () => {
            mountEditor("Line 1\nLine 2")

            pressKey("ArrowDown", "ArrowDown")
            pressKey("Home", "Home")
            pressKey("Backspace", "Backspace")

            expect(getEditorValue()).toBe("Line 1Line 2")
        })

        test("Delete removes character forward", () => {
            mountEditor("ABC")

            pressKey("Home", "Home")
            pressKey("Delete", "Delete")

            expect(getEditorValue()).toBe("BC")
        })
    })

    // Cursor Navigation

    describe("Cursor Navigation", () => {
        test("arrow right moves cursor", () => {
            mountEditor("AB")

            pressKey("Home", "Home")
            pressKey("ArrowRight", "ArrowRight")
            magerie.injectKey("X", "KeyX")
            flushAll()

            expect(getEditorValue()).toBe("AXB")
        })

        test("arrow down moves to next line", () => {
            mountEditor("Hello\nWorld")

            pressKey("Home", "Home")
            pressKey("ArrowUp", "ArrowUp", primaryModifier())
            pressKey("ArrowDown", "ArrowDown")
            magerie.injectKey("X", "KeyX")
            flushAll()

            expect(getEditorValue()).toBe("Hello\nXWorld")
        })

        describeIf(!isWindowsPlatform(), "macOS line keys", () => {
            test("Cmd+Left moves to line start", () => {
                mountEditor("Hello World")

                pressKey("End", "End")
                pressKey("ArrowLeft", "ArrowLeft", MAC_CMD)
                magerie.injectKey("X", "KeyX")
                flushAll()

                expect(getEditorValue()).toBe("XHello World")
            })

            test("Cmd+Right moves to line end", () => {
                mountEditor("Hello World")

                pressKey("Home", "Home")
                pressKey("ArrowRight", "ArrowRight", MAC_CMD)
                magerie.injectKey("X", "KeyX")
                flushAll()

                expect(getEditorValue()).toBe("Hello WorldX")
            })
        }, { platformGated: isWindowsPlatform() })
    })

    // Selection

    describe("Selection", () => {
        test("Cmd+A selects all and typing replaces", () => {
            mountEditor("Hello\nWorld")

            pressKey("a", "KeyA", primaryModifier())
            magerie.injectKey("X", "KeyX")
            flushAll()

            expect(getEditorValue()).toBe("X")
        })

        test("left arrow collapses selection to start", () => {
            mountEditor("Hello")

            pressKey("a", "KeyA", primaryModifier())
            pressKey("ArrowLeft", "ArrowLeft")
            magerie.injectKey("X", "KeyX")
            flushAll()

            expect(getEditorValue()).toBe("XHello")
        })

        test("right arrow collapses selection to end", () => {
            mountEditor("Hello")

            pressKey("a", "KeyA", primaryModifier())
            pressKey("ArrowRight", "ArrowRight")
            magerie.injectKey("X", "KeyX")
            flushAll()

            expect(getEditorValue()).toBe("HelloX")
        })

        test("double-click on a paren selects just the paren (not adjacent whitespace)", () => {
            // Regression: previously a double-click on `(` selected ` (` because
            // space + paren are both non-word and got grouped into one run. Now
            // break chars form single-char tokens.
            //
            // Two-line setup: probe on line 1 (long run of M's so the probe
            // never falls past the end of the line on any platform — Mac at
            // ~7.8px/char or DirectWrite at ~17-19px/char both fit), then
            // double-click on line 0. Different lines reset the editor's
            // multi-click counter (`last.line === pos.line` predicate in
            // handlePointerDown), which the Date.now()-based threshold
            // can't reset under test injection.
            mountEditor("foo (bar)\n" + "M".repeat(30), { showLineNumbers: false })

            const elem = getElement("styled-editor")
            const rect = elem.getScreenRect()
            const gutter = 8
            const yLine0 = rect.y + 8
            const yLine1 = rect.y + 28  // ~ one line down; row-height varies but +20 is safely on line 1

            // Probe 200px into line 1 to derive per-column pixel width. The
            // 200px distance keeps the ±0.5 round() error in (200/probedCol)
            // under ~5% of true charWidth on any monospace font; a shorter
            // probe (e.g. 80px) inflates that error to ~12-15% and can flip
            // the round() boundary below.
            const probeX = rect.x + gutter + 200
            pointerSequence([
                { type: "down", x: probeX, y: yLine1 },
                { type: "up", x: probeX, y: yLine1 },
            ])
            const probedCol = parseInt(getText("debug-cursor-col"), 10)
            if (probedCol < 1) throw new Error(`char-width probe failed: cursorCol=${probedCol}`)
            const colWidth = 200 / probedCol

            // Click at xInContent = 4 * colWidth (the left edge of col 4 in
            // colWidth units). The editor uses Math.round(xInContent /
            // charWidth) for click→col mapping; with a sub-5% probe error,
            // 4 * (colWidth/charWidth) lands in [3.8, 4.2], which rounds to
            // col 4 ("("). Avoid 4.5 * colWidth (the "middle of col 4"
            // guess): Math.round(4.5) = 5 in JS, so any probe overestimate
            // (ratio > 1) rounds to col 5 ("b") and the test selects "bar".
            const xParen = rect.x + gutter + 4 * colWidth

            pointerSequence([
                { type: "down", x: xParen, y: yLine0 },
                { type: "up", x: xParen, y: yLine0 },
                { type: "down", x: xParen, y: yLine0 },
            ])

            expect(getText("debug-selected")).toBe("(")
        })

        test("double-click + drag snaps selection to whole-word boundaries", () => {
            mountEditor("alpha beta gamma delta", { showLineNumbers: false })

            const elem = getElement("styled-editor")
            const rect = elem.getScreenRect()
            // gutter without line numbers is 8; click within "alpha" near left
            const xAnchor = rect.x + 12
            const yLine0 = rect.y + 8

            // Down + up + down (count=2 on second down → word selected, drag started)
            pointerSequence([
                { type: "down", x: xAnchor, y: yLine0 },
                { type: "up", x: xAnchor, y: yLine0 },
                { type: "down", x: xAnchor, y: yLine0 },
            ])
            expect(getText("debug-selected")).toBe("alpha")

            // Drag rightward — sweep until selection grows past "alpha"
            for (let dx = 30; dx < rect.width - 8; dx += 6) {
                pointerSequence([{ type: "move", x: rect.x + dx, y: yLine0 }])
                if (getText("debug-selected").length > "alpha".length) break
            }
            pointerSequence([{ type: "up", x: rect.x + rect.width - 12, y: yLine0 }])

            const selected = getText("debug-selected")
            // Word-snap invariant: selection ends at a word boundary (transition between
            // word char and non-word char, or at text edges).
            const text = "alpha beta gamma delta"
            const isAtWordBoundary = (pos: number) => {
                if (pos === 0 || pos === text.length) return true
                return /\w/.test(text[pos - 1]) !== /\w/.test(text[pos])
            }
            expect(selected.length).toBeGreaterThan("alpha".length)
            expect(text.startsWith(selected)).toBe(true)
            expect(isAtWordBoundary(selected.length)).toBe(true)
        })

        test("triple-click + drag snaps selection to whole-line boundaries", () => {
            mountEditor("alpha line one\nbeta line two\ngamma line three\ndelta", { showLineNumbers: false })

            const elem = getElement("styled-editor")
            const rect = elem.getScreenRect()
            const xClick = rect.x + 14
            const yLine0 = rect.y + 8

            // Down + up + down + up + down (count=3 on third down → line selected, drag started)
            pointerSequence([
                { type: "down", x: xClick, y: yLine0 },
                { type: "up", x: xClick, y: yLine0 },
                { type: "down", x: xClick, y: yLine0 },
                { type: "up", x: xClick, y: yLine0 },
                { type: "down", x: xClick, y: yLine0 },
            ])
            // Line range includes trailing newline when not last line.
            // useTextEditModel.lineRangeAtPos returns end={line+1, col 0}, which renders as
            // selecting the first line plus the empty leading position of the next line.
            // The harness's selectedText reconstruction joins with "\n" → "alpha line one\n"
            expect(getText("debug-selected")).toBe("alpha line one\n")

            // Drag down until selection grows beyond the first line
            for (let dy = 16; dy < rect.height - 8; dy += 4) {
                pointerSequence([{ type: "move", x: xClick, y: rect.y + dy }])
                if (getText("debug-selected").length > "alpha line one\n".length) break
            }
            pointerSequence([{ type: "up", x: xClick, y: rect.y + rect.height - 8 }])

            const selected = getText("debug-selected")
            const validEnds = [
                "alpha line one\n",
                "alpha line one\nbeta line two\n",
                "alpha line one\nbeta line two\ngamma line three\n",
                "alpha line one\nbeta line two\ngamma line three\ndelta",
            ]
            expect(validEnds.includes(selected)).toBe(true)
        })
    })

    // Undo / Redo

    describe("Undo / Redo", () => {
        test("Cmd+Z undoes last edit", () => {
            mountEditor("Hello")

            pressKey("End", "End")
            magerie.injectKey("!", "Digit1")
            flushAll()

            pressKey("z", "KeyZ", primaryModifier())

            expect(getEditorValue()).toBe("Hello")
        })

        test("Shift+Cmd+Z redoes", () => {
            mountEditor("Hello")

            pressKey("End", "End")
            magerie.injectKey("!", "Digit1")
            flushAll()

            pressKey("z", "KeyZ", primaryModifier())
            expect(getEditorValue()).toBe("Hello")

            pressKey("z", "KeyZ", primaryModifier() | magerie.Modifier.Shift)
            expect(getEditorValue()).toBe("Hello!")
        })
    })

    // Clipboard

    describe("Clipboard", () => {
        test("Cmd+C copies selected text", () => {
            mountEditor("CopyMe")

            pressKey("a", "KeyA", primaryModifier())
            pressKey("c", "KeyC", primaryModifier())

            expect(magerie.getClipboardText()).toBe("CopyMe")
        })

        test("Cmd+X cuts selected text", () => {
            mountEditor("CutMe")

            pressKey("a", "KeyA", primaryModifier())
            pressKey("x", "KeyX", primaryModifier())

            expect(magerie.getClipboardText()).toBe("CutMe")
            expect(getEditorValue()).toBe("")
        })

        test("Cmd+V pastes text", () => {
            mountEditor("")

            magerie.copyToClipboard("Pasted")
            pressKey("v", "KeyV", primaryModifier())

            expect(getEditorValue()).toBe("Pasted")
        })

        test("Cmd+V replaces selection", () => {
            mountEditor("OldText")

            pressKey("a", "KeyA", primaryModifier())
            magerie.copyToClipboard("NewText")
            pressKey("v", "KeyV", primaryModifier())

            expect(getEditorValue()).toBe("NewText")
        })
    })

    // Word Navigation

    describe("Word Navigation", () => {
        test("word-Backspace (Option on macOS, Ctrl on Windows) deletes word backward", () => {
            mountEditor("hello world")

            pressKey("End", "End")
            pressKey("Backspace", "Backspace", isWindowsPlatform() ? magerie.Modifier.Ctrl : magerie.Modifier.Alt)

            expect(getEditorValue()).toBe("hello ")
        })

        describeIf(!isWindowsPlatform(), "macOS line keys", () => {
            test("Cmd+Backspace deletes to line start", () => {
                mountEditor("hello world")

                pressKey("End", "End")
                pressKey("Backspace", "Backspace", MAC_CMD)

                expect(getEditorValue()).toBe("")
            })
        }, { platformGated: isWindowsPlatform() })
    })

    // Actions

    describe("Actions", () => {
        test("emits change action on edit", () => {
            mountEditor("Hello")

            magerie.injectKey("!", "Digit1")
            flushAll()

            expect(getLastAction()).toBe("change")
        })

        test("emits save action on Cmd+S", () => {
            mountEditor("Hello")

            pressKey("s", "KeyS", primaryModifier())

            expect(getLastAction()).toBe("save")
        })

        test("emits escape action on Escape", () => {
            mountEditor("Hello")

            pressKey("Escape", "Escape")

            expect(getLastAction()).toBe("escape")
        })
    })

    // Read-only Mode

    describe("Read-only Mode", () => {
        test("typing does nothing when editable is false", () => {
            mountEditor("ReadOnly", { editable: false })

            magerie.injectKey("X", "KeyX")
            flushAll()

            expect(getEditorValue()).toBe("ReadOnly")
        })

        test("Cmd+A still works when read-only", () => {
            mountEditor("ReadOnly", { editable: false })

            pressKey("a", "KeyA", primaryModifier())
            pressKey("c", "KeyC", primaryModifier())

            expect(magerie.getClipboardText()).toBe("ReadOnly")
        })
    })

    // Tokenization Integration

    describe("Tokenization", () => {
        test("renders with code tokenizer without errors", () => {
            const jsDef = getLanguage("javascript")!
            const tokenizer = createCodeTokenizer(jsDef)
            mountEditor("const x = 5", { tokenizer })

            // Should render without crashing
            expect(elementExists("styled-editor")).toBe(true)
        })

        test("renders with markdown tokenizer without errors", () => {
            const tokenizer = createMarkdownTokenizer()
            mountEditor("# Hello\n\n**bold** text", { tokenizer })

            expect(elementExists("styled-editor")).toBe(true)
        })

        test("renders without tokenizer (plain text)", () => {
            mountEditor("plain text", { tokenizer: null })

            expect(elementExists("styled-editor")).toBe(true)
        })

        test("editing works with tokenizer active", () => {
            const jsDef = getLanguage("javascript")!
            const tokenizer = createCodeTokenizer(jsDef)
            mountEditor("const x", { tokenizer })

            pressKey("End", "End")
            magerie.injectKey(" ", "Space")
            magerie.injectKey("=", "Equal")
            magerie.injectKey(" ", "Space")
            magerie.injectKey("5", "Digit5")
            flushAll()

            expect(getEditorValue()).toBe("const x = 5")
        })
    })

    // Line Numbers

    describe("Line Numbers", () => {
        test("renders with line numbers by default", () => {
            mountEditor("line 1\nline 2")

            // Component should exist
            expect(elementExists("styled-editor")).toBe(true)
        })

        test("renders without line numbers when disabled", () => {
            mountEditor("line 1\nline 2", { showLineNumbers: false })

            expect(elementExists("styled-editor")).toBe(true)
        })
    })

})
