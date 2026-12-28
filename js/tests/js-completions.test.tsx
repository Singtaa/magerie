// Tests for the JavaScript node completion provider.
// The op items are generated from the same registry metadata that drives the
// runtime (describeScriptAPI), so these tests double as a check that the
// editor surface reflects the live spec table.

import React, { useState } from "react"
import { View } from "magerie-react"
import { describe, test, expect, expectElement, mountTestHarness, click, pressKey } from "./framework"
import { EditorModel, javascriptCompletionProvider, AutocompletePopup, CodeEditor } from "../src/editor"
// Registers all node definitions; op completions resolve schemas through the registry.
import "../src/nodes"
import { SCRIPT_OP_SPECS } from "../src/nodes/scriptapi"
import type { CompletionItem } from "../src/editor"

describe("JavaScript completion provider", () => {
    function itemsFor(code: string, cursorOffset: number): CompletionItem[] {
        const model = new EditorModel(code)
        model.setCursor(cursorOffset)
        const ctx = model.getCursorContext()
        const result = javascriptCompletionProvider.getCompletions(ctx, code)
        if (result instanceof Promise) throw new Error("expected sync completions")
        return result
    }

    function labelsFor(code: string, cursorOffset: number): string[] {
        return itemsFor(code, cursorOffset).map(i => i.label)
    }

    test("completes script API generators with registry-derived signatures", () => {
        const items = itemsFor("noi", 3)
        const noise = items.find(i => i.label === "noise")
        expect(noise?.kind).toBe("function")
        expect(noise?.detail).toBe("magerie.generators.noise(type?, seed?, opts?)")
        expect((noise?.documentation ?? "").includes("perlin | simplex | voronoi | white")).toBe(true)
    })

    test("completes blend aliases with the pinned-mode summary", () => {
        const items = itemsFor("mu", 2)
        const mul = items.find(i => i.label === "mul")
        expect(mul?.detail).toBe("magerie.ops.mul(a, b, opacity?, opts?)")
        expect((mul?.documentation ?? "").includes("multiply")).toBe(true)
    })

    test("every spec table entry is completable", () => {
        for (const spec of SCRIPT_OP_SPECS) {
            const prefix = spec.name.slice(0, 2)
            const labels = labelsFor(prefix, prefix.length)
            expect(labels).toContain(spec.name)
        }
    })

    test("directive handles rank above everything else", () => {
        const code = "//@input float speed\n//@output renderer2d preview\nsp"
        const labels = labelsFor(code, code.length)
        expect(labels[0]).toBe("speed")
        const items = itemsFor(code, code.length)
        expect(items[0].detail).toBe("float input - read speed.value")
        const previewLabels = labelsFor(code.replace(/sp$/, "pre"), code.length + 1)
        expect(previewLabels[0]).toBe("preview")
    })

    test("renderer2d output handle documents .draw; data output documents .value", () => {
        const code = "//@output renderer2d out\n//@output float phase\nou"
        const out = itemsFor(code, code.length).find(i => i.label === "out")
        expect((out?.detail ?? "").includes("out.draw((ctx, time, opts)")).toBe(true)
        const code2 = "//@output float phase\npha"
        const phase = itemsFor(code2, code2.length).find(i => i.label === "phase")
        expect((phase?.detail ?? "").includes("set phase.value")).toBe(true)
    })

    test("completes onFrame and magerie injected identifiers", () => {
        expect(labelsFor("onF", 3)).toContain("onFrame")
        expect(labelsFor("mag", 3)).toContain("magerie")
    })

    test("suppresses completions inside comments and strings", () => {
        expect(labelsFor("// noi", 6)).toHaveLength(0)
        const inString = "let s = \"noi"
        expect(labelsFor(inString, inString.length)).toHaveLength(0)
        const inTemplate = "let s = `noi"
        expect(labelsFor(inTemplate, inTemplate.length)).toHaveLength(0)
    })

    test("user identifiers complete; exact match is excluded", () => {
        const code = "let wobbleAmount = 1\nwob"
        const labels = labelsFor(code, code.length)
        expect(labels).toContain("wobbleAmount")
        const exact = "let wob = 1\nwob"
        expect(labelsFor(exact, exact.length)).not.toContain("wob")
    })
})

describe("JavaScript completion provider - popup layout", () => {
    test("long signature details don't squeeze the label into vertical wrapping", () => {
        // Regression: the label had flex:1 (zero basis, shrinkable) while the
        // detail kept natural width, so script-API signature details crushed
        // the label to ~1ch and it wrapped letter-by-letter vertically.
        mountTestHarness(
            <AutocompletePopup
                items={[
                    { label: "noise", kind: "function", detail: "magerie.generators.noise(type?, seed?, opts?)" },
                    { label: "mul", kind: "function", detail: "magerie.ops.mul(a, b, opacity?, opts?)" },
                ]}
                anchorX={10}
                anchorY={10}
                anchorHeight={16}
                selectedIndex={0}
                onSelect={() => { /* noop */ }}
            />
        )
        // Natural single-line box: wide (5 monospace chars at 13px), one
        // line tall - not a one-character-per-line stack.
        expectElement("autocomplete-label-0").toHaveRect({ width: { min: 30 }, height: { max: 20 } })
        expectElement("autocomplete-label-0").toBeInsideOf("autocomplete-item-0")
        expectElement("autocomplete-label-1").toHaveRect({ width: { min: 18 }, height: { max: 20 } })
    })
})

describe("JavaScript completion provider - popup wiring", () => {
    test("typing a prefix surfaces the autocomplete popup through the overlay sink", () => {
        // Regression: the popup only renders through the onCompletionsChange
        // overlay sink (CodeNode forwards it as onSetOverlay). The provider
        // alone produced items, but with no sink nothing ever displayed.
        function Host() {
            const [code, setCode] = useState("")
            const [overlay, setOverlay] = useState<React.ReactElement | null>(null)
            return (
                <View style={{ width: 400, height: 300 }}>
                    <CodeEditor
                        testID="js-completions-editor"
                        value={code}
                        onChangeText={setCode}
                        language="javascript"
                        completionProvider={javascriptCompletionProvider}
                        onCompletionsChange={setOverlay}
                    />
                    {overlay}
                </View>
            )
        }
        mountTestHarness(<Host />)
        click("js-completions-editor")
        pressKey("n", "KeyN")
        pressKey("o", "KeyO")
        pressKey("i", "KeyI")
        expectElement("autocomplete-popup").toBeVisible()
    })
})
