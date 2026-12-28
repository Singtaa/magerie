// Every committed vector path, image and text member. Inside the world
// container beside the node slots, because a Frame's art must stack with its
// node: native zIndex only orders SIBLINGS.
//
// Stacking, from the interaction store's per-node zOrder:
//
//   slotZIndex(z)         the Frame's body / fill, and every regular node
//   frameContentZIndex(z) that Frame's members - just above its own body
//   frameChromeZIndex(z)  that Frame's outline (FrameChromeLayer)
//
// WILD paths (no frameId) are board annotations like pen strokes and stay
// above every node (ABOVE_NODES_Z), as does the selection chrome.

import * as React from "react"
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import { View, Path, Image, isPrimaryPress, isContextClick } from "../../components"
import type { PointerEvent, TransformOperation } from "../../styles"
import type { SharedValue } from "../../animation"
import type { VectorPath, VectorGroup, VectorAnchor, FrameImageElement } from "../../graph-model"
import { vectorPathToSvgPath, vectorPathBounds, translateAnchors } from "../../vector"
import { pathReach, type GlideBounds } from "../boardGlide"
import { buildFrameRenderLists, makeDrawnAnchorReader, headPathStyle, FRAME_CLIP_INSET, type FrameTextRender, type PathTransform } from "./frameRenderItems"
import { imageMemberPlacement } from "./frameMemberPlacement"
import { useNodeInteraction, frameContentZIndex, type FrameContentOffset, type NodeInteractionStore } from "../interactionStore"
import { useFrameMaskTextures } from "./useFrameMaskTextures"
import { useVectorGradientTextures, type GradientPathItem } from "./useVectorGradientTextures"
import { VectorPathRamp, pivotTransform } from "./VectorPathRamp"
import { useNodeOutputTexture, type PlaybackStore } from "../../pipeline"
import { TextObjectView } from "./TextObjectView"
import { useColors } from "../../theme"
import type { ChangePhase, PressTime } from "../../utils"
import { pressTime } from "../../utils"
import { useFrameSnapApi, dragSnap, BODY_DRAG_THRESHOLD, type DragSnap, type GroupDragMembers } from "./useFrameSnap"
import { MemberBox } from "./MemberChrome"
import { useJointLive } from "./jointLive"
import { useValueChannel } from "./valueChannel"
import { jointDisplay } from "./frameJointTransform"
import { memberFlagsOf } from "./frameMemberFlags"
import { useFrameHovered, useFrameHoverTarget, type FrameHover } from "./frameHover"
import type { GroupBox } from "./frameGroupTransform"
import type { CommittedVectorPath, FrameRenderItem, FrameStateRenderData } from "./types"
import { useFrameContent } from "./frameBoardContext"

/** Mirrors NodeGraph's ABOVE_NODES_Z. */
const ABOVE_NODES_Z = 1_000_000_000

/** A zero-size pass-through at the world origin, never hit-tested; children
 *  that need picking set `pointerEvents: "auto"` themselves. Zero-size and
 *  `inheritViewportCull` on purpose (#848): a full-cover layer's rect is the
 *  container's size at the world ORIGIN, and the world container's viewport
 *  cull dropped the whole layer, every loose path with it, once the view
 *  moved more than a screen away from there. */
const LAYER_STYLE = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    overflow: "visible" as const,
    pointerEvents: "none" as const,
}

/** A box that paints nothing, as the first child of a zero-size layer: the
 *  world container culls a zero-size child by the box around its SIZED
 *  descendants, and a path has no size, so the layer's own paths must be
 *  stated. Without it a gradient's ramp off screen took every loose line with
 *  it. Inside, each item still culls on its own (`inheritViewportCull`), and
 *  a path never does. It carries the layer's testID: a zero-size View with
 *  one reads as collapsed to the layout audit. */
function reachStyle(b: GlideBounds | null) {
    return {
        position: "absolute" as const,
        left: b?.minX ?? 0,
        top: b?.minY ?? 0,
        width: b ? Math.max(1, b.maxX - b.minX) : 1,
        height: b ? Math.max(1, b.maxY - b.minY) : 1,
        pointerEvents: "none" as const,
    }
}

/** Asset cache, or the source node's LIVE output (paint the node, the frame
 *  follows). */
function resolveImageTex(
    el: FrameImageElement,
    assetTex: Map<string, { textureId: string; width: number; height: number }> | undefined,
    getNodeTex: ((nodeId: string) => string | null) | undefined,
): { textureId: string } | undefined {
    if (el.source.kind === "asset") return assetTex?.get(el.source.assetRef)
    const id = getNodeTex?.(el.source.nodeId)
    return id ? { textureId: id } : undefined
}

/** The active-state override maps the rect centre through the frame-local
 *  TRS; rotation rides the element transform. In Pointer mode a press-drag
 *  moves it; a non-base state routes through THE STATES RULE upstream. */
