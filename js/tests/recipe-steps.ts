// A Handbook recipe's steps, done as a person does them on a PipelineBoard
// (pipeline-board-harness.tsx): the Omni menu to add a node, a drag from port
// to port to wire, a typed slider value, a click on a menu and its option, a
// stroke with the brush. Each step asserts it took, so a red names the step
// a person could not do, and pictures are read as the nodes show them (each
// node's output, which its preview draws).

import { expect, flushAll, advanceFrames, pointerSequence, readTexture, settle, stubNative, scratchFolder, removeScratchFolder } from "./framework"
import { pressKey, click, clickAt, getRect, getText, elementExists, scroll, type as typeInto } from "./framework/utils"
import type { Pixels } from "./framework"
import { connectPorts, getNodeGraphDebugState } from "./node-graph-utils"
import type { PipelineBoardApi } from "./pipeline-board-harness"
import { hoverBoard } from "./graph-content-area-harness"
import { isWindowsPlatform } from "../src/utils"

/** Tab, the query, Enter: the node the Omni menu's top hit added. */
export function addViaOmni(api: PipelineBoardApi, query: string, type: string): string {
    const before = new Set(api.graph().nodes.map(n => n.id))
    magerie.setFocusByTestId("node-graph")
    pressKey("Tab", "Tab")
    expect(elementExists("omni-menu")).toBe(true)
    magerie.setFocusByTestId("omni-search")
    magerie.injectType(query)
    flushAll()
    pressKey("Enter", "Enter")
    advanceFrames(2)
    const added = api.graph().nodes.filter(n => !before.has(n.id))
    expect(added.map(n => n.type)).toEqual([type])
    return added[0].id
}

/** A pan on the board until every element named is inside the window, as a
 *  person brings both ends of a wire into view. */
export function panToShow(...ids: string[]): void {
    panToSee(() => ids.map(getRect), ids.join(", "))
}

type Box = { x: number; y: number; width: number; height: number }

function panToSee(boxes: () => Box[], what: string): void {
    const win = (magerie.snapshotElementTree() as { rect: { w: number; h: number } } | null)?.rect ?? { w: 1280, h: 800 }
    const inside = () => boxes().every(r => r.x >= 40 && r.y >= 60 && r.x + r.width <= win.w - 40 && r.y + r.height <= win.h - 40)
    // Too far apart for one view: a pinch out first, as a person zooms out.
    const span = () => { const rs = boxes(); return { w: Math.max(...rs.map(r => r.x + r.width)) - Math.min(...rs.map(r => r.x)), h: Math.max(...rs.map(r => r.y + r.height)) - Math.min(...rs.map(r => r.y)) } }
    for (let i = 0; i < 8 && (span().w > win.w - 120 || span().h > win.h - 140); i++) {
        magerie.injectMagnifyOnElement("node-graph", -0.25)
        advanceFrames(2)
    }
    let sign = -1
    for (let i = 0; i < 6 && !inside(); i++) {
        const rs = boxes()
        const cx = rs.reduce((a, r) => a + r.x + r.width / 2, 0) / rs.length
        const cy = rs.reduce((a, r) => a + r.y + r.height / 2, 0) / rs.length
        const before = Math.hypot(cx - win.w / 2, cy - win.h / 2)
        panBoard(sign * (cx - win.w / 2), sign * (cy - win.h / 2))
        advanceFrames(2)
        const after = boxes()
        const ax = after.reduce((a, r) => a + r.x + r.width / 2, 0) / after.length
        const ay = after.reduce((a, r) => a + r.y + r.height / 2, 0) / after.length
        if (Math.hypot(ax - win.w / 2, ay - win.h / 2) > before) sign = -sign
    }
    expect(`${what} in view: ${inside()}`).toBe(`${what} in view: true`)
}

/** The pan a person makes on this platform: a two-finger scroll on the Mac;
 *  on Windows the wheel zooms the board, so a middle-button drag, in steps
 *  that start and end inside the board. Content follows a drag; a scroll's
 *  direction panToSee learns from the first try. */
function panBoard(dx: number, dy: number): void {
    if (!isWindowsPlatform()) {
        scroll("node-graph", dx, dy)
        return
    }
    const b = getRect("node-graph")
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2
    const maxX = b.width / 2 - 40, maxY = b.height / 2 - 40
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx) / maxX, Math.abs(dy) / maxY)))
    for (let i = 0; i < steps; i++) {
        const sx = dx / steps, sy = dy / steps
        pointerSequence([{ type: "down", x: cx - sx / 2, y: cy - sy / 2, button: 1 }])
        pointerSequence([{ type: "move", x: cx + sx / 2, y: cy + sy / 2, button: 1 }])
        pointerSequence([{ type: "up", x: cx + sx / 2, y: cy + sy / 2, button: 1 }])
    }
}

