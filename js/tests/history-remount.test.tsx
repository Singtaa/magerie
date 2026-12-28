// Every kind of undo step survives a board remount (#823 S3).
//
// The undo history (ActionLog) outlives the board: GraphContentArea owns it,
// and only the keyed NodeGraph remounts when the level on screen changes.
// But most steps closed over the board mount that made them (its session
// map, its setters), and a remount clears that map and hands its sessions
// over. Such a step then undid into nothing while the cursor moved on.
// History survives navigation (#823 S5), so every kind meets a remount.
//
// One row per ActionKind: make one step of that kind, remount the board on
// the same history, then undo and redo it and check the effect each time.
// The table is keyed by ActionKind and checked against ACTION_KINDS, so a
// kind added later fails here until it has a row.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, flushAll, skip, click, rightClick, rightClickAt, wallSleep, missing, primaryModifier, pointerSequence, pressKey, settle as settleUntil } from "./framework"
import { View } from "magerie-react"
import { getActionBarState } from "./node-graph-utils"
import { NodeGraph, useGraphActions, createGraphNode, isInpaintInFlight, effectOpStep } from "../src/node-graph"
import type { Graph, GraphNode, ToolMode, GraphCommandBridge, ContextMenuItem, NodeGraphProps } from "../src/node-graph"
import { usePipeline, syncInstanceSharedState } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline/types"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { createDefaultLayer, modelFileFor, KNOWN_ADDONS } from "../src/nodes"
import { ACTION_KINDS } from "../src/actions"
import type { ActionKind, ActionLog } from "../src/actions"
import type { ActionBarData } from "../src/action-bar"
import { getPaintSession, getFlipbookSessions, releaseAllFlipbookSessions, clearPendingTimelapses } from "../src/canvas"
import { executePaintRequest } from "../src/mcp/paint"
import { peekSheetForNode, releaseAllSheets } from "../src/spreadsheet"
import { peekMeshForNode, releaseAllMeshes } from "../src/mesh"
import { importGlbToNode, peekSceneForNode, releaseAllScenes } from "../src/scene"
import { sceneEyeStep } from "../src/scene-editor"
import { effectForNode, liveEffectForNode, releaseAllEffects } from "../src/effect"
import { madeTileGlb } from "./test-helpers/madeTileGlb"

const IMG = "img-r"
const FB = "fb-r"
const NOISE = "noise-r"
const SHEET = "sheet-r"
const MESH = "mesh-r"
const SCENE = "scene-r"
const EFFECT = "effect-r"
const emptyRegistry = new CommandRegistry<Record<string, never>>()

type DesignTool = NonNullable<NodeGraphProps["activeDesignTool"]>

const rig: {
    pipe: UsePipelineResult | null
    log: ActionLog | null
    bridge: GraphCommandBridge | null
    graph: (() => Graph) | null
    setTool: ((t: ToolMode) => void) | null
    setDesignTool: ((t: DesignTool | null) => void) | null
    remount: (() => void) | null
    menu: ContextMenuItem[]
} = { pipe: null, log: null, bridge: null, graph: null, setTool: null, setDesignTool: null, remount: null, menu: [] }

function boardGraph(): Graph {
    const layers = [createDefaultLayer("Layer 1"), createDefaultLayer("Layer 2")]
    const img = {
        id: IMG, type: "image", x: 40, y: 60, width: 320, height: 320, label: "Img",
        params: { layers, activeLayerId: layers[1].id }, inputs: [], outputs: [],
    } as unknown as GraphNode
    const fb = createGraphNode({ type: "flipbook", id: FB, x: 420, y: 60 })
    const noise = createGraphNode({ type: "noise", id: NOISE, x: 420, y: 420 })
    const sheet = { ...createGraphNode({ type: "spreadsheet", id: SHEET, x: 40, y: 440 }), width: 340, height: 200 }
    const mesh = { ...createGraphNode({ type: "mesh", id: MESH, x: 760, y: 60 }), width: 200, height: 200 }
    return { nodes: [img, fb, noise, sheet, mesh], connections: [], annotations: { strokes: [] } } as unknown as Graph
}

