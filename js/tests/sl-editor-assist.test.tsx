// The SL editor's help from the package (onejs-sl 0.1.5 / 0.1.6): every error
// in a file at once (diagnose), the one-click fix on the pill's error chip,
// the one-line docs under the completion list, and the parser's own keyword
// and type lists.

import React, { useRef, useState } from "react"
import { View } from "magerie-react"
import {
    describe, test, expect, mountTestHarness, flushAll, click, pressKey, getText, expectElement, elementExists, auditLayout, screenshot,
} from "./framework"
import { BUILTIN_DOCS, INPUT_DOCS, PRELUDE_DOCS, SL_KEYWORDS as PKG_KEYWORDS, SL_TYPES as PKG_TYPES } from "onejs-sl/tables"
import { slDiagnose, slVocabulary, SL_KEYWORDS, SL_TYPES } from "../src/sl"
import { CodeEditor, slCompletionProvider } from "../src/editor"
import type { CompletionItem } from "../src/editor"
import { NodeGraph, createGraphNode, useGraphActions, syncCodeSourceNode } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import { errorChipText } from "../src/node-graph/CodeSettingsPanel"

// Two GLSL spellings, each with a certain fix, in one statement stage.
const TWO_GLSL = "float4 main() {\n    float3 a = mix(float3(0, 0, 0), float3(1, 1, 1), 0.5);\n    float b = fract(uv.x);\n    return float4(a * b, 1);\n}\n"
// A body never closed: the error is at the very end of the file, and it is the
// only one (onejs-sl 0.1.8; 0.1.7 also reported "declares no main" behind it).
const OPEN = "float4 main() {\n    return float4(uv, 0, 1);\n"

describe("SL editor: the package's words", () => {
    test("the keyword and type lists are the parser's own", () => {
        expect([...SL_KEYWORDS]).toEqual([...PKG_KEYWORDS])
        expect([...SL_TYPES]).toEqual([...PKG_TYPES])
        const v = slVocabulary()
        expect(v.keywords).toEqual([...PKG_KEYWORDS])
        expect(v.types).toEqual([...PKG_TYPES])
    })

    test("every built-in, prelude function and input carries the package's one-line doc", () => {
        const v = slVocabulary()
        for (const b of v.builtins) expect(b.doc).toBe(BUILTIN_DOCS[b.name])
        for (const p of v.prelude) expect(p.doc).toBe(PRELUDE_DOCS[p.name])
        expect(v.builtins.every(b => b.doc.length > 0)).toBe(true)
        for (const i of v.inputs) expect(i.meaning).toBe(INPUT_DOCS[i.name as keyof typeof INPUT_DOCS])
        expect(v.inputs.every(i => i.meaning.length > 0)).toBe(true)
        // Every input a program can name, the derived ones included (onejs-sl
        // 0.1.9), and the stepped ones (0.7.0): frame, deltaTime and previous.
        expect(v.inputs.map(i => i.name)).toEqual(["uv", "fragCoord", "resolution", "time", "aspect", "frame", "deltaTime", "texel", "centered", "previous"])
        expect(v.inputs.filter(i => i.name === "frame" || i.name === "previous").map(i => i.type)).toEqual(["int", "texture2D"])
    })

    test("completion hands the doc to the popup", () => {
        const items = slCompletionProvider.getCompletions(
            { offset: 13, line: 0, col: 13, lineText: "float x = ler", wordAtCursor: "ler", wordStart: 10 }, "float x = ler") as CompletionItem[]
        expect(items.find(i => i.label === "lerp")?.documentation).toBe(BUILTIN_DOCS.lerp)
    })
})

describe("SL editor: every error at once", () => {
    test("two errors come back in source order, each placed, each with its fix", () => {
        const d = slDiagnose(TWO_GLSL)
        expect(d.map(e => TWO_GLSL.slice(e.start, e.end))).toEqual(["mix", "fract"])
        expect(d.map(e => e.line)).toEqual([2, 3])
        expect(d.map(e => e.fix?.replacement)).toEqual(["lerp", "frac"])
        expect(d[0].fix?.title).toBe("Replace mix with lerp")
        expect(slDiagnose("float4 main() { return float4(uv, 0, 1); }\n")).toEqual([])
    })

    test("a refused call's own arguments are checked too: fract(uv.x * wrap) is two errors (onejs-sl 0.1.7)", () => {
        const src = "float4 main() {\n    float b = fract(uv.x * wrap);\n    return float4(b, b, b, 1);\n}\n"
        const d = slDiagnose(src)
        expect(d.map(e => src.slice(e.start, e.end))).toEqual(["fract", "wrap"])
        expect(d[0].fix?.replacement).toBe("frac")
        expect(d.map(e => e.line)).toEqual([2, 2])
    })

    test("an unclosed body is one error, at the very end, marking the last token before it", () => {
        const d = slDiagnose(OPEN)
        expect(d.map(e => e.message)).toHaveLength(1)
        for (const e of d) {
            expect(e.end > e.start).toBe(true)
            expect(e.end <= OPEN.length).toBe(true)
        }
        expect(OPEN.slice(d[0].start, d[0].end)).toBe(";")
    })

    test("the chip counts the errors after the first", () => {
        expect(errorChipText("Line 2: mix is GLSL", 0)).toBe("Line 2")
        expect(errorChipText("Line 2: mix is GLSL", 1)).toBe("Line 2 +1")
    })
})

function shaderGraph(code: string): Graph {
    const n = createGraphNode({ type: "sl", x: 40, y: 40, id: "shader" })
    return { nodes: [{ ...n, width: 460, height: 240, params: { ...n.params, code } }], connections: [] } as unknown as Graph
}