function FrameImageView({ el, localX, localY, offsetX = 0, offsetY = 0, tex, playbackStore, override, interactive, onEdit, onSelect, selected, viewportScale, keepMounted, groupDragMembers, hover }: {
    el: FrameImageElement
    /** NODE-source members subscribe to the live output, so they repaint when
     *  the pipeline publishes. */
    playbackStore?: PlaybackStore
    /** FRAME-LOCAL (the override TRS's space). */
    localX: number
    localY: number
    /** Added AFTER the TRS mapping: 0 inside a clip box, the frame origin in
     *  the flat world-space branch. */
    offsetX?: number
    offsetY?: number
    tex: { textureId: string } | undefined
    override?: { transform?: FrameStateRenderData["overrides"][string]["transform"]; opacity?: number; visible?: boolean }
    interactive?: boolean
    /** WORLD rect origin; "live" per move. */
    /** `deep`: Cmd/Ctrl held at the press, which moves a grouped member alone (#993). */
    onEdit?: (elementId: string, x: number, y: number, phase: ChangePhase, deep?: boolean) => void
    onSelect?: (elementId: string, additive?: boolean, deep?: boolean, at?: PressTime) => void
    groupDragMembers?: GroupDragMembers
    selected?: boolean
    viewportScale?: SharedValue<number>
    /** In the native playback lane: mount even when hidden. */
    keepMounted?: boolean
    hover?: FrameHover
}) {
    const colors = useColors()
    const sourceNodeId = el.source.kind === "node" ? el.source.nodeId : ""
    const liveTex = useNodeOutputTexture(sourceNodeId ? playbackStore : undefined, sourceNodeId)
    // Playback calls no React listeners (PlaybackStore.update): each tick's
    // picture goes straight onto the Image, or the member keeps a texture the
    // pipeline has replaced and turns blank (#1500). lateTex is a first output
    // that lands during playback, before there is an Image to write.
    const [lateTex, setLateTex] = useState<string | undefined>()
    useEffect(() => { setLateTex(undefined) }, [liveTex])
    const pictureTestID = `frame-image-picture-${el.id}`
    const bindingId = useId()
    useEffect(() => {
        if (!playbackStore || !sourceNodeId) return
        return playbackStore.registerNativeBinding(`frame-image-${bindingId}`, (snapshot) => {
            const next = snapshot.nodeOutputTextures.get(sourceNodeId)
            if (!next) return
            const image = magerie.findElementByTestId(pictureTestID) as unknown as { setTextureId: (id: string) => void } | null
            if (image) image.setTextureId(next)
            else setLateTex(next)
        })
    }, [playbackStore, sourceNodeId, pictureTestID, bindingId])
    const nodeTex = liveTex ?? lateTex
    const shownTex = sourceNodeId && nodeTex ? { textureId: nodeTex } : tex
    const frameSnap = useFrameSnapApi()
    const dragRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number; moved: boolean; lastX: number; lastY: number; snap: DragSnap } | null>(null)
    // The bounds show while dragging too, before it is the selection.
    const [dragging, setDragging] = useState(false)
    const hovered = useFrameHovered(hover, el.id)
    const testID = `frame-image-${el.id}`
    const handleDown = (e: PointerEvent) => {
        if (!interactive || !onEdit) return
        // Only the left button drags. A right press picks the member when it
        // isn't picked yet and goes on to the board's menu.
        if (!isPrimaryPress(e)) {
            if (isContextClick(e) && !selected) onSelect?.(el.id, false, e.metaKey || e.ctrlKey, pressTime(e))
            return
        }
        hover?.press()
        dragRef.current = { startX: e.x, startY: e.y, baseX: el.x, baseY: el.y, moved: false, lastX: el.x, lastY: el.y, snap: dragSnap(frameSnap, el.id, e, groupDragMembers) }
        magerie.findElementByTestId(testID)?.setPointerCapture?.()
        e.stopPropagation()
    }
    const handleMove = (e: PointerEvent) => {
        if (e.buttons === 0) hover?.modifiers(e.metaKey || e.ctrlKey)
        const d = dragRef.current
        if (!d || !onEdit) return
        const scale = (viewportScale?.value as number) || 1
        const dx = (e.x - d.startX) / scale
        const dy = (e.y - d.startY) / scale
        if (!d.moved && dx * dx + dy * dy < BODY_DRAG_THRESHOLD * BODY_DRAG_THRESHOLD) return
        if (!d.moved) setDragging(true)
        d.moved = true
        const sn = d.snap.snap(dx, dy, e)
        d.lastX = d.baseX + sn.dx
        d.lastY = d.baseY + sn.dy
        onEdit(el.id, d.lastX, d.lastY, "live", d.snap.deep)
        e.stopPropagation()
    }
    const handleUp = (e: PointerEvent) => {
        const d = dragRef.current
        dragRef.current = null
        setDragging(false)
        magerie.findElementByTestId(testID)?.releasePointerCapture?.()
        if (d?.moved && onEdit) {
            const scale = (viewportScale?.value as number) || 1
            const sn = d.snap.snap((e.x - d.startX) / scale, (e.y - d.startY) / scale, e)
            onEdit(el.id, d.baseX + sn.dx, d.baseY + sn.dy, "commit", d.snap.deep)
        } else if (d && !d.moved) {
            onSelect?.(el.id, e.shiftKey, e.metaKey || e.ctrlKey, pressTime(e))
        }
        e.stopPropagation()
    }
    const handleLost = () => {
        const d = dragRef.current
        dragRef.current = null
        setDragging(false)
        if (d?.moved && onEdit) onEdit(el.id, d.lastX, d.lastY, "commit", d.snap.deep)
    }
    const handleUpEnd = (e: PointerEvent) => {
        const d = dragRef.current
        handleUp(e)
        d?.snap.end()
    }
    const handleLostEnd = () => {
        const d = dragRef.current
        handleLost()
        d?.snap.end()
    }
    const p = imageMemberPlacement(el, localX, localY, offsetX, offsetY, override)
    const { width: w, height: h, innerRotation: innerRot, innerFlipX } = p
    // In the playback lane a hidden member still MOUNTS, or the lane has
    // nothing to bring back when it turns visible.
    if (!shownTex || (p.hidden && !keepMounted)) return null
    const content = (
        <>
            <Image
                testID={pictureTestID}
                textureId={shownTex.textureId}
                // Not "cover": the raster fills the member rect exactly and the
                // handles resize per axis, so cover made the board disagree
                // with the bake.
                resizeMode="stretch"
                // Fills the wrapper, so a resize is one write: the playback
                // lane rewrites one element per member.
                style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none" }}
            />
            {/* A sibling after the image: a border on the wrapper would be
                covered by the full-bleed image. */}
            {(selected || dragging) && <MemberBox testID={`frame-image-bounds-${el.id}`} color={colors.accent} />}
            {interactive && hovered && !selected && !dragging && <MemberBox testID={`frame-hover-${el.id}`} color={colors.accent} />}
        </>
    )
    return (
        <View
            testID={testID}
            style={{
                position: "absolute",
                left: p.left,
                top: p.top,
                width: w,
                height: h,
                opacity: p.hidden ? 0 : p.opacity,
                transform: p.transform,
                pointerEvents: interactive && onEdit && !p.hidden ? "auto" : "none",
                cursor: interactive && onEdit ? "move" : undefined,
            }}
            onPointerDown={handleDown}
            onPointerMove={handleMove}
            onPointerUp={handleUpEnd}
            onLostPointerCapture={handleLostEnd}
            onPointerEnter={hover ? (e: PointerEvent) => { if (e.buttons === 0) hover.enter(el.id) } : undefined}
            onPointerLeave={hover ? () => hover.leave(el.id) : undefined}
        >
            {innerRot !== 0 || innerFlipX ? (
                <View style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, transform: [{ rotate: `${innerRot}rad` }, ...(innerFlipX ? [{ scaleX: -1 }] : [])], pointerEvents: "none" }}>
                    {content}
                </View>
            ) : content}
        </View>
    )
}