let besideClicks = 0

/** The pointer on empty board at a spot set from a node already placed (col,
 *  row in that node's own size plus a gap: a new node lands centred on the
 *  pointer, its top there), panned into view first: the next node added
 *  there lands clear of the others, nothing selected. */
export function pointBesideNode(originId: string, col: number, row: number): void {
    const spot = (): Box => { const o = getRect(`node-${originId}`); return { x: o.x + o.width / 2 + col * (o.width + 120) - 20, y: o.y + row * (o.height + 90) + 10, width: 40, height: 40 } }
    panToSee(() => [spot()], `the spot ${col},${row} from ${originId}`)
    const s = spot()
    // A click lets go of the selection (a node selected is what a Tab-added
    // node lands right of). Each spot is panned to the window's middle, so
    // the clicks alternate 25 pt up and down: two at one point are a
    // double-click, which opens the Omni menu. The Omni menu places at the
    // pointer the OS last reported.
    if (getNodeGraphDebugState().selectedNodeIds.length) clickAt(s.x + 20, s.y + 20 + (besideClicks++ % 2 ? 25 : -25))
    hoverBoard(s.x + 20, s.y + 20)
    advanceFrames(1)
    expect(`selected after a click beside ${originId}: ${getNodeGraphDebugState().selectedNodeIds.length}`).toBe(`selected after a click beside ${originId}: 0`)
}

/** A drag from one node's output dot to another's input dot. */
export function wire(api: PipelineBoardApi, from: string, out: string, to: string, input: string): void {
    const fromPort = api.graph().nodes.find(n => n.id === from)!.outputs.find(p => p.id.endsWith(out))!.id
    const toPort = api.graph().nodes.find(n => n.id === to)!.inputs.find(p => p.id.endsWith(input))!.id
    panToShow(`port-${from}-${fromPort}`, `port-${to}-${toPort}`)
    expect(connectPorts(from, fromPort, to, toPort)).toBe(true)
    advanceFrames(1)
    const wired = api.graph().connections.some(c => c.fromNodeId === from && c.toNodeId === to && c.toPortId === toPort)
    expect(`${from}.${out} -> ${to}.${input}: ${wired}`).toBe(`${from}.${out} -> ${to}.${input}: true`)
}

/** A node's slider value as it reads on the node. */
export function sliderValue(nodeId: string, key: string): number {
    return Number(getText(`driven-value-${nodeId}-${key}`).replace(/[^0-9.-]/g, ""))
}

/** A click on a node's menu, then on the option. */
export function pickOption(nodeId: string, key: string, value: string): void {
    click(`select-control-${nodeId}-${key}-toggle`)
    expect(elementExists("node-dropdown")).toBe(true)
    // A long list scrolls: scroll it until the option shows inside it.
    const opt = `node-dropdown-option-${value}`
    for (let i = 0; i < 30; i++) {
        const m = getRect("node-dropdown"), o = getRect(opt)
        if (o.y >= m.y && o.y + o.height <= m.y + m.height) break
        scroll("node-dropdown", 0, o.y < m.y ? 20 : -20)
        advanceFrames(1)
    }
    click(opt)
    advanceFrames(1)
    expect(elementExists("node-dropdown")).toBe(false)
}

/** One stroke across a node's canvas at height `at` (0..1 of the node). */
export function strokeAcross(nodeId: string, at: number, from = 0.2, to = 0.8): void {
    const r = getRect(`node-${nodeId}`)
    const pen = { pressure: 1, tiltX: 0.0001 }
    const y = r.y + r.height * at
    pointerSequence([{ type: "down", x: r.x + r.width * from, y, ...pen }])
    for (let x = r.x + r.width * from + 8; x <= r.x + r.width * to; x += 8) pointerSequence([{ type: "move", x, y, ...pen }])
    pointerSequence([{ type: "up", x: r.x + r.width * to, y, ...pen }])
    magerie.forceRender()
    advanceFrames(1)
}

/** The pipeline has run as far as a node and its preview shows: what a
 *  person waits for after a change. A pass runs off execute(), and the
 *  board's store takes the result on a later frame (the node's preview
 *  reads that store), so this waits for the node to come out clean and for
 *  the store to hold its picture. */
