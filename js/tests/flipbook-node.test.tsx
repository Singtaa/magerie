// Flipbook node Phase 1 e2e (#469): paint-on-frame with session swap on
// flip, frame ops (duplicate / blank / delete) + undo round-trips through
// the ActionLog, strip/transport layout, `,`/`.`/`N` shortcuts (+ TextInput
// suppression), and the save -> gcOrphanAssets -> reload persistence flow
// (the timelapse GC lesson, as a REAL save/gc/reload).
//
// Native flipbook sessions are created by the NodeGraph hydration effect
// AFTER mountTestHarness (world-reset gotcha) — tests never pre-create them.

import React, { useCallback, useRef, useState } from "react"
import {
    skip,
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    flushAll,
    click,
    rightClick,
    drag,
    advanceFrames,
    expectElement,
    auditLayout,
    pressKey,
    screenshot,
    hover,
    missing,
    pending,
    pointerSequence,
} from "./framework"
import { type as typeText, clearInput, getText } from "./framework/utils"
import { View, Pressable, TextInput } from "magerie-react"
import { ContextMenuProvider } from "../src/components"
import { createDefaultFlipbookParams } from "../src/nodes"
import { getOnionGhostTexture, invalidateOnionGhosts } from "../src/node-graph/flipbook/flipbookOnion"
import { SplitSheetDialog } from "../src/node-graph/flipbook/SplitSheetDialog"
import { NodeGraph, createGraphNode, graphToDocumentGraph, applyGraphAction, isUndoableAction, getActionLabel, tryCreateFlipbookFromAnimatedImage, createFlipbookFromSheetTexture } from "../src/node-graph"
import { DocumentProvider } from "../src/context"
import type { Graph, ToolMode, NodeGraphAction, GraphCommandBridge, GraphNode } from "../src/node-graph"
import { ThemeProvider } from "../src/theme"
import { TooltipProvider, DWELL_DEFAULT_MS } from "../src/tooltip"
import { switchEdge } from "./test-helpers"
import { flipbookNode } from "../src/nodes"
import { FLIPBOOK_CHROME_HEIGHT, FLIPBOOK_THUMB_SIZE } from "../src/node-graph/flipbookLayout"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import { paintStrokeOnNode, paintStroke, fitResize } from "./node-graph-utils"
import {
    getFlipbookFrame, getFlipbookSessions, ensureFlipbookSessions, ensureFlipbookFrame,
    releaseAllFlipbookSessions, takePendingFlipbookFrameBytes,
    isFlipbookContentPristine, setPendingFlipbookFrameBytes, releaseFlipbookEntry,
} from "../src/canvas"
import { bakeFlipbookFrames, restoreFlipbookFrames } from "../src/app"
import { createDocument, flipbookAssetId } from "../src/document"
import type { CanvasStrokeOpts } from "../src/magerie"
import type { FlipbookParams } from "../src/video"
import { isWindowsPlatform } from "../src/utils"

const emptyRegistry = new CommandRegistry<{}>()

