// Agent strokes: validation, per-stroke settings and the canvas-pixel →
// container mapping. Out of createContext for its max-lines cap.
//
// Coordinate chain (the inverse of where a dab lands): canvas px → node-local
// via the contain transform (local = offset + tex·scale; never-upscale cap)
// → world via node position + forward rotation about the node center (the
// inverse of dabOverlapsNode) → container via the viewport (screen = world ·
// scale + offset). The contain numbers come from bridge.getPaintTarget, built
// with the SAME helpers the stamp plan uses, so the mapping cannot drift from
// where dabs land.

import type { Graph } from "../graph-model"
import { NODE_WIDTH, NODE_HEIGHT } from "../graph-model"
import type { GraphCommandBridge } from "../node-graph"
import { isImageUpstreamDriven, isInImagePortId } from "../node-graph"
import type { BrushSettings } from "../brush"
import { makeDefaultPaintToolSettings, parseEyedropperHex } from "../paint-tool-contract"
import { buildPolygonFillPolylines, countFillPoints } from "./paintFill"
import type { PaintRequest, PaintResult, PaintStroke, PaintStrokePoint } from "./types"

/** Total points in one INSTANT call, fill expansion included: it runs
 *  synchronously on the main thread, so an unbounded batch would freeze the
 *  editor. */
export const MAX_PAINT_POINTS = 2000

/** The agent's own INPUT points (polyline points, polygon vertices, one per
 *  flood) in one PACED call. Pacing spreads strokes over frames, so only the
 *  up-front validation and fill expansion run in one go. Measured: a
 *  7,415-point batch of traced fills was refused and the agent re-sent 904
 *  fills over 24 calls. */
export const MAX_PACED_INPUT_POINTS = 10000

/** Polyline points and polygon vertices, one per flood. */
function countInputPoints(strokes: readonly PaintStroke[]): number {
    let n = 0
    for (const s of strokes) {
        if (!s) continue
        if (s.flood) n += 1
        else if (Array.isArray(s.points)) n += s.points.length
    }
    return n
}

/** refs.pipeline.encodeThumbnail's shape; absent in headless test refs. */
export type PaintThumbnailEncoder = (textureId: string, width: number, height: number, maxSize: number) => { base64: string; mime: string } | undefined

type PaintTool = "brush" | "eraser" | "smudge"

/** Call-level values overridden by the stroke's own fields, so a
 *  multi-color drawing fits in one call. An error string on an invalid tool or
 *  color, so the caller fails BEFORE any paint lands. */
function buildStrokeSettings(
    req: PaintRequest,
    stroke: PaintStroke,
    containScale: number,
    viewportScale: number,
): { settings: BrushSettings; sizeCanvasPx: number } | { error: string } {
    const tool = (stroke.tool ?? req.tool ?? "brush") as PaintTool
    if (tool !== "brush" && tool !== "eraser" && tool !== "smudge") {
        return { error: `Unsupported tool "${String(tool)}" (v1: brush, eraser, smudge).` }
    }
    const rawColor = stroke.color ?? req.color
    const color = rawColor !== undefined ? parseEyedropperHex(rawColor) : null
    if (rawColor !== undefined && !color) {
        return { error: `Invalid color "${String(rawColor)}" (expected "#rrggbb").` }
    }
    // Size is authored in SCREEN px (beginStroke divides by the viewport
    // scale; the stamp plan by the contain scale), so a canvas-pixel radius
    // maps through both.
    const defaults = makeDefaultPaintToolSettings()[tool]
    const size = stroke.size ?? req.size
    const opacity = stroke.opacity ?? req.opacity
    const spacing = stroke.spacing ?? req.spacing
    const sizeCanvasPx = typeof size === "number" && Number.isFinite(size) && size > 0 ? size : defaults.size
    return {
        sizeCanvasPx,
        settings: {
            ...defaults,
            size: sizeCanvasPx * containScale * viewportScale,
            // 1-Euro smoothing tames jittery HUMAN input; on sparse agent
            // polylines (a 5-point square) it collapses the path onto the first
            // sample and one dab lands. Agent coordinates are exact; Catmull-Rom
            // still interpolates dabs between points.
            smoothing: 0,
            ...(color ? { color } : {}),
            ...(typeof opacity === "number" && Number.isFinite(opacity) ? { opacity: Math.max(0, Math.min(1, opacity)) } : {}),
            ...(typeof spacing === "number" && Number.isFinite(spacing) && spacing > 0 ? { spacing } : {}),
        },
    }
}

