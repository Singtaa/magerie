// The Frame's layers in DesignToolOverlays (#926 A10 step 6), one component
// per run: the overlays interleave them with their core layers (the Pen's
// strokes, the laser, the lasso, the node panels, the lasso's box), and that
// sibling order is paint and hit order, so each run returns a fragment where
// it stands. They take the tool and the viewport from DesignToolOverlays and
// the board's Frame values from FrameOverlaysContext (useFrameBoard), and
// read the member selection from the store: a Frame-only change renders them
// and not the overlays.

import React, { useMemo, useState, useRef, useLayoutEffect, useSyncExternalStore } from "react"
import type { SharedValue } from "../../animation"
import type { DesignTool } from "../../components"
import type { ToolMode } from "../../document"
import type { TransformGestureKind } from "../../lasso"
import type { SnapAxes } from "../../frame-snap"
import { ZoomTrackingTransformOverlay } from "../ZoomTrackingTransformOverlay"
import { useFrameOverlays } from "./frameBoardContext"
import { useFrameRulers } from "./useFrameRulers"
import { useJointLive } from "./jointLive"
import { VectorPenOverlay } from "./VectorPenOverlay"
import { PenPathOverlay } from "./PenPathOverlay"
import { TextToolOverlay } from "./TextToolOverlay"
import { VectorEditOverlay } from "./VectorEditOverlay"
import { EllipseArcHandles } from "./EllipseArcHandles"
import { FrameSizeLabel, FrameSnapGuides, memberBoxLabel } from "./FrameSnapGuides"
import { FrameSpacingHandles } from "./FrameSpacingHandles"
import type { PointSnapSession, SizeLabel } from "./types"

/** What every run takes from DesignToolOverlays: the tool and one viewport. */
interface FrameLayerProps {
    activeDesignTool: DesignTool | null
    toolMode: ToolMode
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    /** The style bar, the text chrome and the transform box re-render
     *  themselves on zoom via `useWorldScale`, so nothing above them renders
     *  per wheel tick. */
    subscribeScale: (listener: () => void) => () => void
    screenToWorld: (sx: number, sy: number) => { x: number; y: number }
}

/** The shape tools' and the Pen's capture, and the text tool: above the Pen
 *  strokes, under the laser. */
export const FrameToolLayers = React.memo(function FrameToolLayers({
    activeDesignTool, toolMode, viewportX, viewportY, viewportScale, subscribeScale, screenToWorld,
}: FrameLayerProps) {
    const o = useFrameOverlays()
    const { texts: selectedTextIds, editingText } = useSyncExternalStore(o.store.subscribe, o.store.getSelection)
    // The Arrow tool draws a Line with an arrow end (#847's heads).
    const arrowStyle = useMemo(() => ({ ...o.pathStyle, endMarker: "arrow" as const }), [o.pathStyle])
    // Its own selection border yields so ONE rect shows (the box's).
    const boxTargetTextId = o.box?.kind === "text" ? o.box.elementId : null
    return (
        <>
            {/* Vector path CAPTURE (#350) — freehand input + the in-progress
                preview. The committed paths are NOT here: they render in
                `BoardVectorContent`, inside the world container, so a Frame's
                members stack with its node. */}
            <VectorPenOverlay
                active={activeDesignTool === "path" || activeDesignTool === "rect" || activeDesignTool === "ellipse" || activeDesignTool === "polygon" || activeDesignTool === "star" || activeDesignTool === "line" || activeDesignTool === "arrow"}
                drawMode={
                    activeDesignTool === "rect" ? "rect"
                        : activeDesignTool === "ellipse" ? "ellipse"
                        : activeDesignTool === "polygon" ? "polygon"
                        : activeDesignTool === "star" ? "star"
                        : activeDesignTool === "line" || activeDesignTool === "arrow" ? "line"
                        : "freehand"
                }
                pathStyle={activeDesignTool === "arrow" ? arrowStyle : o.pathStyle}
                viewportX={viewportX}
                viewportY={viewportY}
                viewportScale={viewportScale}
                screenToWorld={screenToWorld}
                onPathCommit={o.path.commit}
            />
            <PenPathOverlay
                active={activeDesignTool === "pen-path"}
                pathStyle={o.pathStyle}
                viewportX={viewportX}
                viewportY={viewportY}
                viewportScale={viewportScale}
                subscribeScale={subscribeScale}
                screenToWorld={screenToWorld}
                onPathCommit={o.path.commit}
            />

            {/* Text tool overlay (#408) — places board-native text objects,
                renders committed texts in world space, and hosts the inline
                editor. Interactive (select/move/re-edit) under the Pointer
                tool, exactly like the vector overlay. */}
            <TextToolOverlay
                active={activeDesignTool === "text"}
                interactive={activeDesignTool === "pointer" && toolMode === "select"}
                texts={o.texts}
                selectedTextIds={selectedTextIds}
                editingTextId={editingText}
                defaults={o.textDefaults}
                viewportX={viewportX}
                viewportY={viewportY}
                viewportScale={viewportScale}
                subscribeScale={subscribeScale}
                screenToWorld={screenToWorld}
                onCreate={o.text.create}
                onSelect={o.text.select}
                onBeginEdit={o.text.beginEdit}
                onCommitText={o.text.commit}
                onMove={o.text.move}
                onResize={o.text.resize}
                onStyle={o.text.style}
                onObjectLayoutExternal={o.text.layout}
                boxTargetTextId={boxTargetTextId}
                suppressResizeBox={o.textGeometryLocked}
                transformChromeUp={o.box?.kind === "text"}
            />
        </>
    )
})

