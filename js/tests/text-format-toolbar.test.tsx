// Text tool (#408) Phase 5: the floating format toolbar.
// Selecting a text object under the Pointer tool shows the toolbar; each control
// applies via setTextObjectStyle (and, App-side, updates the tool defaults).

import React, { useState } from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    flushAll,
    elementExists,
    getElement,
    getText,
    click,
    pointerSequence,
} from "./framework"
import { getNodeGraphRenderCount } from "../src/node-graph"
import { View } from "magerie-react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { FontDropdownPanel } from "../src/node-graph/frame/TextFormatToolbar"
import { ThemeProvider } from "../src/theme"
import type { NodeGraphAction } from "../src/node-graph"
import type { DesignTool } from "../src/components"
import type { Graph, TextObject } from "../src/graph-model"

const SEED_ID = "t-seed"

let actions: NodeGraphAction[] = []

function seedText(over: Partial<TextObject> = {}): TextObject {
    return { id: SEED_ID, x: 200, y: 220, text: "Hello", fontFamily: "Helvetica", fontSize: 24, color: "#7c3aed", ...over }
}

function graph(over: Partial<TextObject> = {}): Graph {
    return { nodes: [], connections: [], annotations: { strokes: [], texts: [seedText(over)] } }
}

function mount(over: Partial<TextObject> = {}): void {
    actions = []
    mountTestHarness(
        <NodeGraphTestWrapper
            initialGraph={graph(over)}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            onAction={(a) => actions.push(a)}
        />
    )
    advanceFrames(2)
}

/** Screen rect of a rendered element (throws on a missing testID). */
function screenRect(testId: string): { x: number; y: number; width: number; height: number } {
    const el = getElement(testId)
    if (!el) throw new Error(`screenRect: no element ${testId}`)
    return el.getScreenRect()
}

/** Select the seeded object by clicking its rendered rect center. */
function selectSeed(): void {
    const r = screenRect(`text-object-${SEED_ID}`)
    const x = r.x + Math.max(4, r.width / 2)
    const y = r.y + Math.max(4, r.height / 2)
    pointerSequence([
        { type: "down", x, y },
        { type: "up", x, y },
    ])
    advanceFrames(1)
}

function styleActions(): Array<Extract<NodeGraphAction, { type: "setTextObjectStyle" }>> {
    return actions.filter(a => a.type === "setTextObjectStyle") as Array<Extract<NodeGraphAction, { type: "setTextObjectStyle" }>>
}

describe("Text format toolbar - appears on selection", () => {
    test("selecting a text object shows the toolbar", () => {
        mount()
        expect(elementExists("text-format-toolbar")).toBe(false)
        selectSeed()
        expect(elementExists("text-format-toolbar")).toBe(true)
    })
})

describe("Text format toolbar - style controls apply via setTextObjectStyle", () => {
    test("Bold sets fontWeight 700", () => {
        mount()
        selectSeed()
        click("text-fmt-bold")
        flushAll()
        const last = styleActions().at(-1)!
        expect(last.textId).toBe(SEED_ID)
        expect(last.style.fontWeight).toBe(700)
    })

    test("Italic sets italic true", () => {
        mount()
        selectSeed()
        click("text-fmt-italic")
        flushAll()
        expect(styleActions().at(-1)!.style.italic).toBe(true)
    })

    test("Alignment center sets align", () => {
        mount()
        selectSeed()
        click("text-fmt-align-center")
        flushAll()
        expect(styleActions().at(-1)!.style.align).toBe("center")
    })

    test("size stepper increases fontSize", () => {
        mount({ fontSize: 24 })
        selectSeed()
        click("text-fmt-size-inc")
        flushAll()
        const last = styleActions().at(-1)!
        expect(typeof last.style.fontSize).toBe("number")
        expect(last.style.fontSize!).toBeGreaterThan(24)
    })

    test("font picker opens a dropdown populated from the system fonts", () => {
        mount()
        selectSeed()
        click("text-fmt-font")
        flushAll()
        advanceFrames(1)
        expect(elementExists("text-fmt-font-dropdown")).toBe(true)
        const fonts = magerie.getAvailableSystemFonts?.() ?? []
        expect(fonts.length).toBeGreaterThan(0)
        // The list is populated from the system fonts.
        expect(elementExists(`text-fmt-font-option-${fonts[0]}`)).toBe(true)
    })
})

// The toolbar must go inert when neither the Text nor the Pointer tool is up:
// the selection survives a tool switch (matching the vector-path precedent),
// but the bar has pointerEvents:auto and would otherwise float over the board
// eating strokes near the object while the user works with another tool.
describe("Text format toolbar - gated by the active tool", () => {
    interface ToolCtl { setTool: (t: DesignTool) => void }

    function GateHarness({ ctl }: { ctl: ToolCtl }) {
        const [tool, setTool] = useState<DesignTool>("pointer")
        ctl.setTool = setTool
        return (
            <NodeGraphTestWrapper
                initialGraph={graph()}
                activeDesignTool={tool}
                initialViewport={{ x: 0, y: 0, scale: 1 }}
                onAction={(a) => actions.push(a)}
            />
        )
    }

    test("switching to Pen hides the toolbar; back to Pointer restores it", () => {
        actions = []
        const ctl: ToolCtl = { setTool: () => {} }
        mountTestHarness(<GateHarness ctl={ctl} />)
        advanceFrames(2)
        selectSeed()
        expect(elementExists("text-format-toolbar")).toBe(true)

        ctl.setTool("pen")
        flushAll()
        advanceFrames(1)
        expect(elementExists("text-format-toolbar")).toBe(false)

        // The selection persisted inertly: returning to Pointer shows the
        // toolbar again without another click.
        ctl.setTool("pointer")
        flushAll()
        advanceFrames(1)
        expect(elementExists("text-format-toolbar")).toBe(true)
    })
})