/** A board with one Shader node, wired as the app wires it: actions go
 *  through useGraphActions, and the node's "syncManifest" press runs the
 *  code-source sync (useGraphPipelineSync's handleCodeNodeSync), which is
 *  what writes the error the chip shows. Returns the code commits. */
function mountShader(code: string): string[] {
    const commits: string[] = []
    function Host() {
        const [initial] = useState(() => shaderGraph(code))
        const { graph, handleAction } = useGraphActions(initial)
        const graphRef = useRef(graph)
        graphRef.current = graph
        const onAction = (a: NodeGraphAction) => {
            if (a.type === "paramChange" && a.paramKey === "code" && !a.interim) commits.push(String(a.value))
            handleAction(a)
            if (a.type === "nodeButtonPress" && a.buttonKey === "syncManifest") {
                const g = graphRef.current
                const result = syncCodeSourceNode(g.nodes, g.connections, a.nodeId)
                if (result.changed) {
                    handleAction({ type: "setGraph", graph: { nodes: result.nodes, connections: result.connections }, label: "Sync code directives", nonUndoable: true })
                }
            }
        }
        return (
            <View testID="assist-root" style={{ width: 900, height: 600 }}>
                <NodeGraph initialGraph={graph} onAction={onAction} />
            </View>
        )
    }
    mountTestHarness(<Host />)
    flushAll()
    return commits
}

async function settle(pred: () => boolean, tries = 60): Promise<boolean> {
    for (let i = 0; i < tries; i++) {
        flushAll()
        if (pred()) return true
        await new Promise(r => setTimeout(r, 10))
    }
    return pred()
}

describe("SL editor: the error chip's one-click fix", () => {
    test("the chip names the first error, counts the rest, and its Fix rewrites that error as one commit", async () => {
        const commits = mountShader(TWO_GLSL)
        // The sync (300 ms debounce) writes the error the chip shows.
        expect(await settle(() => elementExists("sl-error-label-shader"))).toBe(true)
        expect(getText("sl-error-label-shader")).toBe("Line 2 +1")
        expectElement("sl-error-fix-shader").toBeVisible()
        expectElement("sl-error-fix-shader").toBeInsideOf("node-title-pill-shader")
        expect(auditLayout("node-title-pill-shader").filter(i => i.severity === "error")).toHaveLength(0)
        screenshot("sl-error-chip-fix")

        click("sl-error-fix-shader")
        flushAll()
        expect(commits.length).toBe(1)
        expect(commits[0]).toBe(TWO_GLSL.replace("mix(", "lerp("))
        // One Fix is one commit. The editor used to hand the new value back
        // through onChangeText, which started the node's debounced commit and
        // re-committed the same text 500 ms later (a full board render and a
        // no-op action). Wait past the debounce to prove nothing more lands.
        for (let i = 0; i < 80; i++) { flushAll(); await new Promise(r => setTimeout(r, 10)) }
        expect(commits.length).toBe(1)
        // The editor shows the fixed text.
        expect(getText("sl-editor-shader").includes("lerp(")).toBe(true)
        // Next, the chip moves on to the second error, which has its own fix.
        expect(await settle(() => elementExists("sl-error-label-shader") && getText("sl-error-label-shader") === "Line 3")).toBe(true)
        click("sl-error-fix-shader")
        flushAll()
        expect(commits.length).toBe(2)
        expect(commits[1]).toBe(TWO_GLSL.replace("mix(", "lerp(").replace("fract(", "frac("))
        // Clean: no chip at all.
        expect(await settle(() => !elementExists("sl-error-shader"))).toBe(true)
    })

    test("an error with no certain fix gets no Fix segment", async () => {
        mountShader(OPEN)
        expect(await settle(() => elementExists("sl-error-label-shader"))).toBe(true)
        // One mistake, one error: the chip carries no "+1".
        expect(getText("sl-error-label-shader")).toBe("Line 2")
        expect(elementExists("sl-error-fix-shader")).toBe(false)
    })
})

describe("completion popup: the highlighted item's doc", () => {
    test("typing a prefix shows the first match's doc under the list, laid out cleanly", () => {
        function Host() {
            const [code, setCode] = useState("")
            const [overlay, setOverlay] = useState<React.ReactElement | null>(null)
            return (
                <View testID="doc-root" style={{ width: 600, height: 400 }}>
                    <CodeEditor
                        testID="sl-doc-editor"
                        value={code}
                        onChangeText={setCode}
                        language="sl"
                        completionProvider={slCompletionProvider}
                        onCompletionsChange={setOverlay}
                    />
                    {overlay}
                </View>
            )
        }
        mountTestHarness(<Host />)
        click("sl-doc-editor")
        for (const [k, code] of [["l", "KeyL"], ["e", "KeyE"], ["r", "KeyR"]] as const) pressKey(k, code)
        expectElement("autocomplete-popup").toBeVisible()
        expect(getText("autocomplete-label-0")).toBe("lerp")
        expectElement("autocomplete-doc-text").toBeVisible()
        expect(getText("autocomplete-doc-text")).toBe(BUILTIN_DOCS.lerp)
        expectElement("autocomplete-doc").toBeInsideOf("autocomplete-popup")
        expectElement("autocomplete-doc-text").toMeetWCAG("AA")
        expect(auditLayout("autocomplete-popup").filter(i => i.severity === "error")).toHaveLength(0)
        screenshot("sl-completion-doc")
    })
})
