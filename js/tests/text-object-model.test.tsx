// Text tool (#408) Phase 1: TextObject data model + actions + reducer.
// Mirrors vector-frame-membership.test.tsx. Verifies the addTextObject /
// updateTextObject / setTextObjectStyle / removeTextObject(s) reducer cases,
// moveSelection carrying text ids, undo/redo through useGraphActions, the
// undo classification + labels, and that texts ride the runtime ->
// DocumentGraph bridge + a JSON round-trip (and the serialization guard).

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { useGraphActions, graphToDocumentGraph, isUndoableAction, getActionLabel } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph, TextObject } from "../src/graph-model"

// Fixtures + a bare hook harness (no NodeGraph needed for pure reducer logic).

function makeText(over: Partial<TextObject> = {}): TextObject {
    return {
        id: "t1",
        x: 100,
        y: 200,
        text: "Hello",
        fontFamily: "Helvetica",
        fontSize: 16,
        color: "#7c3aed",
        ...over,
    }
}

function graphWith(texts: TextObject[]): Graph {
    return { nodes: [], connections: [], annotations: { strokes: [], texts } }
}

let harness: {
    graph: Graph
    dispatch: (a: NodeGraphAction) => void
    undo: () => void
    redo: () => void
} | null = null

function ReducerHarness({ initial }: { initial: Graph }) {
    const { graph, handleAction, undo, redo } = useGraphActions(initial)
    harness = { graph, dispatch: handleAction, undo, redo }
    return null
}

function dispatch(action: NodeGraphAction): void {
    harness!.dispatch(action)
    flushAll()
}

function currentTexts(): TextObject[] {
    return harness!.graph.annotations?.texts ?? []
}

// Reducer: addTextObject

describe("textObject reducer - addTextObject", () => {
    test("appends a new text object, preserving existing ones", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([makeText()])} />)
        dispatch({ type: "addTextObject", text: makeText({ id: "t2", text: "World" }) })
        const texts = currentTexts()
        expect(texts.length).toBe(2)
        expect(texts[1].id).toBe("t2")
        expect(texts[1].text).toBe("World")
    })

    test("synthesizes annotations when none exist", () => {
        mountTestHarness(<ReducerHarness initial={{ nodes: [], connections: [] }} />)
        dispatch({ type: "addTextObject", text: makeText() })
        expect(currentTexts().length).toBe(1)
        expect(harness!.graph.annotations?.strokes).toBeDefined()
    })
})

// Reducer: updateTextObject (move x/y, edit text, partial patch)

describe("textObject reducer - updateTextObject", () => {
    test("moves position without touching text", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([makeText()])} />)
        dispatch({ type: "updateTextObject", textId: "t1", x: 300, y: 400 })
        const t = currentTexts()[0]
        expect(t.x).toBe(300)
        expect(t.y).toBe(400)
        expect(t.text).toBe("Hello")
    })

    test("edits text without touching position", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([makeText()])} />)
        dispatch({ type: "updateTextObject", textId: "t1", text: "Changed" })
        const t = currentTexts()[0]
        expect(t.text).toBe("Changed")
        expect(t.x).toBe(100)
        expect(t.y).toBe(200)
    })

    test("no-op returns the same graph reference", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([makeText()])} />)
        const before = harness!.graph
        dispatch({ type: "updateTextObject", textId: "missing", text: "x" })
        expect(harness!.graph).toBe(before)
    })
})

// Reducer: setTextObjectStyle (merge patch)

describe("textObject reducer - setTextObjectStyle", () => {
    test("merges only the provided style fields", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([makeText()])} />)
        dispatch({ type: "setTextObjectStyle", textId: "t1", style: { fontWeight: 700, italic: true } })
        const t = currentTexts()[0]
        expect(t.fontWeight).toBe(700)
        expect(t.italic).toBe(true)
        // Untouched fields survive.
        expect(t.fontFamily).toBe("Helvetica")
        expect(t.fontSize).toBe(16)
    })

    test("changes font family / size / color / align / maxWidth", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([makeText()])} />)
        dispatch({ type: "setTextObjectStyle", textId: "t1", style: { fontFamily: "Arial", fontSize: 24, color: "#ffffff", align: "center", maxWidth: 300 } })
        const t = currentTexts()[0]
        expect(t.fontFamily).toBe("Arial")
        expect(t.fontSize).toBe(24)
        expect(t.color).toBe("#ffffff")
        expect(t.align).toBe("center")
        expect(t.maxWidth).toBe(300)
    })
})

// Reducer: removeTextObject / removeTextObjects

