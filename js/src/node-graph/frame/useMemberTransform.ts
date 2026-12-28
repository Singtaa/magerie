// The seam between the selected Frame member and the lasso TransformOverlay:
//   - `memberTransform`: the overlay contract. A non-base target edits the
//     member's TRS override; at base an image's box writes its rect and
//     rotation, a text's its origin and rotation, and a path's its anchors
//     and rest rotation (vectorPathBox). A path whose points are open
//     (points mode, usePathPointsMode) shows its points instead.
//   - `frameStateData`: the preview map with the in-flight override merged
//     in, since an interim write never reaches the UI on its own.
//   - `displayFrameImages`: the display list with an in-flight BASE rect
//     patch. Raw `frameImages` stays put until commit so the box's local
//     frame is stable mid-gesture.
// `liveMemberTransform` itself is the member store's: the path body-drag
// writes it too.

import React from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import type { VectorFrameParams, FrameStateTransform } from "../../node-types"
import type { NodeGraphAction } from "../types"
import type { DesignTool } from "../../components"
import { resolveEditPathId } from "./frameStates"
import { memberFlagsOf } from "./frameMemberFlags"
import { memberEditTarget, memberOverrideTransform, setMemberOverrideTransform, animationParamWrite, overridePivotsFollow } from "./frameAnimation"
import { rebasePivot, anchorBoxCentre, bakePathAffine, flipFromScale } from "../../pipeline-core"
import { withFlipX } from "./vectorFrameOps"
import { pathBoxSeed, pathBoxAffine } from "./vectorPathBox"
import { usePathPointsMode } from "./usePathPointsMode"
import { applyTransformation } from "../../lasso"
import { vectorPathBounds } from "../../vector"
import { memberChainDisplay, composeChain, stripChain } from "./frameMemberChain"
import type { Affine } from "../../frame-hierarchy"
import type { ChangePhase } from "../../utils"
import type { LiveMemberTransform, FrameStateRenderData, PathPointsMode } from "./types"

export interface MemberTransformHandle {
    /** Sibling chrome reacts (the text toolbar clears the rotate handle). */
    kind: "path" | "image" | "text" | "group"
    /** That member's own chrome yields, so ONE bounding rect shows. */
    elementId: string
    /** Absent for WILD text. */
    frameId?: string
    /** The member's own rect and rotation, vs the animation override (a
     *  state, or a key at the playhead; only then do the fields show Scale). */
    editsBase: boolean
    mode: "full" | "uniform" | "rotate-only"
    localRect: { minX: number; minY: number; maxX: number; maxY: number }
    transformation: FrameStateTransform
    write: (next: FrameStateTransform, phase: ChangePhase) => void
    /** Inside a transformed group: the parent chain G (world units) that
     *  `transformation` already includes and `write` strips (#993). */
    chain?: Affine
    /** A group's box: its members, which a snap of the box ignores (#993). */
    members?: readonly string[]
    /** Nothing stores the pivot (an image or a path at base): the box turns
     *  about its centre and shows no pivot dot. */
    fixedPivot?: boolean
}

export interface UseMemberTransformOptions {
    activeDesignTool: DesignTool | null
    selectedVectorPathIds: Set<string>
    selectedFrameImageIds: Set<string>
    selectedTextObjectIds: Set<string>
    /** Selected Frame groups: beside one, a member is a mixed selection, with
     *  no one box (the joint box's). */
    selectedFrameGroupIds: ReadonlySet<string>
    editingTextId: string | null
    vectorPaths: VectorPath[]
    /** A base path gesture patches the path live, as text does. */
    setVectorPaths: Dispatch<SetStateAction<VectorPath[]>>
    /** A member inside a transformed group: its box shows through the chain
     *  and every write strips it (#993). */
    vectorGroups: VectorGroup[]
    frameImages: FrameImageElement[]
    texts: TextObject[]
    /** From TextObjectView's onLayout. A ref: rects land on every relayout;
     *  `textRectsVersion` bumps on a real change. */
    textRectsRef: MutableRefObject<Map<string, { x: number; y: number; width: number; height: number }>>
    textRectsVersion: number
    /** useTextTool's handleTextResize: the base rotate handle's writer. */
    writeTextPatch: (id: string, patch: { x?: number; y?: number; rotation?: number; fontSize?: number; maxWidth?: number; boxHeight?: number; flipX?: boolean }, phase: ChangePhase) => void
    bumpTextRectsVersion: () => void
    nodes: GraphNode[]
    emitAction: (action: NodeGraphAction) => void
    statePreviewFrameId: string | null
    baseFrameStateData: Map<string, FrameStateRenderData> | undefined
    liveMemberTransform: LiveMemberTransform | null
    setLiveMemberTransform: Dispatch<SetStateAction<LiveMemberTransform | null>>
    setFrameImages: Dispatch<SetStateAction<FrameImageElement[]>>
    latestNodesRef: MutableRefObject<GraphNode[]>
}

