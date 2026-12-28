// Text tool (#408): board-level undo/redo through the REAL wiring.
// Actions flow overlay -> useGraphActions (reducer + history) -> the updated
// graph feeds back down as NodeGraph's initialGraph -> the texts' mirror in the
// Frame member store shows it in the same render. The model tests cover the
// reducer in isolation; this file pins the composition: if the mirror breaks,
// undo reverts the document while the board keeps rendering the stale object.

import React, { useCallback } from "react"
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
    pointerSequence,
} from "./framework"
import { View, Text } from "magerie-react"
import { NodeGraph, useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph, TextObject } from "../src/graph-model"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"

const SEED_ID = "t1"

function seedText(): TextObject {
    return { id: SEED_ID, x: 200, y: 200, text: "Hello", fontFamily: "Helvetica", fontSize: 24, color: "#ffffff" }
}

/** Test-side handles to the harness's undo/redo (assigned during render, the
 *  ReducerCtl pattern from inspector-vector-style.test.tsx). */
interface UndoCtl {
    undo: () => void
    redo: () => void
}

function UndoHarness({ initial, tool, ctl }: { initial: Graph; tool: "text" | "pointer"; ctl: UndoCtl }) {
    const { graph, handleAction, undo, redo } = useGraphActions(initial)
    ctl.undo = undo
    ctl.redo = redo
    const onAction = useCallback((a: NodeGraphAction) => handleAction(a), [handleAction])
    const texts = graph.annotations?.texts ?? []
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View testID="undo-root" style={{ width: 800, height: 600, backgroundColor: "#101020" }}>
                        <NodeGraph
                            initialGraph={graph}
                            onAction={onAction}
                            activeDesignTool={tool}
                            initialViewport={{ x: 0, y: 0, scale: 1 }}
                        />
                        {/* Off-screen DOCUMENT-state probes (mirror pattern) -
                            the rendered text-object-* elements are the BOARD
                            state; asserting both catches a resync split. */}
                        <Text testID="dbg-doc-count" style={{ position: "absolute", left: -9999, top: -9999 }}>{String(texts.length)}</Text>
                        <Text testID="dbg-doc-x" style={{ position: "absolute", left: -9999, top: -9999 }}>{String(texts[0]?.x ?? "")}</Text>
                        <Text testID="dbg-doc-text" style={{ position: "absolute", left: -9999, top: -9999 }}>{texts[0]?.text ?? ""}</Text>
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

function mountUndo(initial: Graph, tool: "text" | "pointer"): UndoCtl {
    const ctl: UndoCtl = { undo: () => {}, redo: () => {} }
    mountTestHarness(<UndoHarness initial={initial} tool={tool} ctl={ctl} />)
    advanceFrames(2)
    return ctl
}

function typeInEditor(text: string): void {
    const el = magerie.findElementByTestId?.("text-edit-input") as { setText?: (s: string) => unknown } | undefined
    if (!el || !el.setText) throw new Error("text-edit-input not found / not a TextInput")
    el.setText(text)
    flushAll()
}

function committedTextIds(): string[] {
    const ids = magerie.getRegisteredTestIds?.() ?? []
    return ids.filter(id => id.startsWith("text-object-"))
}

describe("Text tool - undo/redo through the board", () => {
    test("place -> commit -> undo unmounts the rendered object; redo restores it", () => {
        const ctl = mountUndo({ nodes: [], connections: [] }, "text")
        pointerSequence([
            { type: "down", x: 400, y: 300 },
            { type: "up", x: 400, y: 300 },
        ])
        typeInEditor("Hello")
        // Click away -> commit-catcher -> one addTextObject into the reducer.
        pointerSequence([
            { type: "down", x: 40, y: 40 },
            { type: "up", x: 40, y: 40 },
        ])
        advanceFrames(2)

        expect(getText("dbg-doc-count")).toBe("1")
        expect(committedTextIds().length).toBe(1)

        ctl.undo()
        flushAll()
        advanceFrames(2)
        // Document reverted AND the board followed (resyncTexts).
        expect(getText("dbg-doc-count")).toBe("0")
        expect(committedTextIds().length).toBe(0)

        ctl.redo()
        flushAll()
        advanceFrames(2)
        expect(getText("dbg-doc-count")).toBe("1")
        expect(getText("dbg-doc-text")).toBe("Hello")
        expect(committedTextIds().length).toBe(1)
    })

    test("move -> undo restores the rendered position", () => {
        const ctl = mountUndo(
            { nodes: [], connections: [], annotations: { strokes: [], texts: [seedText()] } },
            "pointer",
        )
        const r = getElement(`text-object-${SEED_ID}`).getScreenRect()
        const cx = r.x + Math.max(4, r.width / 2)
        const cy = r.y + Math.max(4, r.height / 2)
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 60, y: cy + 40 },
            { type: "up", x: cx + 60, y: cy + 40 },
        ])
        advanceFrames(2)

        expect(getText("dbg-doc-x")).toBe("260")
        expect(Math.abs(getElement(`text-object-${SEED_ID}`).getScreenRect().x - 260) < 1.01).toBe(true)

        ctl.undo()
        flushAll()
        advanceFrames(2)
        expect(getText("dbg-doc-x")).toBe("200")
        // The rendered object snapped back with the document (identity
        // viewport, so layout x IS the world x).
        expect(Math.abs(getElement(`text-object-${SEED_ID}`).getScreenRect().x - 200) < 1.01).toBe(true)
    })
})
