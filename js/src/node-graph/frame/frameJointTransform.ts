// The joint box (docs/frame-joint-box-design.md): one world affine J for two
// or more selected Frame members, each taking it its own way. An element
// drawn as G * X (G its group chain) becomes G * X' with X' = G^-1 * J * G * X:
// a path bakes it exactly (bakePathAffine, one rule with the path box); an
// image, a text and a group take the nearest TRS, exact unless J squashes
// across their turn. Past base an element's animation override takes it
// instead (THE RULE); at base, its overrides' pivots follow it. Pure over the graph, so undo and redo replay it, and it
// never reads a measured text box, so the board's commit and a replay agree.
// An item with its own affine takes that instead (several members typed to
// one Rotation, each about its own centre, in one entry).

import type { Graph, GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import type { VectorFrameParams } from "../../node-types"
import { affineMultiply, affineInvert, affineApply, trsAffine, affineToPivotTRS, bakePathAffine, flipFromScale, IDENTITY_AFFINE } from "../../pipeline-core"
import type { Affine } from "../../pipeline-core"
import type { FrameScene } from "../../frame-hierarchy"
import { vectorPathBounds } from "../../vector"
import { memberEditTarget, memberOverrideTransform, setMemberOverrideTransform, overridePivotsFollow } from "./frameAnimation"
import { memberChainDisplay, type MemberChainSources } from "./frameMemberChain"
import { contentToWorld, groupBox, groupBoxWrite } from "./frameGroupTransform"
import { withFlipX } from "./vectorFrameOps"
import type { FrameStateRenderData } from "./types"

export interface JointItem {
    kind: "path" | "image" | "text" | "group"
    id: string
    m?: Affine
}

type Element = VectorPath | FrameImageElement | TextObject | VectorGroup

const translation = (x: number, y: number): Affine => [1, 0, 0, 1, x, y]

/** The selection without anything a selected group already carries. */
function roots(items: readonly JointItem[], src: MemberChainSources): JointItem[] {
    const picked = new Set(items.filter(i => i.kind === "group").map(i => i.id))
    const parentOf = (i: JointItem): string | undefined => {
        const list: ReadonlyArray<{ id: string; parentId?: string }> = i.kind === "path" ? src.paths : i.kind === "image" ? src.images : i.kind === "text" ? src.texts : src.groups
        return list.find(x => x.id === i.id)?.parentId
    }
    const underPicked = (parentId: string | undefined): boolean => {
        for (let id = parentId, guard = 0; id && guard < 64; guard++) {
            if (picked.has(id)) return true
            id = src.groups.find(g => g.id === id)?.parentId
        }
        return false
    }
    const seen = new Set<string>()
    return items.filter(i => {
        if (seen.has(i.id)) return false
        seen.add(i.id)
        return !underPicked(parentOf(i))
    })
}

function sourcesOf(graph: Graph): MemberChainSources {
    const a = graph.annotations
    return { nodes: graph.nodes, paths: a?.paths ?? [], groups: a?.groups ?? [], images: a?.images ?? [], texts: a?.texts ?? [] }
}

/** The items the box moves: the selection less anything a selected group
 *  already carries. */
export function jointRoots(graph: Graph, items: readonly JointItem[]): JointItem[] {
    return roots(items, sourcesOf(graph))
}

function sceneOf(src: MemberChainSources, frame: GraphNode): FrameScene {
    return {
        frame,
        paths: src.paths.filter(p => p.frameId === frame.id),
        groups: src.groups.filter(g => g.frameId === frame.id),
        images: src.images.filter(i => i.frameId === frame.id),
        texts: src.texts.filter(t => t.frameId === frame.id),
    }
}

/** Where an element's override turns about when it has none yet. */
function ownCentre(kind: JointItem["kind"], el: Element): { x: number; y: number } {
    if (kind === "path") {
        const b = vectorPathBounds(el as VectorPath)
        const a0 = (el as VectorPath).anchors[0]
        return b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : { x: a0?.x ?? 0, y: a0?.y ?? 0 }
    }
    if (kind === "image") {
        const i = el as FrameImageElement
        return { x: i.x + i.width / 2, y: i.y + i.height / 2 }
    }
    const t = el as TextObject
    return { x: t.x, y: t.y }
}

export function applyJointTransform(graph: Graph, items: readonly JointItem[], m: Affine): Graph {
    const a = graph.annotations
    const src = sourcesOf(graph)
    const paths = new Map<string, VectorPath>()
    const images = new Map<string, FrameImageElement>()
    const texts = new Map<string, TextObject>()
    const groups = new Map<string, VectorGroup>()
    const params = new Map<string, VectorFrameParams>()

    for (const item of roots(items, src)) {
        const el: Element | undefined = item.kind === "path" ? src.paths.find(p => p.id === item.id)
            : item.kind === "image" ? src.images.find(p => p.id === item.id)
                : item.kind === "text" ? src.texts.find(p => p.id === item.id)
                    : src.groups.find(p => p.id === item.id)
        const frameId = el?.frameId
        const frame = frameId ? graph.nodes.find(n => n.id === frameId && n.type === "vectorFrame") : undefined
        if (!el || !frame) continue
        const p = params.get(frame.id) ?? (frame.params ?? {}) as unknown as VectorFrameParams
        const editsBase = memberEditTarget(p, item.id) === "base"
        const J = item.m ?? m

        if (item.kind === "group") {
            const scene = sceneOf(src, frame)
            const W = contentToWorld(scene, item.id)
            // A group of text alone has no bounds without the board's measure:
            // it then turns about a text's origin.
            const t0 = scene.texts.find(t => t.parentId === item.id)
            const pivot = groupBox(scene, item.id)?.transformation.pivot ?? (t0 ? affineApply(W, t0.x, t0.y) : affineApply(W, frame.x, frame.y))
            const next = affineToPivotTRS(affineMultiply(J, W), pivot).trs
            const w = groupBoxWrite(scene, item.id, next, editsBase)
            if (w?.rest) groups.set(item.id, { ...(el as VectorGroup), transform: w.rest })
            if (w?.override) params.set(frame.id, setMemberOverrideTransform(p, item.id, w.override))
            continue
        }

        // J in the element's stored space.
        const G = memberChainDisplay(src, el as { id: string; frameId?: string; parentId?: string }) ?? IDENTITY_AFFINE
        const M = affineMultiply(affineInvert(G), affineMultiply(J, G))

        if (!editsBase) {
            // The override is Frame-local (pivot at the Frame's corner) and
            // draws over the element as it rests: T' = O^-1 * M * O * T.
            const cur = memberOverrideTransform(p, item.id)
            const c = ownCentre(item.kind, el)
            const pivot = cur?.pivot ?? { x: c.x - frame.x, y: c.y - frame.y }
            const O = translation(frame.x, frame.y)
            const local = affineMultiply(affineInvert(O), affineMultiply(M, O))
            const next = affineToPivotTRS(affineMultiply(local, cur ? trsAffine(cur) : IDENTITY_AFFINE), pivot).trs
            params.set(frame.id, setMemberOverrideTransform(p, item.id, next))
            continue
        }

        // A base edit: every state's and key's override pivot for it follows
        // (one rule with the path box), so a later state still
        // turns it about the same point of it.
        const followed = overridePivotsFollow(p, item.id, M, { x: frame.x, y: frame.y })
        if (followed !== p) params.set(frame.id, followed)

        if (item.kind === "path") {
            const path = el as VectorPath
            const { anchors, rotation } = bakePathAffine(path, M)
            const { rotation: _drop, ...rest } = path
            paths.set(path.id, rotation === undefined ? { ...rest, anchors } : { ...rest, anchors, rotation })
        } else if (item.kind === "image") {
            // The image draws the unit square, centred, through
            // T(centre) * R(rotation) * S(+-width, height); a mirror stays on it
            // as flipX (Ungroup's rule).
            const i = el as FrameImageElement
            const placed = trsAffine({ pivot: { x: 0, y: 0 }, translate: ownCentre("image", i), scale: { x: i.flipX ? -i.width : i.width, y: i.height }, rotation: i.rotation ?? 0 })
            const { trs } = affineToPivotTRS(affineMultiply(M, placed), { x: 0, y: 0 })
            const width = Math.abs(trs.scale.x), height = Math.abs(trs.scale.y)
            const { flipX, rotation } = flipFromScale(trs.scale.x, trs.scale.y, trs.rotation)
            images.set(i.id, withFlipX({
                ...i,
                x: trs.translate.x - width / 2, y: trs.translate.y - height / 2, width, height,
                ...(rotation !== 0 || i.rotation !== undefined ? { rotation } : {}),
            }, flipX || i.flipX !== undefined ? flipX : undefined))
        } else {
            // Text turns about its top-left (degrees). Its font size stays, as
            // in Figma's plain resize; a fixed box changes its size. Text can't
            // mirror, so a flip keeps only its turn (flipFromScale).
            const t = el as TextObject
            const placed = trsAffine({ pivot: { x: 0, y: 0 }, translate: { x: t.x, y: t.y }, scale: { x: 1, y: 1 }, rotation: ((t.rotation ?? 0) * Math.PI) / 180 })
            const { trs } = affineToPivotTRS(affineMultiply(M, placed), { x: 0, y: 0 })
            const deg = (flipFromScale(trs.scale.x, trs.scale.y, trs.rotation).rotation * 180) / Math.PI
            texts.set(t.id, {
                ...t,
                x: trs.translate.x, y: trs.translate.y,
                ...(deg !== 0 || t.rotation !== undefined ? { rotation: deg } : {}),
                ...(t.maxWidth !== undefined ? { maxWidth: t.maxWidth * Math.abs(trs.scale.x) } : {}),
                ...(t.boxHeight !== undefined ? { boxHeight: t.boxHeight * Math.abs(trs.scale.y) } : {}),
            })
        }
    }

    if (paths.size + images.size + texts.size + groups.size + params.size === 0) return graph
    const swap = <T extends { id: string }>(list: readonly T[], next: Map<string, T>): T[] => list.map(x => next.get(x.id) ?? x)
    return {
        ...graph,
        nodes: params.size === 0 ? graph.nodes : graph.nodes.map(n => (params.has(n.id) ? { ...n, params: params.get(n.id) as unknown as GraphNode["params"] } : n)),
        annotations: {
            ...a,
            strokes: a?.strokes ?? [],
            paths: swap(src.paths, paths),
            groups: swap(src.groups, groups),
            ...(a?.images ? { images: swap(src.images, images) } : {}),
            ...(a?.texts ? { texts: swap(src.texts, texts) } : {}),
        },
    }
}

/** What the board draws: its lists and render data. */
export interface JointDisplayLists {
    paths: VectorPath[]
    groups?: VectorGroup[]
    frameImages?: readonly FrameImageElement[]
    frameTexts?: readonly TextObject[]
    frameStateData?: Map<string, FrameStateRenderData>
}

/**
 * The live preview: the board's lists with the gesture's elements swapped for
 * what `applyJointTransform` makes of them, and each override it writes merged
 * into the render data, so the release lands where the preview was.
 */
export function jointDisplay<L extends JointDisplayLists>(live: { base: Graph; items: readonly JointItem[]; m: Affine } | null, lists: L): L {
    if (!live) return lists
    const before = live.base
    const after = applyJointTransform(before, live.items, live.m)
    if (after === before) return lists
    // applyJointTransform keeps every list's order, so an index compares.
    const changed = <T extends { id: string }>(was: readonly T[] | undefined, now: readonly T[] | undefined): Map<string, T> => {
        const out = new Map<string, T>()
        if (was && now) for (let k = 0; k < now.length; k++) if (now[k] !== was[k]) out.set(now[k].id, now[k])
        return out
    }
    const swap = <T extends { id: string }>(list: readonly T[] | undefined, next: Map<string, T>) =>
        (!list || next.size === 0 ? list : list.map(x => next.get(x.id) ?? x)) as T[]
    let frameStateData = lists.frameStateData
    for (let k = 0; k < after.nodes.length; k++) {
        const now = after.nodes[k], was = before.nodes[k]
        const entry = now !== was ? frameStateData?.get(now.id) : undefined
        if (!entry) continue
        const pWas = (was.params ?? {}) as unknown as VectorFrameParams
        const pNow = (now.params ?? {}) as unknown as VectorFrameParams
        const overrides = { ...entry.overrides }
        for (const it of live.items) {
            if (memberEditTarget(pWas, it.id) === "base") continue
            const t = memberOverrideTransform(pNow, it.id)
            if (t) overrides[it.id] = { ...overrides[it.id], transform: t }
        }
        if (frameStateData === lists.frameStateData) frameStateData = new Map(frameStateData)
        frameStateData!.set(now.id, { ...entry, overrides })
    }
    const A = before.annotations, B = after.annotations
    return {
        ...lists,
        paths: swap(lists.paths, changed(A?.paths, B?.paths)),
        groups: swap(lists.groups, changed(A?.groups, B?.groups)),
        frameImages: swap(lists.frameImages, changed(A?.images, B?.images)),
        frameTexts: swap(lists.frameTexts, changed(A?.texts, B?.texts)),
        frameStateData,
    } as L
}
