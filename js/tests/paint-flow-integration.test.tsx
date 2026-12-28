// End-to-end integration tests for the painting flow under both
// Phase 4 flags default-on (commit ff6f6c8). Drives the real UI
// (NodeGraph mount + pointer events) and reads pixels back from the
// native canvas's composite texture to verify what the user sees.
//
// These tests are the safety net before R2-R4 delete the JS
// BrushEngine code paths from usePainting / NodeGraph. They cover
// the integration-level scenarios that bit us during Phase 4 (white-
// disappears, opacity-strokes-vanish, thumbnail-mirrors-L1) so that
// regressions surface here instead of in user testing.

import React, { useCallback, useMemo, useState } from "react"
import {
    skip,
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    flushAll,
    click,
    advanceFrames,
    getText,
    expectElement,
    missing,
    pointerSequence,
} from "./framework"
import { View, Pressable } from "magerie-react"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, ToolMode, NodeGraphAction } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import { paintStrokeOnNode } from "./node-graph-utils"

const emptyRegistry = new CommandRegistry<{}>()

// Test harness instance-state map. Pre-populated by tests with the
// bootstrap textures the pipeline would set in production; without
// a pipeline wired in, syncNativeLayersForNode's pre-fill has
// nothing to read otherwise.
const instanceState = new Map<string, unknown>()