export async function caughtUp(api: PipelineBoardApi, nodeId: string): Promise<void> {
    await api.pipe.execute(true)
    await settle(`${nodeId} clean`, () => {
        const st = api.pipe.engine.getState()
        if (st.errors.has(nodeId)) return true
        advanceFrames(1)
        return st.nodeStates.get(nodeId) === "clean" && api.pipe.playbackStore.getSnapshot().nodeOutputTextures.has(nodeId)
    }, { diagnose: () => ({ state: api.pipe.engine.getState().nodeStates.get(nodeId) ?? "none", shown: api.pipe.playbackStore.getSnapshot().nodeOutputTextures.has(nodeId) }) })
    flushAll()
}

/** The picture a node shows: its output, once the pipeline has run. */
export async function picture(api: PipelineBoardApi, nodeId: string, port = "out-image"): Promise<Pixels> {
    await caughtUp(api, nodeId)
    const node = api.graph().nodes.find(n => n.id === nodeId)
    const full = node?.outputs.find(p => p.id === port || p.id.endsWith(`-${port}`))?.id ?? port
    const out = api.pipe.getNodeOutput(nodeId, full) ?? api.pipe.getNodeOutput(nodeId, port)
    if (out?.type !== "image" || !out.handle.isGPU) throw new Error(`${node?.type ?? "?"} ${nodeId} shows no picture on ${full} (output ${out ? `${out.type}${out.type === "image" ? (out.handle.isGPU ? " gpu" : " cpu") : ""}` : "none"}; ${api.pipe.nodeErrors.get(nodeId) ?? "no error"}; last ${api.pipe.lastError?.message ?? "-"} at ${api.pipe.lastResult?.nodeId ?? "-"}; ports ${node?.outputs.map(p => p.id).join(",")})`)
    return readTexture(out.handle.textureId)
}

/** Mean of one channel over a box in 0..1 picture coordinates. */
export function meanIn(p: Pixels, box: { x0: number; y0: number; x1: number; y1: number }, ch: "r" | "g" | "b" | "a"): number {
    let sum = 0, n = 0
    for (let y = Math.floor(p.height * box.y0); y < Math.floor(p.height * box.y1); y += 2) {
        for (let x = Math.floor(p.width * box.x0); x < Math.floor(p.width * box.x1); x += 2) {
            sum += p.at(x, y)[ch] ?? 255
            n++
        }
    }
    return n ? sum / n : 0
}

/** A click on a node's slider (no drag), the value typed, Enter: as a person
 *  sets an exact number. */
export function typeValue(nodeId: string, key: string, value: number): number {
    typeValueAt(`driven-value-${nodeId}-${key}`, value)
    return sliderValue(nodeId, key)
}

/** A click on a slider's value text, the number typed, Enter: any slider row
 *  (a node's param row, or one in a panel the node opens). */
export function typeValueAt(valueTestID: string, value: number): void {
    panToShow(valueTestID)
    const r = getRect(valueTestID)
    pointerSequence([{ type: "down", x: r.x + r.width / 2, y: r.y + r.height / 2 }])
    pointerSequence([{ type: "up", x: r.x + r.width / 2, y: r.y + r.height / 2 }])
    advanceFrames(2)
    // A slider row opens its own field; a bar opens the number field.
    const edit = ["node-slider-edit", "number-control-edit"].find(id => elementExists(id))
    expect(`${valueTestID}: ${edit ? "an edit field" : "none"}`).toBe(`${valueTestID}: an edit field`)
    typeInto(edit!, String(value))
    pressKey("Enter", "Enter")
    advanceFrames(1)
}

/** The band a ring's picture lights along the row through its middle, right
 *  of centre: where it starts and ends, 0..1 of the width. */
export function ringBand(p: Pixels): { inner: number; outer: number } {
    const y = Math.floor(p.height / 2)
    let inner = -1, outer = -1
    for (let x = Math.floor(p.width / 2); x < p.width; x++) {
        const c = p.at(x, y)
        // White on opaque black (a Shape), or on clear: the light is what counts.
        const lit = c.r > 128 && (c.a ?? 255) > 128
        if (lit && inner < 0) inner = x
        if (lit) outer = x
    }
    return { inner: inner / p.width, outer: outer / p.width }
}

/** A click near a node's top edge, clear of its controls (a click on its
 *  middle can land on a menu or a curve), unless it is already selected. */
export function selectByTop(nodeId: string): void {
    if (getNodeGraphDebugState().selectedNodeIds.includes(nodeId)) return
    const r = getRect(`node-${nodeId}`)
    pointerSequence([{ type: "down", x: r.x + r.width / 2, y: r.y + 6 }, { type: "up", x: r.x + r.width / 2, y: r.y + 6 }])
    advanceFrames(1)
    expect(getNodeGraphDebugState().selectedNodeIds).toEqual([nodeId])
}

