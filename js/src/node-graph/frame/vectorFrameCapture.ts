// Which Frame a vector path belongs to, by world position, and the frame
// members handed to the pipeline. Pure.

import type { GraphNode, VectorPath, VectorGroup, VectorGroupTransform, VectorAnchor, VectorPathStyle, VectorMaskMode, VectorBlendMode, FrameImageElement, TextObject, EllipseArc, Graph } from "../../graph-model"
import { VECTOR_BLEND_COMPOSITE, paintToSolid, setShadowTransientParamsProvider } from "../../graph-model"
import { vectorPathBounds, translateAnchors, paintToRamp } from "../../vector"
import type { GradientRampSpec } from "../../vector"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import { frameMembersInOrder } from "./vectorFrameTree"
import { groupTransformIsIdentity } from "../../pipeline-core"

/**
 * Paints flattened to colours at the graph -> pipeline boundary: the canvas2d
 * fallback takes a colour string, and it keeps the executor free of graph-model
 * types (like `blendComposite`).
 */
export type FrameMemberStyle = Omit<VectorPathStyle, "fill" | "stroke"> & {
    fill: string
    stroke: string
    /** Present for a gradient, which the raster draws as one; the colour is
     *  for the canvas2d fallback. */
    fillGradient?: GradientRampSpec
    strokeGradient?: GradientRampSpec
}

/** FRAME-LOCAL. Anchors are BASE geometry: the executor resolves state
 *  overrides, so the raster animates under the engine clock. */
export interface FrameMemberData {
    id: string
    /** Empty for image and text members. */
    anchors: VectorAnchor[]
    closed: boolean
    style: FrameMemberStyle
    /** The enter/exit preset pivot. */
    pivot?: { x: number; y: number }
    /** The BASE bbox a gradient spans: fitted to the animated shape it would
     *  slide around. The board computes the same box. */
    bounds?: { x: number; y: number; width: number; height: number }
    image?: {
        rect: { x: number; y: number; width: number; height: number }
        /** Radians about the rect centre, composed UNDER any per-state TRS. */
        rotation?: number
        /** Mirrored in its own x, under `rotation`. */
        flipX?: boolean
        assetRef?: string
        /** Live node output, fed via a phantom connection. */
        sourceNodeId?: string
    }
    /** Rigid TRS and opacity only: per-word or per-character animation is a
     *  non-goal. */
    text?: {
        x: number
        y: number
        content: string
        fontFamily: string
        fontSize: number
        color: string
        fontWeight?: number
        italic?: boolean
        align?: "left" | "center" | "right"
        /** Absent: point text. */
        maxWidth?: number
        /** DEGREES about the top-left, composed under any per-state TRS. */
        rotation?: number
        /** Mirrored in its own x about the origin, under `rotation`. */
        flipX?: boolean
    }
    /** The member's rest opacity (#998); the executor multiplies the
     *  resolved state's and the groups' over it. */
    opacity?: number
    /** A path's rest rotation (VectorPath.rotation): radians about its base
     *  anchors' box centre, under its own override. Absent is 0. */
    rotation?: number
    /** An ellipse's arc (VectorPath.arc): its arc keys pose from it. */
    arc?: EllipseArc
    /** From ancestor groups, outermost first. */
    masks?: FrameMemberMask[]
    /** Innermost masked ancestor. Adjacent members sharing it composite
     *  before the mask, so a partial-alpha mask is right where they overlap. */
    maskGroupId?: string
    /** Resolved here, so the executor needs no graph-model and the mapping
     *  lives in one place. */
    blendComposite?: string
    /** Ancestor groups, outermost first (#993): what the raster composes the
     *  chain from. Present only when a group in the Frame transforms or is
     *  keyed, so a folder-only Frame's members stay as they were. */
    groups?: FrameMemberGroup[]
}

/** One ancestor group, as the raster's chain reads it. */
export interface FrameMemberGroup {
    id: string
    /** The rest transform; Frame-local already. */
    transform?: VectorGroupTransform
    /** Ids of the group's own masks: they move with the group. */
    masks?: string[]
}

/** Mirrors `VectorMask`. */
export interface FrameMemberMask {
    id: string
    anchors: VectorAnchor[]
    closed: boolean
    mode: VectorMaskMode
    inverted?: boolean
    opacity?: number
}

