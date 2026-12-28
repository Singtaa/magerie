// A file or node dropped on the board (#926 A10 steps 7-2e, 7-2f): an SVG or
// a Lottie lands in the Frame under the drop, or in a new Frame sized from
// the file; an image file, or an image node alt-dropped, onto a Frame becomes
// a member. The Frame port's drops (frameBoardPort.ts) are how the file drop
// (useGraphFileDrop), the node drop (useInstanceLifecycle) and a paste of SVG
// markup or Lottie JSON (usePasteNodes, #1090) ask for it.

import { createGraphNode } from "../nodeFactory"
import { generateGuid } from "../../graph-model"
import type { FrameImageElement, FrameImageSource, GraphNode, VectorGroup, VectorPath } from "../../graph-model"
import { importSvg, describeSvgImportLoss, transformPath, transformAnchors } from "../../vector"
import type { SvgImportResult } from "../../vector"
import { importLottie, parseLottieSource, describeLottieImportLoss, scaleKeyTracks } from "../../lottie"
import type { LottieImportResult } from "../../lottie"
import { MAX_FRAME_OUTPUT_DIM } from "../../nodes/io/vectorFrame"
import { findFrameAtPoint } from "./vectorFrameCapture"
import type { FrameImageDrop } from "./types"

/** Longest on-board side a dropped SVG lands at; its pixel size becomes the
 *  frame's output resolution instead. */
const SVG_IMPORT_DISPLAY_SIDE = 1024

/**
 * Lands:
 *   - onto a Frame: members of it, fit to half its short side, centred
 *   - otherwise: a new Frame sized to the SVG
 * Members go into the accumulators; the returned node joins the addNodes
 * batch. A parse failure toasts and returns null.
 */
export function importSvgDrop(
    path: string,
    dropX: number,
    dropY: number,
    intoPaths: VectorPath[],
    intoGroups: VectorGroup[],
    nodes: readonly GraphNode[],
): GraphNode | null {
    const fileName = path.split(/[\\/]/).pop() ?? "vector"
    const text = magerie.fs.readFile(path)
    if (!text.ok) {
        console.warn(`[NodeGraph] SVG import failed for ${path}: Could not read the file`)
        if (magerie.progress) magerie.progress.fail(magerie.progress.start(`Importing ${fileName}`, 100), "Could not read the file")
        return null
    }
    return importSvgMarkup(text.value, fileName, dropX, dropY, intoPaths, intoGroups, nodes, { toastFailure: true })
}

/**
 * SVG markup, from a file or a paste: lands like importSvgDrop. Null with no
 * members when it did not parse or held no shapes (a toast only with
 * `toastFailure`: a paste falls through to text instead); null WITH members
 * when they went into the Frame under the point.
 */
export function importSvgMarkup(
    markup: string,
    sourceName: string,
    dropX: number,
    dropY: number,
    intoPaths: VectorPath[],
    intoGroups: VectorGroup[],
    nodes: readonly GraphNode[],
    options: { toastFailure: boolean },
): GraphNode | null {
    const fileName = sourceName
    const failed = (message: string): null => {
        console.warn(`[NodeGraph] SVG import failed for ${sourceName}: ${message}`)
        if (options.toastFailure && magerie.progress) {
            const pid = magerie.progress.start(`Importing ${fileName}`, 100)
            magerie.progress.fail(pid, message)
        }
        return null
    }

    const targetFrameId = findFrameAtPoint(nodes, dropX, dropY)
    const node = targetFrameId ? null : createGraphNode({ type: "vectorFrame", x: dropX, y: dropY })
    const frameId = node ? node.id : targetFrameId ?? undefined

    let result: SvgImportResult
    try {
        result = importSvg(markup, { newId: generateGuid, frameId })
    } catch (err) {
        return failed(err instanceof Error ? err.message : "Not an SVG document")
    }
    if (result.paths.length === 0) return failed("No vector shapes found in the file")

    // The parser places the SVG's (0,0) at the world origin at 1:1.
    let scale = 1
    let originX: number
    let originY: number
    if (!node) {
        const frame = nodes.find(n => n.id === targetFrameId)
        const maxSide = Math.min(frame?.width ?? 512, frame?.height ?? 512) * 0.5
        scale = Math.min(1, maxSide / Math.max(result.width, result.height, 1))
        originX = dropX - (result.width * scale) / 2
        originY = dropY - (result.height * scale) / 2
    } else {
        // The SVG's pixel size is the OUTPUT resolution; the on-board size
        // is capped so a 4000 px poster lands workable.
        const nativeW = Math.max(1, Math.round(result.width))
        const nativeH = Math.max(1, Math.round(result.height))
        const longest = Math.max(nativeW, nativeH)
        scale = longest > SVG_IMPORT_DISPLAY_SIDE ? SVG_IMPORT_DISPLAY_SIDE / longest : 1
        const w = Math.max(32, Math.round(nativeW * scale))
        const h = Math.max(32, Math.round(nativeH * scale))
        node.x = Math.round(dropX - w / 2)
        node.y = Math.round(dropY - h / 2)
        node.width = w
        node.height = h
        node.params = {
            ...node.params,
            width: w,
            height: h,
            outputWidth: Math.min(MAX_FRAME_OUTPUT_DIM, nativeW),
            outputHeight: Math.min(MAX_FRAME_OUTPUT_DIM, nativeH),
        }
        originX = node.x
        originY = node.y
    }
    const t = { pivot: { x: 0, y: 0 }, translate: { x: originX, y: originY }, scale: { x: scale, y: scale }, rotation: 0 }
    for (const p of result.paths) {
        const placed = transformPath(p, t)
        if (scale !== 1) {
            placed.style = {
                ...placed.style,
                strokeWidth: placed.style.strokeWidth * scale,
                ...(placed.style.strokeDasharray ? { strokeDasharray: placed.style.strokeDasharray.map(n => n * scale) } : {}),
            }
        }
        intoPaths.push(placed)
    }
    // Group masks are geometry in the paths' space: they take the SAME
    // placement, or they clip away from the art.
    for (const g of result.groups) {
        intoGroups.push(g.masks
            ? { ...g, masks: g.masks.map(mk => ({ ...mk, anchors: transformAnchors(mk.anchors, t) })) }
            : g)
    }

    if (result.lossy && magerie.progress) {
        // The toast says what did not survive.
        const note = describeSvgImportLoss(result.stats)
        const pid = magerie.progress.start(`${fileName}: ${note}`, 1)
        magerie.progress.done(pid)
    }
    return node
}