/** Never fire: `interactive` is gated on onTextMove. */
const NOOP_TEXT_ID = (_id: string) => {}
const NOOP_TEXT_MOVE = (_id: string, _x: number, _y: number, _phase: ChangePhase) => {}

const VECTOR_PATH_TEST_ID_PREFIX = "vector-path-"

const PATH_STYLE = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
}

interface VectorPathHandlers {
    onPointerDown: (e: PointerEvent) => void
    onPointerMove: (e: PointerEvent) => void
    onPointerUp: (e: PointerEvent) => void
    onLostPointerCapture: () => void
    onPointerEnter: (e: PointerEvent) => void
    onPointerLeave: () => void
}

interface VectorPathViewProps extends CommittedVectorPath {
    interactive: boolean
    handlers?: VectorPathHandlers
    /** A second element for the same path: no canonical testID (the drag
     *  capture finds the hit target by it), no hit-test. See
     *  `PathGradients.flat`. */
    paintOnly?: boolean
    /** Invisible: the hit TWIN under a gradient's ramps. */
    hidden?: boolean
}

const VectorPathView = React.memo(function VectorPathView({ id, d, style, interactive, handlers, paintOnly, hidden }: VectorPathViewProps) {
    const live = interactive && !paintOnly
    return (
        <Path
            testID={paintOnly ? `vector-path-paint-${id}` : VECTOR_PATH_TEST_ID_PREFIX + id}
            d={d}
            style={{
                ...PATH_STYLE,
                ...style,
                ...(hidden ? { opacity: 0 } : {}),
                pointerEvents: live ? "auto" : "none",
                hitSlop: live ? 6 : 0,
                cursor: live ? "move" : undefined,
            }}
            onPointerDown={live ? handlers?.onPointerDown : undefined}
            onPointerMove={live ? handlers?.onPointerMove : undefined}
            onPointerUp={live ? handlers?.onPointerUp : undefined}
            onLostPointerCapture={live ? handlers?.onLostPointerCapture : undefined}
            onPointerEnter={live ? handlers?.onPointerEnter : undefined}
            onPointerLeave={live ? handlers?.onPointerLeave : undefined}
        />
    )
})

/** The inside of a closed path with no fill, picked while its box shows: a
 *  fill nobody sees under the path, with the path's own handlers, so a press
 *  in it captures the path's canonical element as a press on the stroke
 *  does. A member above still takes the press first. */
const VectorInsideView = React.memo(function VectorInsideView({ id, d, style, handlers }: {
    id: string
    d: string
    style: CommittedVectorPath["style"]
    handlers: VectorPathHandlers
}) {
    return (
        <Path
            testID={`vector-path-inside-${id}`}
            d={d}
            style={{
                ...PATH_STYLE,
                fill: style.stroke,
                stroke: "none",
                strokeWidth: 0,
                fillRule: style.fillRule,
                opacity: 0,
                pointerEvents: "auto",
                cursor: "move",
            }}
            onPointerDown={handlers.onPointerDown}
            onPointerMove={handlers.onPointerMove}
            onPointerUp={handlers.onPointerUp}
            onLostPointerCapture={handlers.onLostPointerCapture}
        />
    )
})

/** A path's line-end heads (#847). Pickable with the path's own handlers: a
 *  press here captures the path's canonical element, so the drag is the one a
 *  press on the stroke starts. */
const VectorHeadsView = React.memo(function VectorHeadsView({ id, d, style, interactive, handlers }: {
    id: string
    d: string
    style: CommittedVectorPath["style"]
    interactive: boolean
    handlers?: VectorPathHandlers
}) {
    return (
        <Path
            testID={`vector-path-heads-${id}`}
            d={d}
            style={{
                ...PATH_STYLE,
                ...style,
                pointerEvents: interactive ? "auto" : "none",
                cursor: interactive ? "move" : undefined,
            }}
            onPointerDown={interactive ? handlers?.onPointerDown : undefined}
            onPointerMove={interactive ? handlers?.onPointerMove : undefined}
            onPointerUp={interactive ? handlers?.onPointerUp : undefined}
            onLostPointerCapture={interactive ? handlers?.onLostPointerCapture : undefined}
            onPointerEnter={interactive ? handlers?.onPointerEnter : undefined}
            onPointerLeave={interactive ? handlers?.onPointerLeave : undefined}
        />
    )
})