function Harness({
    initialGraph, actionLog, viewport, onAction, onBridgeReady,
}: {
    initialGraph: Graph
    actionLog: ActionLog
    viewport?: { x: number; y: number; scale: number }
    /** Records emitted graph actions (extract-drag tests inspect them). */
    onAction?: (a: NodeGraphAction) => void
    /** Command-bridge capture (paste tests invoke bridge.paste() directly —
     *  Cmd+V routes through the command registry, empty in this harness). */
    onBridgeReady?: (bridge: GraphCommandBridge | null) => void
}) {
    const [tool, setTool] = useState<ToolMode>("select")
    const onActionRef = useRef(onAction)
    onActionRef.current = onAction
    const handleAction = useCallback((a: NodeGraphAction) => { onActionRef.current?.(a) }, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <TooltipProvider>
                        <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                            <Pressable testID="set-tool-select" onPress={() => setTool("select")}>
                                <View style={{ width: 1, height: 1 }} />
                            </Pressable>
                            <Pressable testID="set-tool-brush" onPress={() => setTool("brush")}>
                                <View style={{ width: 1, height: 1 }} />
                            </Pressable>
                            <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                                <TextInput testID="suppression-input" style={{ width: 80, height: 24 }} />
                            </View>
                            <View style={{ flex: 1 }}>
                                <NodeGraph
                                    initialGraph={initialGraph}
                                    actionLog={actionLog}
                                    toolMode={tool}
                                    onAction={handleAction}
                                    onBridgeReady={onBridgeReady}
                                    initialViewport={viewport}
                                />
                            </View>
                        </View>
                        </TooltipProvider>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function makeFlipbookGraph(): Graph {
    const node = createGraphNode({ type: "flipbook", id: "fb1", x: 300, y: 150 })
    return { nodes: [node], connections: [] }
}

function counterText(): string {
    return getText("flipbook-counter-fb1")
}

/** Frame id at strip position `i` — read from the store via the session
 *  registered order is not positional, so derive from the graph-facing
 *  debug: the store's frames map preserves insertion order which matches
 *  creation, NOT strip order. Tests that need positional ids capture them
 *  from the store right after creation instead. */
function frameIds(): string[] {
    const store = getFlipbookSessions("fb1")
    return store ? [...store.frames.keys()] : []
}

function readFramePixel(frameId: string, fx: number, fy: number): { r: number; g: number; b: number; a: number } | null {
    const entry = getFlipbookFrame("fb1", frameId)
    if (!entry || !magerie.gpu?.readbackTexture) return null
    const tex = entry.session.layerTextureId(entry.layerId)
    if (!tex || !magerie.gpu.hasTexture(tex)) return null
    const rb = magerie.gpu.readbackTexture(tex)
    if (!rb) return null
    const x = Math.min(rb.width - 1, Math.max(0, Math.floor(fx * rb.width)))
    const y = Math.min(rb.height - 1, Math.max(0, Math.floor(fy * rb.height)))
    const i = (y * rb.width + x) * 4
    return { r: rb.data[i], g: rb.data[i + 1], b: rb.data[i + 2], a: rb.data[i + 3] }
}

function selectFlipbookNode() {
    const nodeEl = magerie.findElementByTestId("node-fb1")
    if (!nodeEl) throw new Error("node-fb1 not found")
    const rect = nodeEl.getScreenRect()
    pointerSequence([{ type: "down", x: rect.x + 20, y: rect.y + 20 }])
    pointerSequence([{ type: "up", x: rect.x + 20, y: rect.y + 20 }])
    advanceFrames(2)
}

// Node-center stroke lands at texture (0.5, ~0.657): canvas area is the
// node minus the 88px chrome, so center-Y sits BELOW the area's midpoint.
// Node 280x368 -> area 280x280 at scale 280/1024; center local (140, 184)
// -> texture (512, 673).
const C1 = { fx: 0.5, fy: 0.657 }
// Offset stroke at local (70, 60) -> texture (256, 219).
const C2 = { fx: 0.25, fy: 0.214 }

function paintOffsetStroke() {
    const nodeEl = magerie.findElementByTestId("node-fb1")
    if (!nodeEl) throw new Error("node-fb1 not found")
    const rect = nodeEl.getScreenRect()
    const x = rect.x + rect.width * 0.25
    const y = rect.y + 60 * (rect.height / 368)
    paintStroke(x - 4, y, x + 4, y, { steps: 2 })
}

describe("Flipbook node (#469 Phase 1)", () => {
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
        actionLog = new ActionLog()
    })

    test("mounts at full default size with strip + transport, layout clean", () => {
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)

        // Not collapsed (the calculateNodeMinSize gotcha).
        expectElement("node-fb1").toHaveRect({ width: 280, height: 368 })
        expectElement("flipbook-canvas-fb1").toBeVisible()
        expectElement("flipbook-transport-fb1").toBeVisible()
        expectElement("flipbook-strip-fb1").toBeVisible()
        expectElement("flipbook-thumb-fb1-0").toBeVisible()
        expectElement("flipbook-add-fb1").toBeVisible()
        expectElement("flipbook-thumb-fb1-0").toBeInsideOf("flipbook-strip-fb1")
        expectElement("flipbook-strip-fb1").toBeInsideOf("node-fb1")
        // White paper default (P2 field test): the PAPER rect (the frame's
        // letterbox inside the canvas area) is white; letterbox bars stay
        // node-dark. Thumbs carry the paper color too.
        expectElement("flipbook-paper-fb1").toHaveStyle({ backgroundColor: "#ffffff" })
        expectElement("flipbook-paper-fb1").toBeInsideOf("flipbook-canvas-fb1")
        // Thumb paper is an inner fill since #476 (it carries the paper's
        // live opacity without fading the frame pixels).
        expectElement("flipbook-thumb-paper-fb1-0").toHaveStyle({ backgroundColor: "#ffffff" })
        expectElement("flipbook-thumb-paper-fb1-0").toBeInsideOf("flipbook-thumb-fb1-0")
        expect(counterText()).toBe("1/1")
        const layoutErrors = auditLayout("harness-root").filter(i => i.severity === "error")
        if (layoutErrors.length > 0) {
            throw new Error(`auditLayout errors: ${JSON.stringify(layoutErrors)}`)
        }
    })

    test("resize via BR handle grows in place: body, chrome, and handle track the corner", () => {
        // Regression (#469 field test): FlipbookNode used to forward x/y to
        // onResize; handleNodeResize writes those as WORLD Left/Top onto the
        // `node-<id>` element, which for a wrapper-nested body shoved the
        // content southeast by the node's world position while ports and the
        // handle stayed put.
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()

        const before = magerie.findElementByTestId("node-fb1")!.getScreenRect()
        expectElement("resize-handle-fb1").toBeVisible()
        drag("resize-handle-fb1", 60, 60, { steps: 4 })
        advanceFrames(3)

        const after = magerie.findElementByTestId("node-fb1")!.getScreenRect()
        // Grew by the drag delta, origin unmoved (no southeast jump).
        expect(after.x).toBe(before.x)
        expect(after.y).toBe(before.y)
        expect(Math.round(after.width)).toBe(Math.round(before.width + 60))
        expect(Math.round(after.height)).toBe(Math.round(before.height + 60))

        // Chrome stays glued to the node: canvas at the top-left, strip
        // flush with the new bottom edge, all inside the body.
        const canvas = magerie.findElementByTestId("flipbook-canvas-fb1")!.getScreenRect()
        expect(canvas.x).toBe(after.x)
        expect(canvas.y).toBe(after.y)
        const strip = magerie.findElementByTestId("flipbook-strip-fb1")!.getScreenRect()
        expect(Math.round(strip.y + strip.height)).toBe(Math.round(after.y + after.height))
        expectElement("flipbook-strip-fb1").toBeInsideOf("node-fb1")
        expectElement("flipbook-transport-fb1").toBeInsideOf("node-fb1")
    })

    test("paint frame 1, duplicate, paint frame 2, flip back: per-frame pixels pinned", () => {
        if (!magerie.gpu || typeof magerie === "undefined" || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()

        const [frame1] = frameIds()
        expect(frame1).toBeTruthy()

        // Stroke 1 on frame 1 (node center -> C1).
        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("fb1", 10, 0, { steps: 2 })
        advanceFrames(3)
        const f1c1 = readFramePixel(frame1, C1.fx, C1.fy)
        if (!f1c1) throw new Error("frame 1 has no readable texture after the stroke")
        expect(f1c1.a).toBeGreaterThan(0)

        // Context menu Duplicate copies the frame and selects it ("+" adds
        // BLANK by default since the P2 field test).
        click("set-tool-select")
        flushAll()
        rightClick("flipbook-thumb-fb1-0")
        advanceFrames(2)
        click("context-menu-item-0") // Duplicate Frame
        advanceFrames(3)
        expect(counterText()).toBe("2/2")
        const frame2 = frameIds().find(id => id !== frame1)!
        expect(frame2).toBeTruthy()
        // Duplicate copied frame 1's pixels.
        const f2c1 = readFramePixel(frame2, C1.fx, C1.fy)!
        expect(f2c1.a).toBeGreaterThan(0)

        // Stroke 2 on frame 2 only (offset -> C2).
        click("set-tool-brush")
        flushAll()
        paintOffsetStroke()
        advanceFrames(3)
        expect(readFramePixel(frame2, C2.fx, C2.fy)!.a).toBeGreaterThan(0)

        // Frame 1 never received stroke 2.
        expect(readFramePixel(frame1, C2.fx, C2.fy)!.a).toBe(0)

        // Flip back via the strip; the registered paint session swaps.
        click("set-tool-select")
        flushAll()
        click("flipbook-thumb-fb1-0")
        advanceFrames(2)
        expect(counterText()).toBe("1/2")

        // Stroke 3 lands on frame 1, not frame 2.
        click("set-tool-brush")
        flushAll()
        paintOffsetStroke()
        advanceFrames(3)
        expect(readFramePixel(frame1, C2.fx, C2.fy)!.a).toBeGreaterThan(0)
    })

    test("frame ops + strokes round-trip through the ActionLog", () => {
        if (!magerie.gpu || typeof magerie === "undefined" || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()
        const [frame1] = frameIds()

        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("fb1", 10, 0, { steps: 2 })
        advanceFrames(3)

        click("set-tool-select")
        flushAll()
        rightClick("flipbook-thumb-fb1-0")
        advanceFrames(2)
        click("context-menu-item-0") // Duplicate Frame ("+" adds blank now)
        advanceFrames(3)
        const frame2 = frameIds().find(id => id !== frame1)!

        click("set-tool-brush")
        flushAll()
        paintOffsetStroke()
        advanceFrames(3)
        expect(readFramePixel(frame2, C2.fx, C2.fy)!.a).toBeGreaterThan(0)

        // Undo stroke 2 (flips to frame 2 first — already active — and walks
        // ITS canvas history).
        actionLog.undo()
        advanceFrames(2)
        expect(readFramePixel(frame2, C2.fx, C2.fy)!.a).toBe(0)

        // Undo the duplicate: frame 2 parks, counter back to 1/1.
        actionLog.undo()
        advanceFrames(2)
        expect(counterText()).toBe("1/1")

        // Redo the duplicate: frame 2 revives WITH its pixels (C1 copy).
        actionLog.redo()
        advanceFrames(2)
        expect(counterText()).toBe("2/2")
        expect(readFramePixel(frame2, C1.fx, C1.fy)!.a).toBeGreaterThan(0)

        // Redo stroke 2.
        actionLog.redo()
        advanceFrames(2)
        expect(readFramePixel(frame2, C2.fx, C2.fy)!.a).toBeGreaterThan(0)

        // Undo stroke 2 again, then stroke 1: stroke 1 lives on FRAME 1 —
        // its undo must flip the active frame back to frame 1 first.
        actionLog.undo()
        actionLog.undo() // duplicate
        actionLog.undo() // stroke 1 (on frame 1)
        advanceFrames(2)
        expect(counterText()).toBe("1/1")
        expect(readFramePixel(frame1, C1.fx, C1.fy)!.a).toBe(0)
    })

    test("context menu: delete frame + undo restores its pixels", () => {
        if (!magerie.gpu || typeof magerie === "undefined" || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()
        const [frame1] = frameIds()

        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("fb1", 10, 0, { steps: 2 })
        advanceFrames(3)

        click("set-tool-select")
        flushAll()
        rightClick("flipbook-thumb-fb1-0")
        advanceFrames(2)
        click("context-menu-item-0") // Duplicate Frame (pixels must revive below)
        advanceFrames(3)
        expect(counterText()).toBe("2/2")

        // Right-click thumb 1 -> Delete Frame (menu: 0 Duplicate, 1 Add
        // Blank, 2 separator, 3-6 Hold x1-x4, 7 separator, 8 Delete).
        rightClick("flipbook-thumb-fb1-1")
        advanceFrames(2)
        expectElement("context-menu-item-8").toBeVisible()
        click("context-menu-item-8")
        advanceFrames(2)
        expect(counterText()).toBe("1/1")

        // Undo revives the parked frame, pixels intact.
        actionLog.undo()
        advanceFrames(2)
        expect(counterText()).toBe("2/2")
        const frame2 = frameIds().find(id => id !== frame1)!
        expect(readFramePixel(frame2, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
    })

    test("context menu: add blank frame starts transparent", () => {
        if (!magerie.gpu || typeof magerie === "undefined" || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()
        const [frame1] = frameIds()

        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("fb1", 10, 0, { steps: 2 })
        advanceFrames(3)

        click("set-tool-select")
        flushAll()
        rightClick("flipbook-thumb-fb1-0")
        advanceFrames(2)
        click("context-menu-item-1") // Add Blank Frame
        advanceFrames(2)
        expect(counterText()).toBe("2/2")
        const frame2 = frameIds().find(id => id !== frame1)!
        expect(readFramePixel(frame2, C1.fx, C1.fy)!.a).toBe(0)
    })

    test("shortcuts: , . flip frames, N adds; suppressed while TextInput focused", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()

        // N adds a duplicate frame and selects it.
        pressKey("n", "KeyN")
        advanceFrames(2)
        expect(counterText()).toBe("2/2")

        // , flips to the previous frame; . back to the next.
        pressKey(",", "Comma")
        advanceFrames(2)
        expect(counterText()).toBe("1/2")
        pressKey(".", "Period")
        advanceFrames(2)
        expect(counterText()).toBe("2/2")

        // Shift+N adds in the INVERSE mode (default blank -> duplicate).
        pressKey("N", "KeyN", magerie.Modifier.Shift)
        advanceFrames(2)
        expect(counterText()).toBe("3/3")

        // Shift+Backspace deletes the current frame (bare Backspace stays
        // node deletion).
        pressKey("Backspace", "Backspace", magerie.Modifier.Shift)
        advanceFrames(2)
        expect(counterText()).toBe("2/2")

        // Enter toggles playback (virtual clock advances the ticker), Enter
        // again stops back on the active frame.
        pressKey("Enter", "Enter")
        advanceFrames(1, 200)
        const playingCounter = counterText()
        expect(playingCounter === "1/2" || playingCounter === "2/2").toBe(true)
        pressKey("Enter", "Enter")
        advanceFrames(2)
        expect(counterText()).toBe("2/2")

        // "." past the LAST frame ADDS one (the RoughAnimator flow).
        pressKey(".", "Period")
        advanceFrames(2)
        expect(counterText()).toBe("3/3")

        // Shift+,/. jump to first/last.
        pressKey(",", "Comma", magerie.Modifier.Shift)
        advanceFrames(2)
        expect(counterText()).toBe("1/3")
        pressKey(".", "Period", magerie.Modifier.Shift)
        advanceFrames(2)
        expect(counterText()).toBe("3/3")
        // Real keyboards report the SHIFTED character ("<"), not the base
        // key; the parser derives the base from event.code under Shift.
        pressKey("<", "Comma", magerie.Modifier.Shift)
        advanceFrames(2)
        expect(counterText()).toBe("1/3")
        pressKey(">", "Period", magerie.Modifier.Shift)
        advanceFrames(2)
        expect(counterText()).toBe("3/3")

        // ] / [ adjust the current frame's hold (select mode only).
        pressKey("]", "BracketRight")
        advanceFrames(2)
        expectElement("flipbook-hold-chip-fb1-2").toHaveNonZeroSize()
        pressKey("[", "BracketLeft")
        advanceFrames(2)
        expect(!magerie.findElementByTestId("flipbook-hold-chip-fb1-2")).toBe(true)

        // While a TextInput is focused, printable-key shortcuts must not fire.
        magerie.setFocusByTestId("suppression-input")
        flushAll()
        pressKey("n", "KeyN")
        pressKey(",", "Comma")
        advanceFrames(2)
        expect(counterText()).toBe("3/3")
    })

    test("user-facing name is Flipbook", () => {
        expect(flipbookNode.displayName).toBe("Flipbook")
    })

    test("stale badge: baked doc loads FRESH (revision seeded), stroke flips it stale", () => {
        if (!magerie.gpu || typeof magerie === "undefined" || !magerie.canvas) return skip(missing("gpu", "canvas"))
        // A BAKED node fresh off a doc load: params carry bakeRevision 5 and
        // the store seeds its in-memory revision from it, so nothing is
        // stale until something actually changes.
        const params = {
            ...createDefaultFlipbookParams(),
            assetRef: "assets/fake-bake", bakeFrameCount: 3, bakeDurationSec: 0.75,
            bakeFps: 4, bakeRevision: 5, lastBakeAt: 1,
        }
        const node = createGraphNode({
            type: "flipbook", id: "fb1", x: 300, y: 150,
            params: params as any, // eslint-disable-line @typescript-eslint/no-explicit-any
        })
        mountTestHarness(<Harness initialGraph={{ nodes: [node], connections: [] }} actionLog={actionLog} />)
        advanceFrames(3)
        expect(!magerie.findElementByTestId("flipbook-stale-dot-fb1")).toBe(true)

        // A stroke bumps the live revision -> stale dot appears.
        selectFlipbookNode()
        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("fb1", 10, 0, { steps: 2 })
        advanceFrames(3)
        expectElement("flipbook-stale-dot-fb1").toHaveNonZeroSize()

        // The dot's hover tip (node-stale-dot.test.tsx). With the brush it
        // has no hover target: the canvas under it is the board's to paint
        // on, as everywhere else on the node.
        const dotRect = magerie.findElementByTestId("flipbook-stale-dot-fb1")!.getScreenRect()
        const dot = { x: dotRect.x + dotRect.width / 2, y: dotRect.y + dotRect.height / 2 }
        expect(magerie.hitTestAt(dot.x, dot.y)).not.toBe("flipbook-stale-dot-fb1-tip")
        // With Select it does, and says what it means.
        click("set-tool-select")
        flushAll()
        advanceFrames(2)
        expect(magerie.hitTestAt(dot.x, dot.y)).toBe("flipbook-stale-dot-fb1-tip")
        hover("flipbook-stale-dot-fb1-tip")
        magerie.advanceTime(DWELL_DEFAULT_MS + 220)
        flushAll()
        advanceFrames(2)
        expect(getText("tooltip-title")).toBe("Out of date")
        expect(getText("tooltip-description")).toBe("Render again to update it")
    })

    test("persistence: save -> gcOrphanAssets -> reload keeps every frame; deleted frames sweep", () => {
        // REAL save/gc/reload flow at the module level (the timelapse GC
        // lesson): frame assets carry no param refs, so only the
        // assetReachability pin keeps them alive through the save's sweep.
        if (typeof magerie === "undefined" || !magerie.canvas || !magerie.gpu || !magerie.fs) return skip(missing("canvas", "gpu", "fs"))
        releaseAllFlipbookSessions()

        // Two frames with distinct pixels, session store populated directly
        // (module-level test — no NodeGraph mount).
        ensureFlipbookSessions("fbP", 32, 32)
        const fA = ensureFlipbookFrame("fbP", "frame-a")!
        const fB = ensureFlipbookFrame("fbP", "frame-b")!
        const strokeOpts: CanvasStrokeOpts = {
            size: 8, opacity: 1, flow: 1, spacing: 0.1,
            blendMode: "normal", color: { r: 1, g: 0, b: 0, a: 1 },
        }
        fA.session.begin(fA.layerId, strokeOpts)
        fA.session.dab(16, 16, 6, 1, 0)
        fA.session.commit()
        fB.session.begin(fB.layerId, strokeOpts)
        fB.session.dab(8, 8, 4, 1, 0)
        fB.session.commit()

        const node = createGraphNode({
            type: "flipbook", id: "fbP", x: 0, y: 0,
            params: {
                frames: [{ id: "frame-a", hold: 1 }, { id: "frame-b", hold: 1 }],
                activeFrame: 0, fps: 12, loop: true, width: 32, height: 32,
            } as any, // eslint-disable-line @typescript-eslint/no-explicit-any
        })
        const graph: Graph = { nodes: [node], connections: [] }

        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-flipbook-gc-test")
        magerie.fs.mkdir(dir, true)
        const docPath = magerie.fs.join(dir, `fb-gc-${Date.now()}.mage`)
        const created = createDocument(docPath, "fb-gc-test")
        expect(created.ok).toBe(true)
        if (!created.ok) return
        const handle = created.value
        handle.updateGraph(graphToDocumentGraph(graph))
        bakeFlipbookFrames(graph, handle)
        handle.gcOrphanAssets()
        expect(handle.save().ok).toBe(true)

        // Both frame assets survived the sweep.
        expect(handle.readAsset(flipbookAssetId("fbP", "frame-a"))).not.toBe(null)
        expect(handle.readAsset(flipbookAssetId("fbP", "frame-b"))).not.toBe(null)

        // Restore parks bytes per frame (and releases the live stores).
        restoreFlipbookFrames(handle.document, handle)
        expect(getFlipbookSessions("fbP")).toBeUndefined()
        const bytesA = takePendingFlipbookFrameBytes("fbP", "frame-a")
        expect(bytesA && bytesA.byteLength > 0).toBe(true)
        const decoded = magerie.gpu.loadImageFromBytes(bytesA!)
        expect(decoded?.width).toBe(32)
        if (decoded) magerie.gpu.releaseTexture(decoded.textureId)

        // A frame REMOVED from params loses its pin: re-save with only
        // frame-a and the sweep collects frame-b's asset.
        const nodeOneFrame = {
            ...node,
            params: { ...(node.params as Record<string, unknown>), frames: [{ id: "frame-a", hold: 1 }] },
        } as typeof node
        handle.updateGraph(graphToDocumentGraph({ nodes: [nodeOneFrame], connections: [] }))
        handle.gcOrphanAssets()
        expect(handle.save().ok).toBe(true)
        expect(handle.readAsset(flipbookAssetId("fbP", "frame-a"))).not.toBe(null)
        expect(handle.readAsset(flipbookAssetId("fbP", "frame-b"))).toBe(null)

        releaseAllFlipbookSessions()
        handle.close()
    })
})

// Phase 2: onion skinning, holds, preview playback (#469)

function readTexturePixel(texId: string, fx: number, fy: number): { r: number; g: number; b: number; a: number } | null {
    if (!magerie.gpu?.readbackTexture || !magerie.gpu.hasTexture(texId)) return null
    const rb = magerie.gpu.readbackTexture(texId)
    if (!rb) return null
    const x = Math.min(rb.width - 1, Math.max(0, Math.floor(fx * rb.width)))
    const y = Math.min(rb.height - 1, Math.max(0, Math.floor(fy * rb.height)))
    const i = (y * rb.width + x) * 4
    return { r: rb.data[i], g: rb.data[i + 1], b: rb.data[i + 2], a: rb.data[i + 3] }
}

describe("Flipbook Phase 2 (#469): onion, holds, playback", () => {
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
        actionLog = new ActionLog()
    })

    test("onion ghost: red silhouette of the previous frame, edit-only, toggleable", () => {
        if (!magerie.gpu || typeof magerie === "undefined" || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()
        const [frame1] = frameIds()

        // Stroke on frame 1 at C1, then add a BLANK frame (context menu
        // item 1) which becomes active — frame 1 is now "previous".
        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("fb1", 10, 0, { steps: 2 })
        advanceFrames(3)
        click("set-tool-select")
        flushAll()
        rightClick("flipbook-thumb-fb1-0")
        advanceFrames(2)
        click("context-menu-item-1") // Add Blank Frame
        advanceFrames(3)
        expect(counterText()).toBe("2/2")

        // The ghost element for frame 1 renders in the canvas area.
        // (Existence + size, not toBeVisible: the ghost is a
        // pointerEvents-none overlay, so hit-test-based visibility
        // reports the canvas area as an occluder.)
        expectElement(`flipbook-onion-fb1-prev-${frame1}`).toHaveNonZeroSize()
        expectElement(`flipbook-onion-fb1-prev-${frame1}`).toBeInsideOf("flipbook-canvas-fb1")

        // Ghost texture is a RED silhouette: red at the stroke, transparent
        // away from it. The frame's own pixels stay stroke-colored (the
        // tint lives only in the cache-owned ghost texture).
        const ghostTex = getOnionGhostTexture("fb1", frame1, "prev")
        expect(ghostTex !== null).toBe(true)
        const hit = readTexturePixel(ghostTex!, C1.fx, C1.fy)!
        expect(hit.a).toBeGreaterThan(0)
        expect(hit.r).toBeGreaterThan(hit.g + 40)
        const miss = readTexturePixel(ghostTex!, 0.05, 0.05)!
        expect(miss.a).toBe(0)

        // Onion toggle (transport) hides the ghosts.
        click("flipbook-onion-fb1")
        advanceFrames(2)
        expect(!magerie.findElementByTestId(`flipbook-onion-fb1-prev-${frame1}`)).toBe(true)

        // Frame 2 (active, blank) contributed no ghost; frame pixels of
        // frame 1 are untouched by the tinting.
        expect(readFramePixel(frame1, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
    })

    test("onion ghost cache: id-stable pixel writes need explicit invalidation (hydration class)", () => {
        // The doc-load hydration blit writes pixels WITHOUT minting a new
        // texture id — the cache's only dirty signal. Pin the mechanism:
        // a ghost cached while the layer was empty stays empty across an
        // in-place blit, and invalidateOnionGhosts recovers it. (The hook
        // calls it from hydrateFramePixels; this pins the contract.)
        if (!magerie.gpu || typeof magerie === "undefined" || !magerie.canvas) return skip(missing("gpu", "canvas"))
        releaseAllFlipbookSessions()
        ensureFlipbookSessions("fbG", 32, 32)
        const f = ensureFlipbookFrame("fbG", "frame-g")!

        // Ghost cached while the layer is EMPTY.
        const empty = getOnionGhostTexture("fbG", "frame-g", "prev")
        expect(empty !== null).toBe(true)

        // In-place pixel write (the hydration shape): same texture id.
        const layerTex = f.session.layerTextureId(f.layerId)
        const red = magerie.gpu.createBlankTexture(32, 32, 1, 0, 0, 1)!
        magerie.gpu.blitTexture(layerTex, red, 0, 0, 0, 0, 32, 32, 0, 1.0)
        magerie.gpu.releaseTexture(red)

        // Without invalidation the stale empty ghost is served back.
        const stale = getOnionGhostTexture("fbG", "frame-g", "prev")!
        const staleRb = magerie.gpu.readbackTexture(stale)!
        expect(staleRb.data[(16 * 32 + 16) * 4 + 3]).toBe(0)

        // Invalidate -> regenerated ghost carries the silhouette.
        invalidateOnionGhosts("fbG", "frame-g")
        const fresh = getOnionGhostTexture("fbG", "frame-g", "prev")!
        const freshRb = magerie.gpu.readbackTexture(fresh)!
        expect(freshRb.data[(16 * 32 + 16) * 4 + 3]).toBeGreaterThan(0)

        releaseAllFlipbookSessions()
        invalidateOnionGhosts("fbG")
    })

    test("onion ghost regenerates after drawing on a batch-created blank frame (create-all-then-draw field flow)", () => {
        // Field report: add several blank frames in one go, THEN go back and
        // draw each. The batch flips cache a BLANK ghost for every earlier
        // frame, and a stroke commit paints IN PLACE (Canvas::CommitStroke
        // keeps the layer texture id), so an id-only dirty signal never
        // invalidates — onion stayed invisible for the whole session. The
        // cache now pairs the id with canvas.contentRevisionForTexture;
        // this drives the exact user sequence end-to-end.
        if (!magerie.gpu || typeof magerie === "undefined" || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()
        const [frame1] = frameIds()

        // Batch-create two blank frames: the active frame flips to each new
        // frame, so frame 1's prev-ghost is cached from its blank texture.
        click("flipbook-add-fb1")
        advanceFrames(2)
        click("flipbook-add-fb1")
        advanceFrames(2)
        expect(counterText()).toBe("3/3")

        // Go back to frame 1 and draw.
        click("flipbook-thumb-fb1-0")
        advanceFrames(2)
        expect(counterText()).toBe("1/3")
        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("fb1", 10, 0, { steps: 2 })
        advanceFrames(3)
        click("set-tool-select")
        flushAll()

        // Flip to frame 2: the prev ghost must now carry frame 1's stroke
        // even though a blank ghost was cached before drawing.
        click("flipbook-thumb-fb1-1")
        advanceFrames(3)
        expect(counterText()).toBe("2/3")
        expectElement(`flipbook-onion-fb1-prev-${frame1}`).toHaveNonZeroSize()
        const ghostTex = getOnionGhostTexture("fb1", frame1, "prev")
        expect(ghostTex !== null).toBe(true)
        const hit = readTexturePixel(ghostTex!, C1.fx, C1.fy)!
        expect(hit.a).toBeGreaterThan(0)
        expect(hit.r).toBeGreaterThan(hit.g + 40)
    })

    test("holds: context menu sets x2, chip shows, undoable", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()

        // Menu: 0 Duplicate, 1 Add Blank, 2 sep, 3 Hold x1, 4 Hold x2, ...
        // (Chip asserts use existence + size: it's a pointerEvents-none
        // overlay inside the thumb, so hit-test visibility sees the thumb.)
        rightClick("flipbook-thumb-fb1-0")
        advanceFrames(2)
        click("context-menu-item-4") // Hold x2
        advanceFrames(2)
        expectElement("flipbook-hold-chip-fb1-0").toHaveNonZeroSize()

        actionLog.undo()
        advanceFrames(2)
        expect(!magerie.findElementByTestId("flipbook-hold-chip-fb1-0")).toBe(true)
        actionLog.redo()
        advanceFrames(2)
        expectElement("flipbook-hold-chip-fb1-0").toHaveNonZeroSize()
    })

    test("playback: cycles frames, honors holds, loops, pauses", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        // advanceFrames drives the VIRTUAL clock (magerie.advanceTime), so
        // the setInterval ticker steps deterministically: at 10 fps one
        // tick per 100 ms. Frame A holds x3 -> sequence [A, A, A, B].
        const params = {
            ...createDefaultFlipbookParams(),
            fps: 10,
            frames: [{ id: "frame-a", hold: 3 }, { id: "frame-b", hold: 1 }],
            activeFrame: 0,
        }
        const node = createGraphNode({
            type: "flipbook", id: "fb1", x: 300, y: 150,
            params: params as any, // eslint-disable-line @typescript-eslint/no-explicit-any
        })
        mountTestHarness(<Harness initialGraph={{ nodes: [node], connections: [] }} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()
        expect(counterText()).toBe("1/2")

        click("flipbook-play-fb1")
        flushAll()
        // Two ticks in (200 ms): still frame A - the hold is honored.
        advanceFrames(2, 100)
        expect(counterText()).toBe("1/2")
        // Third tick: frame B.
        advanceFrames(1, 100)
        expect(counterText()).toBe("2/2")
        // Fourth tick: loop (default on) wraps back to frame A.
        advanceFrames(1, 100)
        expect(counterText()).toBe("1/2")

        // Pause: display returns to the ACTIVE frame and stays put.
        click("flipbook-play-fb1")
        flushAll()
        expect(counterText()).toBe("1/2")
        advanceFrames(5, 100)
        expect(counterText()).toBe("1/2")
    })

    test("gear popover: opens with onion/fps/background rows, Escape closes", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        // The popover hangs ~350px below the transport row; the default
        // 800x600 test window would clip its lower rows.
        // AFTER mount: the harness resets window size.
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        magerie.setWindowSize(1400, 1000)
        advanceFrames(3)
        selectFlipbookNode()

        click("flipbook-gear-fb1")
        advanceFrames(2)
        expectElement("flipbook-settings-fb1").toBeVisible()
        // Row VALUE texts are a few px wide; the strict hit-test visibility
        // check false-positives on them, so pin existence + size + placement.
        for (const id of ["flipbook-onion-before-fb1", "flipbook-onion-after-fb1", "flipbook-onion-opacity-fb1", "flipbook-fps-fb1", "flipbook-paper-opacity-fb1", "flipbook-newframe-dup-fb1"]) {
            expectElement(id).toHaveNonZeroSize()
            expectElement(id).toBeInsideOf("flipbook-settings-fb1")
        }
        // Background Input section only exists when something is wired to
        // the in-background port (#476 clarity fix) — nothing is here.
        expect(!!magerie.findElementByTestId("flipbook-bg-opacity-fb1")).toBe(false)

        pressKey("Escape", "Escape")
        advanceFrames(2)
        expect(!magerie.findElementByTestId("flipbook-settings-fb1")).toBe(true)
    })

    test("the gear popover's off switch (Duplicate current) shows against the popover, 3:1", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        magerie.setWindowSize(1400, 1000)
        advanceFrames(3)
        selectFlipbookNode()
        click("flipbook-gear-fb1")
        advanceFrames(2)
        expectElement("flipbook-newframe-dup-fb1").toBeInsideOf("flipbook-settings-fb1")
        screenshot("switch-off-flipbook")
        const m = switchEdge("flipbook-newframe-dup-fb1")
        if ("error" in m) throw new Error(m.error)
        expect(m.ratio >= 3 ? "at least 3:1" : `${m.ratio.toFixed(2)}:1 (edge ${JSON.stringify(m.edge)}, ground ${JSON.stringify(m.ground)})`).toBe("at least 3:1")
    })

    test("+ adds a BLANK frame by default; newFrameDuplicates param flips it", () => {
        if (!magerie.gpu || typeof magerie === "undefined" || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()
        const [frame1] = frameIds()

        click("set-tool-brush")
        flushAll()
        paintStrokeOnNode("fb1", 10, 0, { steps: 2 })
        advanceFrames(3)
        click("set-tool-select")
        flushAll()

        // Default: "+" adds blank.
        click("flipbook-add-fb1")
        advanceFrames(3)
        expect(counterText()).toBe("2/2")
        const frame2 = frameIds().find(id => id !== frame1)!
        expect(readFramePixel(frame2, C1.fx, C1.fy)!.a).toBe(0)

        // Flip the param via the gear toggle: "+" now duplicates.
        click("flipbook-gear-fb1")
        advanceFrames(2)
        click("flipbook-newframe-dup-fb1")
        advanceFrames(2)
        pressKey("Escape", "Escape")
        advanceFrames(2)
        // Duplicate FRAME 1 (select it first; frame 2 is the blank one).
        click("flipbook-thumb-fb1-0")
        advanceFrames(2)
        click("flipbook-add-fb1")
        advanceFrames(3)
        expect(counterText()).toBe("2/3")
        const frame3 = frameIds().find(id => id !== frame1 && id !== frame2)!
        expect(readFramePixel(frame3, C1.fx, C1.fy)!.a).toBeGreaterThan(0)
    })

    test("transport prev/next flip frames", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()
        click("flipbook-add-fb1")
        advanceFrames(2)
        expect(counterText()).toBe("2/2")
        click("flipbook-prev-fb1")
        advanceFrames(2)
        expect(counterText()).toBe("1/2")
        click("flipbook-next-fb1")
        advanceFrames(2)
        expect(counterText()).toBe("2/2")
    })
})

// Fit shortcuts (Alt+F / Shift+Alt+F): chrome-aware sizing (#469)
//
// The bridge path (selection -> imageFitRatio / imageRealSize -> one resizeNodes action, #757),
// the fit-to-content.test.tsx pattern. For a flipbook, "the texture" is the
// frame canvas and the fit target is the CANVAS AREA: the node carries
// FLIPBOOK_CHROME_HEIGHT of transport+strip below it.

interface FitHooks {
    bridge: () => GraphCommandBridge | null
    actions: NodeGraphAction[]
}

function FlipbookFitHarness({ hooks, node }: { hooks: FitHooks; node: GraphNode }) {
    const [graph] = useState(() => ({ nodes: [node], connections: [] }))
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    hooks.bridge = () => bridgeRef.current
    const handleBridgeReady = useCallback((b: GraphCommandBridge | null) => {
        bridgeRef.current = b
    }, [])
    const handleAction = useCallback((action: NodeGraphAction) => {
        hooks.actions.push(action)
    }, [hooks])
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View testID="fit-harness" style={{ width: 1200, height: 900 }}>
                        <NodeGraph
                            initialGraph={graph}
                            onAction={handleAction}
                            onBridgeReady={handleBridgeReady}
                        />
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

describe("Flipbook fit shortcuts (#469)", () => {
    beforeEach(() => {
        releaseAllFlipbookSessions()
    })

    test("imageRealSize toggles the CANVAS AREA to half/full frame size", () => {
        const node = createGraphNode({ type: "flipbook", id: "fbFit", x: 100, y: 80 })
        const hooks: FitHooks = { bridge: () => null, actions: [] }
        mountTestHarness(<FlipbookFitHarness hooks={hooks} node={node} />)
        advanceFrames(2)
        const bridge = hooks.bridge()!
        bridge.selectAll()

        // Default 280x368 (area 280x280) with 1024^2 frames: first stop is
        // HALF (512^2 area) -> node 512 x (512 + chrome).
        bridge.imageRealSize()
        flushAll()
        const first = fitResize(hooks.actions)
        expect(first !== undefined).toBe(true)
        if (!first) throw new Error("type guard")
        expect(first.width).toBe(512)
        expect(first.height).toBe(512 + FLIPBOOK_CHROME_HEIGHT)

        // Second invocation from the half state lands on FULL 1:1.
        hooks.actions.length = 0
        bridge.imageRealSize()
        flushAll()
        const second = fitResize(hooks.actions)
        expect(second !== undefined).toBe(true)
        if (!second) throw new Error("type guard")
        expect(second.width).toBe(1024)
        expect(second.height).toBe(1024 + FLIPBOOK_CHROME_HEIGHT)
    })

    test("imageFitRatio letterbox-fits the canvas area, chrome preserved", () => {
        const node = createGraphNode({ type: "flipbook", id: "fbFit2", x: 100, y: 80 })
        node.width = 500
        node.height = 500
        const hooks: FitHooks = { bridge: () => null, actions: [] }
        mountTestHarness(<FlipbookFitHarness hooks={hooks} node={node} />)
        advanceFrames(2)
        const bridge = hooks.bridge()!
        bridge.selectAll()

        // Area 500x412, square 1024^2 frames -> visible 412x412 -> node
        // 412 x (412 + chrome): the CANVAS AREA is square, not the node.
        bridge.imageFitRatio()
        flushAll()
        const fit = fitResize(hooks.actions)
        expect(fit !== undefined).toBe(true)
        if (!fit) throw new Error("type guard")
        expect(fit.width).toBe(412)
        expect(fit.height).toBe(412 + FLIPBOOK_CHROME_HEIGHT)
        releaseAllFlipbookSessions()
    })
})

// #476 — Alpha paper: opacity renders over a checkerboard; gear gains the
// Paper section. The bake side (two-stream color+matte) is pinned in
// flipbook-bake-e2e.test.tsx; this covers the render contract.

describe("Flipbook alpha paper (#476)", () => {
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
        actionLog = new ActionLog()
    })

    function makeGraphWithPaperOpacity(paperOpacity: number): Graph {
        const node = createGraphNode({ type: "flipbook", id: "fb1", x: 300, y: 150 })
        node.params = { ...(node.params as object), paperOpacity } as never
        return { nodes: [node], connections: [] }
    }

    test("translucent paper shows the checkerboard; opaque paper does not", () => {
        mountTestHarness(<Harness initialGraph={makeGraphWithPaperOpacity(0.5)} actionLog={actionLog} />)
        advanceFrames(3)
        expect(!!magerie.findElementByTestId("flipbook-paper-checker-fb1")).toBe(true)
        // (No toBeVisible on the paper: it's pointerEvents:none inside the
        // canvas area, so the hit-test-based check reports it occluded.)
        expectElement("flipbook-paper-fb1").toHaveNonZeroSize()
        // Checkerboard sits exactly under the paper rect (same letterbox).
        const paper = magerie.findElementByTestId("flipbook-paper-fb1")!.getScreenRect()
        const checker = magerie.findElementByTestId("flipbook-paper-checker-fb1")!.getScreenRect()
        expect(Math.round(checker.x)).toBe(Math.round(paper.x))
        expect(Math.round(checker.y)).toBe(Math.round(paper.y))
        expect(Math.round(checker.width)).toBe(Math.round(paper.width))
        expect(Math.round(checker.height)).toBe(Math.round(paper.height))

        mountTestHarness(<Harness initialGraph={makeGraphWithPaperOpacity(1)} actionLog={actionLog} />)
        advanceFrames(3)
        expect(!!magerie.findElementByTestId("flipbook-paper-checker-fb1")).toBe(false)
    })

    test("gear popover: Paper opacity slider + transparency hint when translucent", () => {
        mountTestHarness(<Harness initialGraph={makeGraphWithPaperOpacity(0.5)} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()
        click("flipbook-gear-fb1")
        advanceFrames(2)
        expectElement("flipbook-settings-fb1").toBeVisible()
        expectElement("flipbook-paper-opacity-fb1").toHaveNonZeroSize()
        expectElement("flipbook-paper-opacity-fb1").toBeInsideOf("flipbook-settings-fb1")
        expect(!!magerie.findElementByTestId("flipbook-alpha-hint-fb1")).toBe(true)
    })

    test("gear popover: Background Input section appears only when wired", () => {
        const fb = createGraphNode({ type: "flipbook", id: "fb1", x: 300, y: 150 })
        const img = createGraphNode({ type: "image", id: "img1", x: 20, y: 20 })
        const graph: Graph = {
            nodes: [img, fb],
            connections: [{
                id: "c1",
                fromNodeId: "img1", fromPortId: "img1-out-image",
                toNodeId: "fb1", toPortId: "fb1-in-background",
            }],
        }
        mountTestHarness(<Harness initialGraph={graph} actionLog={actionLog} />)
        magerie.setWindowSize(1400, 1000)
        advanceFrames(3)
        selectFlipbookNode()
        click("flipbook-gear-fb1")
        advanceFrames(2)
        expectElement("flipbook-bg-opacity-fb1").toHaveNonZeroSize()
        expectElement("flipbook-bg-opacity-fb1").toBeInsideOf("flipbook-settings-fb1")
    })

    test("gear popover: no transparency hint at full opacity", () => {
        mountTestHarness(<Harness initialGraph={makeGraphWithPaperOpacity(1)} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()
        click("flipbook-gear-fb1")
        advanceFrames(2)
        expectElement("flipbook-paper-opacity-fb1").toHaveNonZeroSize()
        expect(!!magerie.findElementByTestId("flipbook-alpha-hint-fb1")).toBe(false)
    })
})

// Frame strip scrolling + live reorder (#469 deferred gap + field request).
// The strip scrolls via the native element scroll offset; flips keep the
// active thumb (and, on the last frame, the add button) in view. During a
// reorder drag, bystander thumbs glide one stride aside so the gap shows
// where the drop will land.

describe("Flipbook strip scrolling + live reorder", () => {
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
        actionLog = new ActionLog()
    })

    function rect(id: string): { x: number; y: number; width: number; height: number } {
        const el = magerie.findElementByTestId(id)
        if (!el) throw new Error(`${id} not found`)
        return el.getScreenRect()
    }
    const STRIDE = 46   // FLIPBOOK_THUMB_SIZE + strip gap

    test("8 frames at default width: strip auto-scrolls to the active tail, + stays visible, jump-to-first scrolls back", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()

        for (let i = 0; i < 7; i++) {
            click("flipbook-add-fb1")
            advanceFrames(2)
        }
        expect(counterText()).toBe("8/8")

        const strip = rect("flipbook-strip-fb1")
        const t7 = rect("flipbook-thumb-fb1-7")
        // Active (last) thumb fully inside the strip viewport...
        expect(t7.x >= strip.x).toBe(true)
        expect(t7.x + t7.width <= strip.x + strip.width).toBe(true)
        // ...the add button right after it still reachable...
        const add = rect("flipbook-add-fb1")
        expect(add.x + add.width <= strip.x + strip.width + 1).toBe(true)
        // ...and the first thumb scrolled off the left edge.
        expect(rect("flipbook-thumb-fb1-0").x < strip.x).toBe(true)

        // Jump to the first frame: the strip follows back.
        pressKey(",", "Comma", magerie.Modifier.Shift)
        advanceFrames(2)
        expect(counterText()).toBe("1/8")
        expect(rect("flipbook-thumb-fb1-0").x >= strip.x).toBe(true)
        expect(rect("flipbook-thumb-fb1-7").x + FLIPBOOK_THUMB_SIZE > strip.x + strip.width).toBe(true)
    })

    test("drag-reorder: bystander thumbs glide one stride aside mid-drag; drop lands in the shown gap", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()

        click("flipbook-add-fb1")
        advanceFrames(2)
        click("flipbook-add-fb1")
        advanceFrames(2)
        expect(counterText()).toBe("3/3")
        click("flipbook-thumb-fb1-0")
        advanceFrames(2)
        expect(counterText()).toBe("1/3")

        const r0 = rect("flipbook-thumb-fb1-0")
        const r1 = rect("flipbook-thumb-fb1-1")
        const r2 = rect("flipbook-thumb-fb1-2")

        // Drag thumb 2 left across two slots; hold mid-drag.
        const cx = r2.x + r2.width / 2
        const cy = r2.y + r2.height / 2
        pointerSequence([{ type: "down", x: cx, y: cy }])
        pointerSequence([{ type: "move", x: cx - 2 * STRIDE, y: cy }])
        // Let the 120ms transform transition settle (frame time advances).
        advanceFrames(5, 60)

        // Both bystanders stepped one stride RIGHT to open the gap at slot 0.
        expect(Math.abs(rect("flipbook-thumb-fb1-0").x - (r0.x + STRIDE)) <= 2).toBe(true)
        expect(Math.abs(rect("flipbook-thumb-fb1-1").x - (r1.x + STRIDE)) <= 2).toBe(true)

        pointerSequence([{ type: "up", x: cx - 2 * STRIDE, y: cy }])
        advanceFrames(3)

        // Order is now [f2, f0, f1]: the active frame (f0) followed its id
        // to index 1, and the thumbs sit back on the un-shifted slots.
        expect(counterText()).toBe("2/3")
        expect(Math.abs(rect("flipbook-thumb-fb1-0").x - r0.x) <= 2).toBe(true)
        expect(Math.abs(rect("flipbook-thumb-fb1-2").x - r2.x) <= 2).toBe(true)
    })

    test("drag-reorder at board zoom != 1: thumb tracks the cursor, drop lands the full drag distance", () => {
        // Field report: at any zoom != 1 the picked-up thumb drifted off the
        // cursor. The pointer delta is screen px but translateX applies in
        // node-local space (scaled by the board zoom), so the raw delta
        // moved the thumb scale x the cursor distance and the drop-slot
        // math divided screen px by a world stride. The delta is now
        // converted with / getScale() (the useResize idiom).
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        const SCALE = 0.5
        mountTestHarness(
            <Harness
                initialGraph={makeFlipbookGraph()}
                actionLog={actionLog}
                viewport={{ x: 0, y: 0, scale: SCALE }}
            />,
        )
        advanceFrames(3)
        selectFlipbookNode()

        click("flipbook-add-fb1")
        advanceFrames(2)
        click("flipbook-add-fb1")
        advanceFrames(2)
        expect(counterText()).toBe("3/3")
        click("flipbook-thumb-fb1-0")
        advanceFrames(2)
        expect(counterText()).toBe("1/3")

        const r2 = rect("flipbook-thumb-fb1-2")
        const screenStride = STRIDE * SCALE

        // Drag thumb 2 left across two SCREEN strides; hold mid-drag.
        const cx = r2.x + r2.width / 2
        const cy = r2.y + r2.height / 2
        pointerSequence([{ type: "down", x: cx, y: cy }])
        pointerSequence([{ type: "move", x: cx - 2 * screenStride, y: cy }])
        advanceFrames(5, 60)

        // The dragged thumb tracks the cursor 1:1 in screen space (pre-fix
        // it moved only SCALE x the cursor distance).
        expect(Math.abs(rect("flipbook-thumb-fb1-2").x - (r2.x - 2 * screenStride)) <= 2).toBe(true)

        pointerSequence([{ type: "up", x: cx - 2 * screenStride, y: cy }])
        advanceFrames(3)

        // Two screen strides = two world slots: order [f2, f0, f1], active
        // frame (f0) followed its id to index 1 (pre-fix the screen-px /
        // world-stride division dropped it one slot short).
        expect(counterText()).toBe("2/3")
    })
})