/**
 * A NEW Frame in Keyframes mode, sized like an SVG drop. Onto a Frame the
 * geometry lands like an SVG and the animation is dropped with a note.
 */
export function importLottieDrop(
    path: string,
    dropX: number,
    dropY: number,
    intoPaths: VectorPath[],
    intoGroups: VectorGroup[],
    nodes: readonly GraphNode[],
): GraphNode | null {
    const fileName = path.split(/[\\/]/).pop() ?? "animation"
    const unreadable = (): null => {
        console.warn(`[NodeGraph] Lottie import failed for ${path}: Could not read the file`)
        if (magerie.progress) magerie.progress.fail(magerie.progress.start(`Importing ${fileName}`, 100), "Could not read the file")
        return null
    }
    // .json reads as native text: the JS UTF-8 decoder took 27 s on 2 MB.
    let source: string | Uint8Array
    if (/\.lottie$/i.test(fileName)) {
        const bytes = magerie.fs.readFileBuffer(path)
        if (!bytes.ok) return unreadable()
        source = new Uint8Array(bytes.value)
    } else {
        const text = magerie.fs.readFile(path)
        if (!text.ok) return unreadable()
        source = text.value
    }
    return importLottieSource(source, fileName, dropX, dropY, intoPaths, intoGroups, nodes, { toastFailure: true })
}

/**
 * A Lottie's JSON (or a dotLottie's bytes), from a file or a paste: lands
 * like importLottieDrop. Null with no members when it failed (a toast only
 * with `toastFailure`: a paste falls through to text instead).
 */