/** Built and fully validated before anything paints. `groupId` marks engine
 *  strokes of ONE logical operation (a polygon fill: outline + scan lines +
 *  budget chunks), folded into one undo entry via the bridge's paint group. */
type PaintOp =
    | { kind: "stroke"; polyline: readonly PaintStrokePoint[]; settings: BrushSettings; groupId?: number; logical: number }
    | { kind: "flood"; x: number; y: number; color: { r: number; g: number; b: number }; threshold: number; logical: number }

/** Strokes draw over frames, as a pen's do. Speed is canvas px per second
 *  along the path; the floor keeps a short dab reading as drawn. A fill's scan
 *  lines share ONE logical stroke's time, so it sweeps rather than paying the
 *  floor per line. */
export const DEFAULT_PAINT_SPEED = 1200
export const MIN_STROKE_SECONDS = 0.15

/** Test and headless refs wire no `schedule`, so their calls stay instant. */
export interface PaintPacing {
    schedule: (cb: () => void) => void
    /** Milliseconds; tests drive the clock. */
    now: () => number
    /** Canvas px per second. */
    speed: number
    /** The user is mid-gesture anywhere in the window (the native
     *  pointer-capture flag), polled each frame: the catch-all for presses that
     *  never reach the board's or a node's pointer-down (a design-tool layer, a
     *  panel slider). Agent strokes never capture. A board pan captures too; the
     *  call asks bridge.isViewGestureActive and keeps drawing through it. */
    userActive?: () => boolean
}

/** Sparse input with LONG segments loses its interpolated dabs at commit (a
 *  5-point square drew its corners and dropped its edges; the same path
 *  sampled densely painted fine), so polylines are resampled. The extra points
 *  are free: the engine interpolates dabs between them either way. */
const MAX_SEGMENT_PX = 8

/** Lerps pressure/tilt across inserted points. */
export function densifyPolyline(polyline: readonly PaintStrokePoint[]): PaintStrokePoint[] {
    if (polyline.length < 2) return [...polyline]
    const out: PaintStrokePoint[] = [polyline[0]]
    for (let i = 1; i < polyline.length; i++) {
        const a = polyline[i - 1]
        const b = polyline[i]
        const dist = Math.hypot(b.x - a.x, b.y - a.y)
        const steps = Math.ceil(dist / MAX_SEGMENT_PX)
        for (let k = 1; k <= steps; k++) {
            const t = k / steps
            const lerp = (u: number | undefined, v: number | undefined, d: number) =>
                (u ?? d) + ((v ?? d) - (u ?? d)) * t
            out.push({
                x: a.x + (b.x - a.x) * t,
                y: a.y + (b.y - a.y) * t,
                pressure: lerp(a.pressure, b.pressure, 0.5),
                ...(a.tiltX !== undefined || b.tiltX !== undefined ? { tiltX: lerp(a.tiltX, b.tiltX, 0) } : {}),
                ...(a.tiltY !== undefined || b.tiltY !== undefined ? { tiltY: lerp(a.tiltY, b.tiltY, 0) } : {}),
            })
        }
    }
    return out
}