// Frame extract drag (imageArray Phase 1 companion). Dragging a strip thumb
// past the vertical threshold detaches it as a ghost; dropping it on the
// board creates an Image node carrying the frame's pixels (embedded PNG).
// Default MOVES the frame out of the flipbook; alt-drag COPIES (ghost shows
// the + badge, frame stays); moving the LAST frame degrades to copy. The
// whole gesture emits ONE composite extractFlipbookFrame action — the
// single-Cmd+Z contract is pinned at the reducer level below (the harness's
// onAction is not wired into a graph history).

describe("Flipbook frame extract drag", () => {
    let actionLog: ActionLog
    let actions: NodeGraphAction[]

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
        actionLog = new ActionLog()
        actions = []
    })

    function xrect(id: string): { x: number; y: number; width: number; height: number } {
        const el = magerie.findElementByTestId(id)
        if (!el) throw new Error(`${id} not found`)
        return el.getScreenRect()
    }

    function extractAvailable(): boolean {
        return typeof magerie !== "undefined" && !!magerie.canvas && !!magerie.gpu?.encodeTextureToPng
    }

    function mountExtractHarness(): void {
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-flipbook-extract-test")
        magerie.fs.mkdir(dir, true)
        const docPath = magerie.fs.join(dir, `fb-extract-${Date.now()}.mage`)
        const created = createDocument(docPath, "fb-extract-test")
        expect(created.ok).toBe(true)
        if (!created.ok) throw new Error("createDocument failed")
        mountTestHarness(
            <DocumentProvider handle={created.value}>
                <Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} onAction={(a) => actions.push(a)} />
            </DocumentProvider>,
        )
        advanceFrames(3)
        selectFlipbookNode()
    }

    /** Drag thumb 0 down-right well past the node bounds and drop. */
    function dragThumbZeroOut(modifiers?: number): void {
        const r = xrect("flipbook-thumb-fb1-0")
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        const opts = modifiers !== undefined ? { modifiers } : undefined
        pointerSequence([{ type: "down", x: cx, y: cy, ...opts }])
        // First move crosses the 24px vertical threshold -> extract mode.
        pointerSequence([{ type: "move", x: cx + 40, y: cy + 60, ...opts }])
        advanceFrames(2)
        // Ghost visible while extracting.
        expect(!!magerie.findElementByTestId("flipbook-extract-ghost-fb1")).toBe(true)
        pointerSequence([{ type: "move", x: cx + 120, y: cy + 220, ...opts }])
        pointerSequence([{ type: "up", x: cx + 120, y: cy + 220, ...opts }])
        advanceFrames(3)
    }

    function extractAction(): Extract<NodeGraphAction, { type: "extractFlipbookFrame" }> | undefined {
        return actions.find((a): a is Extract<NodeGraphAction, { type: "extractFlipbookFrame" }> =>
            a.type === "extractFlipbookFrame")
    }

    test("drag out moves the frame: Image node lands on the board, flipbook drops to 1 frame, session parks", () => {
        if (!extractAvailable()) return skip(missing("archive"))
        mountExtractHarness()
        click("flipbook-add-fb1")
        advanceFrames(2)
        expect(counterText()).toBe("2/2")

        dragThumbZeroOut()

        const a = extractAction()
        expect(a !== undefined).toBe(true)
        if (!a) return
        expect(a.node.type).toBe("image")
        expect(a.frames?.length).toBe(1)
        expect(String((a.node.params as { assetRef?: string }).assetRef ?? "").startsWith("assets/")).toBe(true)
        expect((a.node.params as { canvasWidth?: number }).canvasWidth).toBe(1024)

        // Board state: flipbook down to one frame, the new Image node exists,
        // ghost gone, and the removed frame's session parked for undo.
        const store = getFlipbookSessions("fb1")
        expect(counterText()).toBe("1/1")
        expect(!!magerie.findElementByTestId(`node-${a.node.id}`)).toBe(true)
        expect(!magerie.findElementByTestId("flipbook-extract-ghost-fb1")).toBe(true)
        expect(store?.frames.size).toBe(1)
        expect(store?.parked.size).toBe(1)
    })

    test("alt-drag copies: badge shows mid-drag, flipbook keeps both frames", () => {
        if (!extractAvailable()) return skip(missing("archive"))
        mountExtractHarness()
        click("flipbook-add-fb1")
        advanceFrames(2)

        const r = xrect("flipbook-thumb-fb1-0")
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        const alt = { modifiers: magerie.Modifier.Alt }
        pointerSequence([{ type: "down", x: cx, y: cy, ...alt }])
        pointerSequence([{ type: "move", x: cx + 40, y: cy + 60, ...alt }])
        advanceFrames(2)
        expect(!!magerie.findElementByTestId("flipbook-extract-copy-badge-fb1")).toBe(true)
        pointerSequence([{ type: "move", x: cx + 120, y: cy + 220, ...alt }])
        pointerSequence([{ type: "up", x: cx + 120, y: cy + 220, ...alt }])
        advanceFrames(3)

        const a = extractAction()
        expect(a !== undefined).toBe(true)
        if (!a) return
        expect(a.frames).toBe(undefined)   // copy: flipbook untouched
        expect(counterText()).toBe("2/2")
        expect(!!magerie.findElementByTestId(`node-${a.node.id}`)).toBe(true)
    })

    test("moving the last frame degrades to copy", () => {
        if (!extractAvailable()) return skip(missing("archive"))
        mountExtractHarness()
        expect(counterText()).toBe("1/1")

        dragThumbZeroOut()

        const a = extractAction()
        expect(a !== undefined).toBe(true)
        if (!a) return
        expect(a.frames).toBe(undefined)
        expect(counterText()).toBe("1/1")
    })

    test("drop back inside the node cancels (no action, no node)", () => {
        if (!extractAvailable()) return skip(missing("archive"))
        mountExtractHarness()
        click("flipbook-add-fb1")
        advanceFrames(2)

        const r = xrect("flipbook-thumb-fb1-0")
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        pointerSequence([{ type: "down", x: cx, y: cy }])
        // Cross the extract threshold upward (into the canvas area), stay
        // inside the node, and release there.
        pointerSequence([{ type: "move", x: cx, y: cy - 80 }])
        advanceFrames(2)
        expect(!!magerie.findElementByTestId("flipbook-extract-ghost-fb1")).toBe(true)
        pointerSequence([{ type: "up", x: cx, y: cy - 80 }])
        advanceFrames(2)

        expect(extractAction()).toBe(undefined)
        expect(counterText()).toBe("2/2")
    })

    // Reducer-level pins for the single-undo composite contract

    test("extractFlipbookFrame reducer: adds the node and rewrites frames in one graph transition", () => {
        const fb = createGraphNode({ type: "flipbook", id: "fbR", x: 0, y: 0 })
        fb.params = {
            ...fb.params,
            frames: [{ id: "frame-1", hold: 1 }, { id: "frame-2", hold: 1 }],
            activeFrame: 1,
        }
        const img = createGraphNode({ type: "image", id: "imgR", x: 500, y: 0 })
        const action: NodeGraphAction = {
            type: "extractFlipbookFrame",
            node: img,
            flipbookNodeId: "fbR",
            frames: [{ id: "frame-2", hold: 1 }],
            activeFrame: 0,
        }
        expect(isUndoableAction(action)).toBe(true)
        expect(getActionLabel(action)).toBe("Extract frame")

        const next = applyGraphAction({ nodes: [fb], connections: [] }, action)
        expect(next.nodes.length).toBe(2)
        expect(next.nodes.some(n => n.id === "imgR")).toBe(true)
        const fbAfter = next.nodes.find(n => n.id === "fbR")
        const fbParams = fbAfter?.params as { frames?: Array<{ id: string }>; activeFrame?: number }
        expect(fbParams.frames?.length).toBe(1)
        expect(fbParams.frames?.[0].id).toBe("frame-2")
        expect(fbParams.activeFrame).toBe(0)

        // Copy shape: no frames -> flipbook untouched.
        const copyAction: NodeGraphAction = { type: "extractFlipbookFrame", node: img, flipbookNodeId: "fbR" }
        expect(getActionLabel(copyAction)).toBe("Copy frame to board")
        const copied = applyGraphAction({ nodes: [fb], connections: [] }, copyAction)
        const fbCopied = copied.nodes.find(n => n.id === "fbR")
        expect((fbCopied?.params as { frames?: unknown[] }).frames?.length).toBe(2)
    })
})