const EMPTY_STYLE: FrameMemberStyle = { fill: "none", stroke: "none", strokeWidth: 0 }

function flatStyle(style: VectorPathStyle): FrameMemberStyle {
    // The model's cap and join defaults, stated: the raster falls back to
    // canvas's own (butt, miter), so a path drawn with neither set ended
    // square in the render while the board drew it round.
    const out: FrameMemberStyle = {
        ...style,
        fill: paintToSolid(style.fill),
        stroke: paintToSolid(style.stroke),
        strokeCap: style.strokeCap ?? "round",
        strokeJoin: style.strokeJoin ?? "round",
    }
    const fill = paintToRamp(style.fill)
    const stroke = paintToRamp(style.stroke)
    if (fill) out.fillGradient = fill
    if (stroke) out.strokeGradient = stroke
    return out
}

/** Normal carries no field: absent must equal "source-over". */
function blendOf(mode: VectorBlendMode | undefined): { blendComposite?: string } {
    if (!mode || mode === "normal") return {}
    return { blendComposite: VECTOR_BLEND_COMPOSITE[mode] }
}

/**
 * A member takes the masks of EVERY masked ancestor group, outermost first.
 * Exported because the board resolves the same inheritance. `origin` shifts
 * into the consumer's space. Cached per parent id: big imports walk the same
 * chains per member otherwise.
 */
export function makeMaskResolver(
    frameId: string,
    groups: readonly VectorGroup[],
    origin: { x: number; y: number },
): (parentId: string | undefined) => Pick<FrameMemberData, "masks" | "maskGroupId"> | undefined {
    const groupById = new Map<string, VectorGroup>()
    for (const g of groups) if (g.frameId === frameId) groupById.set(g.id, g)
    const toLocal = (mask: { id: string; anchors: VectorAnchor[]; closed: boolean; mode: VectorMaskMode; inverted?: boolean; opacity?: number }): FrameMemberMask => ({
        id: mask.id,
        anchors: translateAnchors(mask.anchors, -origin.x, -origin.y),
        closed: mask.closed,
        mode: mask.mode,
        ...(mask.inverted ? { inverted: true } : {}),
        ...(mask.opacity !== undefined ? { opacity: mask.opacity } : {}),
    })
    const cache = new Map<string | undefined, Pick<FrameMemberData, "masks" | "maskGroupId"> | undefined>()
    return (parentId: string | undefined) => {
        if (cache.has(parentId)) return cache.get(parentId)
        let masks: FrameMemberMask[] | undefined
        let innermost: string | undefined
        for (let id = parentId, guard = 0; id !== undefined && guard < 64; guard++) {
            const g = groupById.get(id)
            if (!g) break
            if (g.masks && g.masks.length > 0) {
                if (innermost === undefined) innermost = g.id
                masks = masks ? [...g.masks.map(toLocal), ...masks] : g.masks.map(toLocal)
            }
            id = g.parentId
        }
        const result = masks ? { masks, maskGroupId: innermost } : undefined
        cache.set(parentId, result)
        return result
    }
}

/** True when the chain can be other than the identity: a group with a rest
 *  transform, or one a track or a state keys. */
function frameGroupsTransform(frame: { params?: unknown }, groups: readonly VectorGroup[]): boolean {
    if (groups.length === 0) return false
    if (groups.some(g => !groupTransformIsIdentity(g.transform))) return true
    const p = (frame.params ?? {}) as { keyframes?: { tracks?: Record<string, unknown> }; states?: Array<{ overrides?: Record<string, unknown> }> }
    const tracks = p.keyframes?.tracks
    return groups.some(g => (tracks !== undefined && tracks[g.id] !== undefined) || (p.states ?? []).some(st => st.overrides?.[g.id] !== undefined))
}