/** Synchronous without pacing; with it, resolves after the last stroke. */
export function executePaintRequest(graph: Graph, bridge: GraphCommandBridge | null, req: PaintRequest, encodeThumbnail?: PaintThumbnailEncoder): PaintResult
export function executePaintRequest(graph: Graph, bridge: GraphCommandBridge | null, req: PaintRequest, encodeThumbnail: PaintThumbnailEncoder | undefined, pacing: PaintPacing | undefined): PaintResult | Promise<PaintResult>
export function executePaintRequest(
    graph: Graph,
    bridge: GraphCommandBridge | null,
    req: PaintRequest,
    encodeThumbnail?: PaintThumbnailEncoder,
    pacing?: PaintPacing,
): PaintResult | Promise<PaintResult> {
    if (!bridge) return { ok: false, error: "No graph bridge available (no board mounted)." }
    // It drives the LIVE NodeGraph, so it targets the level the user is
    // viewing.
    const node = graph.nodes.find(n => n.id === req.nodeId)
    if (!node) return { ok: false, error: `Node not found on the user's current level: ${req.nodeId}` }
    // A Flipbook's strokes land on its active frame; `frame` switches
    // frames or adds one first.
    const isFlipbook = node.type === "flipbook"
    if (node.type !== "image" && !isFlipbook) {
        return { ok: false, error: `Node "${req.nodeId}" is type "${node.type}"; paint targets Image and Flipbook nodes.` }
    }
    if (node.instanceOf) {
        const kind = isFlipbook ? "a Flipbook" : "an Image"
        return { ok: false, error: `Node "${req.nodeId}" is an instance of ${kind}; instances do not paint. Paint its source, "${node.instanceOf}". Nothing was painted.` }
    }
    // The board's own rule (usePainting's paintable set): an Image fed by a
    // wire into its Image input shows that picture, not its canvas, so a
    // stroke there would land where nothing shows.
    if (isImageUpstreamDriven(node, graph.connections)) {
        const feed = graph.connections.find(c => c.toNodeId === node.id && isInImagePortId(c.toPortId))
        const from = graph.nodes.find(n => n.id === feed?.fromNodeId)
        const name = from ? `"${from.label || from.id}"` : "another node"
        return {
            ok: false,
            error: `Node "${req.nodeId}" shows the picture wired into its Image input from ${name}, so a stroke on it would not show, ` +
                `and the board does not paint it either. Paint an Image node with nothing wired into its Image input, or remove that wire first ` +
                `(graph_action removeConnections, connection "${feed?.id ?? "?"}"). Nothing was painted.`,
        }
    }
    if (req.frame !== undefined) {
        if (!isFlipbook) return { ok: false, error: `frame applies to Flipbook nodes; "${req.nodeId}" is type "${node.type}".` }
        if (req.frame !== "new" && !(typeof req.frame === "number" && Number.isInteger(req.frame) && req.frame >= 0)) {
            return { ok: false, error: `frame must be "new" or a 0-based frame index, not ${JSON.stringify(req.frame)}.` }
        }
        if (!bridge.selectPaintFrame) return { ok: false, error: "This board cannot switch Flipbook frames." }
    }
    if (bridge.isStroking()) return { ok: false, error: "A stroke is already in progress (the user is painting). Retry when idle." }
    const target = bridge.getPaintTarget(req.nodeId)
    if (!target) return { ok: false, error: "Node has no paintable texture." }

    const strokes = req.strokes
    if (!Array.isArray(strokes) || strokes.length === 0) {
        return { ok: false, error: "strokes must be a non-empty array of { points } objects (inline, or in strokesFile)." }
    }
    // Checked before any expansion: a call far over the cap is refused
    // cheaply.
    const inputPoints = countInputPoints(strokes)
    if (pacing && inputPoints > MAX_PACED_INPUT_POINTS) {
        return { ok: false, error: `Too many points: ${inputPoints} (max ${MAX_PACED_INPUT_POINTS} of your own points per live call). Split into multiple paint calls.` }
    }
    const vp = bridge.getViewport()
    // Validate EVERYTHING up front (points, settings, fill polygons, flood
    // seeds), so an invalid op fails the call before any paint lands.
    let totalPoints = 0
    // A fill's paced time is its OUTLINE's, not its zigzag scan path's:
    // paced along the scan path a sky-sized fill took ~30 s.
    const fillPaceLength = new Map<number, number>()
    const ops: PaintOp[] = []
    for (let i = 0; i < strokes.length; i++) {
        const s = strokes[i]
        if (!s) return { ok: false, error: `Stroke ${i}: not an object.` }

        if (s.flood) {
            if (isFlipbook) {
                return { ok: false, error: `Stroke ${i}: flood fill works on Image nodes. On a Flipbook frame, fill a region with fill: true and its outline as points.` }
            }
            if (s.fill || s.points) {
                return { ok: false, error: `Stroke ${i}: flood is its own operation - no points/fill alongside it.` }
            }
            if (typeof s.flood.x !== "number" || typeof s.flood.y !== "number" || !Number.isFinite(s.flood.x) || !Number.isFinite(s.flood.y)) {
                return { ok: false, error: `Stroke ${i}: flood needs finite numeric x/y (canvas pixels).` }
            }
            const rawColor = s.color ?? req.color
            const color = rawColor !== undefined ? parseEyedropperHex(rawColor) : null
            if (!color) {
                return { ok: false, error: `Stroke ${i}: flood requires a color ("#rrggbb").` }
            }
            const threshold = typeof s.threshold === "number" && Number.isFinite(s.threshold)
                ? Math.max(0, Math.min(1, s.threshold))
                : 0.15
            ops.push({ kind: "flood", x: s.flood.x, y: s.flood.y, color, threshold, logical: i })
            totalPoints += 1
            continue
        }

        if (!Array.isArray(s.points) || s.points.length === 0) {
            return { ok: false, error: `Stroke ${i}: needs a non-empty points array.` }
        }
        for (const p of s.points) {
            if (typeof p?.x !== "number" || typeof p?.y !== "number" || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
                return { ok: false, error: `Stroke ${i}: points need finite numeric x/y (canvas pixels).` }
            }
        }
        const built = buildStrokeSettings(req, s, target.scale, vp.scale)
        if ("error" in built) return { ok: false, error: `Stroke ${i}: ${built.error}` }

        if (s.fill) {
            if (s.points.length < 3) {
                return { ok: false, error: `Stroke ${i}: fill needs a closed polygon (3+ points).` }
            }
            // Uniform coverage: fills disable per-dab variation (pressure
            // dynamics, jitter, smoothing), which produces banding here, not
            // character.
            const fillSettings: BrushSettings = { ...built.settings, dynamics: undefined, jitterLateral: 0, smoothing: 0 }
            const polylines = buildPolygonFillPolylines(s.points, built.sizeCanvasPx)
            if (polylines.length === 0) {
                return { ok: false, error: `Stroke ${i}: fill polygon is degenerate (no vertical extent).` }
            }
            for (const line of polylines) {
                ops.push({ kind: "stroke", polyline: densifyPolyline(line), settings: fillSettings, groupId: i, logical: i })
            }
            totalPoints += countFillPoints(polylines)
            fillPaceLength.set(i, polygonPerimeter(s.points))
            continue
        }

        ops.push({ kind: "stroke", polyline: densifyPolyline(s.points), settings: built.settings, logical: i })
        totalPoints += s.points.length
    }
    if (!pacing && totalPoints > MAX_PAINT_POINTS) {
        return { ok: false, error: `Too many points: ${totalPoints} (max ${MAX_PAINT_POINTS} per instant call, fill expansion included). Split into multiple paint calls, or paint live (pace "live", the default in the app), which counts only your own points (max ${MAX_PACED_INPUT_POINTS}).` }
    }

    const nodeW = node.width ?? NODE_WIDTH
    const nodeH = node.height ?? NODE_HEIGHT
    const rot = node.rotation ?? 0
    const cosR = Math.cos(rot)
    const sinR = Math.sin(rot)
    // Read per call, not captured: a paced call spans frames, and the dab
    // must land where the canvas pixel is NOW (the engine maps with the
    // live viewport too).
    const toContainer = (texX: number, texY: number): { x: number; y: number } => {
        const v = bridge.getViewport()
        let lx = target.offsetX + texX * target.scale
        let ly = target.offsetY + texY * target.scale
        if (rot !== 0) {
            const dx = lx - nodeW / 2
            const dy = ly - nodeH / 2
            lx = nodeW / 2 + dx * cosR - dy * sinR
            ly = nodeH / 2 + dx * sinR + dy * cosR
        }
        return { x: (node.x + lx) * v.scale + v.x, y: (node.y + ly) * v.scale + v.y }
    }
    const pressureOf = (p: { pressure?: number }): number =>
        typeof p.pressure === "number" && Number.isFinite(p.pressure) ? Math.max(0, Math.min(1, p.pressure)) : 0.5

    // After validation, so a bad call never leaves a stray frame. A new
    // frame is one undo entry, a switch none (useFlipbookFrames).
    let frame: PaintResult["frame"]
    if (isFlipbook) {
        if (req.frame !== undefined && bridge.selectPaintFrame) {
            const sel = bridge.selectPaintFrame(req.nodeId, req.frame)
            if (!sel.ok) return { ok: false, error: sel.error }
            frame = { index: sel.index, count: sel.count, added: sel.added }
        } else {
            const p = (node.params ?? {}) as { frames?: unknown[]; activeFrame?: number }
            const count = Array.isArray(p.frames) ? p.frames.length : 1
            frame = { index: Math.max(0, Math.min(count - 1, p.activeFrame ?? 0)), count, added: false }
        }
    }
    const frameUndo = frame?.added ? 1 : 0

    const run: PaintRun = {
        fillPaceLength,
        bridge, ops, nodeId: req.nodeId, toContainer, pressureOf, viewportScale: () => bridge.getViewport().scale,
        finish: (extra) => finishPaintResult(bridge, req, strokes.length, totalPoints, target,
            { ...extra, undoEntries: extra.undoEntries + frameUndo, ...(frame ? { frame } : {}) }, encodeThumbnail),
    }
    return pacing ? runPaced(run, pacing, strokes.length) : runInstant(run)
}

