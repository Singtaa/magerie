// A uniform's attributes are its control on the Shader node (onejs-sl 0.1.10):
// [Range(min, max, step)] a slider with those bounds, [Toggle] a switch
// (0 or 1), [Enum(a, b, c)] a dropdown whose value is the index, [Header("x")]
// a heading that starts a group, [Label("x")] the name shown, [Hide] no
// control (the port stays). Declaration order is the draw order. The editor
// offers and colours the attribute names, and the agent docs list them.

import React from "react"
import { View } from "magerie-react"
import {
    describe, test, expect, mountTestHarness, flushAll, drag, click, expectElement, auditLayout, screenshot, getElement, elementExists, getText,
} from "./framework"
import { ATTRIBUTE_DOCS, ATTRIBUTE_NAMES, TEXTURE_ATTRIBUTE_DOCS, TEXTURE_ATTRIBUTE_NAMES } from "onejs-sl/tables"
import { NodeGraph, createGraphNode, syncCodeNodeManifest, calculateNodeMinSize } from "../src/node-graph"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph"
import { parseSLForSync } from "../src/nodes/generators/sl"
import { codeInputControls, withCodeInputValue } from "../src/node-graph/codeInputControls"
import { generateSLDocs, slVocabulary } from "../src/sl"
import { slCompletionProvider } from "../src/editor"
import type { CompletionItem } from "../src/editor"
import { createCodeTokenizer, getLanguage } from "../src/tokenizers"
import { switchEdge } from "./test-helpers"

const ATTRS = `[Range(0, 2, 0.1)] uniform float speed = 0.5;
[Header("Look")] [Toggle] uniform float flip = 0;
[Enum(Soft, Hard, Glow)] uniform float mode = 1;
[Label("Tint colour")] uniform float4 tint = #ff8040;
[Hide] uniform float seed = 3;
uniform float amount = 0.25;

float4 main() {
    float v = uv.x * speed * amount + seed * 0.01 + mode * 0.1 + flip * 0.2;
    return float4(tint.rgb * v, 1);
}
`

function slNode(code: string): GraphNode {
    return createGraphNode({ type: "sl", x: 40, y: 40, id: "sh", params: { code } })
}

function synced(code: string): Graph {
    const result = syncCodeNodeManifest([slNode(code)], [], "sh", parseSLForSync)
    return { nodes: result.nodes, connections: result.connections } as Graph
}

type Manifest = Parameters<typeof codeInputControls>[0]
const manifestOf = (g: Graph) => (g.nodes[0].params as { portManifest: Manifest }).portManifest