/**
 * The slot's zIndex cannot order a Frame's members, so each Frame's group
 * takes its node's zOrder: raising a Frame raises its art. Subscribed per
 * frame so a z bump stays off NodeGraph's render path.
 */
const FrameZOrder = React.memo(function FrameZOrder({ frameId, store, render }: {
    frameId: string
    store: NodeInteractionStore
    render: (zIndex: number, live: FrameContentOffset | undefined) => React.ReactNode
}) {
    const slice = useNodeInteraction(store, frameId)
    return <>{render(slice.zOrder, slice.liveContent)}</>
})

/** `live` is the members' offset while an animated Alt+Shift+F eases the
 *  frame; z = 0 and no offset without a store. Per frame, so the ease
 *  re-renders only that wrapper. */
function withFrameZ(store: NodeInteractionStore | undefined, frameId: string, key: string, render: (z: number, live: FrameContentOffset | undefined) => React.ReactNode): React.ReactNode {
    if (!store) return <React.Fragment key={key}>{render(0, undefined)}</React.Fragment>
    return <FrameZOrder key={key} frameId={frameId} store={store} render={render} />
}


/** Memoized so capture-driven re-renders skip it. A CLIPPING frame's members
 *  render in its clip box (frame-local, overflow hidden); the rest flat in
 *  world space. */