interface PaintRun {
    bridge: GraphCommandBridge
    ops: PaintOp[]
    nodeId: string
    toContainer: (texX: number, texY: number) => { x: number; y: number }
    pressureOf: (p: { pressure?: number }) => number
    viewportScale: () => number
    /** Fills only: the outline length their paced time is measured on. */
    fillPaceLength: Map<number, number>
    finish: (extra: { undoEntries: number; paced?: boolean; interrupted?: boolean; landed?: number; durationMs?: number }) => PaintResult
}

/** Each run of same-groupId strokes (a fill, a long stroke split for the dab
 *  budget) becomes ONE undo entry: 500+ entries would flood the History
 *  scrubber. */
function makeGroupTracker(bridge: GraphCommandBridge) {
    let openGroup: number | null = null
    let undoEntries = 0
    return {
        get undoEntries() { return undoEntries },
        countEntry() { undoEntries++ },
        close() {
            if (openGroup === null) return
            // A group none of whose strokes touched a canvas appends nothing.
            if (bridge.endPaintGroup("Fill") > 0) undoEntries++
            openGroup = null
        },
        /** Close a group this op does not belong to; open its own. */
        enter(groupId: number | undefined) {
            if (openGroup !== null && groupId !== openGroup) this.close()
            if (groupId !== undefined && openGroup === null) {
                bridge.beginPaintGroup()
                openGroup = groupId
            }
        },
    }
}