export function importLottieSource(
    source: string | Uint8Array,
    sourceName: string,
    dropX: number,
    dropY: number,
    intoPaths: VectorPath[],
    intoGroups: VectorGroup[],
    nodes: readonly GraphNode[],
    options: { toastFailure: boolean },
): GraphNode | null {
    const fileName = sourceName
    const failed = (message: string): null => {
        console.warn(`[NodeGraph] Lottie import failed for ${sourceName}: ${message}`)
        if (options.toastFailure && magerie.progress) {
            const pid = magerie.progress.start(`Importing ${fileName}`, 100)
            magerie.progress.fail(pid, message)
        }
        return null
    }

    const targetFrameId = findFrameAtPoint(nodes, dropX, dropY)
    const node = targetFrameId ? null : createGraphNode({ type: "vectorFrame", x: dropX, y: dropY })
    const frameId = node ? node.id : targetFrameId ?? undefined

    let result: LottieImportResult
    try {
        result = importLottie(parseLottieSource(source), { newId: generateGuid, frameId })
    } catch (err) {
        return failed(err instanceof Error ? err.message : "Not a Lottie file")
    }
    if (result.paths.length === 0) return failed("No vector shapes found in the file")

    let scale = 1
    let originX: number
    let originY: number
    let note = result.lossy ? describeLottieImportLoss(result.stats) : ""
    if (!node) {
        const frame = nodes.find(n => n.id === targetFrameId)
        const maxSide = Math.min(frame?.width ?? 512, frame?.height ?? 512) * 0.5
        scale = Math.min(1, maxSide / Math.max(result.width, result.height, 1))
        originX = dropX - (result.width * scale) / 2
        originY = dropY - (result.height * scale) / 2
        note = [note, "animation dropped (dropped onto an existing Frame)"].filter(Boolean).join("; ")
    } else {
        const nativeW = Math.max(1, Math.round(result.width))
        const nativeH = Math.max(1, Math.round(result.height))
        const longest = Math.max(nativeW, nativeH)
        scale = longest > SVG_IMPORT_DISPLAY_SIDE ? SVG_IMPORT_DISPLAY_SIDE / longest : 1
        const w = Math.max(32, Math.round(nativeW * scale))
        const h = Math.max(32, Math.round(nativeH * scale))
        node.x = Math.round(dropX - w / 2)
        node.y = Math.round(dropY - h / 2)
        node.width = w
        node.height = h
        scaleKeyTracks(result.tracks, scale)
        node.params = {
            ...node.params,
            width: w, height: h,
            outputWidth: Math.min(MAX_FRAME_OUTPUT_DIM, nativeW),
            outputHeight: Math.min(MAX_FRAME_OUTPUT_DIM, nativeH),
            animationMode: "keyframes",
            keyframes: { fps: result.fps, duration: result.duration > 0 ? result.duration : undefined, loop: true, playhead: 0, tracks: result.tracks },
        }
        originX = node.x
        originY = node.y
    }
    const t = { pivot: { x: 0, y: 0 }, translate: { x: originX, y: originY }, scale: { x: scale, y: scale }, rotation: 0 }
    for (const p of result.paths) {
        const placed = transformPath(p, t)
        if (scale !== 1) {
            placed.style = {
                ...placed.style,
                strokeWidth: placed.style.strokeWidth * scale,
                ...(placed.style.strokeDasharray ? { strokeDasharray: placed.style.strokeDasharray.map(n => n * scale) } : {}),
            }
        }
        intoPaths.push(placed)
    }
    // A kept precomp's rest transform is Frame-local (#995): it takes the
    // same placement, about the Frame the drop lands in (the tracks are
    // scaled above; a new Frame starts at the placement's origin).
    const host = node ?? nodes.find(n => n.id === targetFrameId)
    const ox = originX - (host?.x ?? 0), oy = originY - (host?.y ?? 0)
    const placeRest = (g: VectorGroup): VectorGroup => g.transform ? {
        ...g,
        transform: {
            ...g.transform,
            pivot: { x: ox + g.transform.pivot.x * scale, y: oy + g.transform.pivot.y * scale },
            translate: { x: g.transform.translate.x * scale, y: g.transform.translate.y * scale },
        },
    } : g
    // As in importSvgDrop: masks take the same placement.
    for (const g of result.groups) {
        intoGroups.push(placeRest(g.masks
            ? { ...g, masks: g.masks.map(mk => ({ ...mk, anchors: transformAnchors(mk.anchors, t) })) }
            : g))
    }
    if (note && magerie.progress) {
        const pid = magerie.progress.start(`${fileName}: ${note}`, 1)
        magerie.progress.done(pid)
    }
    return node
}

/** An image file dropped onto a Frame: a member fit to half the Frame's short
 *  side, centred on the drop. False when no Frame is under the drop or the
 *  image members are not up. */
export function placeImageDrop(
    drop: FrameImageDrop | null,
    source: FrameImageSource,
    dims: { width: number; height: number } | undefined,
    dropX: number,
    dropY: number,
    nodes: readonly GraphNode[],
): boolean {
    const frameId = drop ? findFrameAtPoint(nodes, dropX, dropY) : null
    if (!drop || !frameId) return false
    const natW = dims && dims.width > 0 ? dims.width : 256
    const natH = dims && dims.height > 0 ? dims.height : 256
    drop.add(fitImageMember(frameId, source, natW, natH, dropX, dropY, nodes))
    return true
}

/** An image node alt-dropped onto a Frame. COPY: the pixels go into an
 *  embedded asset and the member is self-contained, so the source can be
 *  deleted freely. True whenever a Frame took the drop, also when the node
 *  had no pixels to copy (a warning, nothing placed). */
export function placeNodeImageDrop(
    drop: FrameImageDrop | null,
    sourceNode: GraphNode,
    dropX: number,
    dropY: number,
    nodes: readonly GraphNode[],
): boolean {
    const frameId = drop ? findFrameAtPoint(nodes, dropX, dropY) : null
    if (!drop || !frameId) return false
    const snap = drop.snapshot(sourceNode.instanceOf ?? sourceNode.id)
    if (!snap) {
        if (typeof console !== "undefined") console.warn("[Frame] alt-drop: source node has no pixels to copy")
        return true
    }
    const sp = sourceNode.params as Record<string, unknown> | undefined
    const natW = snap.natW || (sp?.canvasWidth as number) || sourceNode.width || 256
    const natH = snap.natH || (sp?.canvasHeight as number) || sourceNode.height || 256
    drop.add(fitImageMember(frameId, snap.source, natW, natH, dropX, dropY, nodes))
    return true
}

function fitImageMember(
    frameId: string,
    source: FrameImageSource,
    natW: number,
    natH: number,
    cx: number,
    cy: number,
    nodes: readonly GraphNode[],
): FrameImageElement {
    const frame = nodes.find(n => n.id === frameId)
    const maxSide = Math.min(frame?.width ?? 512, frame?.height ?? 512) * 0.5
    const scale = Math.min(1, maxSide / Math.max(natW, natH))
    const w = Math.max(8, natW * scale)
    const h = Math.max(8, natH * scale)
    return { id: generateGuid(), frameId, x: cx - w / 2, y: cy - h / 2, width: w, height: h, source }
}