// Import Frames button (imageArray Phase 3): the gear popover shows "Import
// Frames" only when the Frames (imageArray) input is wired — a bare import
// button with nothing wired reads as broken. Pressing it routes a
// nodeButtonPress upward (the App-level useFlipbookImport owns the work).

describe("Flipbook import button gating", () => {
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
        actionLog = new ActionLog()
    })

    function makeWiredGraph(): Graph {
        const fb = createGraphNode({ type: "flipbook", id: "fb1", x: 300, y: 150 })
        const baker = createGraphNode({ type: "frameBaker", id: "fbk1", x: 20, y: 150 })
        return {
            nodes: [fb, baker],
            connections: [{ id: "c1", fromNodeId: "fbk1", fromPortId: "fbk1-out-frames", toNodeId: "fb1", toPortId: "fb1-in-frames" }],
        }
    }

    test("wired: on-node Import Frames cue shows; unwired: absent", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(<Harness initialGraph={makeWiredGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        expect(!!magerie.findElementByTestId("flipbook-import-cue-fb1")).toBe(true)
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        expect(!magerie.findElementByTestId("flipbook-import-cue-fb1")).toBe(true)
    })

    test("cue hides when the source's bake matches the last import; reappears when stale", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        const synced = makeWiredGraph()
        const fb = synced.nodes.find(n => n.id === "fb1")!
        const baker = synced.nodes.find(n => n.id === "fbk1")!
        baker.params = { ...baker.params, lastBakeAt: 123 }
        fb.params = { ...fb.params, importedSourceRevision: 123 }
        mountTestHarness(<Harness initialGraph={synced} actionLog={actionLog} />)
        advanceFrames(3)
        expect(!magerie.findElementByTestId("flipbook-import-cue-fb1")).toBe(true)

        const stale = makeWiredGraph()
        const fb2 = stale.nodes.find(n => n.id === "fb1")!
        const baker2 = stale.nodes.find(n => n.id === "fbk1")!
        baker2.params = { ...baker2.params, lastBakeAt: 456 }
        fb2.params = { ...fb2.params, importedSourceRevision: 123 }
        mountTestHarness(<Harness initialGraph={stale} actionLog={actionLog} />)
        advanceFrames(3)
        expect(!!magerie.findElementByTestId("flipbook-import-cue-fb1")).toBe(true)
    })

    test("wired: gear popover shows Import Frames; unwired: it doesn't", () => {
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))
        mountTestHarness(<Harness initialGraph={makeWiredGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()
        click("flipbook-gear-fb1")
        advanceFrames(2)
        expect(!!magerie.findElementByTestId("flipbook-import-frames-fb1")).toBe(true)
        // Close, remount unwired: the section is gone.
        click("flipbook-gear-fb1")
        advanceFrames(2)
        mountTestHarness(<Harness initialGraph={makeFlipbookGraph()} actionLog={actionLog} />)
        advanceFrames(3)
        selectFlipbookNode()
        click("flipbook-gear-fb1")
        advanceFrames(2)
        expect(!magerie.findElementByTestId("flipbook-import-frames-fb1")).toBe(true)
    })
})