/** A member's ancestor groups, outermost first; cached per parent id. */
function makeGroupChainResolver(groupById: ReadonlyMap<string, VectorGroup>): (parentId: string | undefined) => FrameMemberGroup[] {
    const cache = new Map<string | undefined, FrameMemberGroup[]>()
    return (parentId: string | undefined) => {
        const hit = cache.get(parentId)
        if (hit) return hit
        const chain: FrameMemberGroup[] = []
        for (let id = parentId, guard = 0; id !== undefined && guard < 64; guard++) {
            const g = groupById.get(id)
            if (!g) break
            chain.unshift({
                id: g.id,
                ...(g.transform ? { transform: g.transform } : {}),
                ...(g.masks && g.masks.length > 0 ? { masks: g.masks.map(mk => mk.id) } : {}),
            })
            id = g.parentId
        }
        cache.set(parentId, chain)
        return chain
    }
}

/**
 * Paint order, flattened from the nesting tree, hidden subtrees out, in
 * frame-local coords (so moving the frame changes nothing). Injected as the
 * `_members` pipeline param, never persisted.
 */
export function computeFrameMembers(
    frame: { id: string; x: number; y: number; params?: unknown },
    paths: readonly VectorPath[],
    groups: readonly VectorGroup[] = [],
    images: readonly FrameImageElement[] = [],
    texts: readonly TextObject[] = [],
): FrameMemberData[] {
    // One ordering seam: the raster, the board and the states evaluator follow
    // the Hierarchy tree.
    const members: FrameMemberData[] = []
    const inheritedMasks = makeMaskResolver(frame.id, groups, frame)
    const ordered = frameMembersInOrder(frame.id, paths, groups, images, true, texts)
    const frameGroups = groups.filter(g => g.frameId === frame.id)
    let groupsOf: ((parentId: string | undefined) => { groups: FrameMemberGroup[] }) | undefined
    if (frameGroupsTransform(frame, frameGroups)) {
        const resolve = makeGroupChainResolver(new Map(frameGroups.map(g => [g.id, g])))
        groupsOf = parentId => ({ groups: resolve(parentId) })
    }
    for (const m of ordered) {
        if (m.kind === "text") {
            const t = m.text
            // An estimate (only the text engine knows the box): area text centres
            // on its wrap width, point text on half a line, so a scale-in grows
            // from the first line, not the frame's corner.
            const pivotX = t.x - frame.x + (t.maxWidth !== undefined && t.maxWidth > 0 ? t.maxWidth / 2 : 0)
            const pivotY = t.y - frame.y + t.fontSize / 2
            members.push({
                id: t.id,
                anchors: [],
                closed: false,
                style: EMPTY_STYLE,
                pivot: { x: pivotX, y: pivotY },
                text: {
                    x: t.x - frame.x,
                    y: t.y - frame.y,
                    content: t.text,
                    fontFamily: t.fontFamily,
                    fontSize: t.fontSize,
                    color: t.color,
                    ...(t.fontWeight !== undefined ? { fontWeight: t.fontWeight } : {}),
                    ...(t.italic !== undefined ? { italic: t.italic } : {}),
                    ...(t.align !== undefined ? { align: t.align } : {}),
                    ...(t.maxWidth !== undefined ? { maxWidth: t.maxWidth } : {}),
                    ...(t.rotation !== undefined ? { rotation: t.rotation } : {}),
                    ...(t.flipX ? { flipX: true } : {}),
                },
                ...inheritedMasks(t.parentId),
                ...blendOf(t.blendMode),
                ...(t.opacity !== undefined ? { opacity: t.opacity } : {}),
                ...groupsOf?.(t.parentId),
            })
            continue
        }
        if (m.kind === "image") {
            const el = m.image
            const rect = { x: el.x - frame.x, y: el.y - frame.y, width: el.width, height: el.height }
            members.push({
                id: el.id,
                anchors: [],
                closed: false,
                style: EMPTY_STYLE,
                pivot: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
                image: {
                    rect,
                    ...(el.rotation ? { rotation: el.rotation } : {}),
                    ...(el.flipX ? { flipX: true } : {}),
                    ...(el.source.kind === "asset" ? { assetRef: el.source.assetRef } : { sourceNodeId: el.source.nodeId }),
                },
                ...inheritedMasks(el.parentId),
                ...blendOf(el.blendMode),
                ...(el.opacity !== undefined ? { opacity: el.opacity } : {}),
                ...groupsOf?.(el.parentId),
            })
            continue
        }
        const p = m.path
        const anchors = translateAnchors(p.anchors, -frame.x, -frame.y)
        const b = vectorPathBounds({ ...p, anchors })
        members.push({
            id: p.id,
            anchors,
            closed: p.closed,
            style: flatStyle(p.style),
            ...(b ? { pivot: { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } } : {}),
            ...(b ? { bounds: { x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY } } : {}),
            ...inheritedMasks(p.parentId),
            ...blendOf(p.blendMode),
            ...(p.opacity !== undefined ? { opacity: p.opacity } : {}),
            ...(p.rotation ? { rotation: p.rotation } : {}),
            ...(p.arc ? { arc: p.arc } : {}),
            ...groupsOf?.(p.parentId),
        })
    }
    return members
}

