// Text tool (#408) Phase 3: placement + inline editing.
// Mounts NodeGraph with the Text tool active and drives the real overlay:
// clicking the board places a TextObject and enters edit mode; typing + a
// click-away commit records one addTextObject; an empty commit discards it.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    flushAll,
    elementExists,
    getElement,
    pointerSequence,
} from "./framework"
import { View } from "magerie-react"
import { NodeGraph } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"

const W = 800
const H = 600

let actions: NodeGraphAction[] = []

function TextHarness({ viewport }: { viewport?: { x: number; y: number; scale: number } }) {
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View testID="text-harness-root" style={{ width: W, height: H, backgroundColor: "#101020" }}>
                        <NodeGraph
                            initialGraph={{ nodes: [], connections: [] }}
                            activeDesignTool="text"
                            initialViewport={viewport}
                            onAction={(a) => actions.push(a)}
                        />
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

function mount(viewport?: { x: number; y: number; scale: number }): void {
    actions = []
    mountTestHarness(<TextHarness viewport={viewport} />)
    advanceFrames(2)
}

function place(x: number, y: number): void {
    pointerSequence([
        { type: "down", x, y },
        { type: "up", x, y },
    ])
    // The edit input's autoFocus lands a frame after mount; settle it so
    // injected keys reach the input (matches the real click->type cadence).
    advanceFrames(2)
}

function typeInEditor(text: string): void {
    const el = magerie.findElementByTestId?.("text-edit-input") as { setText?: (s: string) => unknown } | undefined
    if (!el || !el.setText) throw new Error("text-edit-input not found / not a TextInput")
    el.setText(text)
    flushAll()
}

/** Click far from the editor to trigger the commit-catcher. */
function clickAway(): void {
    pointerSequence([
        { type: "down", x: 20, y: 20 },
        { type: "up", x: 20, y: 20 },
    ])
}

function committedTextIds(): string[] {
    const ids = magerie.getRegisteredTestIds?.() ?? []
    return ids.filter(id => id.startsWith("text-object-"))
}

describe("Text tool - activation + placement layer", () => {
    test("the placement layer mounts when the Text tool is active", () => {
        mount()
        expect(elementExists("text-input-layer")).toBe(true)
    })
})

describe("Text tool - placement enters inline edit", () => {
    test("clicking the board mounts the inline editor + commit-catcher, no history yet", () => {
        mount()
        place(400, 300)
        expect(elementExists("text-edit-input")).toBe(true)
        expect(elementExists("text-commit-catcher-t")).toBe(true)
        // Placement alone must not record anything (single-undo-entry design).
        expect(actions.some(a => a.type === "addTextObject")).toBe(false)
    })
})

describe("Text tool - commit", () => {
    test("typing then clicking away records one addTextObject with the text", () => {
        mount()
        place(400, 300)
        typeInEditor("Hello")
        clickAway()

        const adds = actions.filter(a => a.type === "addTextObject")
        expect(adds.length).toBe(1)
        const add = adds[0] as Extract<NodeGraphAction, { type: "addTextObject" }>
        expect(add.text.text).toBe("Hello")
        // Edit mode exited; the committed object renders.
        expect(elementExists("text-edit-input")).toBe(false)
        expect(committedTextIds().length).toBe(1)
    })

    test("clicking inside the field keeps editing (caret placement, not commit)", () => {
        mount()
        place(400, 300)
        typeInEditor("hello world")
        // The edit field must receive the click (pointerEvents:auto) so the
        // native caret repositions, instead of falling through to the
        // commit-catcher below.
        const r = getElement("text-edit-input").getScreenRect()
        pointerSequence([
            { type: "down", x: r.x + r.width / 2, y: r.y + r.height / 2 },
            { type: "up", x: r.x + r.width / 2, y: r.y + r.height / 2 },
        ])
        // The click lands on the field, not a commit band, so editing continues.
        expect(elementExists("text-edit-input")).toBe(true)
        expect(actions.some(a => a.type === "addTextObject")).toBe(false)
    })

    test("an empty commit discards the object (no history, nothing rendered)", () => {
        mount()
        place(400, 300)
        // No typing — commit empty.
        clickAway()

        expect(actions.some(a => a.type === "addTextObject")).toBe(false)
        expect(actions.some(a => a.type === "removeTextObject")).toBe(false)
        expect(elementExists("text-edit-input")).toBe(false)
        expect(committedTextIds().length).toBe(0)
    })
})

// Key-driven editing: the real keyboard path (autoFocus -> native TextInput),
// not setText. Pins the a95ee1ad behaviors: Enter is a newline (never a
// commit) that reserves the next line immediately; Escape commits.
describe("Text tool - keyboard editing (Enter / Escape)", () => {
    test("Enter inserts a newline, no commit, and grows the editor immediately", () => {
        mount()
        place(400, 300)
        magerie.injectType("Hello")
        flushAll()
        const before = getElement("text-edit-input").getScreenRect().height

        magerie.injectKey("Enter", "Enter")
        flushAll()
        advanceFrames(1)
        // Still editing — Enter is a newline, not a commit.
        expect(elementExists("text-edit-input")).toBe(true)
        expect(actions.some(a => a.type === "addTextObject")).toBe(false)
        // The trailing "\n" reserves the second line right away (measureBlock
        // counts it), instead of after the next character.
        const after = getElement("text-edit-input").getScreenRect().height
        expect(after).toBeGreaterThan(before)

        magerie.injectType("World")
        flushAll()
        clickAway()
        const adds = actions.filter(a => a.type === "addTextObject")
        expect(adds.length).toBe(1)
        expect((adds[0] as Extract<NodeGraphAction, { type: "addTextObject" }>).text.text).toBe("Hello\nWorld")
    })

    test("Escape commits the in-flight text (one addTextObject, editor closes)", () => {
        mount()
        place(400, 300)
        magerie.injectType("Hi")
        flushAll()
        magerie.injectKey("Escape", "Escape")
        flushAll()
        advanceFrames(1)

        expect(elementExists("text-edit-input")).toBe(false)
        const adds = actions.filter(a => a.type === "addTextObject")
        expect(adds.length).toBe(1)
        expect((adds[0] as Extract<NodeGraphAction, { type: "addTextObject" }>).text.text).toBe("Hi")
        expect(committedTextIds().length).toBe(1)
    })

    test("Escape on an empty placement discards it", () => {
        mount()
        place(400, 300)
        magerie.injectKey("Escape", "Escape")
        flushAll()
        advanceFrames(1)

        expect(elementExists("text-edit-input")).toBe(false)
        expect(actions.some(a => a.type === "addTextObject" || a.type === "removeTextObject")).toBe(false)
        expect(committedTextIds().length).toBe(0)
    })
})

// Placement must honor the live viewport transform, not assume identity.
describe("Text tool - placement at 2x zoom", () => {
    test("a click at screen (400,300) places the object at world (200,150)", () => {
        mount({ x: 0, y: 0, scale: 2 })
        place(400, 300)
        typeInEditor("Zoomed")
        clickAway()

        const adds = actions.filter(a => a.type === "addTextObject")
        expect(adds.length).toBe(1)
        const add = adds[0] as Extract<NodeGraphAction, { type: "addTextObject" }>
        expect(add.text.x).toBe(200)
        expect(add.text.y).toBe(150)
        expect(add.text.text).toBe("Zoomed")
    })
})