// Alt-drag an Image node INTO the strip (imageArray P3 follow-on): the
// inverse of extract. Dropping on the strip inserts the image's pixels as a
// new paintable frame (contain-fit for arbitrary dims), undoable via the
// frame-op ActionLog shape.

describe("Flipbook insert-image-frame alt-drag", () => {
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
        actionLog = new ActionLog()
    })

    function xrect(id: string): { x: number; y: number; width: number; height: number } {
        const el = magerie.findElementByTestId(id)
        if (!el) throw new Error(`${id} not found`)
        return el.getScreenRect()
    }

    test("alt-drop on the strip inserts a contain-fit frame; one Cmd+Z removes it", () => {
        if (typeof magerie === "undefined" || !magerie.canvas || !magerie.gpu?.encodeTextureToPng || !magerie.gpu.readbackTexture) return skip(missing("canvas", "gpu"))
        const gpu = magerie.gpu

        // Real doc so the source image's assetRef resolves via readAsset.
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-flipbook-insert-test")
        magerie.fs.mkdir(dir, true)
        const docPath = magerie.fs.join(dir, `fb-insert-${Date.now()}.mage`)
        const created = createDocument(docPath, "fb-insert-test")
        expect(created.ok).toBe(true)
        if (!created.ok) return
        // Distinctive source asset: solid (51,153,255), 32x16 (non-square,
        // exercises the contain-fit path into the 1024^2 frame canvas).
        const srcTex = gpu.createBlankTexture(32, 16, 0.2, 0.6, 1.0, 1.0)
        const png = gpu.encodeTextureToPng(srcTex)
        gpu.releaseTexture(srcTex)
        expect(!!png).toBe(true)
        created.value.writeAsset("insert-src.png", "importedImage", new Uint8Array(png!).slice().buffer)

        const fb = createGraphNode({ type: "flipbook", id: "fb1", x: 400, y: 100 })
        const img = createGraphNode({ type: "image", id: "srcimg", x: 40, y: 100 })
        img.params = { ...img.params, assetRef: "assets/insert-src.png", canvasWidth: 32, canvasHeight: 16 }
        mountTestHarness(
            <DocumentProvider handle={created.value}>
                <Harness initialGraph={{ nodes: [fb, img], connections: [] }} actionLog={actionLog} />
            </DocumentProvider>,
        )
        advanceFrames(3)
        const beforeIds = frameIds()
        expect(beforeIds.length).toBe(1)

        // Alt-drag the image node body onto the flipbook strip.
        const imgRect = xrect("node-srcimg")
        const strip = xrect("flipbook-strip-fb1")
        const sx = imgRect.x + imgRect.width / 2
        const sy = imgRect.y + imgRect.height / 2
        const tx = strip.x + strip.width / 2
        const ty = strip.y + strip.height / 2
        const alt = { modifiers: magerie.Modifier.Alt }
        const thumb0Before = xrect("flipbook-thumb-fb1-0")
        const addBefore = xrect("flipbook-add-fb1")
        const STRIDE = 46
        pointerSequence([{ type: "down", x: sx, y: sy, ...alt }])
        pointerSequence([{ type: "move", x: sx + 30, y: sy + 10, ...alt }])
        // Hover the LEFT half of thumb 0 -> insert slot 0: the placeholder
        // appears at thumb 0's old spot and thumb 0 + the add button glide
        // one stride right (the reorder-drag feedback idiom).
        pointerSequence([{ type: "move", x: thumb0Before.x + 4, y: ty, ...alt }])
        advanceFrames(5, 60)
        expectElement("flipbook-strip-fb1").toHaveStyle({ borderWidth: 2 })
        const slot0 = xrect("flipbook-insert-slot-fb1")
        expect(Math.abs(slot0.x - thumb0Before.x) <= 2).toBe(true)
        expect(Math.abs(xrect("flipbook-thumb-fb1-0").x - (thumb0Before.x + STRIDE)) <= 2).toBe(true)
        expect(Math.abs(xrect("flipbook-add-fb1").x - (addBefore.x + STRIDE)) <= 2).toBe(true)
        // Hover PAST thumb 0's center -> the gap moves to slot 1 and thumb 0
        // glides back home.
        pointerSequence([{ type: "move", x: tx, y: ty, ...alt }])
        advanceFrames(5, 60)
        expect(Math.abs(xrect("flipbook-insert-slot-fb1").x - (thumb0Before.x + STRIDE)) <= 2).toBe(true)
        expect(Math.abs(xrect("flipbook-thumb-fb1-0").x - thumb0Before.x) <= 2).toBe(true)
        pointerSequence([{ type: "up", x: tx, y: ty, ...alt }])
        advanceFrames(3)
        // Feedback chrome clears on drop.
        expect(!magerie.findElementByTestId("flipbook-insert-slot-fb1")).toBe(true)

        // A frame was inserted and made active.
        expect(counterText().endsWith("/2")).toBe(true)
        const afterIds = frameIds()
        const newId = afterIds.find(id => !beforeIds.includes(id))
        expect(!!newId).toBe(true)

        // The inserted frame carries the asset pixels, contain-fit centered:
        // center = asset color; top-left corner = letterbox (transparent).
        const center = readFramePixel(newId!, 0.5, 0.5)
        expect(!!center).toBe(true)
        const near = (v: number, want: number) => Math.abs(v - want) <= 26
        expect(near(center!.r, 51)).toBe(true)
        expect(near(center!.g, 153)).toBe(true)
        expect(near(center!.b, 255)).toBe(true)
        expect(center!.a).toBe(255)
        const corner = readFramePixel(newId!, 0.01, 0.01)
        expect(corner!.a).toBe(0)

        // One undo removes the inserted frame again.
        actionLog.undo()
        advanceFrames(2)
        expect(counterText().endsWith("/1")).toBe(true)
    })
})