type Groups = ReturnType<typeof makeGroupTracker>

/** An error result, or null when it landed. */
function runFlood(run: PaintRun, op: Extract<PaintOp, { kind: "flood" }>, groups: Groups): PaintResult | null {
    const r = run.bridge.floodFillPaint(run.nodeId, op.x, op.y, op.color, op.threshold)
    if (!r.ok) {
        return {
            ok: false, undoEntries: groups.undoEntries,
            error: `Flood fill failed: ${r.error ?? "unknown"}. ${groups.undoEntries} earlier operation(s) from this call already landed - undo_redo steps=${groups.undoEntries} reverts them.`,
        }
    }
    groups.countEntry()
    return null
}

function beginOp(run: PaintRun, op: Extract<PaintOp, { kind: "stroke" }>): void {
    const first = op.polyline[0]
    const c0 = run.toContainer(first.x, first.y)
    run.bridge.beginPaintStroke(c0.x, c0.y, run.pressureOf(first), run.viewportScale(), first.tiltX ?? 0, first.tiltY ?? 0, undefined, op.settings)
}

function feedPoint(run: PaintRun, p: PaintStrokePoint): void {
    const c = run.toContainer(p.x, p.y)
    run.bridge.continuePaintStroke(c.x, c.y, run.pressureOf(p), p.tiltX ?? 0, p.tiltY ?? 0)
}