function Harness({ initial }: { initial: Graph }) {
    const [tool, setTool] = useState<ToolMode>("select")
    const [designTool, setDesignTool] = useState<DesignTool | null>(null)
    const [mountKey, setMountKey] = useState(0)
    // As the App does: a slot edit is kept, but the board is re-seeded only
    // when it remounts (index.tsx actionBarSeed), never per edit.
    const [actionBarSeed, setActionBarSeed] = useState<ActionBarData | undefined>(undefined)
    const currentActionBarRef = useRef<ActionBarData | undefined>(undefined)
    const keepActionBar = useCallback((bar: ActionBarData) => { currentActionBarRef.current = bar }, [])
    const pipe = usePipeline({ autoExecute: true, debounceMs: 0, sliceBudgetMs: 0 })
    const { graph, handleAction, actionLog } = useGraphActions(useMemo(() => initial, [initial]))
    const readyRef = useRef(false)
    if (!readyRef.current) {
        readyRef.current = true
        const nodes = initial.nodes as unknown as ExecutableNode[]
        pipe.setGraph(nodes, initial.connections)
        syncInstanceSharedState(nodes, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
    }
    useEffect(() => {
        pipe.setGraph(graph.nodes as unknown as ExecutableNode[], graph.connections)
    }, [graph, pipe])
    const graphRef = useRef(graph)
    graphRef.current = graph
    rig.pipe = pipe
    rig.log = actionLog
    rig.graph = () => graphRef.current
    rig.setTool = setTool
    rig.setDesignTool = setDesignTool
    rig.remount = () => {
        setActionBarSeed(currentActionBarRef.current)
        setMountKey(k => k + 1)
    }
    const onRegisterPaintCanvas = useCallback((nodeId: string, textureId: string, stateKey?: string) => {
        pipe.setNodeInstanceState(nodeId, stateKey ?? "paintCanvasTextureId", textureId)
    }, [pipe])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                        <NodeGraph
                            key={mountKey}
                            initialGraph={graph}
                            actionLog={actionLog}
                            toolMode={tool}
                            activeDesignTool={designTool}
                            onAction={handleAction}
                            playbackStore={pipe.playbackStore}
                            getNodeInstanceState={pipe.getNodeInstanceState}
                            setNodeInstanceState={pipe.setNodeInstanceState}
                            onRegisterPaintCanvas={onRegisterPaintCanvas}
                            initialViewport={{ x: 0, y: 0, scale: 1 }}
                            initialActionBar={actionBarSeed}
                            onActionBarChange={keepActionBar}
                            onOpenContextMenu={(items) => { rig.menu = items }}
                            onBridgeReady={(b) => { rig.bridge = b }}
                        />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

// Probes

/** The Image node's canvas as it is: size, then every layer's pixels, each
 *  as its readback's digest (hashed natively: the JS loop over two 1024 px
 *  layers was most of this file's 39 s). */
function imagePixels(): string {
    const session = getPaintSession(IMG)
    const handle = session ? magerie.canvas!.get(session.canvasId) : null
    if (!handle) return "no session"
    const layers = handle.listLayers().map(l => {
        return magerie._textureDigestForTests(handle.layerTextureId(l))?.digest ?? "?"
    })
    return `${handle.width}x${handle.height} ${layers.join(",")}`
}

function imageLayers(): string {
    const node = rig.graph!().nodes.find(n => n.id === IMG)
    const params = (node?.params ?? {}) as { layers?: unknown[] }
    // Visible native layers: undoing an add soft-hides the native layer
    // (its pixels stay for the redo), it does not remove it.
    const session = getPaintSession(IMG)
    const handle = session ? magerie.canvas!.get(session.canvasId) : undefined
    const native = handle ? handle.listLayers().filter(id => handle.getLayerProps(id)?.visible !== false).length : -1
    return `params ${params.layers?.length ?? 0}, native ${native}`
}

function nodeIds(): string {
    return rig.graph!().nodes.map(n => n.id).sort().join(",")
}

function lassoState(): string {
    const s = magerie.lasso!.state
    return s.isEmpty() ? "empty" : `ops ${s.opCount()}`
}

function firstSlot(): string {
    return JSON.stringify(getActionBarState().slots[0] ?? null)
}

function flipbookFrames(): string {
    const node = rig.graph!().nodes.find(n => n.id === FB)
    const frames = ((node?.params ?? {}) as { frames?: unknown[] }).frames?.length ?? 0
    const store = getFlipbookSessions(FB)
    return `params ${frames}, store ${store?.frames.size ?? 0}, active ${store?.activeFrameId ?? "-"}`
}

// Drivers

function settle(): void {
    flushAll(); advanceFrames(3)
}

function bodyRect(): { x: number; y: number; width: number; height: number } {
    const el = magerie.findElementByTestId(`playback-image-${IMG}`) ?? magerie.findElementByTestId(`node-${IMG}`)
    if (!el) throw new Error(`node-${IMG} not found`)
    return el.getScreenRect()
}

function paint(req: Omit<Parameters<typeof executePaintRequest>[2], "nodeId">): void {
    const out = executePaintRequest(rig.graph!(), rig.bridge, { nodeId: IMG, thumbnailSize: 0, ...req })
    expect(out.ok ? "painted" : `paint failed: ${out.error}`).toBe("painted")
    settle()
}

/** An asymmetric mark on the active layer: flips and rotations show. */
function seedInk(): void {
    const t = rig.bridge!.getPaintTarget(IMG)!
    paint({ color: "#d32f2f", size: 20, strokes: [{ points: [{ x: t.texW * 0.15, y: t.texH * 0.2 }, { x: t.texW * 0.45, y: t.texH * 0.3 }] }] })
}

function lassoOverInk(): void {
    rig.setDesignTool!("lasso")
    flushAll()
    const r = bodyRect()
    const pts: Array<[number, number]> = [
        [r.x + r.width * 0.05, r.y + r.height * 0.05],
        [r.x + r.width * 0.6, r.y + r.height * 0.05],
        [r.x + r.width * 0.6, r.y + r.height * 0.5],
        [r.x + r.width * 0.05, r.y + r.height * 0.5],
    ]
    pointerSequence([{ type: "down", x: pts[0][0], y: pts[0][1] }], { flush: "none" })
    for (let i = 1; i < pts.length; i++) magerie.injectPointerEvent("move", pts[i][0], pts[i][1])
    pointerSequence([{ type: "up", x: pts[pts.length - 1][0], y: pts[pts.length - 1][1] }])
    rig.setDesignTool!(null)
    settle()
}

function openNodeMenu(): void {
    rig.menu = []
    expect(rightClick(`node-${IMG}`)).toBe(true)
    flushAll()
}

function chooseNodeMenu(id: string): void {
    openNodeMenu()
    const item = rig.menu.find(i => "id" in i && i.id === id) as { onSelect?: () => void } | undefined
    expect(item ? `menu has ${id}` : `menu lacks ${id}`).toBe(`menu has ${id}`)
    item!.onSelect!()
    settle()
}

/** A lasso menu item, by its label. */
function chooseLassoMenu(label: string): void {
    rig.menu = []
    const r = bodyRect()
    rightClickAt(r.x + r.width * 0.3, r.y + r.height * 0.25)
    flushAll()
    const item = rig.menu.find(i => "label" in i && i.label === label) as { onSelect?: () => void; disabled?: boolean } | undefined
    expect(item && !item.disabled ? `menu has ${label}` : `menu lacks ${label}`).toBe(`menu has ${label}`)
    item!.onSelect!()
    settle()
}

/** Content-Aware Fill without the model: a stand-in Core ML whose output is
 *  white, found where the app looks for the model. */
function withInpaintStub<T>(fn: () => Promise<T>): Promise<T> {
    const real = magerie as unknown as Record<string, unknown>
    const realFs = real.fs as Record<string, unknown>
    const realInference = real.inference
    const model = modelFileFor(KNOWN_ADDONS.find(a => a.id === "lama-inpaint")!)
    const S = 8
    real.inference = {
        isAvailable: () => true,
        loadModel: (_p: string, cb: (r: { ok: boolean; id: number }) => void) => cb({ ok: true, id: 7 }),
        describe: () => ({ ok: true, inputs: [{ name: "input", shape: [1, 4, S, S] }], outputs: [{ name: "output", shape: [1, 3, S, S] }] }),
        predict: (_id: number, _in: unknown, cb: (r: { ok: boolean; outputs: Array<{ name: string; shape: number[]; data: ArrayBuffer }> }) => void) =>
            cb({ ok: true, outputs: [{ name: "output", shape: [1, 3, S, S], data: new Float32Array(3 * S * S).fill(1).buffer.slice(0) }] }),
        unloadModel: () => {},
    }
    real.fs = new Proxy(realFs, {
        get(target, key) {
            if (key === "exists") return (p: string) => p.endsWith(model) || (target.exists as (p: string) => boolean)(p)
            const v = target[key as string]
            return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v
        },
    })
    return fn().finally(() => {
        real.fs = realFs
        real.inference = realInference
    })
}

async function waitForInpaint(): Promise<void> {
    const start = Date.now()
    while (isInpaintInFlight(IMG) && Date.now() - start < 4000) await wallSleep(3)
    settle()
}

// The table

interface Row {
    /** Steps before the one under test (not counted). */
    setup?: () => void | Promise<void>
    /** Makes exactly one step of the row's kind. */
    act: () => void | Promise<void>
    /** The effect, as a string: it differs after the step. */
    probe: () => string
    /** The remount itself changes the probe (a lasso selection is board
     *  state and starts empty), so it is not compared across the remount. */
    remountResets?: boolean
}

const ROWS: Record<ActionKind, Row> = {
    "graph-snapshot": {
        act: () => { rig.bridge!.setSelection([NOISE]); flushAll(); rig.bridge!.deleteSelected(); settle() },
        probe: nodeIds,
    },
    "paint-stroke": {
        act: () => { const t = rig.bridge!.getPaintTarget(IMG)!; paint({ color: "#1565c0", size: 14, strokes: [{ points: [{ x: t.texW * 0.5, y: t.texH * 0.6 }, { x: t.texW * 0.8, y: t.texH * 0.9 }] }] }) },
        probe: imagePixels,
    },
    "paint-group": {
        act: () => {
            const t = rig.bridge!.getPaintTarget(IMG)!
            const box = (x: number, y: number) => ({ x: t.texW * x, y: t.texH * y })
            // A U, not a box: a convex fill paints as ONE stroke and records a
            // plain paint-stroke. The notch splits the scan lines into runs.
            paint({ color: "#2e7d32", size: 6, strokes: [{ fill: true, points: [
                box(0.55, 0.55), box(0.65, 0.55), box(0.65, 0.8), box(0.8, 0.8),
                box(0.8, 0.55), box(0.9, 0.55), box(0.9, 0.9), box(0.55, 0.9),
            ] }] })
        },
        probe: imagePixels,
    },
    "color-drop": {
        act: () => {
            const t = rig.bridge!.getPaintTarget(IMG)!
            const r = rig.bridge!.floodFillPaint(IMG, Math.round(t.texW * 0.8), Math.round(t.texH * 0.8), { r: 0.1, g: 0.4, b: 1 }, 0.15)
            expect(r.ok ? "filled" : `fill failed: ${r.error}`).toBe("filled")
            settle()
        },
        probe: imagePixels,
    },
    "layer-move": {
        act: () => {
            rig.setTool!("select")
            flushAll()
            const r = bodyRect()
            const from = { x: r.x + r.width * 0.3, y: r.y + r.height * 0.25 }
            const cmd = { modifiers: primaryModifier() }
            pointerSequence([{ type: "down", x: from.x, y: from.y, ...cmd }])
            for (let i = 1; i <= 4; i++) {
                pointerSequence([{ type: "move", x: from.x + 10 * i, y: from.y + 6 * i, ...cmd }])
            }
            pointerSequence([{ type: "up", x: from.x + 40, y: from.y + 24, ...cmd }])
            magerie.injectModifierState(0)
            settle()
        },
        probe: imagePixels,
    },
    "layer-op": {
        act: () => {
            // The layers badge shows on a selected node.
            rig.bridge!.setSelection([IMG])
            flushAll()
            advanceFrames(2)
            click(`node-layers-badge-${IMG}`)
            flushAll()
            advanceFrames(2)
            click("layers-add")
            settle()
        },
        probe: imageLayers,
    },
    "image-flipH": { act: () => chooseNodeMenu("flip-h"), probe: imagePixels },
    "image-flipV": { act: () => chooseNodeMenu("flip-v"), probe: imagePixels },
    "image-rotate90": { act: () => chooseNodeMenu("rotate-90"), probe: imagePixels },
    "image-fill": {
        act: () => { chooseNodeMenu("fill-layer"); click("fill-color-confirm"); settle() },
        probe: imagePixels,
    },
    "image-resize": {
        act: () => { chooseNodeMenu("resize"); click("resize-preset-256"); flushAll(); click("resize-dialog-confirm"); settle() },
        probe: imagePixels,
    },
    "image-crop": {
        act: () => { chooseNodeMenu("crop"); click("preset-w-256"); flushAll(); click("resize-crop-confirm"); settle() },
        probe: imagePixels,
    },
    "image-contentAwareFill": {
        setup: lassoOverInk,
        act: () => withInpaintStub(async () => {
            chooseLassoMenu("Content-Aware Fill")
            await waitForInpaint()
        }),
        probe: imagePixels,
    },
    "v-drag": {
        setup: lassoOverInk,
        act: () => { magerie.injectKey("Backspace", "Backspace"); settle() },
        probe: imagePixels,
    },
    "lasso-change": {
        act: lassoOverInk,
        probe: lassoState,
        remountResets: true,
    },
    "action-bar-slot": {
        act: () => { rig.bridge!.setSelection([NOISE]); flushAll(); rig.bridge!.assignActionBarSlot(0); settle() },
        probe: firstSlot,
    },
    "flipbook-frame-op": {
        setup: () => {
            const t = rig.bridge!.getPaintTarget(FB)
            expect(t ? "flipbook paintable" : "flipbook has no target").toBe("flipbook paintable")
            const out = executePaintRequest(rig.graph!(), rig.bridge, { nodeId: FB, thumbnailSize: 0, color: "#000000", size: 8, strokes: [{ points: [{ x: 10, y: 10 }, { x: 60, y: 40 }] }] })
            expect(out.ok ? "painted" : `paint failed: ${out.error}`).toBe("painted")
            settle()
        },
        act: () => {
            const r = rig.bridge!.selectPaintFrame!(FB, "new")
            expect(r.ok ? "frame added" : `frame failed: ${r.error}`).toBe("frame added")
            settle()
        },
        probe: flipbookFrames,
    },
    "sheet-edit": {
        // As a person types it: select the node (its grid takes the keys),
        // type into A1, Enter.
        act: async () => {
            rig.bridge!.setSelection([SHEET])
            const focused = (id: string) => settleUntil(`${id} takes focus`, () => magerie.getFocusedTestId() === id, { budgetMs: 3000 })
            await focused(`spreadsheet-grid-${SHEET}`)
            pressKey("7", "Digit7", 0)
            await focused(`spreadsheet-editor-${SHEET}`)
            pressKey("Enter", "Enter", 0)
            settle()
        },
        probe: () => magerie.sheet!.formattedValue(peekSheetForNode(SHEET) ?? "", 0, 1, 1) ?? "no workbook",
    },
    "mesh-edit": {
        // As a person picks it: select the node, open its pill's primitive
        // chip, pick Sphere (a Cube is replaced with no prompt).
        act: () => {
            rig.bridge!.setSelection([MESH])
            flushAll()
            click(`mesh-primitive-chip-${MESH}`)
            flushAll()
            click("node-dropdown-option-sphere")
            settle()
        },
        probe: () => { const id = peekMeshForNode(MESH); return id ? `${magerie.mesh!.info(id)!.faces} faces` : "no mesh" },
    },
    "scene-edit": {
        // The Scene editor's eye on a folder, as its Hierarchy sends it.
        setup: () => {
            expect(importGlbToNode(SCENE, madeTileGlb({ pictureSize: 8 }).bytes).ok).toBe(true)
        },
        act: () => {
            const trees = magerie.scene!.objects(peekSceneForNode(SCENE)!)!.find(r => r.name === "Trees")!
            expect(sceneEyeStep(rig.log!, SCENE, [{ object: trees.id, shown: false }])).toBe(true)
            settle()
        },
        probe: () => { const id = peekSceneForNode(SCENE); return id ? `${magerie.scene!.info(id)!.shownTriangles} triangles shown` : "no scene" },
    },
    "effect-edit": {
        // An effect op as the editor, the Action Bar or an agent sends it.
        setup: () => {
            expect(effectForNode(EFFECT)).not.toBe(undefined)
        },
        act: () => {
            expect(effectOpStep(rig.log!, EFFECT, { op: "preset", name: "Fireball" })).not.toBe(null)
            settle()
        },
        probe: () => { const id = liveEffectForNode(EFFECT); return id ? magerie.effect!.dump(id)!.split("\n")[0]! : "no effect" },
    },
}

function holds(label: string, ok: boolean): void {
    expect(`${label}: ${ok}`).toBe(`${label}: true`)
}

function ready(): boolean {
    return !!(magerie.gpu && magerie.canvas && magerie.lasso && magerie.fs)
}

async function runRow(kind: ActionKind): Promise<void> {
    const row = ROWS[kind]
    releaseAllFlipbookSessions()
    clearPendingTimelapses()
    mountTestHarness(<Harness initial={boardGraph()} />)
    settle()
    try {
        seedInk()
        if (row.setup) await row.setup()
        const log = rig.log!
        const stepsBefore = log.getActions().length
        const before = row.probe()
        await row.act()
        const actions = log.getActions()
        // Liveness: the step happened, as one step of this kind.
        expect(`newest step: ${actions[actions.length - 1]?.kind}`).toBe(`newest step: ${kind}`)
        expect(actions.length).toBe(stepsBefore + 1)
        const after = row.probe()
        holds(`the step changed the board (${after})`, after !== before)

        rig.remount!()
        settle()
        if (!row.remountResets) {
            const remounted = row.probe()
            holds(`a remount keeps the step's effect (${remounted})`, remounted === after)
        }

        log.undo()
        settle()
        expect(`after undo: ${row.probe()}`).toBe(`after undo: ${before}`)
        log.redo()
        settle()
        expect(`after redo: ${row.probe()}`).toBe(`after redo: ${after}`)
    } finally {
        mountTestHarness(null)
        releaseAllFlipbookSessions()
        releaseAllSheets()
        releaseAllMeshes()
        releaseAllScenes()
        releaseAllEffects()
    }
}

describe("every kind of undo step survives a board remount (#823)", () => {
    test("the table lists every ActionKind", () => {
        expect(Object.keys(ROWS).sort()).toEqual([...ACTION_KINDS].sort())
    })

    for (const kind of ACTION_KINDS) {
        test(`${kind}: undo and redo after a remount`, async () => {
            if (!ready()) return skip(missing("gpu", "canvas", "lasso", "fs"))
            await runRow(kind)
        })
    }
})