// Animated image -> Flipbook (GIF drop ingestion). Drives the REAL native
// decoder (ImageIO / WIC) with a hand-assembled 2-frame 1x1 GIF: frame 1 black at
// 100ms, frame 2 white at 200ms. Verifies decode, timing mapping (fps from
// the base delay, hold x2 for the linger), and the hydration-seam parking.

/** Minimal valid 2-frame animated GIF (1x1, 2-color GCT, NETSCAPE loop). */
function makeTwoFrameGif(): ArrayBuffer {
    const bytes = [
            // "GIF89a"
            0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
            // LSD: 1x1, GCT of 2 colors
            0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
            // GCT: black, white
            0x00, 0x00, 0x00, 0xFF, 0xFF, 0xFF,
            // NETSCAPE loop-forever
            0x21, 0xFF, 0x0B, 0x4E, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2E, 0x30, 0x03, 0x01, 0x00, 0x00, 0x00,
            // Frame 1: GCE delay 10cs (100ms)
            0x21, 0xF9, 0x04, 0x00, 0x0A, 0x00, 0x00, 0x00,
            0x2C, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
            0x02, 0x02, 0x44, 0x01, 0x00,   // LZW: clear, index 0, EOI
            // Frame 2: GCE delay 20cs (200ms)
            0x21, 0xF9, 0x04, 0x00, 0x14, 0x00, 0x00, 0x00,
            0x2C, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
            0x02, 0x02, 0x4C, 0x01, 0x00,   // LZW: clear, index 1, EOI
            // Trailer
            0x3B,
        ]
    return new Uint8Array(bytes).buffer
}