/**
 * REASSIGNS `n.params`, never writes into it: `toExecutableNode` aliases the
 * live params, and an in-place write leaked `_members` into saved `.mage`s.
 */
export function injectFrameMembers(
    nodes: ReadonlyArray<{ id: string; type: string; x: number; y: number; params?: unknown }>,
    paths: readonly VectorPath[],
    groups: readonly VectorGroup[] = [],
    images: readonly FrameImageElement[] = [],
    texts: readonly TextObject[] = [],
): void {
    for (const n of nodes) {
        if (n.type !== "vectorFrame") continue
        ;(n as { params?: unknown }).params = {
            ...((n.params as Record<string, unknown>) ?? {}),
            _members: computeFrameMembers(n as { id: string; x: number; y: number; params?: unknown }, paths, groups, images, texts),
        }
    }
}

/** What the native shadow funnel re-asserts on every push. Graphs without
 *  annotations (executable pushes) inject their own. */
export function frameMembersByNode(graph: Graph): Map<string, Record<string, unknown>> {
    const out = new Map<string, Record<string, unknown>>()
    const a = graph.annotations
    if (!a) return out
    const paths = a.paths ?? []
    const images = a.images ?? []
    const texts = (a.texts ?? []).filter(t => t.frameId)
    if (paths.length === 0 && images.length === 0 && texts.length === 0) return out
    for (const n of graph.nodes) {
        if (n.type !== "vectorFrame") continue
        out.set(n.id, { _members: computeFrameMembers(n, paths, a.groups ?? [], images, texts) })
    }
    return out
}

let frameMembersProviderInstalled = false

/** A runtime call, not a load-time side effect, for init order (as
 *  installChildGraphSyncProvider). */
export function installFrameMembersShadowProvider(): void {
    if (frameMembersProviderInstalled) return
    frameMembersProviderInstalled = true
    setShadowTransientParamsProvider(frameMembersByNode)
}

/** Rotation-aware; mirrors useColorDropDrag's worldToNodeLocal. */
export function pointInNodeRect(node: GraphNode, wx: number, wy: number): boolean {
    const nodeW = node.width ?? NODE_WIDTH
    const nodeH = node.height ?? NODE_HEIGHT
    let lx = wx - node.x
    let ly = wy - node.y
    const rot = node.rotation ?? 0
    if (rot !== 0) {
        const cx = nodeW / 2
        const cy = nodeH / 2
        const dx = lx - cx
        const dy = ly - cy
        const cos = Math.cos(-rot)
        const sin = Math.sin(-rot)
        lx = cx + dx * cos - dy * sin
        ly = cy + dx * sin + dy * cos
    }
    return lx >= 0 && ly >= 0 && lx <= nodeW && ly <= nodeH
}

/** Top-most is last in the array. */
export function findFrameAtPoint(nodes: readonly GraphNode[], wx: number, wy: number): string | null {
    for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i]
        if (n.type !== "vectorFrame") continue
        if (pointInNodeRect(n, wx, wy)) return n.id
    }
    return null
}

/** By the bbox CENTRE, so a path grazing a frame's edge stays wild. */
export function findCapturingFrameForPath(nodes: readonly GraphNode[], path: VectorPath): string | null {
    const bounds = vectorPathBounds(path)
    if (!bounds) return null
    const cx = (bounds.minX + bounds.maxX) / 2
    const cy = (bounds.minY + bounds.maxY) / 2
    return findFrameAtPoint(nodes, cx, cy)
}