// Pinch-zoom must reposition the toolbar anchor. The anchor's layout `left` is
// `object.x * worldScale` computed in React render; handleMagnify only mutates
// SharedValues natively, so the overlay subscribes to the viewport's scale
// ticks (useWorldScale, #629) and re-renders itself per tick. Assert by
// comparing against the object's rendered rect: the anchor stays CENTRED on
// the object at any zoom, however getScreenRect resolves transforms. (It used
// to share the object's left edge; since the bar centres over the block, the
// invariant is centre-to-centre.)
describe("Text format toolbar - follows pinch zoom", () => {
    test("after magnify the anchor is still centred on the object", () => {
        mount()
        selectSeed()
        const mid = (r: { x: number; width: number }) => r.x + r.width / 2
        const a0 = screenRect("text-format-toolbar-anchor")
        const o0 = screenRect(`text-object-${SEED_ID}`)
        expect(Math.abs(mid(a0) - mid(o0)) < 1.01).toBe(true)

        // Zoom in 50% (scale 1 -> 1.5) via the real magnify path.
        magerie.injectMagnifyOnElement?.("node-graph", 0.5)
        flushAll()
        advanceFrames(2)

        const a1 = screenRect("text-format-toolbar-anchor")
        const o1 = screenRect(`text-object-${SEED_ID}`)
        // The object genuinely moved on screen (zoom toward the gesture point).
        expect(Math.abs(o1.x - o0.x) > 5).toBe(true)
        // The anchor followed it. A stale anchor (old scale in its layout
        // left) would sit 0.5 * object.x = 100px off.
        expect(Math.abs(mid(a1) - mid(o1)) < 1.01).toBe(true)
    })

    // #629: the zoom must reach the chrome WITHOUT re-rendering NodeGraph.
    // The overlay subscribes to the viewport's scale ticks (useWorldScale)
    // and re-renders itself; pre-#629 handleMagnify called triggerRender()
    // per tick while a text was selected, one full-board render each.
    test("zoom ticks with a text selected do not re-render NodeGraph", () => {
        mount()
        selectSeed()
        const mid = (r: { x: number; width: number }) => r.x + r.width / 2
        const renderCount = () => getNodeGraphRenderCount()
        const baseline = renderCount()
        const scale0 = JSON.parse(getText("debug-viewport")).scale as number
        const o0 = screenRect(`text-object-${SEED_ID}`)

        const TICKS = 8
        for (let i = 0; i < TICKS; i++) {
            magerie.injectMagnifyOnElement?.("node-graph", 0.05)
            flushAll()
            advanceFrames(1)
        }
        // Liveness: the ticks actually zoomed. The debug mirror is only
        // refreshed by a NodeGraph render, so read the object's screen rect
        // (SharedValue-driven) instead: it moved.
        const a1 = screenRect("text-format-toolbar-anchor")
        const o1 = screenRect(`text-object-${SEED_ID}`)
        expect(Math.abs(o1.x - o0.x) > 5).toBe(true)
        // The chrome tracked it.
        expect(Math.abs(mid(a1) - mid(o1)) < 1.01).toBe(true)
        // Zero NodeGraph renders across the ticks (the debug mirror still
        // reports the pre-gesture scale for exactly that reason).
        expect(renderCount() - baseline).toBe(0)
        expect(JSON.parse(getText("debug-viewport")).scale).toBe(scale0)
    })
})

// FontDropdownPanel in isolation (a plain harness where a ScrollView child
// hit-tests cleanly, unlike inside the node-graph's sharedTransform world).
describe("Text format toolbar - font option applies", () => {
    test("clicking a font option fires onPick with that family", () => {
        const fonts = magerie.getAvailableSystemFonts?.() ?? []
        expect(fonts.length).toBeGreaterThan(0)
        const target = fonts[0]
        let picked: string | null = null
        mountTestHarness(
            <ThemeProvider>
                <View testID="fd-root" style={{ width: 300, height: 400 }}>
                    <FontDropdownPanel fonts={fonts} current="Helvetica" onPick={(f) => { picked = f }} />
                </View>
            </ThemeProvider>
        )
        magerie.flushLayout?.()
        advanceFrames(2)
        expect(elementExists(`text-fmt-font-option-${target}`)).toBe(true)
        const clicked = magerie.injectClickOnElement?.(`text-fmt-font-option-${target}`)
        magerie.flushLayout?.()
        flushAll()
        expect(clicked).toBe(true)
        expect(picked).toBe(target)
    })
})