/** 2x1 GIF, palette black/white/red/green: frame 1 all black, frame 2 a 1x1
 *  white patch at x = 1. Decoder must return frame 2 as the whole screen. */
function makeSubRectGif(frame1: { disposal: 1 | 2; bg?: number; transparent?: number }): ArrayBuffer {
    const t = frame1.transparent
    const bytes = [
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
        // LSD: 2x1, GCT of 4 colors
        0x02, 0x00, 0x01, 0x00, 0x81, frame1.bg ?? 0, 0x00,
        0x00, 0x00, 0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0x00, 0x00, 0x00, 0xFF, 0x00,
        // Frame 1: GCE (disposal bits 2-4, transparency bit 0, 100ms), 2x1 at (0,0), indices [0, 0]
        0x21, 0xF9, 0x04, (frame1.disposal << 2) | (t !== undefined ? 1 : 0), 0x0A, 0x00, t ?? 0, 0x00,
        0x2C, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01, 0x00, 0x00,
        0x02, 0x02, 0x04, 0x0A, 0x00,   // LZW: clear, 0, 0, EOI
        // Frame 2: GCE (100ms), 1x1 at (1,0), index 1
        0x21, 0xF9, 0x04, 0x04, 0x0A, 0x00, 0x00, 0x00,
        0x2C, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
        0x02, 0x02, 0x4C, 0x01, 0x00,   // LZW: clear, 1, EOI
        0x3B,
    ]
    return new Uint8Array(bytes).buffer
}

function expectSubRectFrame2(gif: ArrayBuffer, left: readonly number[]) {
    const decoded = magerie.gpu!.decodeAnimatedImage!(gif)
    expect(!!decoded).toBe(true)
    expect(decoded!.frames.length).toBe(2)
    const rb = magerie.gpu!.readbackTexture(decoded!.frames[1].textureId)!
    expect([rb.width, rb.height]).toEqual([2, 1])
    expect([...rb.data.slice(0, 4)]).toEqual([...left])
    expect([...rb.data.slice(4, 8)]).toEqual([255, 255, 255, 255])
    for (const f of decoded!.frames) magerie.gpu!.releaseTexture(f.textureId)
}

