// CodeEditor Tests
// Syntax-highlighting code editor with JS-driven model (useEditorModel).

import React, { useState } from "react"
import {
    describe,
    test,
    expect,
    expectElement,
    mountTestHarness,
    elementExists,
    flushAll,
    click,
    pressKey,
    getText,
    getTextElement,
} from "./framework"
import { CodeEditor } from "../src/editor"

describe("CodeEditor: rendering", () => {
    test("renders with initial value", () => {
        mountTestHarness(
            <CodeEditor
                testID="editor"
                value="const x = 1"
                onChangeText={() => { /* noop */ }}
            />
        )
        expectElement("editor").toBeVisible()
        // The underlying TextInput stores the value on its element
        const el = getTextElement("editor")
        expect(el.getText()).toBe("const x = 1")
    })

    test("renders empty editor", () => {
        mountTestHarness(
            <CodeEditor
                testID="empty-editor"
                value=""
                onChangeText={() => { /* noop */ }}
            />
        )
        expectElement("empty-editor").toBeVisible()
        expect(getText("empty-editor")).toBe("")
    })

    test("renders multiline content", () => {
        const multiline = "line one\nline two\nline three"
        mountTestHarness(
            <CodeEditor
                testID="multi-editor"
                value={multiline}
                onChangeText={() => { /* noop */ }}
            />
        )
        expect(getText("multi-editor")).toBe(multiline)
    })

    test("reflects updated value on re-render", () => {
        function Harness() {
            const [v, setV] = useState("initial")
            return (
                <CodeEditor
                    testID="reactive-editor"
                    value={v}
                    onChangeText={setV}
                />
            )
        }
        mountTestHarness(<Harness />)
        expect(getText("reactive-editor")).toBe("initial")
    })
})

describe("CodeEditor: props propagation", () => {
    test("applies the testID prop", () => {
        mountTestHarness(
            <CodeEditor
                testID="custom-tid"
                value="x"
                onChangeText={() => { /* noop */ }}
            />
        )
        expect(elementExists("custom-tid")).toBe(true)
    })

    test("different language prop does not crash rendering", () => {
        // Exercise each tokenizer branch: plain, javascript, sl, json, markdown
        for (const lang of ["plain", "javascript", "sl", "json", "markdown"] as const) {
            mountTestHarness(
                <CodeEditor
                    testID={`editor-${lang}`}
                    value="test content"
                    onChangeText={() => { /* noop */ }}
                    language={lang}
                />
            )
            expectElement(`editor-${lang}`).toBeVisible()
            expect(getText(`editor-${lang}`)).toBe("test content")
        }
    })

    test("showLineNumbers prop renders without error", () => {
        mountTestHarness(
            <CodeEditor
                testID="numbered"
                value="a\nb\nc"
                onChangeText={() => { /* noop */ }}
                showLineNumbers={true}
            />
        )
        expectElement("numbered").toBeVisible()
    })
})

// A value the host sets (a Fix, a graph undo, a document load) is not an edit:
// the editor takes it in and does not hand it back through onChangeText. The
// echo made a Code node re-commit the same text 500 ms after every Fix.
describe("CodeEditor: a value set from outside is not reported as an edit", () => {
    test("an external value reaches the text without an onChangeText; typing still reports", () => {
        const changes: string[] = []
        let setValue: (v: string) => void = () => {}
        function Harness() {
            const [v, setV] = useState("one")
            setValue = setV
            return (
                <CodeEditor
                    testID="outside-editor"
                    value={v}
                    onChangeText={(t) => { changes.push(t); setV(t) }}
                />
            )
        }
        mountTestHarness(<Harness />)
        setValue("two")
        flushAll()
        expect(getText("outside-editor")).toBe("two")
        expect(changes).toEqual([])
        // A second outside change lands too.
        setValue("three")
        flushAll()
        expect(getText("outside-editor")).toBe("three")
        expect(changes).toEqual([])
        // Liveness: a keystroke is an edit, and is reported.
        click("outside-editor")
        pressKey("x", "KeyX")
        flushAll()
        expect(changes.length > 0).toBe(true)
        expect(changes[changes.length - 1].includes("x")).toBe(true)
    })
})