describe("textObject reducer - remove", () => {
    test("removeTextObject drops one by id", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([makeText(), makeText({ id: "t2" })])} />)
        dispatch({ type: "removeTextObject", textId: "t1" })
        const texts = currentTexts()
        expect(texts.length).toBe(1)
        expect(texts[0].id).toBe("t2")
    })

    test("removeTextObjects drops a set in one entry", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([makeText(), makeText({ id: "t2" }), makeText({ id: "t3" })])} />)
        dispatch({ type: "removeTextObjects", textIds: ["t1", "t3"] })
        const texts = currentTexts()
        expect(texts.length).toBe(1)
        expect(texts[0].id).toBe("t2")
    })

    test("removeTextObject no-op returns the same graph reference", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([makeText()])} />)
        const before = harness!.graph
        dispatch({ type: "removeTextObject", textId: "missing" })
        expect(harness!.graph).toBe(before)
    })
})

// Reducer: moveSelection carries text ids

describe("textObject reducer - moveSelection", () => {
    test("translates the named text objects by the delta", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([makeText(), makeText({ id: "t2", x: 0, y: 0 })])} />)
        dispatch({ type: "moveSelection", nodeIds: [], strokeIds: [], textIds: ["t2"], dx: 10, dy: -5, interim: false })
        const t2 = currentTexts().find(t => t.id === "t2")!
        expect(t2.x).toBe(10)
        expect(t2.y).toBe(-5)
        // Untouched text stays put.
        expect(currentTexts().find(t => t.id === "t1")!.x).toBe(100)
    })
})

// Undo / redo through useGraphActions history

describe("textObject - undo/redo", () => {
    test("add -> undo -> redo restores state", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([])} />)
        dispatch({ type: "addTextObject", text: makeText() })
        expect(currentTexts().length).toBe(1)

        harness!.undo(); flushAll()
        expect(currentTexts().length).toBe(0)

        harness!.redo(); flushAll()
        expect(currentTexts().length).toBe(1)
        expect(currentTexts()[0].text).toBe("Hello")
    })

    test("style edit -> undo reverts the patch", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([makeText()])} />)
        dispatch({ type: "setTextObjectStyle", textId: "t1", style: { fontSize: 40 } })
        expect(currentTexts()[0].fontSize).toBe(40)

        harness!.undo(); flushAll()
        expect(currentTexts()[0].fontSize).toBe(16)
    })
})

// Undo classification + labels

describe("textObject - action metadata", () => {
    test("all text mutations are undoable", () => {
        expect(isUndoableAction({ type: "addTextObject", text: makeText() })).toBe(true)
        expect(isUndoableAction({ type: "updateTextObject", textId: "t1", text: "x" })).toBe(true)
        expect(isUndoableAction({ type: "setTextObjectStyle", textId: "t1", style: {} })).toBe(true)
        expect(isUndoableAction({ type: "removeTextObject", textId: "t1" })).toBe(true)
        expect(isUndoableAction({ type: "removeTextObjects", textIds: ["t1"] })).toBe(true)
    })

    test("labels read cleanly", () => {
        expect(getActionLabel({ type: "addTextObject", text: makeText() })).toBe("Add text")
        expect(getActionLabel({ type: "updateTextObject", textId: "t1", text: "x" })).toBe("Edit text")
        expect(getActionLabel({ type: "updateTextObject", textId: "t1", x: 5, y: 5 })).toBe("Move text")
        expect(getActionLabel({ type: "setTextObjectStyle", textId: "t1", style: {} })).toBe("Style text")
        expect(getActionLabel({ type: "removeTextObject", textId: "t1" })).toBe("Delete text")
        expect(getActionLabel({ type: "removeTextObjects", textIds: ["t1", "t2"] })).toBe("Delete 2 texts")
    })
})

// Round-trip: texts ride the document bridge + JSON, serialization guard

describe("textObject - round-trip", () => {
    test("graphToDocumentGraph persists texts", () => {
        const doc = graphToDocumentGraph(graphWith([makeText({ fontWeight: 700, italic: true, align: "center" })]))
        const texts = doc.annotations?.texts ?? []
        expect(texts.length).toBe(1)
        expect(texts[0].fontWeight).toBe(700)
        expect(texts[0].italic).toBe(true)
        expect(texts[0].align).toBe("center")
    })

    test("annotations persisted when only texts present (no strokes/paths)", () => {
        const doc = graphToDocumentGraph(graphWith([makeText()]))
        expect(doc.annotations).toBeDefined()
        expect(doc.annotations?.texts?.length).toBe(1)
    })

    test("text survives JSON serialize/deserialize", () => {
        const json = JSON.stringify(graphWith([makeText({ maxWidth: 250 })]))
        const restored = JSON.parse(json) as Graph
        expect(restored.annotations?.texts?.[0].maxWidth).toBe(250)
        expect(restored.annotations?.texts?.[0].text).toBe("Hello")
    })
})