/** endStroke drains every queued sample inside one dab batch, so the call
 *  lands in one frame. Tests and headless runs take this path. Validation ran
 *  up front, so a mid-run failure is environmental (GPU kernels): report what
 *  landed. */
function runInstant(run: PaintRun): PaintResult {
    const groups = makeGroupTracker(run.bridge)
    for (const op of run.ops) {
        groups.enter(op.kind === "stroke" ? op.groupId : undefined)
        if (op.kind === "flood") {
            const err = runFlood(run, op, groups)
            if (err) return err
            continue
        }
        beginOp(run, op)
        for (let j = 1; j < op.polyline.length; j++) feedPoint(run, op.polyline[j])
        // A stroke wholly off the canvas lands no dab and makes no entry.
        if (run.bridge.endPaintStroke() && op.groupId === undefined) groups.countEntry()
    }
    groups.close()
    return run.finish({ undoEntries: groups.undoEntries })
}

/** Canvas px. */
function polygonPerimeter(points: readonly PaintStrokePoint[]): number {
    let len = 0
    for (let i = 0; i < points.length; i++) {
        const a = points[i]
        const b = points[(i + 1) % points.length]
        len += Math.hypot(b.x - a.x, b.y - a.y)
    }
    return len
}

/** Canvas px. */
function arcLengths(polyline: readonly PaintStrokePoint[]): number[] {
    const out = [0]
    for (let i = 1; i < polyline.length; i++) {
        out.push(out[i - 1] + Math.hypot(polyline[i].x - polyline[i - 1].x, polyline[i].y - polyline[i - 1].y))
    }
    return out
}

/** Through the same begin / continue / end trio a pen drives.
 *  continueStroke only queues a sample; the app's per-frame stroke loop
 *  (usePainting) drains it and grows the stroke, so nothing here renders.
 *  Each LOGICAL stroke takes max(MIN_STROKE_SECONDS, length / speed); a fill
 *  measures its OUTLINE and spreads that time over its scan path. Floods stay
 *  instant. A user pointer-down on the board interrupts: the stroke in flight
 *  ends where it is (it lands, one undo entry) and the call resolves with
 *  `interrupted` and how many landed. */
