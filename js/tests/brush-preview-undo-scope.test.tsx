// Brush preview strokes must not enter the document undo stack (#546).
//
// A preview stroke on a Brush node is a scratch gesture that shows what the
// brush looks like - it is not a document edit. Before the #546 fix one
// preview stroke appended THREE undo entries:
//
//   1. a `paint-stroke` Action scoped `node:<brushId>` (usePainting endStroke)
//   2. a `previewStroke` paramChange   (graph scope, undoable)
//   3. a `previewThumbnail` paramChange (graph scope, undoable)
//
// ...of which only #1 did anything visible, because the auto-preview regen
// reads the in-memory recorded stroke ahead of params. Worse: leaving brush
// mode calls `dropNodeScopeFamily`, which DELETED #1 and orphaned #2 and #3,
// so Cmd+Z went inert for two presses and the third then consumed unrelated
// document history.
//
// The fix makes a preview stroke append nothing at all: its undo entry could
// never outlive its native session anyway (brush-mode exit releases the
// session, which is exactly why the scope drop existed).
//
// Diagnosis: docs/archive/reviews/brush-preview-diagnosis-2026-08-08.md

import React, { useCallback, useMemo, useRef, useState } from "react"
import { describeIf, test, expect, mountTestHarness, flushAll, advanceFrames } from "./framework"
import { View, Pressable } from "magerie-react"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction, ToolMode } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { paintStroke } from "./node-graph-utils"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { getPaintSession } from "../src/canvas"

const emptyRegistry = new CommandRegistry<{}>()
const nativeReady = typeof magerie !== "undefined" && !!magerie.gpu && !!magerie.canvas

const BRUSH_ID = "brush-undo-scope"

interface HarnessProps {
    logRef: React.MutableRefObject<ActionLog | null>
    actionsRef: React.MutableRefObject<NodeGraphAction[]>
    toolModeRef: React.MutableRefObject<ToolMode>
}

function Harness({ logRef, actionsRef, toolModeRef }: HarnessProps) {
    const [toolMode, setToolMode] = useState<ToolMode>("select")
    toolModeRef.current = toolMode
    const graphRef = useRef<Graph>({
        nodes: [createGraphNode({ type: "brush", id: BRUSH_ID, x: 120, y: 120 })],
        connections: [],
    }).current
    const actionLog = useMemo(() => new ActionLog(), [])
    logRef.current = actionLog
    const handleAction = useCallback((a: NodeGraphAction) => { actionsRef.current.push(a) }, [actionsRef])

    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View testID="harness-root" style={{ width: 900, height: 700 }}>
                    <Pressable testID="set-brush-mode" onPress={() => setToolMode("brush")}>
                        <View style={{ width: 1, height: 1 }} />
                    </Pressable>
                    <Pressable testID="set-select-mode" onPress={() => setToolMode("select")}>
                        <View style={{ width: 1, height: 1 }} />
                    </Pressable>
                    <View style={{ flex: 1 }}>
                        <NodeGraph initialGraph={graphRef} onAction={handleAction} toolMode={toolMode} actionLog={actionLog} />
                    </View>
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

/** Paint across the node's PREVIEW canvas. A full-size brush node's centre is
 *  over the controls stack, not the preview, so target the preview image. */
function paintOnPreview(): void {
    const el = magerie.findElementByTestId(`playback-image-${BRUSH_ID}`)
    if (!el) throw new Error(`playback-image-${BRUSH_ID} not found`)
    const r = el.getScreenRect()
    const cy = r.y + r.height / 2
    paintStroke(r.x + r.width * 0.25, cy, r.x + r.width * 0.75, cy)
}

/** The pad holds painted pixels: the stroke reached its canvas. (The pad
 *  shows its live composite after a stroke; nothing replays it.) */
function padPainted(): boolean {
    const tex = getPaintSession(BRUSH_ID)?.compositeTextureId
    const data = tex ? magerie.gpu?.readbackTexture(tex)?.data : undefined
    if (!data) return false
    const px = new Uint8Array(data)
    for (let i = 3; i < px.length; i += 4) if (px[i] !== 0) return true
    return false
}

function mount(): { log: () => ActionLog; actions: NodeGraphAction[]; toolModeRef: { current: ToolMode } } {
    const logRef: React.MutableRefObject<ActionLog | null> = { current: null }
    const actions: NodeGraphAction[] = []
    const actionsRef = { current: actions }
    const toolModeRef = { current: "select" as ToolMode }
    mountTestHarness(<Harness logRef={logRef} actionsRef={actionsRef} toolModeRef={toolModeRef} />)
    advanceFrames(2)
    magerie.injectClickOnElement("set-brush-mode")
    flushAll()
    if (toolModeRef.current !== "brush") throw new Error(`failed to enter brush mode (${toolModeRef.current})`)
    advanceFrames(2)
    return { log: () => logRef.current!, actions, toolModeRef }
}

describeIf(nativeReady, "brush preview strokes stay out of the undo stack (#546)", () => {
    test("painting a preview stroke appends NO actions scoped to the brush node", () => {
        const { log } = mount()
        const before = log().getActions().length
        const paintedBefore = padPainted()

        paintOnPreview()
        advanceFrames(5)

        // Liveness gate: without this the assertion below is vacuous - a
        // stroke that never landed appends nothing either.
        if (paintedBefore || !padPainted()) {
            throw new Error(
                `Preview stroke never landed (pad painted before: ${paintedBefore}); ` +
                `the undo-scope assertion below would be vacuous.`,
            )
        }

        const appended = log().getActions().slice(before)
        const nodeScoped = appended.filter(a => a.scope.startsWith(`node:${BRUSH_ID}`))
        if (nodeScoped.length > 0) {
            throw new Error(
                `A brush preview stroke appended ${nodeScoped.length} node-scoped Action(s) ` +
                `[${nodeScoped.map(a => `${a.scope}/${a.kind}`).join(", ")}]. ` +
                `A preview stroke is a scratch gesture, not a document edit: its entry cannot ` +
                `outlive the preview session (brush-mode exit releases it), so it must not be ` +
                `appended at all. See docs/archive/reviews/brush-preview-diagnosis-2026-08-08.md H2.1/H2.2.`,
            )
        }
        expect(nodeScoped.length).toBe(0)
    })

    test("leaving brush mode after a preview stroke leaves the undo stack untouched", () => {
        // The old failure mode: the stroke appended entries, brush-mode exit
        // dropped only the node-scoped one, and the orphans made Cmd+Z walk
        // into unrelated document history.
        const { log, toolModeRef } = mount()
        const before = log().getActions().length

        paintOnPreview()
        advanceFrames(5)
        // Genuinely leave brush mode: this releases the preview session and
        // runs clearBrushPreview -> dropNodeScopeFamily, the step that used to
        // delete the stroke's only working undo entry and orphan the rest.
        magerie.injectClickOnElement("set-select-mode")
        flushAll()
        advanceFrames(3)
        if (toolModeRef.current !== "select") throw new Error("failed to leave brush mode")

        expect(log().getActions().length).toBe(before)
    })
})

// The two preview param writes (`previewStroke` from index.tsx's
// handlePaintStroke, `previewThumbnail` from BrushNode's 600ms capture) use
// the established quiet-content-write shape -
// `{ interim: false, transient: true, dirties: true }` - the same one
// useFlipbookBake / useFrameStatesBake use: useGraphActions applies them to
// the managed graph (so save and replay see them) while skipping the action
// log entirely, and `dirties` keeps the save point honest. Pinned here as a
// contract note; the transient branch itself lives in
// useGraphActions.ts and is exercised by the bake suites.