describe("uniform attributes: the rows they make", () => {
    const controls = () => codeInputControls(manifestOf(synced(ATTRS)), undefined)

    test("one row per uniform in declaration order, and none for [Hide]", () => {
        expect(Object.keys(controls().schemas)).toEqual(["in:speed", "in:flip", "in:mode", "in:tint", "in:amount"])
    })

    test("[Range(0, 2, 0.1)] is a slider held to 0..2, moving by 0.1", () => {
        const s = controls().schemas["in:speed"] as { type: string; min: number; max: number; step: number; allowUnbounded?: boolean }
        expect(s.type).toBe("slider")
        expect([s.min, s.max, s.step]).toEqual([0, 2, 0.1])
        expect(s.allowUnbounded ?? false).toBe(false)
    })

    test("[Toggle] is a switch whose value is 0 or 1", () => {
        const c = controls()
        expect(c.schemas["in:flip"].type).toBe("toggle")
        expect(c.values["in:flip"]).toBe(false)
        expect(withCodeInputValue(manifestOf(synced(ATTRS)), undefined, "in:flip", true)!.flip).toEqual([1])
        expect(withCodeInputValue(manifestOf(synced(ATTRS)), { flip: [1] }, "in:flip", false)!.flip).toEqual([0])
    })

    test("[Enum(Soft, Hard, Glow)] is a dropdown of the names, its value the index", () => {
        const c = controls()
        const s = c.schemas["in:mode"] as { type: string; label: string; options: Array<{ label: string; value: string }> }
        expect(s.type).toBe("select")
        expect(s.options).toEqual([{ label: "Soft", value: "0" }, { label: "Hard", value: "1" }, { label: "Glow", value: "2" }])
        expect(c.values["in:mode"]).toBe("1")
        // The dropdown shows no label; its hover names the uniform and the indices.
        expect(s.label).toBe("mode")
        expect(c.schemas["in:mode"].description!.endsWith("It gets the index: 0 Soft, 1 Hard, 2 Glow.")).toBe(true)
        expect(withCodeInputValue(manifestOf(synced(ATTRS)), undefined, "in:mode", "2")!.mode).toEqual([2])
    })

    test("[Label] is the name the row shows; a colour stays a swatch", () => {
        const s = controls().schemas["in:tint"]
        expect(s.type).toBe("color")
        expect(s.label).toBe("Tint colour")
        expect(controls().schemas["in:amount"].label).toBe("amount")
    })

    test("[Header] starts a group that runs to the next header; rows before it are ungrouped", () => {
        const c = controls()
        expect(c.schemas["in:speed"].group).toBe(undefined)
        const g = c.schemas["in:flip"].group
        expect(g !== undefined).toBe(true)
        expect(c.schemas["in:flip"].groupLabel).toBe("Look")
        for (const k of ["in:mode", "in:tint", "in:amount"]) expect(c.schemas[k].group).toBe(g)
    })

    test("a sync that changes only an attribute, or only a default, updates the node", () => {
        const first = synced(ATTRS)
        const edited = ATTRS.replace("[Range(0, 2, 0.1)]", "[Range(0, 4)]").replace("uniform float amount = 0.25;", "uniform float amount = 0.75;")
        const node = { ...first.nodes[0], params: { ...first.nodes[0].params, code: edited } }
        const result = syncCodeNodeManifest([node], [], "sh", parseSLForSync)
        expect(result.changed).toBe(true)
        const c = codeInputControls(manifestOf(result as unknown as Graph), undefined)
        const s = c.schemas["in:speed"] as { max: number; step: number }
        expect(s.max).toBe(4)
        expect(c.values["in:amount"]).toBe(0.75)
    })
})

describe("uniform attributes: the controls in the pill", () => {
    function mount(code = ATTRS): NodeGraphAction[] {
        const actions: NodeGraphAction[] = []
        const graph = synced(code)
        const node = graph.nodes[0]
        const size = calculateNodeMinSize("sl", node.params as Record<string, unknown>)
        const sized = { ...graph, nodes: [{ ...node, width: 360, height: Math.max(size.height, 200) }] }
        mountTestHarness(
            <View testID="attr-board" style={{ width: 900, height: 900 }}>
                <NodeGraph initialGraph={sized as Graph} onAction={a => { actions.push(a) }} />
            </View>,
        )
        flushAll()
        expect(magerie.injectClickOnElement("sl-settings-badge-sh")).toBe(true)
        flushAll()
        expectElement("sl-settings-sh").toBeVisible()
        return actions
    }

    const lastInputValues = (actions: NodeGraphAction[]) => {
        const writes = actions.filter(a => a.type === "paramChange" && a.paramKey === "inputValues") as Array<Extract<NodeGraphAction, { type: "paramChange" }>>
        return writes.length ? writes[writes.length - 1].value as Record<string, number[]> : undefined
    }

    test("the rows draw in declaration order, under their heading, laid out cleanly", () => {
        mount()
        const rows = [
            "param-track-sh-in:speed",
            "param-group-in:group:flip",
            "toggle-control-sh-in:flip",
            "select-control-sh-in:mode-toggle",
            "color-value",
            "param-track-sh-in:amount",
        ]
        for (const id of rows) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("sl-settings-sh")
        }
        const ys = rows.map(id => getElement(id)!.getScreenRect().y)
        for (let i = 1; i < ys.length; i++) expect(ys[i] > ys[i - 1]).toBe(true)
        // A section label shows its text in capitals.
        expect(getText("param-group-in:group:flip")).toBe("LOOK")
        expect(elementExists("param-track-sh-in:seed")).toBe(false)
        expect(auditLayout("attr-board").filter(i => i.severity === "error")).toHaveLength(0)
        screenshot("sl-uniform-controls")
    })

    test("[Hide] keeps the uniform's port: a wire can still drive it", () => {
        mount()
        expect(elementExists("port-sh-sh-in-seed")).toBe(true)
    })

    test("the [Range] slider stops at its maximum", () => {
        const actions = mount()
        expect(drag("param-track-sh-in:speed", 600, 0)).toBe(true)
        expect(lastInputValues(actions)?.speed).toEqual([2])
    })

    test("the [Toggle] switch, off, shows against the settings panel (3:1)", () => {
        mount()
        // The panel is backgroundSecondary, the off track's own fill: without
        // the outline the pill measured 1.00:1 here.
        const m = switchEdge("toggle-control-sh-in:flip-switch")
        if ("error" in m) throw new Error(m.error)
        expect(m.ratio >= 3 ? "at least 3:1" : `${m.ratio.toFixed(2)}:1 (edge ${JSON.stringify(m.edge)}, ground ${JSON.stringify(m.ground)})`).toBe("at least 3:1")
    })

    test("the [Toggle] switch writes 1 for on", () => {
        const actions = mount()
        click("toggle-control-sh-in:flip")
        flushAll()
        expect(lastInputValues(actions)?.flip).toEqual([1])
    })

    test("the [Enum] dropdown opens over the board and writes the chosen index", async () => {
        const actions = mount()
        expect(getText("select-control-sh-in:mode-value")).toBe("Hard")
        click("select-control-sh-in:mode-toggle")
        let open = false
        for (let i = 0; i < 40 && !open; i++) { flushAll(); open = elementExists("node-dropdown-option-2"); if (!open) await new Promise(r => setTimeout(r, 5)) }
        expect(open).toBe(true)
        click("node-dropdown-option-2")
        // The portal's pick lands a frame later.
        let mode: number[] | undefined
        for (let i = 0; i < 40 && !mode; i++) { flushAll(); mode = lastInputValues(actions)?.mode; if (!mode) await new Promise(r => setTimeout(r, 5)) }
        expect(mode).toEqual([2])
    })

    test("a [Header(\"Output\")] is the program's own group, not the node's folded Output settings", () => {
        mount("[Header(\"Output\")] uniform float glow = 0.5;\nfloat4 main() { return float4(uv * glow, 0, 1); }\n")
        // The uniform's row shows while the node's Output group starts folded.
        expectElement("param-track-sh-in:glow").toBeVisible()
        expectElement("param-group-output-sh").toBeVisible()
        expect(getText("param-group-in:group:glow")).toBe("OUTPUT")
    })
})