/** A press on a node's button. A tall node can land with the button under
 *  the window's edge (#1352): first F, as Getting Started's
 *  shortcuts table says, centres the selected node. */
export async function pressButton(nodeId: string, key: string): Promise<void> {
    const id = `param-button-${nodeId}-${key}`
    // The window, not the board element: the board runs past its edge.
    const size = (magerie.snapshotElementTree() as { rect: { w: number; h: number } } | null)?.rect ?? { w: 1280, h: 800 }
    const onScreen = (b: { x: number; y: number; width: number; height: number }) => b.y >= 0 && b.y + b.height <= size.h && b.x >= 0 && b.x + b.width <= size.w
    if (!onScreen(getRect(id))) {
        selectByTop(nodeId)
        magerie.setFocusByTestId("node-graph")
        pressKey("f", "KeyF")
        // The view glides there on the wall clock.
        await settle(`${id} inside the window`, () => {
            advanceFrames(1)
            return onScreen(getRect(id))
        })
    }
    click(id)
    advanceFrames(1)
}

/** The save dialog answering with its proposed name in `dir`, and the alerts
 *  any press raised, each answered with its first button (Overwrite, OK):
 *  what a person who takes what the app offers sees. */
export function stubSaves(dir: string): { asks: string[]; alerts: string[] } {
    const asks: string[] = [], alerts: string[] = []
    stubNative(magerie.dialog, "showSaveDialog", ((o: { defaultName?: string }, cb: (p: string) => void) => {
        asks.push(o.defaultName ?? "")
        cb(magerie.fs.join(dir, o.defaultName ?? "untitled.png"))
    }) as typeof magerie.dialog.showSaveDialog)
    stubNative(magerie.dialog, "showAlert", ((o: { title: string; message?: string }, cb?: (index?: number) => void) => {
        alerts.push(`${o.title}: ${o.message ?? ""}`)
        cb?.(0)
    }) as typeof magerie.dialog.showAlert)
    return { asks, alerts }
}

/** The file an Export wrote, as an image viewer opens it: its first bytes
 *  name the format, and the GPU's own decoder reads the picture. */
export async function readSaved(path: string): Promise<{ format: "png" | "jpeg" | "other"; pixels: Pixels }> {
    await settle(`${path} written`, () => magerie.fs.exists(path))
    const read = magerie.fs.readFileBuffer(path)
    if (!read.ok) throw new Error(`${path}: ${read.error.message}`)
    const head = new Uint8Array(read.value, 0, 4)
    const format = head[0] === 0x89 && head[1] === 0x50 ? "png" : head[0] === 0xFF && head[1] === 0xD8 ? "jpeg" : "other"
    const img = magerie.gpu!.loadImageFromBytes(read.value)
    if (!img) throw new Error(`${path}: the decoder read no picture`)
    try {
        return { format, pixels: readTexture(img.textureId) }
    } finally {
        magerie.gpu!.releaseTexture(img.textureId)
    }
}

/** The largest per-channel mean difference between two pictures of one
 *  size, sampled every 4th pixel. */
export function meanDiff(a: Pixels, b: Pixels): number {
    expect(`${a.width}x${a.height}`).toBe(`${b.width}x${b.height}`)
    const sum = { r: 0, g: 0, b: 0, a: 0 }
    let n = 0
    for (let y = 0; y < a.height; y += 4) {
        for (let x = 0; x < a.width; x += 4) {
            const p = a.at(x, y), q = b.at(x, y)
            sum.r += Math.abs(p.r - q.r); sum.g += Math.abs(p.g - q.g); sum.b += Math.abs(p.b - q.b); sum.a += Math.abs((p.a ?? 255) - (q.a ?? 255))
            n++
        }
    }
    return Math.max(sum.r, sum.g, sum.b, sum.a) / n
}

/** A fresh folder for one test's saves, made: a scratch folder in the
 *  checkout, since the MCP write guard refuses %TEMP% (under AppData) on
 *  Windows for anything but an image. */
export function saveFolder(tag: string): string {
    const dir = scratchFolder(`recipe-${tag}`)
    const mk = magerie.fs.mkdir(dir, true)
    if (!mk.ok) throw new Error(`saveFolder("${tag}"): could not make ${dir}: ${mk.error.message}`)
    return dir
}

/** Deletes a save folder and what is in it, or throws naming what is left. */
export function removeFolder(dir: string): void {
    removeScratchFolder(dir)
}