/** The pixel grid and the guides, the member box, the path edit chrome and
 *  style bar, the arc dots, the snap guides, the W x H label and the spacing
 *  handles: above the lasso, under the node panels. */
export const FrameMemberLayers = React.memo(function FrameMemberLayers({
    activeDesignTool, toolMode, viewportX, viewportY, viewportScale, subscribeScale, screenToWorld,
}: FrameLayerProps) {
    const o = useFrameOverlays()
    const { box, snap, align } = o
    const { paths: selectedPathIds, images: selectedImageIds, texts: selectedTextIds } = useSyncExternalStore(o.store.subscribe, o.store.getSelection)
    const frameDragOffsets = useSyncExternalStore(o.store.dragOffsets.subscribe, o.store.dragOffsets.get)
    // undefined: no resize gesture yet; null: snapping off for this one.
    const resizeSnapRef = useRef<PointSnapSession | null | undefined>(undefined)
    // The part of the member's box being dragged (its gesture's start to end).
    const [boxGesture, setBoxGesture] = useState<TransformGestureKind | null>(null)
    // The points box's label (VectorEditOverlay's PointsBox), over the selection's.
    const [pointsBoxLabel, setPointsBoxLabel] = useState<SizeLabel | null>(null)
    // The joint box's gesture in flight: the box draws from it, not from a
    // board render per move.
    const boxT = useJointLive(o.store.jointLive)?.transformation ?? box?.transformation
    const memberSnapPoint = box
        ? (wx: number, wy: number, ctrl: boolean, axes: SnapAxes) => {
            // A group's box snaps against its Frame minus the group and its members.
            if (resizeSnapRef.current === undefined) resizeSnapRef.current = box.kind === "group" && box.frameId
                ? snap.beginPoint(box.frameId, [box.elementId, ...(box.members ?? [])])
                : snap.beginPointForMember(box.elementId)
            return resizeSnapRef.current ? resizeSnapRef.current.snap(wx, wy, ctrl, axes) : { x: wx, y: wy }
        }
        : undefined
    // The pivot excludes nothing: its own shapes are the usual target.
    const pivotSnapRef = useRef<PointSnapSession | null | undefined>(undefined)
    const memberSnapPivot = box?.frameId
        ? (wx: number, wy: number, ctrl: boolean, axes: { x: boolean; y: boolean }) => {
            if (pivotSnapRef.current === undefined) {
                pivotSnapRef.current = snap.beginPoint(box.frameId!, [], box.kind === "group" ? box.elementId : undefined)
            }
            return pivotSnapRef.current ? pivotSnapRef.current.snap(wx, wy, ctrl, axes) : { x: wx, y: wy }
        }
        : undefined
    const memberSnapEnd = () => {
        resizeSnapRef.current?.end()
        resizeSnapRef.current = undefined
        pivotSnapRef.current?.end()
        pivotSnapRef.current = undefined
        setBoxGesture(null)
    }
    // The W x H label: the box chrome's live geometry (its angle while it
    // turns), else the selected members' drawn box.
    const sizeLabel = useMemo(
        () => box && boxT ? memberBoxLabel(box.localRect, boxT, boxGesture === "rotate") : snap.selectionLabel() ?? null,
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [box?.localRect, boxT, boxGesture, snap, selectedPathIds, selectedImageIds, selectedTextIds, o.paths, o.images, o.texts, o.frameStateData],
    )
    // A resize's distance marks, measured from the box as it lands.
    useLayoutEffect(() => {
        if ((boxGesture === "edge" || boxGesture === "corner") && sizeLabel) resizeSnapRef.current?.settle(sizeLabel.box, { gaps: true })
    }, [boxGesture, sizeLabel])
    // Smart selection: spacing reads the board's refs; these values are what change them.
    const frameSpacing = useMemo(
        () => activeDesignTool === "pointer" ? align.spacing() : null,
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [activeDesignTool, align, selectedPathIds, selectedImageIds, selectedTextIds, o.paths, o.images, o.texts, o.frameStateData, frameDragOffsets],
    )
    // Defensive: a selected id can briefly outlive its path during undo /
    // delete races.
    const selectedPaths = useMemo(() => o.paths.filter(p => selectedPathIds.has(p.id)), [o.paths, selectedPathIds])
    const { pixelGridLayer, guidesLayer } = useFrameRulers({
        boardAids: o.aids, nodes: o.nodes, onParamChange: o.onParamChange, topInset: o.topInset, interactive: activeDesignTool === "pointer" && toolMode === "select",
        screenToWorld, viewportX, viewportY, viewportScale, subscribeScale, frameDragOffsets, frameSnap: snap,
    })
    const editPathId = o.editPathId
    return (
        <>
            {/* Over the Frames, under the member handles and the node panels,
                so those win a press on a guide. */}
            {pixelGridLayer}
            {guidesLayer}

            {/* Frame member transform handles (#550 A2), under the node panels
                so a Frame popover covers them (#989): the SAME overlay,
                editing the selected member's per-state TRS. Mounted only in
                a non-base state (NodeGraph gates that), so it can never
                fight the base-geometry rule. Interim writes ride every
                move; the gesture commit lands one history entry. */}
            {box && (
                <ZoomTrackingTransformOverlay
                    subscribeScale={subscribeScale}
                    active
                    // Not modal: the board must stay clickable (other members,
                    // the frame's pill, nodes).
                    modal={false}
                    // A drag past the opposite edge flips, as the lasso does.
                    allowFlip
                    handleMode={box.mode}
                    pivotHandle={!box.fixedPivot}
                    localRect={box.localRect}
                    transformation={boxT ?? box.transformation}
                    viewportX={viewportX}
                    viewportY={viewportY}
                    viewportScale={viewportScale}
                    screenToWorld={screenToWorld}
                    onTransformationChange={(next) => {
                        const value = typeof next === "function" ? next(o.store.jointLive.get()?.transformation ?? box.transformation) : next
                        box.write(value, "live")
                    }}
                    onGestureCommit={() => box.write(o.store.jointLive.get()?.transformation ?? box.transformation, "commit")}
                    snapPoint={memberSnapPoint}
                    snapPivotPoint={memberSnapPivot}
                    onSnapEnd={memberSnapEnd}
                    onGestureStart={setBoxGesture}
                />
            )}

            {/* Vector edit overlay (#350 Phase 2): anchor + handle chrome for
                the selected path, and the style bar with its panels. Above
                the member box, so the bar and its Align panel take a press
                over the box's handles (a joint box sits right under the
                bar); under the arc dots, the spacing handles and the node
                panels. Anchor editing needs the path to be the ONLY selected
                member across ALL kinds (the committed layer then skips it,
                avoiding a double image); in a mixed Shift+click selection a
                lone path gets the dashed highlight like its peers. */}
            <VectorEditOverlay
                active={activeDesignTool === "pointer"}
                path={editPathId ? (o.paths.find(p => p.id === editPathId) ?? null) : null}
                frameStateData={o.frameStateData}
                chain={o.editPathChain}
                hasTransformChrome={!!box}
                onClosePoints={editPathId && o.pathPoints.pathId === editPathId ? o.pathPoints.close : undefined}
                pointBox={o.pathPoints.box}
                onPointsBoxLabel={setPointsBoxLabel}
                selectedPaths={selectedPaths}
                viewportX={viewportX}
                viewportY={viewportY}
                viewportScale={viewportScale}
                subscribeScale={subscribeScale}
                screenToWorld={screenToWorld}
                onEdit={o.path.edit}
                onDelete={o.path.delete}
                onDeselect={() => o.path.select("")}
                onBake={o.path.bake}
                onStyle={o.path.style}
                canBake={o.bar.canBake}
                canUseAsMask={o.bar.canUseAsMask}
                onUseAsMask={o.bar.onUseAsMask}
                stampTargetLabel={o.bar.stampTargetLabel}
                renderStampCurve={o.bar.renderStampCurve}
                onStamp={o.bar.onStamp}
                onAlign={align.alignMembers}
                onDistribute={align.distributeMembers}
                onTidy={align.tidyMembers}
                pointNudge={o.pointNudge}
                memberFields={o.fields}
            />

            {/* An ellipse's arc: above its box, so a dot wins the press. */}
            <EllipseArcHandles
                fields={o.fields}
                enabled={activeDesignTool === "pointer" && toolMode === "select"}
                pointsOpenId={o.pathPoints.pathId}
                viewportX={viewportX}
                viewportY={viewportY}
                viewportScale={viewportScale}
                subscribeScale={subscribeScale}
            />

            <FrameSnapGuides
                api={snap}
                viewportX={viewportX}
                viewportY={viewportY}
                viewportScale={viewportScale}
                subscribeScale={subscribeScale}
            />
            {/* At rest it labels the Pointer's box handles, so it goes with
                them; a gesture's label (a shape tool's draw) still shows. */}
            <FrameSizeLabel api={snap} rest={activeDesignTool === "pointer" ? pointsBoxLabel ?? sizeLabel : null} viewportX={viewportX} viewportY={viewportY} viewportScale={viewportScale} subscribeScale={subscribeScale} />
            <FrameSpacingHandles
                spacing={frameSpacing}
                api={snap}
                viewportX={viewportX}
                viewportY={viewportY}
                viewportScale={viewportScale}
                subscribeScale={subscribeScale}
                onRespace={align.respaceMembers}
                onSwap={align.swapMember}
            />
        </>
    )
})

/** The rulers (Shift+R): above everything else here, the lasso's box too. */
export const FrameRulerLayer = React.memo(function FrameRulerLayer({
    activeDesignTool, toolMode, viewportX, viewportY, viewportScale, subscribeScale, screenToWorld,
}: FrameLayerProps) {
    const o = useFrameOverlays()
    const frameDragOffsets = useSyncExternalStore(o.store.dragOffsets.subscribe, o.store.dragOffsets.get)
    // The rulers light the selection's extent, which the snap reads from the
    // board's refs: the selection, the lists here and the measured text boxes.
    useSyncExternalStore(o.store.subscribe, o.store.getSelection)
    useSyncExternalStore(o.store.textRects.version.subscribe, o.store.textRects.version.get)
    const { rulers } = useFrameRulers({
        boardAids: o.aids, nodes: o.nodes, onParamChange: o.onParamChange, topInset: o.topInset, interactive: activeDesignTool === "pointer" && toolMode === "select",
        screenToWorld, viewportX, viewportY, viewportScale, subscribeScale, frameDragOffsets, frameSnap: o.snap,
    })
    return <>{rulers}</>
})