export interface UseMemberTransformResult {
    memberTransform: MemberTransformHandle | undefined
    frameStateData: Map<string, FrameStateRenderData> | undefined
    displayFrameImages: FrameImageElement[]
    /** The path the anchor chrome (VectorEditOverlay) owns; the committed
     *  layer skips it so it is never drawn twice. Same rule both sides
     *  (node-graph/frame/frameStates). */
    boardEditPathId: string | null
    /** Its group chain (world units) when a group moves it: the chrome draws
     *  through it (#993). */
    editPathChain: Affine | null
    pathPoints: PathPointsMode
}

export function useMemberTransform(options: UseMemberTransformOptions): UseMemberTransformResult {
    const {
        activeDesignTool, selectedVectorPathIds, selectedFrameImageIds,
        selectedTextObjectIds, selectedFrameGroupIds, editingTextId, vectorPaths, setVectorPaths, vectorGroups, frameImages,
        texts, textRectsRef, textRectsVersion, writeTextPatch, bumpTextRectsVersion,
        nodes, emitAction, statePreviewFrameId,
        baseFrameStateData, liveMemberTransform, setLiveMemberTransform,
        setFrameImages, latestNodesRef,
    } = options

    // A base path gesture patches the path itself, so only override
    // gestures merge here.
    const frameStateData = React.useMemo(() => {
        const live = liveMemberTransform
        if (!live || live.baseRect || live.pathBase) return baseFrameStateData
        const entry = baseFrameStateData?.get(live.frameId)
        if (!entry) return baseFrameStateData
        const merged = new Map(baseFrameStateData)
        merged.set(live.frameId, {
            ...entry,
            overrides: { ...entry.overrides, [live.elementId]: { ...entry.overrides[live.elementId], transform: live.transform } },
        })
        return merged
    }, [baseFrameStateData, liveMemberTransform])

    const pathPoints = usePathPointsMode({
        activeDesignTool, selectedVectorPathIds, vectorPaths, vectorGroups: vectorGroups ?? [], frameStateData, statePreviewFrameId,
        otherSelectedCount: selectedFrameImageIds.size + selectedTextObjectIds.size + selectedFrameGroupIds.size,
    })

    // Overrides are FRAME-LOCAL and the overlay is world-space: the pivot
    // converts both ways (translate / scale / rotation are frame-independent).
    const ownTransform = React.useMemo((): MemberTransformHandle | undefined => {
        if (activeDesignTool !== "pointer") return undefined
        // ONE across all kinds, groups too: a mixed selection mounts no box.
        if (selectedVectorPathIds.size + selectedFrameImageIds.size + selectedTextObjectIds.size + selectedFrameGroupIds.size !== 1) return undefined
        const pathId = selectedVectorPathIds.size === 1 ? [...selectedVectorPathIds][0] : undefined
        const imageId = selectedFrameImageIds.size === 1 ? [...selectedFrameImageIds][0] : undefined
        const textId = !pathId && !imageId && selectedTextObjectIds.size === 1
            ? [...selectedTextObjectIds][0] : undefined
        const elementId = pathId ?? imageId ?? textId
        if (!elementId) return undefined
        // Inline edit owns the chrome.
        if (textId && editingTextId === textId) return undefined
        const textObj = textId ? texts.find(t => t.id === textId) : undefined
        const frameId = pathId
            ? vectorPaths.find(p => p.id === pathId)?.frameId
            : imageId
                ? frameImages.find(el => el.id === imageId)?.frameId
                : textObj?.frameId
        // WILD text proceeds: this handle is `TextObject.rotation`'s only
        // writer.
        if (!frameId && !textId) return undefined
        const frame = frameId ? nodes.find(n => n.id === frameId) : undefined
        if (frameId && !frame) return undefined
        // Locked or hidden (#1009): picked in Contents, never boxed on the board.
        const member = pathId ? vectorPaths.find(p => p.id === pathId) : imageId ? frameImages.find(el => el.id === imageId) : textObj
        if (frameId && member && !memberFlagsOf(vectorGroups ?? []).pickable(member)) return undefined
        const params = (frame?.params ?? {}) as unknown as VectorFrameParams
        const editsBase = !frame || memberEditTarget(params, elementId) === "base"
        // Open points own the chrome.
        if (pathId && pathPoints.pathId === pathId) return undefined
        // Mid-playback the schedule drives the member: no box.
        if (frameId && statePreviewFrameId === frameId) return undefined

        let rect: { minX: number; minY: number; maxX: number; maxY: number } | null = null
        let baseRot = 0
        let baseFlip = false
        const pathObj = pathId ? vectorPaths.find(v => v.id === pathId) : undefined
        if (pathObj) {
            rect = vectorPathBounds(pathObj)
            baseRot = pathObj.rotation ?? 0
        } else if (imageId) {
            const el = frameImages.find(e => e.id === imageId)
            if (el) {
                rect = { minX: el.x, minY: el.y, maxX: el.x + el.width, maxY: el.y + el.height }
                baseRot = el.rotation ?? 0
                baseFlip = !!el.flipX
            }
        } else if (textObj) {
            // Only the text engine knows the rendered box (fontSize * lines is
            // wrong once a block wraps). No layout yet = no box; the version
            // bump re-runs this memo.
            const m = textRectsRef.current.get(textObj.id)
            if (m) {
                rect = { minX: m.x, minY: m.y, maxX: m.x + m.width, maxY: m.y + m.height }
                baseRot = ((textObj.rotation ?? 0) * Math.PI) / 180
                baseFlip = !!textObj.flipX
            }
        }
        if (!rect) return undefined

        const origin = { x: frame?.x ?? 0, y: frame?.y ?? 0 }
        const liveEntry = liveMemberTransform?.elementId === elementId ? liveMemberTransform : null
        // The pivot the evaluator interpolates about.
        const centre = { x: (rect.minX + rect.maxX) / 2, y: (rect.minY + rect.maxY) / 2 }

        if (editsBase && textObj) {
            // BASE TEXT: a STRAIGHT block keeps its reflow box for sizing, so
            // this box is rotate-only; a ROTATED block hides the reflow box
            // (axis-aligned handles), so this box gets UNIFORM corners that
            // scale the glyphs about the pivot.
            //
            // The block rotates about its ORIGIN (top-left), so the box seeds
            // its pivot there and rebases onto the centre. The write re-derives
            // the origin from the whole transformation, so the commit is exact:
            //   origin' = T(origin0), rotation' = T.rotation.
            const worldTransformation = (liveEntry?.textBase ? liveEntry.transform : undefined)
                ?? rebasePivot(
                    { pivot: { x: rect.minX, y: rect.minY }, translate: { x: 0, y: 0 }, scale: { x: baseFlip ? -1 : 1, y: 1 }, rotation: baseRot },
                    centre,
                )
            const write = (next: FrameStateTransform, phase: ChangePhase) => {
                const textBase = liveEntry?.textBase ?? {
                    x: textObj.x, y: textObj.y, fontSize: textObj.fontSize,
                    ...(textObj.maxWidth !== undefined ? { maxWidth: textObj.maxWidth } : {}),
                    ...(textObj.boxHeight !== undefined ? { boxHeight: textObj.boxHeight } : {}),
                }
                const o1 = applyTransformation(next, textBase)
                // The wrap box scales with fontSize so line breaks stay put.
                // Corners are uniform, so a flip is a half turn.
                const sc = Math.abs(next.scale.x)
                const turn = flipFromScale(next.scale.x, next.scale.y, next.rotation)
                const patch = {
                    x: o1.x, y: o1.y, rotation: (turn.rotation * 180) / Math.PI, flipX: turn.flipX,
                    ...(sc !== 1 ? {
                        fontSize: Math.max(1, textBase.fontSize * sc),
                        ...(textBase.maxWidth !== undefined ? { maxWidth: textBase.maxWidth * sc } : {}),
                        ...(textBase.boxHeight !== undefined ? { boxHeight: textBase.boxHeight * sc } : {}),
                    } : {}),
                }
                if (phase === "live") {
                    setLiveMemberTransform({ frameId: frameId ?? "", elementId, transform: next, textBase })
                    writeTextPatch(elementId, patch, "live")
                    return
                }
                setLiveMemberTransform(null)
                writeTextPatch(elementId, patch, "commit")
                // The commit renders where the last interim did, so onLayout
                // may not re-fire: without this the stored rect keeps the
                // PRE-gesture origin and later seeds float half a diagonal off.
                // A scale stores an estimate the relayout corrects.
                const m = textRectsRef.current.get(elementId)
                if (m) {
                    textRectsRef.current.set(elementId, { x: patch.x, y: patch.y, width: m.width * sc, height: m.height * sc })
                    bumpTextRectsVersion()
                }
            }
            return { kind: "text", mode: baseRot !== 0 ? "uniform" : "rotate-only", elementId, frameId, editsBase, localRect: rect, transformation: worldTransformation, write }
        }

        if (editsBase && pathObj) {
            // BASE PATH: the gesture is one affine over what the path drew;
            // its turn goes to the rotation and the rest into the anchors
            // (vectorPathBox). Each state's pivot follows it, so a state still
            // turns the path about the same point of it.
            const base = liveEntry?.pathBase ?? pathObj
            const seed = pathBoxSeed(base)
            if (!seed) return undefined
            const worldTransformation = (liveEntry?.pathBase ? liveEntry.transform : undefined) ?? seed.transformation
            const write = (next: FrameStateTransform, phase: ChangePhase) => {
                const m = pathBoxAffine(seed.transformation, next)
                const baked = bakePathAffine(base, m)
                setVectorPaths(prev => prev.map(q => {
                    if (q.id !== elementId) return q
                    const placed = { ...q, anchors: baked.anchors, rotation: baked.rotation }
                    if (baked.rotation === undefined) delete placed.rotation
                    return placed
                }))
                if (phase === "live") {
                    setLiveMemberTransform({ frameId: frameId ?? "", elementId, transform: next, pathBase: base })
                    return
                }
                setLiveMemberTransform(null)
                const cur = (latestNodesRef.current.find(n => n.id === frameId)?.params ?? {}) as unknown as VectorFrameParams
                const w = animationParamWrite(cur, overridePivotsFollow(cur, elementId, m, origin))
                // One undo entry: the pivots go first as an interim write,
                // the path closes the entry, and the same pivots again lift
                // the interim hold.
                if (w) emitAction({ type: "paramChange", nodeId: frameId!, paramKey: w.paramKey, value: w.value, previousValue: w.previousValue, interim: true })
                emitAction({ type: "updateVectorPath", pathId: elementId, anchors: baked.anchors, rotation: baked.rotation ?? null })
                if (w) emitAction({ type: "paramChange", nodeId: frameId!, paramKey: w.paramKey, value: w.value, previousValue: w.value, interim: false })
            }
            return { kind: "path", mode: "full", elementId, frameId, editsBase, localRect: seed.rect, transformation: worldTransformation, write, fixedPivot: true }
        }

        if (editsBase) {
            // BASE IMAGE: any handle gesture is a rotated rect (R*S of an
            // axis-aligned rect), so commit is ONE updateFrameImage. A drag
            // past the opposite edge is a negative scale: the mirror, which a
            // flipped image's box starts with.
            const width0 = rect.maxX - rect.minX
            const height0 = rect.maxY - rect.minY
            const worldTransformation = (liveEntry?.baseRect ? liveEntry.transform : undefined)
                ?? { pivot: centre, translate: { x: 0, y: 0 }, scale: { x: baseFlip ? -1 : 1, y: 1 }, rotation: baseRot }
            const write = (next: FrameStateTransform, phase: ChangePhase) => {
                const c1 = applyTransformation(next, centre)
                const w1 = width0 * Math.abs(next.scale.x)
                const h1 = height0 * Math.abs(next.scale.y)
                const { flipX, rotation } = flipFromScale(next.scale.x, next.scale.y, next.rotation)
                const baseRect = { x: c1.x - w1 / 2, y: c1.y - h1 / 2, width: w1, height: h1, rotation, flipX }
                if (phase === "live") {
                    // WORLD-space: the display reads only `baseRect`.
                    setLiveMemberTransform({ frameId: frameId ?? "", elementId, transform: next, baseRect })
                    return
                }
                setLiveMemberTransform(null)
                setFrameImages(prev => prev.map(e => (e.id === elementId ? withFlipX({ ...e, ...baseRect }, flipX) : e)))
                emitAction({ type: "updateFrameImage", elementId, ...baseRect })
            }
            return { kind: "image", mode: "full", elementId, frameId, editsBase, localRect: rect, transformation: worldTransformation, write, fixedPivot: true }
        }

        // NON-BASE: the per-state TRS override, the same for every kind. Text
        // is UNIFORM: renderers apply a non-uniform scale through its
        // vertical part, so a free corner would lie.
        if (!frame) return undefined

        const live = liveEntry && !liveEntry.baseRect && !liveEntry.textBase ? liveEntry.transform : undefined
        const local = live ?? memberOverrideTransform(params, elementId)
        // An override from translateStateOverride pivots at (0, 0), the
        // FRAME'S CORNER, so the first handle move would fling the member.
        // Rebasing changes the pivot, not the mapping.
        const rebased = local
            ? rebasePivot(
                { ...local, pivot: { x: local.pivot.x + origin.x, y: local.pivot.y + origin.y } },
                centre,
            )
            : { pivot: centre, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 }
        // A base-rotated member displays override * R_own: compose its own
        // rotation UNDER on seed and strip it on write, about its FIXED POINT
        // (rect centre for images, top-left origin for text). Adding the angle
        // at the box centre is a different mapping. Exact for uniform scale;
        // for images only the linear part approximates (the parallelogram
        // seam).
        const ownFixedPoint = textObj ? { x: rect.minX, y: rect.minY } : pathObj ? anchorBoxCentre(pathObj.anchors) : centre
        const worldTransformation = composeOwnRotationUnder(rebased, ownFixedPoint, baseRot, baseFlip)
        const write = (next: FrameStateTransform, phase: ChangePhase) => {
            const cur = (latestNodesRef.current.find(n => n.id === frameId)?.params ?? {}) as unknown as VectorFrameParams
            const stripped = stripOwnRotationUnder(next, ownFixedPoint, baseRot, baseFlip)
            const localNext = {
                ...stripped,
                pivot: { x: stripped.pivot.x - origin.x, y: stripped.pivot.y - origin.y },
            }
            // Clearing on commit hands rendering back to the params.
            setLiveMemberTransform(phase === "commit" ? null : { frameId: frame.id, elementId, transform: localNext })
            const updated = setMemberOverrideTransform(cur, elementId, localNext)
            const w = animationParamWrite(cur, updated)
            if (w) {
                emitAction({ type: "paramChange", nodeId: frameId!, paramKey: w.paramKey, value: w.value, previousValue: w.previousValue, interim: phase === "live" })
            }
        }
        return {
            kind: pathId ? "path" as const : imageId ? "image" as const : "text" as const,
            mode: textId ? "uniform" as const : "full" as const,
            elementId, frameId, editsBase,
            localRect: rect, transformation: worldTransformation, write,
        }
    // The setters are stable; textRectsVersion stands in for the rect ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeDesignTool, selectedVectorPathIds, selectedFrameImageIds, selectedTextObjectIds, selectedFrameGroupIds, editingTextId, vectorPaths, vectorGroups, frameImages, texts, textRectsVersion, nodes, emitAction, liveMemberTransform, statePreviewFrameId, pathPoints.pathId])

    // Inside a transformed group the member is drawn through its parent
    // chain G: the box shows G * T, and a box result goes back as G^-1 * T'
    // before any writer sees it. Everything above stays in stored units.
    const memberTransform = React.useMemo((): MemberTransformHandle | undefined => {
        const h = ownTransform
        if (!h || h.kind === "group" || !h.frameId) return h
        const element = h.kind === "path" ? vectorPaths.find(p => p.id === h.elementId)
            : h.kind === "image" ? frameImages.find(e => e.id === h.elementId)
                : texts.find(t => t.id === h.elementId)
        if (!element) return h
        const G = memberChainDisplay({ nodes, paths: vectorPaths, groups: vectorGroups, images: frameImages, texts }, element)
        if (!G) return h
        return {
            ...h,
            transformation: composeChain(G, h.transformation),
            write: (next, phase) => h.write(stripChain(G, next), phase),
            chain: G,
        }
    }, [ownTransform, nodes, vectorPaths, vectorGroups, frameImages, texts])

    const displayFrameImages = React.useMemo(() => {
        const live = liveMemberTransform
        if (!live?.baseRect) return frameImages
        return frameImages.map(el => (el.id === live.elementId ? withFlipX({ ...el, ...live.baseRect }, live.baseRect!.flipX) : el))
    }, [frameImages, liveMemberTransform])

    // A locked or hidden member is picked in Contents, never edited on the
    // board (#1009): no chrome, so the board layer keeps drawing it.
    const boardEditPathId = React.useMemo(() => {
        const id = resolveEditPathId(selectedVectorPathIds, selectedFrameImageIds.size, selectedTextObjectIds.size, selectedFrameGroupIds.size, vectorPaths, frameStateData, pathPoints.pathId)
        const p = id ? vectorPaths.find(v => v.id === id) : undefined
        return p?.frameId && !memberFlagsOf(vectorGroups ?? []).pickable(p) ? null : id
    }, [selectedVectorPathIds, selectedFrameImageIds, selectedTextObjectIds, selectedFrameGroupIds, vectorPaths, vectorGroups, frameStateData, pathPoints.pathId])
    const editPathChain = React.useMemo(() => {
        const p = boardEditPathId ? vectorPaths.find(v => v.id === boardEditPathId) : undefined
        return p ? memberChainDisplay({ nodes, paths: vectorPaths, groups: vectorGroups, images: frameImages, texts }, p) : null
    }, [boardEditPathId, nodes, vectorPaths, vectorGroups, frameImages, texts])

    return { memberTransform, frameStateData, displayFrameImages, boardEditPathId, editPathChain, pathPoints }
}

function rotateAboutPoint(p: { x: number; y: number }, c: { x: number; y: number }, ang: number): { x: number; y: number } {
    const cos = Math.cos(ang)
    const sin = Math.sin(ang)
    const dx = p.x - c.x
    const dy = p.y - c.y
    return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos }
}

/** T o R_r0(about fix), keeping T's pivot: translate = M(pivot) - pivot.
 *  Exact when T.scale is uniform. */
function composeOwnRotationUnder(
    T: FrameStateTransform, fix: { x: number; y: number }, r0: number, flip = false,
): FrameStateTransform {
    if (r0 === 0 && !flip) return T
    // The own map: the mirror (in its own x, about `fix`), then the turn.
    const p = flip ? { x: 2 * fix.x - T.pivot.x, y: T.pivot.y } : T.pivot
    const mPivot = applyTransformation(T, rotateAboutPoint(p, fix, r0))
    return {
        pivot: T.pivot,
        scale: { x: flip ? -T.scale.x : T.scale.x, y: T.scale.y },
        rotation: T.rotation + r0,
        translate: { x: mPivot.x - T.pivot.x, y: mPivot.y - T.pivot.y },
    }
}

/** Inverse: T = M o R_-r0(about fix). */
function stripOwnRotationUnder(
    M: FrameStateTransform, fix: { x: number; y: number }, r0: number, flip = false,
): FrameStateTransform {
    if (r0 === 0 && !flip) return M
    // The own map undone: the turn back, then the mirror.
    const q = rotateAboutPoint(M.pivot, fix, -r0)
    const tPivot = applyTransformation(M, flip ? { x: 2 * fix.x - q.x, y: q.y } : q)
    return {
        pivot: M.pivot,
        scale: { x: flip ? -M.scale.x : M.scale.x, y: M.scale.y },
        rotation: M.rotation - r0,
        translate: { x: tPivot.x - M.pivot.x, y: tPivot.y - M.pivot.y },
    }
}