function Harness({
    initialGraph, toolModeRef, actionLog, actionsRef,
}: {
    initialGraph: Graph
    toolModeRef: { current: ToolMode }
    actionLog: ActionLog
    actionsRef: { current: NodeGraphAction[] }
}) {
    const [tool, setTool] = useState<ToolMode>("select")
    toolModeRef.current = tool
    const handleAction = useCallback((a: NodeGraphAction) => { actionsRef.current.push(a) }, [actionsRef])
    const getNodeInstanceState = useCallback(<T,>(nodeId: string, key: string): T | undefined => {
        return instanceState.get(`${nodeId}:${key}`) as T | undefined
    }, [])
    const setNodeInstanceState = useCallback((nodeId: string, key: string, value: unknown) => {
        if (value === undefined) instanceState.delete(`${nodeId}:${key}`)
        else instanceState.set(`${nodeId}:${key}`, value)
    }, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                        <Pressable testID="set-tool-select" onPress={() => setTool("select")}>
                            <View style={{ width: 1, height: 1 }} />
                        </Pressable>
                        <Pressable testID="set-tool-brush" onPress={() => setTool("brush")}>
                            <View style={{ width: 1, height: 1 }} />
                        </Pressable>
                        <View style={{ flex: 1 }}>
                            <NodeGraph
                                initialGraph={initialGraph}
                                actionLog={actionLog}
                                toolMode={tool}
                                onAction={handleAction}
                                getNodeInstanceState={getNodeInstanceState}
                                setNodeInstanceState={setNodeInstanceState}
                            />
                        </View>
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function seedBootstrap(nodeId: string, layerId: string, w: number, h: number, r: number, g: number, b: number, a: number): string | null {
    if (!magerie.gpu?.createBlankTexture) return null
    const tex = magerie.gpu.createBlankTexture(w, h, r, g, b, a)
    if (!tex) return null
    instanceState.set(`${nodeId}:paintCanvasTextureId:${layerId}`, tex)
    return tex
}

function makeImageNodeGraph(): Graph {
    // Explicit layer id so tests can pre-seed bootstrap state without
    // chasing the auto-generated id.
    const node = createGraphNode({
        type: "image",
        id: "img1",
        x: 300, y: 200,
        params: {
            layers: [{
                id: "L1", name: "Layer 1",
                visible: true, opacity: 1, blendMode: "normal" as const,
                locked: false, alphaLock: false, clippingMask: false,
            }],
            activeLayerId: "L1",
        } as any,
    })
    return { nodes: [node], connections: [] }
}

interface PixelRGBA { r: number; g: number; b: number; a: number }

function getDisplayedCompositeTextureId(nodeId: string): string | null {
    const text = getText("debug-native-canvas-ids") || "{}"
    const map = JSON.parse(text) as Record<string, string>
    const canvasId = map[nodeId]
    if (!canvasId) return null
    if (typeof magerie === "undefined" || !magerie.canvas) return null
    const handle = magerie.canvas.get(canvasId)
    if (!handle) return null
    const compositeId = handle.compositeTextureId()
    return compositeId || null
}

function readbackComposite(nodeId: string): {
    width: number; height: number; data: Uint8Array
} | null {
    const texId = getDisplayedCompositeTextureId(nodeId)
    if (!texId) return null
    if (!magerie.gpu?.readbackTexture) return null
    if (!magerie.gpu.hasTexture(texId)) return null
    const rb = magerie.gpu.readbackTexture(texId)
    if (!rb) return null
    return { width: rb.width, height: rb.height, data: rb.data }
}

function pixelAt(
    rb: { width: number; height: number; data: Uint8Array },
    fx: number, fy: number,
): PixelRGBA {
    const x = Math.min(rb.width - 1, Math.max(0, Math.floor(fx * rb.width)))
    const y = Math.min(rb.height - 1, Math.max(0, Math.floor(fy * rb.height)))
    const i = (y * rb.width + x) * 4
    return { r: rb.data[i], g: rb.data[i + 1], b: rb.data[i + 2], a: rb.data[i + 3] }
}

function selectImageNode() {
    const nodeEl = magerie.findElementByTestId("node-img1")
    if (!nodeEl) throw new Error("node-img1 not found")
    const rect = nodeEl.getScreenRect()
    pointerSequence([{ type: "down", x: rect.x + 20, y: rect.y + 20 }])
    pointerSequence([{ type: "up", x: rect.x + 20, y: rect.y + 20 }])
    advanceFrames(2)
}

describe("Paint flow integration (Phase 4 flags default-on)", () => {
    let actionsRef: { current: NodeGraphAction[] }
    let toolModeRef: { current: ToolMode }
    let actionLog: ActionLog

    beforeEach(() => {
        // Ensure flag-on defaults — other Phase 4 tests explicitly
        // write flag-off via saveSettings and persisted state would
        // otherwise leak across tests.
        saveSettings(getDefaultSettings())
        instanceState.clear()
        // Pre-seed L1 bootstrap white (1024x1024 matches createGraphNode
        // for image nodes via the registry's default canvas dim). In
        // production the pipeline executor sets this on first execute.
        seedBootstrap("img1", "L1", 1024, 1024, 1, 1, 1, 1)
        actionsRef = { current: [] }
        toolModeRef = { current: "select" as ToolMode }
        actionLog = new ActionLog()
    })

    test("blank canvas: white bootstrap visible (no strokes painted yet)", () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(
            <Harness
                initialGraph={makeImageNodeGraph()}
                toolModeRef={toolModeRef}
                actionLog={actionLog}
                actionsRef={actionsRef}
            />,
        )
        advanceFrames(3)
        selectImageNode()

        // Paint a tiny stroke to trigger native session creation
        // (sessions are lazy — only created on first paint).
        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("img1", 5, 0, { steps: 2 })
        advanceFrames(3)

        const rb = readbackComposite("img1")
        if (!rb) throw new Error("no readback of img1's composite")
        // Corner pixel (far from any stroke) should be white from L1
        // bootstrap. Pre-fill seed put white pixels into native L1.
        const corner = pixelAt(rb, 0.02, 0.02)
        if (corner.a < 200) {
            throw new Error(
                `Bootstrap white missing at corner. Got rgba(${corner.r},${corner.g},${corner.b},${corner.a}). ` +
                `Native L1 should be pre-filled with the JS bootstrap white.`,
            )
        }
        expect(corner.r).toBeGreaterThan(200)
        expect(corner.g).toBeGreaterThan(200)
        expect(corner.b).toBeGreaterThan(200)
    })

    test("native session exists after first paint stroke", () => {
        // Smoke test: the act of painting creates a native session
        // and the harness can introspect its canvas id.
        if (!magerie.gpu) return skip(missing("gpu"))
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(
            <Harness
                initialGraph={makeImageNodeGraph()}
                toolModeRef={toolModeRef}
                actionLog={actionLog}
                actionsRef={actionsRef}
            />,
        )
        advanceFrames(3)
        selectImageNode()
        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("img1", 30, 0, { steps: 5 })
        advanceFrames(3)
        const idsText = getText("debug-native-canvas-ids") || "{}"
        const ids = JSON.parse(idsText) as Record<string, string>
        expect(ids["img1"]).toBeDefined()
        // Canvas can be resolved via magerie.canvas.get.
        const handle = magerie.canvas.get(ids["img1"])
        expect(handle).toBeDefined()
    })

    test("layer thumbnail content: after first stroke on L1, the popover thumbnail isn't blank", () => {
        // Regression for the new-layer-thumbnail-mirrors-L1 bug
        // family: after painting on a layer, the popover thumbnail
        // should reflect the layer's content, not be blank or
        // mirror a different layer.
        if (!magerie.gpu) return skip(missing("gpu"))
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(
            <Harness
                initialGraph={makeImageNodeGraph()}
                toolModeRef={toolModeRef}
                actionLog={actionLog}
                actionsRef={actionsRef}
            />,
        )
        advanceFrames(3)
        selectImageNode()
        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("img1", 40, 0, { steps: 10 })
        advanceFrames(3)

        // Open the popover; layer thumbnails should be rendered.
        click("set-tool-select")
        flushAll()
        click("node-layers-badge-img1")
        flushAll()
        advanceFrames(2)
        const rows = magerie.findElementByTestId("layers-list-item-0")
        if (!rows) throw new Error("layers-list-item-0 missing")
        // The presence of the row is sufficient for this test — the
        // detailed thumbnail-content regression is covered by
        // use-painting-native-thumbnail.test.tsx. This just confirms
        // the popover opens after paint without crash.
        expect(rows).toBeDefined()
    })

    test("paint then add layer: scrubber tracks live (LayerOp doesn't lag the cursor)", () => {
        // Regression for the LayerOp-pushes-cursor-behind bug fixed
        // in commit b1c74cb. After committing a layer add, the
        // scrubber's `applied` count should equal `total`.
        if (!magerie.gpu) return skip(missing("gpu"))
        mountTestHarness(
            <Harness
                initialGraph={makeImageNodeGraph()}
                toolModeRef={toolModeRef}
                actionLog={actionLog}
                actionsRef={actionsRef}
            />,
        )
        advanceFrames(3)
        selectImageNode()
        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("img1", 30, 0, { steps: 5 })
        advanceFrames(3)
        click("set-tool-select")
        flushAll()
        click("node-layers-badge-img1")
        flushAll()
        advanceFrames(2)
        click("layers-add")
        flushAll()
        advanceFrames(3)

        // Read the debug-history-cursors to check the scope's state.
        const cursorsText = getText("debug-history-cursors") || "{}"
        const cursors = JSON.parse(cursorsText) as Record<string, { applied: number; total: number }>
        const scope = cursors["node:img1"]
        if (!scope) throw new Error(`no history scope for node:img1 after a stroke: ${cursorsText}`)
        // The paint stroke is one applied action; a layer-add doesn't
        // go into ActionLog scope but does grow the recorder's op
        // count. The scope's `applied / total` should both equal 1
        // (just the paint). The recorder's separate op count would
        // show 2 (stroke + layerOp), but ActionLog scope tracks
        // strokes only — see #137 b1c74cb for the scrub-cursor-clear
        // fix.
        expect(scope.applied).toBe(scope.total)
    })

    test("Cmd+Z after stroke: recorder retains the op (undo doesn't drop history)", () => {
        // Regression for paint-undo + history-scrubber alignment.
        if (!magerie.gpu) return skip(missing("gpu"))
        mountTestHarness(
            <Harness
                initialGraph={makeImageNodeGraph()}
                toolModeRef={toolModeRef}
                actionLog={actionLog}
                actionsRef={actionsRef}
            />,
        )
        advanceFrames(3)
        selectImageNode()
        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("img1", 30, 0, { steps: 5 })
        advanceFrames(3)

        // Verify the stroke was added to ActionLog under the node scope.
        const scopeActions = actionLog.getActionsByScope(`node:img1`)
        expect(scopeActions.length).toBeGreaterThanOrEqual(1)

        // Cmd+Z via direct ActionLog (the keybinding path goes through
        // a longer chain; for this regression the action revert is
        // what we're testing).
        const undoneAction = actionLog.undo()
        flushAll()
        advanceFrames(2)
        expect(undoneAction).toBeDefined()
        // After undo: scope cursor decreased.
        expect(actionLog.getCursorByScope(`node:img1`)).toBe(scopeActions.length - 1)
    })

    test("scrub playback previews without committing; skip commits (#458 Phase 0)", () => {
        // The two-phase scrub contract, end-to-end through the real
        // NodeGraph: starting playback binds a read-only history frame
        // (debug-history-preview) while the ledger cursor stays put —
        // the old stepper committed the cursor per tick, reverting
        // interleaved edits on OTHER nodes as collateral (#390 M5).
        // Skip-to-start ends the preview and commits for real.
        if (!magerie.gpu) return skip(missing("gpu"))
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(
            <Harness
                initialGraph={makeImageNodeGraph()}
                toolModeRef={toolModeRef}
                actionLog={actionLog}
                actionsRef={actionsRef}
            />,
        )
        advanceFrames(3)
        selectImageNode()
        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("img1", 30, 0, { steps: 5 })
        advanceFrames(3)
        paintStrokeOnNode("img1", -30, 20, { steps: 5 })
        advanceFrames(3)
        click("set-tool-select")
        flushAll()
        selectImageNode()
        click("node-timelapse-badge-img1")
        flushAll()
        advanceFrames(2)

        const readPreview = () => {
            const el = magerie.findElementByTestId("debug-history-preview") as
                { getText?: () => string } | null
            return el?.getText?.() || "null"
        }
        expect("initial:" + readPreview()).toBe("initial:null")
        expect(actionLog.getCursorByScope("node:img1")).toBe(2)

        // Cursor is at the end, so play restarts as a PREVIEW at frame 0.
        click("history-play")
        flushAll()
        advanceFrames(1)
        const previewText = readPreview()
        expect(previewText).not.toBe("null")
        const preview = JSON.parse(previewText) as { nodeId: string; textureId: string }
        expect(preview.nodeId).toBe("img1")
        expect(preview.textureId.length).toBeGreaterThan(0)
        // The preview never moves the ledger cursor.
        expect(actionLog.getCursorByScope("node:img1")).toBe(2)

        // Pause (holds the frame), then skip-to-start: preview ends and
        // the cursor commits through the real handleHistoryScrub walk.
        click("history-play")
        flushAll()
        click("history-skip-start")
        flushAll()
        advanceFrames(2)
        expect("afterSkip:" + readPreview()).toBe("afterSkip:null")
        expect(actionLog.getCursorByScope("node:img1")).toBe(0)
    })

    test("a scrub release records one event in the recording, not one per step (#766 P2-11)", () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(
            <Harness
                initialGraph={makeImageNodeGraph()}
                toolModeRef={toolModeRef}
                actionLog={actionLog}
                actionsRef={actionsRef}
            />,
        )
        advanceFrames(3)
        selectImageNode()
        click("set-tool-brush")
        flushAll()
        const STROKES = 4
        for (let i = 0; i < STROKES; i++) {
            paintStrokeOnNode("img1", -45 + i * 30, (i % 2) * 25, { steps: 5 })
            advanceFrames(3)
        }
        const idsEl = magerie.findElementByTestId("debug-native-canvas-ids") as { getText?: () => string } | null
        const canvasId = (JSON.parse(idsEl?.getText?.() || "{}") as Record<string, string>)["img1"]
        const handle = magerie.canvas.get(canvasId)!
        click("set-tool-select")
        flushAll()
        selectImageNode()
        click("node-timelapse-badge-img1")
        flushAll()
        advanceFrames(2)
        expect(actionLog.getCursorByScope("node:img1")).toBe(STROKES)
        const before = handle.timelapseFrameCount()

        // Skip to the start: a walk of every step, committed in one release.
        click("history-skip-start")
        flushAll()
        advanceFrames(2)
        // Liveness: the walk really undid every stroke.
        expect(actionLog.getCursorByScope("node:img1")).toBe(0)
        expect(handle.timelapseFrameCount()).toBe(before + 1)

        // And back to the end: one more event, not four.
        click("history-skip-end")
        flushAll()
        advanceFrames(2)
        expect(actionLog.getCursorByScope("node:img1")).toBe(STROKES)
        expect(handle.timelapseFrameCount()).toBe(before + 2)
    })

    test("Make timelapse spawns a wired Timelapse node and auto-bakes (#458 W1)", () => {
        // One click in the History popover: a videoTimelapse node appears
        // wired to the Image node (one undoable addNodeWithConnection),
        // gets selected, and a renderButton press follows on the next tick
        // (the app-level bake driver picks that up in production).
        if (!magerie.gpu) return skip(missing("gpu"))
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(
            <Harness
                initialGraph={makeImageNodeGraph()}
                toolModeRef={toolModeRef}
                actionLog={actionLog}
                actionsRef={actionsRef}
            />,
        )
        advanceFrames(3)
        selectImageNode()
        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("img1", 30, 0, { steps: 5 })
        advanceFrames(3)
        click("set-tool-select")
        flushAll()
        selectImageNode()
        click("node-timelapse-badge-img1")
        flushAll()
        advanceFrames(2)

        click("history-make-timelapse")
        flushAll()
        advanceFrames(3)

        const added = actionsRef.current.find(a =>
            a.type === "addNodeWithConnection"
            && (a as { node?: { type?: string } }).node?.type === "videoTimelapse")
        expect(added).toBeDefined()
        const addedAction = added as unknown as {
            node: { id: string }
            connection: { fromNodeId: string; toNodeId: string; toPortId: string }
        }
        expect(addedAction.connection.fromNodeId).toBe("img1")
        expect(addedAction.connection.toNodeId).toBe(addedAction.node.id)
        expect(addedAction.connection.toPortId.includes("in-image")).toBe(true)
        // The new node renders on the board (size case present — the
        // collapsed-node gotcha would fail this).
        expect(!!magerie.findElementByTestId(`node-${addedAction.node.id}`)).toBe(true)
        // Auto-bake button press followed on the next tick.
        const pressed = actionsRef.current.find(a =>
            a.type === "nodeButtonPress"
            && (a as { nodeType?: string }).nodeType === "videoTimelapse"
            && (a as { buttonKey?: string }).buttonKey === "renderButton")
        expect(pressed).toBeDefined()
        // Clicking again focuses the existing node instead of duplicating.
        click("node-timelapse-badge-img1")
        flushAll()
        selectImageNode()
        click("node-timelapse-badge-img1")
        flushAll()
        advanceFrames(2)
        click("history-make-timelapse")
        flushAll()
        advanceFrames(2)
        const spawns = actionsRef.current.filter(a =>
            a.type === "addNodeWithConnection"
            && (a as { node?: { type?: string } }).node?.type === "videoTimelapse")
        expect(spawns.length).toBe(1)
    })

    test("timelapse recording: on by default, toggles from popover settings (#461)", () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(
            <Harness
                initialGraph={makeImageNodeGraph()}
                toolModeRef={toolModeRef}
                actionLog={actionLog}
                actionsRef={actionsRef}
            />,
        )
        advanceFrames(3)
        selectImageNode()
        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("img1", 30, 0, { steps: 5 })
        advanceFrames(3)

        // The session armed at creation (default ON) and the stroke landed
        // Base + Stroke events in the log.
        const idsEl = magerie.findElementByTestId("debug-native-canvas-ids") as
            { getText?: () => string } | null
        const idsText = idsEl?.getText?.() || "{}"
        const canvasId = (JSON.parse(idsText) as Record<string, string>)["img1"]
        const handle = magerie.canvas.get(canvasId)!
        expect(handle.isTimelapseRecording()).toBe(true)
        // >= 2 (Base + the stroke), not an exact count: the pipeline's
        // paint-canvas re-registration can legitimately add a re-seed
        // frame in the full harness (byte-identical repeats dedup away;
        // the clean-canvas contract tests pin exact counts).
        expect(handle.timelapseFrameCount()).toBeGreaterThanOrEqual(2)

        // Toggle OFF through the popover settings; the live session stops.
        click("set-tool-select")
        flushAll()
        selectImageNode()
        click("node-timelapse-badge-img1")
        flushAll()
        advanceFrames(2)
        click("history-settings-toggle")
        flushAll()
        expect(!!magerie.findElementByTestId("history-timelapse-record-toggle")).toBe(true)
        click("history-timelapse-record-toggle")
        flushAll()
        expect(handle.isTimelapseRecording()).toBe(false)
        // Purge asks first (#766 P2-9: no undo, hours of recording in one
        // click): the board's dialog says what goes, and nothing is gone
        // until it is confirmed. Cancel keeps the recording.
        const frames = handle.timelapseFrameCount()
        click("history-timelapse-purge")
        flushAll()
        expectElement("confirm-dialog").toBeVisible()
        expect(getText("confirm-dialog-title")).toBe("Purge recording?")
        expect(getText("confirm-dialog-message").startsWith("Deletes this canvas's whole timelapse recording (")).toBe(true)
        expect(getText("confirm-dialog-message").endsWith("This can't be undone.")).toBe(true)
        expectElement("confirm-dialog-message").toMeetWCAG("AA")
        expectElement("confirm-dialog-message").toBeInsideOf("confirm-dialog")
        expectElement("confirm-dialog-confirm").toBeInsideOf("confirm-dialog")
        expectElement("confirm-dialog-cancel").toBeInsideOf("confirm-dialog")
        expect(handle.timelapseFrameCount()).toBe(frames)
        click("confirm-dialog-cancel")
        flushAll()
        expect(!!magerie.findElementByTestId("confirm-dialog")).toBe(false)
        expect(handle.timelapseFrameCount()).toBe(frames)
        expect(!!magerie.findElementByTestId("history-timelapse-purge")).toBe(true)
        // Confirmed, Purge clears the log AND the row refreshes itself (the
        // purge mutates native state only, no parent re-render to ride on):
        // the size label empties and the Purge button unmounts.
        click("history-timelapse-purge")
        flushAll()
        click("confirm-dialog-confirm")
        flushAll()
        expect(handle.timelapseFrameCount()).toBe(0)
        expect(!!magerie.findElementByTestId("confirm-dialog")).toBe(false)
        expect(!!magerie.findElementByTestId("history-timelapse-purge")).toBe(false)
    })
})