describe("uniform attributes: the editor and the docs", () => {
    test("the vocabulary carries the package's attribute names and docs", () => {
        const v = slVocabulary()
        expect(v.attributes.map(a => a.name)).toEqual([...ATTRIBUTE_NAMES])
        for (const a of v.attributes) expect(a.doc).toBe(ATTRIBUTE_DOCS[a.name as keyof typeof ATTRIBUTE_DOCS])
    })

    test("after [ completion offers the attributes, with their docs, and nothing else", () => {
        const line = "[Ra"
        const items = slCompletionProvider.getCompletions(
            { offset: 3, line: 0, col: 3, lineText: line, wordAtCursor: "Ra", wordStart: 1 }, line) as CompletionItem[]
        expect(items.map(i => i.label)).toEqual(["Range"])
        expect(items[0].documentation).toBe(ATTRIBUTE_DOCS.Range)
        // A texture's too (onejs-sl 0.9.0): the type comes after the brackets.
        const wrap = slCompletionProvider.getCompletions(
            { offset: 3, line: 0, col: 3, lineText: "[Wr", wordAtCursor: "Wr", wordStart: 1 }, "[Wr") as CompletionItem[]
        expect(wrap.map(i => i.label)).toEqual(["Wrap"])
        expect(wrap[0].documentation).toBe(TEXTURE_ATTRIBUTE_DOCS.Wrap)
        // Before a letter too, as after `sdf.`.
        const empty = slCompletionProvider.getCompletions(
            { offset: 1, line: 0, col: 1, lineText: "[", wordAtCursor: "", wordStart: 1 }, "[") as CompletionItem[]
        expect(empty.map(i => i.label).sort()).toEqual([...ATTRIBUTE_NAMES, ...TEXTURE_ATTRIBUTE_NAMES].sort())
        // Not offered in code.
        const code = "float x = Ra"
        const inCode = slCompletionProvider.getCompletions(
            { offset: code.length, line: 0, col: code.length, lineText: code, wordAtCursor: "Ra", wordStart: code.length - 2 }, code) as CompletionItem[]
        expect(inCode.some(i => i.label === "Range")).toBe(false)
    })

    test("an attribute's name and a string are coloured", () => {
        const tok = createCodeTokenizer(getLanguage("sl")!)
        const { result } = tok.tokenizeLine("[Header(\"Look\")] [Toggle] uniform float flip = 0;", tok.initialState(), 0)
        const color = (text: string) => result.tokens.find(t => t.text === text)?.color
        const plain = color("flip")
        expect(color("Header") !== undefined && color("Header") !== plain).toBe(true)
        expect(color("Toggle")).toBe(color("Header"))
        const texture = tok.tokenizeLine("[Wrap(Repeat)] [Filter(Point)] texture2D t;", tok.initialState(), 0).result
        const textureColor = (text: string) => texture.tokens.find(t => t.text === text)?.color
        expect(textureColor("Wrap")).toBe(color("Header"))
        expect(textureColor("Filter")).toBe(color("Header"))
        expect(color("\"Look\"") !== undefined && color("\"Look\"") !== plain).toBe(true)
        expect(color("\"Look\"") !== color("Header")).toBe(true)
    })

    test("the agent docs list every attribute with the package's line", () => {
        const docs = generateSLDocs()
        for (const name of ATTRIBUTE_NAMES) expect(docs.includes(ATTRIBUTE_DOCS[name as keyof typeof ATTRIBUTE_DOCS])).toBe(true)
    })
})