export const BoardVectorContent = React.memo(function BoardVectorContent({
    store,
    interactive,
    viewportScale,
    frameClips,
    getNodeImageTexture,
    playbackStore,
    viewportScaleValue,
}: {
    interactive: boolean
    viewportScale?: SharedValue<number>
    frameClips?: Map<string, { x: number; y: number; width: number; height: number }>
    getNodeImageTexture?: (nodeId: string) => string | null
    playbackStore?: PlaybackStore
    /** Read at event time. */
    viewportScaleValue?: SharedValue<number>
    /** See FrameZOrder. */
    store?: NodeInteractionStore
}) {
    // The members and their handlers: FrameContent (frame/types.ts).
    const {
        jointLive, paths: pathsIn, groups: groupsIn, onPathSelect, onPathEdit, skipId, liftId, dragOffsets,
        frameStateData: frameStateDataIn, frameImages: frameImagesIn, frameImageTextures, onImageEdit, onImageSelect,
        selectedImageIds, selectedPathIds, selectionMembers, hover, frameTexts: frameTextsIn, skipTextId, selectedTextIds,
        onTextSelect, onTextBeginEdit, onTextMove, groupDragMembers, onTextLayout, boxTargetId,
    } = useFrameContent()
    const colors = useColors()
    const joint = useJointLive(jointLive)
    const frameDragOffsets = useValueChannel(dragOffsets, null)
    const { paths, groups, frameImages, frameTexts, frameStateData } = useMemo(
        () => jointDisplay(joint, { paths: pathsIn, groups: groupsIn, frameImages: frameImagesIn, frameTexts: frameTextsIn, frameStateData: frameStateDataIn }),
        [joint, pathsIn, groupsIn, frameImagesIn, frameTextsIn, frameStateDataIn],
    )
    // Locked, by itself or a group (#1009): drawn, but a press falls through.
    const lockedIds = useMemo(() => {
        const flags = memberFlagsOf(groups ?? [])
        const out = new Set<string>()
        for (const m of [...paths, ...(frameImages ?? []), ...(frameTexts ?? [])]) if (m.frameId && flags.locked(m)) out.add(m.id)
        return out
    }, [paths, groups, frameImages, frameTexts])
    // Where the outlines box a path: as the board draws it, group chain in.
    const drawnAnchors = useMemo(() => makeDrawnAnchorReader(groups, frameClips, frameStateData), [groups, frameClips, frameStateData])
    const { flat, clipGroups, flatFrames, frameMasks } = useMemo(
        () => buildFrameRenderLists({ paths, groups, frameImages, frameTexts, frameClips, frameStateData, skipId, skipTextId, liftId }),
        [paths, groups, skipId, skipTextId, liftId, frameClips, frameStateData, frameImages, frameTexts],
    )

    // Where the wild paths paint, as buildFrameRenderLists picks them.
    const wildReach = useMemo(() => {
        let b: GlideBounds | null = null
        for (const p of paths) {
            if (p.frameId || p.id === skipId) continue
            const r = pathReach(p)
            if (!r) continue
            b = b ? { minX: Math.min(b.minX, r.minX), minY: Math.min(b.minY, r.minY), maxX: Math.max(b.maxX, r.maxX), maxY: Math.max(b.maxY, r.maxY) } : r
        }
        return b
    }, [paths, skipId])

    // Refs keep the cached per-id handlers stable, so VectorPathView's memo
    // holds.
    const pathsRef = useRef(paths); pathsRef.current = paths
    const onPathSelectRef = useRef(onPathSelect); onPathSelectRef.current = onPathSelect
    const onPathEditRef = useRef(onPathEdit); onPathEditRef.current = onPathEdit
    const scaleRef = useRef(viewportScale); scaleRef.current = viewportScale
    const frameSnap = useFrameSnapApi()
    const frameSnapRef = useRef(frameSnap); frameSnapRef.current = frameSnap
    const groupDragMembersRef = useRef(groupDragMembers); groupDragMembersRef.current = groupDragMembers
    const selectionMembersRef = useRef(selectionMembers); selectionMembersRef.current = selectionMembers
    const hoverRef = useRef(hover); hoverRef.current = hover

    // One motion: a tap selects, a drag past the threshold moves.
    const dragRef = useRef<{ id: string; orig: VectorAnchor[]; startX: number; startY: number; moved: boolean; last: VectorAnchor[] | null; snap: DragSnap } | null>(null)
    const handlersRef = useRef(new Map<string, VectorPathHandlers>())
    const liveIds = useMemo(() => {
        const s = new Set<string>()
        for (const it of flat) if ("path" in it) s.add(it.path.id)
        for (const g of clipGroups) for (const it of g.items) if ("path" in it) s.add(it.path.id)
        for (const g of flatFrames) for (const it of g.items) if ("path" in it) s.add(it.path.id)
        return s
    }, [flat, clipGroups, flatFrames])
    for (const id of handlersRef.current.keys()) {
        if (!liveIds.has(id)) handlersRef.current.delete(id)
    }
    const getHandlers = (id: string): VectorPathHandlers => {
        let h = handlersRef.current.get(id)
        if (!h) {
            const captureId = VECTOR_PATH_TEST_ID_PREFIX + id
            const rawDelta = (e: PointerEvent, startX: number, startY: number) => {
                const scale = (scaleRef.current?.value as number) || 1
                return { dx: (e.x - startX) / scale, dy: (e.y - startY) / scale }
            }
            const snapped = (e: PointerEvent, d: NonNullable<typeof dragRef.current>) => {
                const r = rawDelta(e, d.startX, d.startY)
                const s = d.snap.snap(r.dx, r.dy, e)
                return translateAnchors(d.orig, s.dx, s.dy)
            }
            h = {
                onPointerDown: (e: PointerEvent) => {
                    // Only the left button drags; a right press picks the path
                    // and goes on to the board's menu, as on an image member.
                    if (!isPrimaryPress(e)) {
                        if (isContextClick(e) && !(selectionMembersRef.current?.() ?? []).includes(id)) onPathSelectRef.current?.(id, false, e.metaKey || e.ctrlKey, false, pressTime(e))
                        return
                    }
                    // Don't select yet: the edit path unmounts from this layer and
                    // would drop the capture mid-gesture. Select on up.
                    hoverRef.current?.press()
                    const src = pathsRef.current.find(p => p.id === id)
                    if (src) {
                        dragRef.current = { id, orig: src.anchors, startX: e.x, startY: e.y, moved: false, last: null, snap: dragSnap(frameSnapRef.current, id, e, groupDragMembersRef.current, true) }
                        magerie.findElementByTestId(captureId)?.setPointerCapture?.()
                    }
                    e.stopPropagation()
                },
                onPointerMove: (e: PointerEvent) => {
                    if (e.buttons === 0) hoverRef.current?.modifiers(e.metaKey || e.ctrlKey)
                    const d = dragRef.current
                    if (!d || d.id !== id) return
                    const { dx, dy } = rawDelta(e, d.startX, d.startY)
                    if (!d.moved && dx * dx + dy * dy < BODY_DRAG_THRESHOLD * BODY_DRAG_THRESHOLD) return
                    d.moved = true
                    const next = snapped(e, d)
                    d.last = next
                    onPathEditRef.current?.(id, next, "live", "body", d.snap.deep)
                    e.stopPropagation()
                },
                onPointerUp: (e: PointerEvent) => {
                    const d = dragRef.current
                    if (d && d.id === id) {
                        dragRef.current = null
                        magerie.findElementByTestId(captureId)?.releasePointerCapture?.()
                        if (d.moved) onPathEditRef.current?.(id, snapped(e, d), "commit", "body", d.snap.deep)
                        d.snap.end()
                    }
                    // A right press picked on the down; its up leaves a
                    // multi-selection whole, for the menu.
                    if (!isPrimaryPress(e)) return
                    // A moved multi-selection stays selected; a tap collapses to
                    // the tapped path.
                    const sel = d?.id === id && d.moved ? selectionMembersRef.current?.() ?? [] : []
                    const movedSelection = sel.length > 1 && sel.includes(id)
                    if (!movedSelection) onPathSelectRef.current?.(id, e.shiftKey, e.metaKey || e.ctrlKey, d?.id === id && d.moved, pressTime(e))
                    e.stopPropagation()
                },
                onLostPointerCapture: () => {
                    // Capture lost (alt-tab, a modal): commit the last position.
                    const d = dragRef.current
                    dragRef.current = null
                    if (d?.moved && d.last) onPathEditRef.current?.(id, d.last, "commit", "body", d.snap.deep)
                    d?.snap.end()
                },
                onPointerEnter: (e: PointerEvent) => {
                    if (e.buttons === 0) hoverRef.current?.enter(id)
                },
                onPointerLeave: () => hoverRef.current?.leave(id),
            }
            handlersRef.current.set(id, h)
        }
        return h
    }

    // Mask coverage, one texture per masked group. The lane epoch salts the
    // cache key: a stop must rebuild coverage even if the pose landed back
    // where it started (FrameStateRenderData.laneEpoch).
    const laneSalt = useMemo(() => {
        if (!frameStateData) return ""
        let out = ""
        for (const [id, sd] of frameStateData) if (sd.laneEpoch !== undefined) out += `${id}:${sd.laneEpoch}|`
        return out
    }, [frameStateData])
    const maskTextures = useFrameMaskTextures(frameMasks, frameClips, (viewportScale?.value as number) || 1, laneSalt)

    // One coverage texture and one memoized ramp per gradient paint.
    const gradientItems = useMemo(() => {
        const out: GradientPathItem[] = []
        const push = (it: FrameRenderItem) => {
            if ("path" in it && it.path.grad) out.push({ id: it.path.id, grad: it.path.grad, style: it.path.style })
        }
        for (const it of flat) push(it)
        for (const g of clipGroups) for (const it of g.items) push(it)
        for (const g of flatFrames) for (const it of g.items) push(it)
        return out
    }, [flat, clipGroups, flatFrames])
    const gradientTextures = useVectorGradientTextures(gradientItems, (viewportScale?.value as number) || 1)

    const renderItem = (p: CommittedVectorPath) => {
        const shaft = (
            <VectorPathView
                key={p.id}
                id={p.id}
                d={p.d}
                style={p.style}
                interactive={interactive && !lockedIds.has(p.id)}
                handlers={getHandlers(p.id)}
            />
        )
        const inside = interactive && p.id === boxTargetId && !p.grad && p.style.fill === "none" && p.style.stroke !== "none"
            && pathsRef.current.find(q => q.id === p.id)?.closed
            ? <VectorInsideView key={`inside-${p.id}`} id={p.id} d={p.d} style={p.style} handlers={getHandlers(p.id)} />
            : null
        const pathView = p.heads === undefined && !inside ? shaft : (
            <React.Fragment key={p.id}>
                {inside}
                {shaft}
                {p.heads !== undefined ? <VectorHeadsView id={p.id} d={p.heads} style={headPathStyle(p.style)} interactive={interactive && !lockedIds.has(p.id)} handlers={getHandlers(p.id)} /> : null}
            </React.Fragment>
        )
        // A gradient fill paints under the <Path>, a gradient stroke over it,
        // as one <Path> would. The ramps ride the item's wrapper, so `grad.xf`
        // is set only when the transform is baked into `d`.
        const fillPaint = p.grad?.fill ? gradientTextures.get(p.id, "fill") : undefined
        const strokePaint = p.grad?.stroke ? gradientTextures.get(p.id, "stroke") : undefined
        const view = (fillPaint || strokePaint) && p.grad ? (
            <React.Fragment key={p.id}>
                {/* The hit TWIN: PathHitTest only tests a visible paint, and the
                    painted path's ramps are blanked. */}
                <VectorPathView
                    key={`hit-${p.id}`}
                    id={p.id}
                    d={p.d}
                    style={{ ...p.style, ...p.grad.flat }}
                    hidden
                    interactive={interactive && !lockedIds.has(p.id)}
                    handlers={getHandlers(p.id)}
                />
                {fillPaint ? <VectorPathRamp id={p.id} kind="fill" box={p.grad.box} paint={fillPaint} xf={p.grad.xf} opacity={p.style.opacity} /> : null}
                <VectorPathView key={`paint-${p.id}`} id={p.id} d={p.d} style={p.style} paintOnly interactive={false} />
                {/* Solid heads; a ramp stroke's heads are in its coverage. */}
                {p.heads !== undefined ? <VectorHeadsView key={`heads-${p.id}`} id={p.id} d={p.heads} style={headPathStyle(p.style)} interactive={false} /> : null}
                {strokePaint ? <VectorPathRamp id={p.id} kind="stroke" box={p.grad.box} paint={strokePaint} xf={p.grad.xf} opacity={p.style.opacity} /> : null}
            </React.Fragment>
        ) : pathView
        if (!p.xf) return view
        // Native TRS about the pivot. `pivotTransform` carries the reason the
        // pivot folds into the translation on a zero-size wrapper.
        return (
            <View
                key={`xf-${p.id}`}
                testID={`vector-path-xf-${p.id}`}
                style={{
                    position: "absolute", left: 0, top: 0, width: 0, height: 0, pointerEvents: "none",
                    transform: pivotTransform(p.xf),
                    transformOrigin: [0, 0] as [number, number],
                }}
            >
                {view}
            </View>
        )
    }

    const renderWorldItem = (it: FrameRenderItem) => ("image" in it ? (
        <FrameImageView
            key={`img-${it.image.el.id}`}
            el={it.image.el}
            localX={it.image.localX}
            localY={it.image.localY}
            offsetX={it.image.offsetX}
            offsetY={it.image.offsetY}
            tex={resolveImageTex(it.image.el, frameImageTextures, getNodeImageTexture)}
            playbackStore={playbackStore}
            override={it.image.override}
            interactive={interactive && !lockedIds.has(it.image.el.id)}
            onEdit={onImageEdit}
            groupDragMembers={groupDragMembers}
            onSelect={onImageSelect}
            selected={selectedImageIds?.has(it.image.el.id)}
            viewportScale={viewportScale}
            keepMounted={it.laneManaged}
            hover={hover}
        />
    ) : "text" in it ? renderText(it.text, it.laneManaged) : renderItem(it.path))

    const renderMember = (it: FrameRenderItem) => ("image" in it ? (
        <FrameImageView
            key={`img-${it.image.el.id}`}
            el={it.image.el}
            localX={it.image.localX}
            localY={it.image.localY}
            tex={resolveImageTex(it.image.el, frameImageTextures, getNodeImageTexture)}
            playbackStore={playbackStore}
            override={it.image.override}
            interactive={interactive && !lockedIds.has(it.image.el.id)}
            onEdit={onImageEdit}
            groupDragMembers={groupDragMembers}
            onSelect={onImageSelect}
            selected={selectedImageIds?.has(it.image.el.id)}
            viewportScale={viewportScale}
            keepMounted={it.laneManaged}
            hover={hover}
        />
    ) : "text" in it ? renderText(it.text, it.laneManaged) : renderItem(it.path))

    /**
     * One masked View per run of adjacent members sharing a mask group: the mask
     * must clip the group's composite, or a partial-alpha mask double-darkens
     * where members overlap. The wrapper covers the clip box, the coverage
     * texture's space, and adds no layout.
     */
    const renderMaskedRuns = (
        items: FrameRenderItem[],
        frameId: string,
        rect: { width: number; height: number },
        render: (it: FrameRenderItem) => React.ReactNode,
    ) => {
        const out: React.ReactNode[] = []
        let i = 0
        while (i < items.length) {
            const groupId = items[i].maskGroupId
            let j = i + 1
            while (j < items.length && items[j].maskGroupId === groupId) j++
            const run = items.slice(i, j)
            const tex = groupId ? maskTextures.get(frameId, groupId) : undefined
            if (groupId && tex) {
                out.push(
                    <View
                        key={`mask-${frameId}-${groupId}-${i}`}
                        testID={`vector-mask-${frameId}-${groupId}`}
                        style={{
                            position: "absolute", left: 0, top: 0,
                            width: rect.width, height: rect.height,
                            overflow: "visible",
                            pointerEvents: "box-none",
                            maskTexture: tex,
                        }}
                    >
                        {run.map(render)}
                    </View>,
                )
            } else {
                for (const it of run) out.push(render(it))
            }
            i = j
        }
        return out
    }

    /** The same component the wild-text layer mounts, so the two can't drift. */
    const renderText = (r: FrameTextRender, laneManaged?: boolean) => (
        <TextObjectView
            key={`txt-${r.el.id}`}
            keepMounted={laneManaged}
            t={r.el}
            localX={r.localX}
            localY={r.localY}
            offsetX={r.offsetX}
            offsetY={r.offsetY}
            override={r.override}
            interactive={interactive && !!onTextMove && !lockedIds.has(r.el.id)}
            selected={selectedTextIds?.has(r.el.id) === true && r.el.id !== boxTargetId}
            accentColor={colors.accent}
            viewportScale={viewportScaleValue ?? viewportScale}
            onSelect={onTextSelect ?? NOOP_TEXT_ID}
            onBeginEdit={onTextBeginEdit ?? NOOP_TEXT_ID}
            onMove={onTextMove ?? NOOP_TEXT_MOVE}
            groupDragMembers={groupDragMembers}
            hover={hover}
            // Not while the lane moves it: Yoga's per-edge rounding flips the
            // width by a pixel each frame, and each flip re-rendered NodeGraph.
            onLayout={laneManaged ? undefined : onTextLayout}
        />
    )

    return (
        <>
            {/* Wild paths: one wrapper above every node slot. */}
            <View
                inheritViewportCull
                style={{ ...LAYER_STYLE, zIndex: ABOVE_NODES_Z }}
            >
                <View testID="vector-paths-layer" style={reachStyle(wildReach)} />
                {flat.map(it => renderWorldItem(it))}
            </View>
            {/* Non-clipping frames: a zero-size wrapper per frame carries the
                live drag offset as ONE transform. */}
            {flatFrames.map(g => withFrameZ(store, g.frameId, `flat-${g.frameId}`, (z, live) => {
                const off = frameDragOffsets?.get(g.frameId) ?? live
                const scale = off?.scale
                if (scale !== undefined && off) {
                    // Scale about the frame origin: the outer zero-size wrapper
                    // sits there; the inner shifts the items back by it.
                    const ox = off.ox ?? 0, oy = off.oy ?? 0
                    return (
                        <View
                            key={`flat-${g.frameId}`}
                            testID={`vector-flat-${g.frameId}`}
                            inheritViewportCull
                            style={{
                                position: "absolute", left: ox + off.dx, top: oy + off.dy, width: 0, height: 0,
                                overflow: "visible", pointerEvents: "none",
                                zIndex: frameContentZIndex(z),
                                transform: [{ scale }], transformOrigin: [0, 0],
                            }}
                        >
                            <View inheritViewportCull style={{ position: "absolute", left: -ox, top: -oy, width: 0, height: 0, overflow: "visible", pointerEvents: "none" }}>
                                {g.items.map(it => renderWorldItem(it))}
                            </View>
                        </View>
                    )
                }
                return (
                    <View
                        key={`flat-${g.frameId}`}
                        testID={`vector-flat-${g.frameId}`}
                        inheritViewportCull
                        style={{
                            position: "absolute", left: 0, top: 0, width: 0, height: 0,
                            overflow: "visible",
                            pointerEvents: "none",
                            zIndex: frameContentZIndex(z),
                            transform: off ? [{ translateX: off.dx }, { translateY: off.dy }] : undefined,
                        }}
                    >
                        {g.items.map(it => renderWorldItem(it))}
                    </View>
                )
            }))}
            {clipGroups.map(g => withFrameZ(store, g.frameId, `clip-${g.frameId}`, (z, live) => {
                // The box follows the frame; its contents are frame-local. An
                // animated Alt+Shift+F scales it about the box's top-left.
                const off = frameDragOffsets?.get(g.frameId) ?? live
                return (
                <View
                    testID={`vector-clip-${g.frameId}`}
                    style={{
                        position: "absolute",
                        left: g.rect.x + (off?.dx ?? 0),
                        top: g.rect.y + (off?.dy ?? 0),
                        width: g.rect.width,
                        height: g.rect.height,
                        overflow: "hidden",
                        zIndex: frameContentZIndex(z),
                        ...(off?.scale !== undefined ? { transform: [{ scale: off.scale }], transformOrigin: [0, 0] as [number, number] } : {}),
                        // Not "box-none": that made the box a self-hit eating empty
                        // clicks meant for the frame body. Children still hit-test.
                        pointerEvents: "none",
                    }}
                >
                    {renderMaskedRuns(g.items, g.frameId, g.rect, renderMember)}
                </View>
                )
            }))}
            {/* Above every member of every frame. */}
            {interactive && selectedPathIds && selectedPathIds.size > 0 && (
                <View
                    inheritViewportCull
                    style={{ ...LAYER_STYLE, zIndex: ABOVE_NODES_Z }}
                >
                    <SelectionHighlightLayer
                        paths={paths}
                        selectedIds={selectedPathIds}
                        editPathId={skipId ?? null}
                        color={colors.accent}
                        drawnAnchors={drawnAnchors}
                    />
                </View>
            )}
            {interactive && hover && (
                <View inheritViewportCull style={{ ...LAYER_STYLE, zIndex: ABOVE_NODES_Z }}>
                    <HoverOutlineLayer hover={hover} paths={paths} groups={groups} selectedPathIds={selectedPathIds} editPathId={skipId ?? null} color={colors.accent} drawnAnchors={drawnAnchors} />
                </View>
            )}
        </>
    )
})