// Animated decode (GIF -> frames): ImageIO on the Mac, WIC on Windows (#518).
describe("animated image to Flipbook", () => {
    test("native decode: 2 frames with 100/200ms delays", () => {
        if (typeof magerie === "undefined" || !magerie.gpu?.decodeAnimatedImage) return skip(missing("gpu"))
        const decoded = magerie.gpu.decodeAnimatedImage(makeTwoFrameGif())
        expect(!!decoded).toBe(true)
        expect(decoded!.frames.length).toBe(2)
        expect(decoded!.width).toBe(1)
        expect(decoded!.height).toBe(1)
        expect(Math.abs(decoded!.frames[0].delayMs - 100) <= 15).toBe(true)
        expect(Math.abs(decoded!.frames[1].delayMs - 200) <= 15).toBe(true)
        const first = magerie.gpu.readbackTexture(decoded!.frames[0].textureId)!.data
        const second = magerie.gpu.readbackTexture(decoded!.frames[1].textureId)!.data
        expect([...first.slice(0, 4)]).toEqual([0, 0, 0, 255])
        expect([...second.slice(0, 4)]).toEqual([255, 255, 255, 255])
        for (const f of decoded!.frames) magerie.gpu!.releaseTexture(f.textureId)
    })

    test("native decode: a sub-rectangle frame draws over what the last frame's disposal left", () => {
        if (typeof magerie === "undefined" || !magerie.gpu?.decodeAnimatedImage) return skip(missing("gpu"))
        // Disposal 1 keeps frame 1; disposal 2 clears to transparent (bg index ignored).
        const cases = [
            [{ disposal: 1 }, [0, 0, 0, 255]],
            [{ disposal: 2, bg: 2, transparent: 2 }, [0, 0, 0, 0]],
            [{ disposal: 2, bg: 0, transparent: 2 }, [0, 0, 0, 0]],
        ] as const
        for (const [frame1, left] of cases) expectSubRectFrame2(makeSubRectGif(frame1), left)
    })

    test("native decode: disposal 2 with no transparent index clears to transparent", () => {
        if (typeof magerie === "undefined" || !magerie.gpu?.decodeAnimatedImage) return skip(missing("gpu"))
        if (!isWindowsPlatform()) return skip(pending(922, "M2: ImageIO keeps the previous frame, as Preview and Safari show it; Chrome 155 ImageDecoder, the reference, clears to transparent"))
        expectSubRectFrame2(makeSubRectGif({ disposal: 2, bg: 2 }), [0, 0, 0, 0])
    })

    test("builder: flipbook node with fps 10, holds [1,2], parked frame bytes", () => {
        if (typeof magerie === "undefined" || !magerie.gpu?.decodeAnimatedImage || !magerie.gpu.encodeTextureToPng) return skip(missing("gpu"))
        const node = tryCreateFlipbookFromAnimatedImage(makeTwoFrameGif(), 100, 100)
        expect(!!node).toBe(true)
        if (!node) return
        expect(node.type).toBe("flipbook")
        const p = node.params as unknown as FlipbookParams
        expect(p.frames.length).toBe(2)
        expect(p.frames.map(f => f.hold)).toEqual([1, 2])
        expect(p.fps).toBe(10)
        expect(p.width).toBe(1)
        expect(p.height).toBe(1)
        // Frames parked in the hydration seam under the node's id.
        for (const f of p.frames) {
            expect(takePendingFlipbookFrameBytes(node.id, f.id) !== undefined).toBe(true)
        }
    })

    test("single-frame image returns null (Image-node fallback)", () => {
        if (typeof magerie === "undefined" || !magerie.gpu?.decodeAnimatedImage || !magerie.gpu.createBlankTexture || !magerie.gpu.encodeTextureToPng) return skip(missing("gpu"))
        const tex = magerie.gpu.createBlankTexture(4, 4, 1, 0, 0, 1)
        const png = magerie.gpu.encodeTextureToPng(tex)
        magerie.gpu.releaseTexture(tex)
        expect(!!png).toBe(true)
        const node = tryCreateFlipbookFromAnimatedImage(new Uint8Array(png!).slice().buffer, 0, 0)
        expect(node).toBe(null)
    })
})

// Paste parity (field report): Cmd+C a GIF file in Finder + Cmd+V in Magerie
// must route through the SAME animated-image ingestion as a Finder drop.
describe("paste gif file becomes Flipbook", () => {
    let actionLog: ActionLog

    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllFlipbookSessions()
        actionLog = new ActionLog()
    })

    test("clipboard file path to a gif pastes as a flipbook node", () => {
        if (typeof magerie === "undefined" || !magerie.canvas || !magerie.gpu?.decodeAnimatedImage || !magerie.gpu.encodeTextureToPng) return skip(missing("canvas", "gpu"))
        // Write the fixture gif where the (stubbed) clipboard will point.
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-paste-gif-test")
        magerie.fs.mkdir(dir, true)
        const gifPath = magerie.fs.join(dir, `paste-${Date.now()}.gif`)
        magerie.fs.writeFileBuffer(gifPath, makeTwoFrameGif())

        const m = magerie as unknown as Record<string, unknown>
        const savedGet = m.getClipboardFilePaths
        m.getClipboardFilePaths = () => [gifPath]

        const actions: NodeGraphAction[] = []
        let bridge: GraphCommandBridge | null = null
        try {
            mountTestHarness(<Harness initialGraph={{ nodes: [], connections: [] }} actionLog={actionLog} onAction={(a) => actions.push(a)} onBridgeReady={(b) => { bridge = b }} />)
            advanceFrames(3)
            // Cmd+V routes through the command registry (empty in this
            // harness); invoke the bridge's paste directly — the same entry
            // the GRAPH_PASTE command calls.
            expect(!!bridge).toBe(true)
            bridge!.paste()
            flushAll()
            advanceFrames(3)

            const added = actions.find((a): a is Extract<NodeGraphAction, { type: "addNode" }> => a.type === "addNode")
            expect(!!added).toBe(true)
            if (!added) return
            expect(added.node.type).toBe("flipbook")
            const p = added.node.params as unknown as FlipbookParams
            expect(p.frames.length).toBe(2)
            expect(p.frames.map(f => f.hold)).toEqual([1, 2])
        } finally {
            m.getClipboardFilePaths = savedGet
            magerie.fs.delete(gifPath)
        }
    })
})

// isFlipbookContentPristine — the auto-import destructive-convenience gate

describe("isFlipbookContentPristine", () => {
    test("gates on frame count, parked bytes, and actual canvas content", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        const gpu = magerie.gpu

        // Multiple frames: never pristine, regardless of sessions.
        expect(isFlipbookContentPristine("pr-two", [{ id: "a" }, { id: "b" }])).toBe(false)

        // One frame, no session, nothing parked: a brand-new node.
        expect(isFlipbookContentPristine("pr-none", [{ id: "a" }])).toBe(true)

        // Parked restore bytes = content waiting to hydrate (doc load / GIF).
        setPendingFlipbookFrameBytes("pr-park", "a", new Uint8Array([1]).buffer)
        expect(isFlipbookContentPristine("pr-park", [{ id: "a" }])).toBe(false)
        takePendingFlipbookFrameBytes("pr-park", "a")

        // Live but blank session: pristine (histogram all-zero).
        ensureFlipbookSessions("pr-live", 8, 8)
        ensureFlipbookFrame("pr-live", "a")
        expect(isFlipbookContentPristine("pr-live", [{ id: "a" }])).toBe(true)
        releaseFlipbookEntry("pr-live")

        // Hydrated CONTENT with no runtime markers — the loaded-painted-doc
        // shape (parked bytes consumed at hydration, revision restarted).
        // The histogram probe is the only guard here.
        const red = gpu.createBlankTexture(8, 8, 1, 0, 0, 1)
        const png = gpu.encodeTextureToPng(red)
        gpu.releaseTexture(red)
        expect(!!png).toBe(true)
        setPendingFlipbookFrameBytes("pr-content", "a", new Uint8Array(png!).slice().buffer)
        ensureFlipbookSessions("pr-content", 8, 8)
        ensureFlipbookFrame("pr-content", "a")
        expect(isFlipbookContentPristine("pr-content", [{ id: "a" }])).toBe(false)
        releaseFlipbookEntry("pr-content")
    })
})

// Split into Flipbook (sheet image -> frames)

describe("createFlipbookFromSheetTexture", () => {
    test("real GPU: 2x2 split of a solid sheet yields 4 parked quarter frames", () => {
        if (typeof magerie === "undefined" || !magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        const gpu = magerie.gpu
        const sheet = gpu.createBlankTexture(128, 96, 0, 0.5, 1, 1)
        const node = createFlipbookFromSheetTexture(sheet, 2, 2, 10, 20)
        gpu.releaseTexture(sheet)
        expect(!!node).toBe(true)
        if (!node) return
        const params = node.params as unknown as FlipbookParams
        expect(params.frames.length).toBe(4)
        expect(params.width).toBe(64)
        expect(params.height).toBe(48)
        expect(params.activeFrame).toBe(0)
        // Every frame's bytes are parked in the hydration seam.
        for (const f of params.frames) {
            expect(takePendingFlipbookFrameBytes(node.id, f.id) !== undefined).toBe(true)
        }
    })

    test("1x1 grid refuses (a one-frame book is just the image)", () => {
        if (typeof magerie === "undefined" || !magerie.gpu) return skip(missing("gpu"))
        const gpu = magerie.gpu
        const sheet = gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        expect(createFlipbookFromSheetTexture(sheet, 1, 1, 0, 0)).toBe(null)
        gpu.releaseTexture(sheet)
    })
})

describe("SplitSheetDialog", () => {
    test("collects cols/rows; confirm reports the typed grid", () => {
        const results: Array<{ cols: number; rows: number }> = []
        mountTestHarness(
            <SplitSheetDialog
                onConfirm={(r) => results.push(r)}
                onCancel={() => {}}
            />,
        )
        expect(getText("split-sheet-dialog-count")).toBe("12 frames")
        clearInput("split-sheet-dialog-cols")
        typeText("split-sheet-dialog-cols", "5")
        flushAll()
        click("split-sheet-dialog-confirm")
        expect(results).toEqual([{ cols: 5, rows: 4 }])
    })
})