// An int uniform (onejs-sl 0.6.0: `kind: "int"` on its declaration) gets a
// whole-number control: the program reads it as an int, so a float slider's
// 0.37 would be a value it never sees.
const INTS = `[Range(0, 10)] uniform int count = 2;
uniform int flag = 1;
uniform int big = 40;
uniform float soft = 1;

float4 main() {
    return float4(float(count) * 0.05 + float(flag) * 0.1 + float(big) * 0.001 + soft * 0.1, 0, 0, 1);
}
`

describe("an int uniform: a whole-number control", () => {
    const controls = () => codeInputControls(manifestOf(synced(INTS)), undefined)
    const schema = (key: string) => controls().schemas[key] as { type: string; min?: number; max?: number; step?: number }
    const shape = (key: string) => { const s = schema(key); return `${s.type} ${s.min ?? "-"}..${s.max ?? "-"} step ${s.step}` }

    test("[Range] on an int is a slider moving by 1; an int without one is a number moving by 1, never the 0..1 slider", () => {
        expect([shape("in:count"), shape("in:flag"), shape("in:big")]).toEqual([
            "slider 0..10 step 1",
            "number -..- step 1",
            "number -..- step 1",
        ])
        // A float keeps its float control: default 1 is the 0..1 slider.
        expect(shape("in:soft")).toBe("slider 0..1 step 0.01")
    })

    test("a typed value on an int row is written as the nearest whole number; a float's is kept", () => {
        const m = manifestOf(synced(INTS))
        expect(withCodeInputValue(m, undefined, "in:big", 2.6)!.big).toEqual([3])
        expect(withCodeInputValue(m, undefined, "in:soft", 0.37)!.soft).toEqual([0.37])
    })

    test("dragging the int slider writes whole numbers, and it shows one", () => {
        const actions: NodeGraphAction[] = []
        const graph = synced(INTS)
        const node = graph.nodes[0]
        const size = calculateNodeMinSize("sl", node.params as Record<string, unknown>)
        const sized = { ...graph, nodes: [{ ...node, width: 360, height: Math.max(size.height, 200) }] }
        mountTestHarness(
            <View testID="int-board" style={{ width: 900, height: 900 }}>
                <NodeGraph initialGraph={sized as Graph} onAction={a => { actions.push(a) }} />
            </View>,
        )
        flushAll()
        expect(magerie.injectClickOnElement("sl-settings-badge-sh")).toBe(true)
        flushAll()
        expectElement("param-track-sh-in:count").toBeVisible()
        expect(getText("driven-value-sh-in:count")).toBe("2")
        expect(drag("param-track-sh-in:count", 37, 0)).toBe(true)
        const writes = actions
            .filter(a => a.type === "paramChange" && a.paramKey === "inputValues")
            .map(a => ((a as Extract<NodeGraphAction, { type: "paramChange" }>).value as Record<string, number[]>).count?.[0])
            .filter((v): v is number => v !== undefined)
        // Liveness: the drag wrote something, and moved off the default.
        expect(writes.length > 0 && writes[writes.length - 1] !== 2).toBe(true)
        expect(writes.filter(v => !Number.isInteger(v))).toEqual([])
    })
})