/** World units, like the pen-stroke selection bbox. */

/**
 * Every selected path but the edit path (its anchor chrome is its own
 * affordance), one box each. Visual only, so a click falls through and
 * collapses the selection to that path.
 */
const SelectionHighlightLayer = React.memo(function SelectionHighlightLayer({
    paths,
    selectedIds,
    editPathId,
    color,
    drawnAnchors,
}: {
    paths: VectorPath[]
    selectedIds: Set<string>
    editPathId: string | null
    color: string
    drawnAnchors: (p: VectorPath) => VectorAnchor[]
}) {
    const rects = useMemo(() => {
        if (selectedIds.size === 0) return []
        const out: { id: string; left: number; top: number; width: number; height: number }[] = []
        for (const p of paths) {
            if (!selectedIds.has(p.id) || p.id === editPathId) continue
            const b = vectorPathBounds({ ...p, anchors: drawnAnchors(p) })
            if (!b) continue
            out.push({
                id: p.id,
                left: b.minX,
                top: b.minY,
                width: b.maxX - b.minX,
                height: b.maxY - b.minY,
            })
        }
        return out
    }, [paths, selectedIds, editPathId, drawnAnchors])

    // Only the edit path selected: nothing to draw, the testID stays.
    if (rects.length === 0) return <View testID="vector-selection-layer" style={reachStyle(null)} />
    const minX = Math.min(...rects.map(r => r.left)), minY = Math.min(...rects.map(r => r.top))
    return (
        <>
            {/* The boxes are sized, so the layer's cull box is theirs already;
                this states it again only to carry the testID (reachStyle). */}
            <View testID="vector-selection-layer" style={reachStyle({
                minX, minY,
                maxX: Math.max(...rects.map(r => r.left + r.width)),
                maxY: Math.max(...rects.map(r => r.top + r.height)),
            })} />
            {rects.map(r => <MemberBox key={r.id} testID={`vector-path-selection-${r.id}`} rect={r} color={color} />)}
        </>
    )
})