function runPaced(run: PaintRun, pacing: PaintPacing, logicalCount: number): Promise<PaintResult> {
    const { bridge, ops } = run
    const groups = makeGroupTracker(bridge)
    const arcs = ops.map(op => (op.kind === "stroke" ? arcLengths(op.polyline) : [0]))
    // Per logical stroke: total length, each op's offset into it, duration.
    const logicalLen = new Map<number, number>()
    const opOffset: number[] = []
    for (let i = 0; i < ops.length; i++) {
        const before = logicalLen.get(ops[i].logical) ?? 0
        opOffset.push(before)
        logicalLen.set(ops[i].logical, before + arcs[i][arcs[i].length - 1])
    }
    const durationMs = (logical: number) =>
        Math.max(MIN_STROKE_SECONDS, (run.fillPaceLength.get(logical) ?? logicalLen.get(logical) ?? 0) / pacing.speed) * 1000

    const startedAt = pacing.now()
    let opIdx = 0
    let fed = 0              // points of ops[opIdx] already handed to the engine
    let inStroke = false     // ops[opIdx] has begun and not ended
    let logicalStart = -1    // start time of the logical stroke in flight
    let landed = 0
    let done = false

    return new Promise<PaintResult>((resolve) => {
        const settle = (result: PaintResult) => {
            if (done) return
            done = true
            bridge.setAgentPaintInterrupt?.(null)
            resolve(result)
        }
        const finishOk = (interrupted: boolean) => {
            groups.close()
            settle(run.finish({
                undoEntries: groups.undoEntries, paced: true, landed,
                durationMs: Math.round(pacing.now() - startedAt),
                ...(interrupted ? { interrupted: true } : {}),
            }))
        }
        /** True when `op` is the last op of its logical stroke. */
        const endsLogical = (i: number) => i + 1 >= ops.length || ops[i + 1].logical !== ops[i].logical

        // Runs synchronously inside the user's pointer-down, BEFORE their
        // stroke begins, so the agent's stroke is ended, not abandoned into
        // theirs.
        const interrupt = () => {
            if (done) return
            if (inStroke) {
                const touched = bridge.endPaintStroke()
                inStroke = false
                if (touched && (ops[opIdx] as { groupId?: number }).groupId === undefined) groups.countEntry()
                landed++
            }
            finishOk(true)
        }
        bridge.setAgentPaintInterrupt?.(interrupt)

        const frame = () => {
            if (done) return
            // A held pointer is a user edit unless it is a pan: following the
            // drawing is how a user watches it.
            if (pacing.userActive?.() && !bridge.isViewGestureActive?.()) { interrupt(); return }
            const now = pacing.now()
            while (opIdx < ops.length) {
                const op = ops[opIdx]
                if (op.kind === "flood") {
                    groups.enter(undefined)
                    const err = runFlood(run, op, groups)
                    if (err) { settle(err); return }
                    landed++
                    opIdx++
                    logicalStart = -1
                    continue
                }
                if (!inStroke) {
                    // A user stroke that began outside the board's pointer-down
                    // (none today) still wins.
                    if (bridge.isStroking()) { interrupt(); return }
                    groups.enter(op.groupId)
                    if (logicalStart < 0) logicalStart = now
                    beginOp(run, op)
                    inStroke = true
                    fed = 1
                }
                const arc = arcs[opIdx]
                const total = logicalLen.get(op.logical) ?? 0
                const t = Math.min(1, (now - logicalStart) / durationMs(op.logical))
                const reach = t * total - opOffset[opIdx]
                while (fed < op.polyline.length && (t >= 1 || arc[fed] <= reach)) {
                    feedPoint(run, op.polyline[fed])
                    fed++
                }
                // The floor, so a short dab still reads as drawn.
                const complete = fed >= op.polyline.length && (!endsLogical(opIdx) || t >= 1)
                if (!complete) break
                const touched = bridge.endPaintStroke()
                inStroke = false
                if (touched && op.groupId === undefined) groups.countEntry()
                if (endsLogical(opIdx)) {
                    landed++
                    logicalStart = -1
                    opIdx++
                    // The next logical stroke begins on the NEXT frame: a commit, a
                    // fill group's close and the next begin (stamp plans) cost a few
                    // ms each, ~13 ms per boundary on one frame in a 900-fill batch.
                    groups.close()
                    break
                }
                opIdx++
            }
            if (opIdx >= ops.length) { finishOk(false); return }
            pacing.schedule(frame)
        }
        frame()
    })
}

/** The thumbnail is of the LIVE composite, re-resolved AFTER the strokes:
 *  the first stroke on a node creates a session texture the cached pipeline
 *  output doesn't reference yet (thumbnails from it came back blank). */
function finishPaintResult(
    bridge: GraphCommandBridge,
    req: PaintRequest,
    strokeCount: number,
    totalPoints: number,
    target: { texW: number; texH: number },
    extra: { undoEntries: number; paced?: boolean; interrupted?: boolean; landed?: number; durationMs?: number; frame?: PaintResult["frame"] },
    encodeThumbnail?: PaintThumbnailEncoder,
): PaintResult {
    const result: PaintResult = { ok: true, strokes: strokeCount, points: totalPoints, texW: target.texW, texH: target.texH, ...extra }
    const post = bridge.getPaintTarget(req.nodeId)
    if (post?.texId) {
        result.textureId = post.texId
        const maxSize = typeof req.thumbnailSize === "number" ? req.thumbnailSize : 256
        if (maxSize > 0 && encodeThumbnail) {
            const thumb = encodeThumbnail(post.texId, post.texW, post.texH, maxSize)
            if (thumb) {
                result.thumbnail = thumb.base64
                result.thumbnailMime = thumb.mime
            }
        }
    }
    return result
}