/**
 * The hover outline for a path or a group (an image's or text's draws in its
 * own view). A path's is its own shape where the board draws it, group chain
 * and override included, in a 1 pt line at any zoom (Figma), so among
 * overlapping shapes it shows which one a click takes. A group's is the box
 * selection draws, turned with it. Visual only.
 */
const HoverOutlineLayer = React.memo(function HoverOutlineLayer({ hover, paths, groups, selectedPathIds, editPathId, color, drawnAnchors }: {
    hover: FrameHover
    paths: VectorPath[]
    groups?: VectorGroup[]
    selectedPathIds?: Set<string>
    editPathId: string | null
    color: string
    drawnAnchors: (p: VectorPath) => VectorAnchor[]
}) {
    const target = useFrameHoverTarget(hover)
    const outline = useMemo((): { d: string } | { box: NonNullable<ReturnType<typeof turnedBox>> } | null => {
        if (target?.kind === "path") {
            if (target.id === editPathId || selectedPathIds?.has(target.id)) return null
            const p = paths.find(q => q.id === target.id)
            const d = p ? vectorPathToSvgPath({ ...p, anchors: drawnAnchors(p) }) : ""
            return d ? { d } : null
        }
        const g = target?.kind === "group" ? hover.groupBox() : null
        const box = g ? turnedBox(g) : null
        return box ? { box } : null
    // The group's box reads the scene through the hover; `groups` says it moved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [target, hover, paths, groups, selectedPathIds, editPathId, drawnAnchors])
    if (!target || !outline) return null
    if ("d" in outline) {
        return (
            <Path
                testID={`frame-hover-${target.id}`}
                d={outline.d}
                style={{ position: "absolute", left: 0, top: 0, stroke: color, strokeWidth: 1, strokeScreenSpace: true, fill: "none", pointerEvents: "none" }}
            />
        )
    }
    const { box } = outline
    return (
        <View
            style={{
                position: "absolute", left: box.left, top: box.top, width: box.width, height: box.height, pointerEvents: "none",
                ...(box.rotation ? { transform: [{ rotate: `${box.rotation}rad` }], transformOrigin: box.origin } : {}),
            }}
        >
            <MemberBox testID={`frame-hover-${target.id}`} color={color} />
        </View>
    )
})

/** A group's box where the board draws it: the rect scaled about the pivot
 *  and moved, then turned about the moved pivot (trsAffine's order). */
function turnedBox(box: GroupBox): { left: number; top: number; width: number; height: number; rotation: number; origin: [number, number] } | null {
    const { pivot: p, translate: t, scale: s, rotation } = box.transformation
    const r = box.localRect
    const x0 = p.x + (r.minX - p.x) * s.x, x1 = p.x + (r.maxX - p.x) * s.x
    const y0 = p.y + (r.minY - p.y) * s.y, y1 = p.y + (r.maxY - p.y) * s.y
    const left = Math.min(x0, x1) + t.x, top = Math.min(y0, y1) + t.y
    const width = Math.abs(x1 - x0), height = Math.abs(y1 - y0)
    if (!(width > 0) || !(height > 0)) return null
    return { left, top, width, height, rotation, origin: [(p.x + t.x - left) / width, (p.y + t.y - top) / height] }
}
