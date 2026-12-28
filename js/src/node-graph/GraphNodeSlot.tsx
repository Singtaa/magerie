// GraphNodeSlot — one node's full render unit (body + ports + pill +
// popovers), extracted from NodeGraph.tsx's inline render map (#314).
//
// The slot subscribes to its own node's interaction slice (isSelected /
// isDragging / selectedCount / zOrder) on the NodeInteractionStore, so
// selection changes and drag promotion re-render ONLY the affected slots —
// NodeGraph's ~7400-line body stays out of the loop entirely. Everything
// else the body needs arrives as two props: `facts`, what the graph says about
// THIS node (hooks/useSlotFacts, reused while unchanged), and `ctx`, one
// object of stable handlers and mode flags that NodeGraph memoizes. React.memo
// on the slot bails out when the node, its facts and the ctx are unchanged, so
// a graph change re-renders only the slots it touched (#793). (This replaced
// the old nodeElCache element-reuse machinery, which only worked during drags.)
//
// Stacking: the slot renders inside a zero-size pass-through wrapper whose
// native `zIndex` is the store zOrder — see the GraphNodeSlot docstring.

import React, { memo, useCallback, useMemo, useRef, useSyncExternalStore } from "react"
import { useColors, useNodeGraph, useTypography } from "../theme"
import { nodeBorderStyle } from "./nodeBorder"
import { View, Pressable, Icon, Image, stopUnlessContextClick } from "../components"
import { Text } from "../components"
import { Node } from "./Node"
import { buildTimelapseControlProps } from "./timelapseControls"
import { NodeTitlePill } from "./Node"
import { Tooltip } from "../tooltip"
import { Port } from "./Port"
import { useSubgraphPortReorder } from "./hooks"
import { renderNodePortCircles } from "./NodePortCircles"
import { HistoryPopover } from "./HistoryPopover"
import { useNodeShell, useTimelineWiring, useActionLogTick, useNodePaintSignal } from "./hooks"
import { ImageTitlePillRow, IMAGE_TITLE_PILL_HEIGHT } from "./ImageNodePillBlock"
import { useNodeSlot, slotZIndex, NodeInteractionStore, type NodeInteractionSlice } from "./interactionStore"
import { calculateNodeMinSize } from "./nodeFactory"
import { imagePaintScope } from "./imageNodeMode"
import { isPortVisibleForParams } from "../graph-model"
import type { NativeSessionEntry } from "./hooks/usePainting"
import { rendersExportBadge, InstanceLinkBadge } from "./NodeBadges"
import { NodeStatusContext } from "./nodeStatus"
import type { GraphNodeSlotCtx, SlotFacts, NodeBodyProps } from "./graphNodeSlotCtx"
export type { GraphNodeSlotCtx, SlotFacts } from "./graphNodeSlotCtx"
import { getNodeBody } from "./nodeBodies"
import { countSlotRender } from "./boardTiming"
import type { ActionLog } from "../actions"
import type { FilterDropTarget } from "./hooks"
import type { PlaybackStore } from "../pipeline"
import { routeParamWriteToCurve } from "./paramWiring"
import type { PenStroke } from "../graph-model"
import type { ExportClassification } from "../board"
import type { PointerEvent } from "../styles"
import type { SharedTransform } from "../styles"
import { AnchoredPanel } from "./NodePanelLayer"
import {
    type GraphNode,
    type Connection as ConnectionData,
    type SelectModifiers,
    type NodeChromeHandlers,
    type PortType,
    NODE_WIDTH,
    NODE_HEIGHT,
    PILL_LINK_ICON_SIZE,
    crossDocLibraryKind,
    isCrossDocRef,
} from "./types"
import type { ChangePhase } from "../utils"




export interface GraphNodeSlotProps {
    node: GraphNode
    facts: SlotFacts
    ctx: GraphNodeSlotCtx
}

const IMAGE_POPOVER_GAP = 6
/** Layers with eight rows, its most before its list scrolls (462). */
export const LAYERS_PANEL_MAX_HEIGHT = 470
/** History with its settings, the size warning and the limit note open (126). */
export const HISTORY_PANEL_MAX_HEIGHT = 130

/** An Image node's Layers or History popover, always south of the pill and
 *  at most `maxHeight` tall (AnchoredPanel). Through NodePanel, so a later
 *  node can't cover it (#750). `pillTop`: the pill's top from the node's
 *  top-left. */
function ImageNodePopover({ node, nodeW, nodeH, pillTop, hasPill, width, maxHeight, alignItems, getScale, sharedTransform, children }: {
    node: GraphNode
    nodeW: number
    nodeH: number
    pillTop: number
    /** No pill: it opens where the pill would be. */
    hasPill: boolean
    width: number
    maxHeight: number
    alignItems: "center" | "stretch"
    getScale: () => number
    sharedTransform?: SharedTransform
    children: React.ReactNode
}) {
    return (
        <AnchoredPanel
            node={{ x: node.x, y: node.y, width: nodeW, height: nodeH }}
            sharedTransform={sharedTransform}
            anchorTestId={hasPill ? `node-title-pill-${node.id}` : undefined}
            anchorTop={pillTop}
            anchorHeight={hasPill ? IMAGE_TITLE_PILL_HEIGHT : 0}
            gap={hasPill ? IMAGE_POPOVER_GAP : 0}
            getScale={getScale}
            width={width}
            maxHeight={maxHeight}
            alignItems={alignItems}
        >
            <View
                style={{ pointerEvents: "auto" }}
                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
            >
                {children}
            </View>
        </AnchoredPanel>
    )
}

/**
 * Render one node: its body (the registered one, nodeBodyRegistry, else the
 * generic <Node>), ports, and (for image nodes) the title pill sibling and the Layers / History popovers (in the NodePanel
 * host, above every slot). Mirrors the old inline
 * flatMap body line-for-line; the only data-flow change is that isSelected /
 * isDragging / selectedCount / zOrder come from the interaction store
 * subscription.
 *
 * The slot's elements render inside ONE zero-size pass-through wrapper that
 * carries the node's stacking as a native `zIndex` (slotZIndex; it leaves room above each node for a Frame's art and outline), so a bumpZ at drag
 * promotion lifts the whole slot (body + ports + pill) above its
 * sibling slots immediately — paint AND hit-testing — with no NodeGraph
 * render and no node-array re-sort. `inheritViewportCull` keeps per-node
 * culling alive inside the world container despite the zero-size wrapper.
 */
// Renders per node id: pins the memo boundary, which a slotCtx that changes
// identity defeats for every node on the board at once.
const slotRenderCounts = new Map<string, number>()
/** Test seam. */
export function _getSlotRenderCountsForTests(): ReadonlyMap<string, number> { return slotRenderCounts }

// Inner component: holds the hook and renders the full node. Mounted once the
// node is hydrated, so a placeholder subscribes to nothing else.
const GraphNodeSlotInner = memo(function GraphNodeSlotInner({ node: committed, facts, ctx }: { node: GraphNode; facts: SlotFacts; ctx: GraphNodeSlotCtx }) {
    slotRenderCounts.set(committed.id, (slotRenderCounts.get(committed.id) ?? 0) + 1)
    countSlotRender()
    const { slice, node } = useNodeSlot(ctx.store, committed)
    const { nodeError, upstreamError } = facts
    const paintActive = ctx.isBrushMode
    const status = useMemo(() => ({ error: nodeError, upstreamError, paintActive }), [nodeError, upstreamError, paintActive])
    // A node a paste or drop made takes the keys on the first press into it.
    const store = ctx.store
    const nodeId = committed.id
    const takeKeys = useCallback(() => store.takeKeys(nodeId), [store, nodeId])
    return (
        <NodeStatusContext.Provider value={status}>
        <View
            style={{
                position: "absolute",
                left: 0,
                top: 0,
                width: 0,
                height: 0,
                pointerEvents: "box-none",
                zIndex: slotZIndex(slice.zOrder),
            }}
            inheritViewportCull
            onPointerDownCapture={slice.keysDeferred ? takeKeys : undefined}
        >
            <GraphNodeSlotBody node={node} facts={facts} ctx={ctx} isSelected={slice.isSelected} isDragging={slice.isDragging}
                isHovered={slice.isHovered} soleSelected={slice.isSelected && slice.selectedCount === 1}
                takesKeys={slice.isSelected && slice.selectedCount === 1 && !slice.keysDeferred} nudgeVersion={slice.nudgeVersion} />
        </View>
        </NodeStatusContext.Provider>
    )
})

// The slot's own id in the board's slot store (boardSlots.ts): a hydration
// (#917) or a param commit's patch (#960) renders this slot and no other.
export const GraphNodeSlot = memo(function GraphNodeSlot({ node, facts, ctx }: GraphNodeSlotProps) {
    const { slots } = ctx
    const id = node.id
    const subscribe = useCallback((listener: () => void) => slots.subscribe(id, listener), [slots, id])
    useSyncExternalStore(subscribe, () => slots.version(id))
    if (!slots.hydrated(id)) return <NodePlaceholder node={node} />
    return <GraphNodeSlotInner node={slots.node(id) ?? node} facts={slots.facts(id) ?? facts} ctx={ctx} />
})

/** A node not hydrated yet (#917): its frame and name at its place, no
 *  ports, controls or handlers (a press passes through to the board). */
function NodePlaceholder({ node }: { node: GraphNode }) {
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()
    const width = node.width ?? NODE_WIDTH
    const height = node.height ?? calculateNodeMinSize(node.type, node.params as Record<string, unknown> | undefined, node.minimal).height
    return (
        <View
            testID={`node-placeholder-${node.id}`}
            style={{
                position: "absolute", left: node.x, top: node.y, width, height,
                backgroundColor: colors.nodeBackground,
                borderRadius: ng.nodeBorderRadius,
                ...nodeBorderStyle(ng, colors, { selected: false, hidden: !!node.hidden }),
                pointerEvents: "none",
            }}
            inheritViewportCull
        >
            <Text testID={`node-placeholder-label-${node.id}`} numberOfLines={1} style={{ color: colors.textSecondary, fontSize: typo.fontSizeBase, paddingHorizontal: 12, paddingTop: 10 }}>
                {node.label || node.type}
            </Text>
        </View>
    )
}

// collectDownstreamVideoMonitors moved to videoNodeShared.ts (#469 ratchet);
// the memo around it moved to hooks/useTimelineWiring.ts (#315 line cap).

// The body is memoized apart from the zIndex wrapper above: a document-order
// change (a moved node goes to the end of the array) restacks the wrappers it
// shifts and renders no body. isHovered / nudgeVersion are not read here; they are props so a hover flip (port visibility) or a nudge re-renders the body.
// soleSelected, not the raw count: a restack after a drag re-reads every shifted slice, and a count that grew since would re-render every body (#793).
type SlotBodyProps = GraphNodeSlotProps & Pick<NodeInteractionSlice, "isSelected" | "isDragging" | "isHovered" | "nudgeVersion"> & { soleSelected: boolean; takesKeys: boolean }

const GraphNodeSlotBody = memo(function GraphNodeSlotBody({ node, facts, ctx, isSelected, isDragging, soleSelected, takesKeys }: SlotBodyProps) {
    useNodePaintSignal(ctx.paintSignal, node.id)   // this node's paint session began or committed: this slot only (#784)
    const {
        hideBrushNodes, showHiddenNodes,
        nativeSessionsRef, resizingNodeIdRef, actionLog,
        playbackStore, getNodeInstanceState,
        dragSharedTransform,
    } = ctx
    // Gesture state, already narrowed to THIS node by its facts (null when the
    // gesture names another node), so the checks below read as before.
    const { renameTarget } = facts
    const historyPopoverNodeId = facts.historyOpen ? node.id : null
    useActionLogTick(actionLog, facts.historyOpen)   // open History popover reads the log at render (#943)
    // The whole graph: read at render only by kinds whose facts carry
    // graphStamp (they re-render on every graph change), see useSlotFacts.
    const connections = ctx.getConnections()
    const nodeMap = ctx.getNodeMap()
    const timelineWiring = useTimelineWiring(node, connections, nodeMap)

    // Aligned-port wiring split (#465 K0 / #467 K2): non-curve drivers make
    // the control read-only; curve drivers keep it LIVE and reroute its
    // writes to the curve's points at the playhead (THE RULE across the
    // wire, routeParamWriteToCurve). Hooks here run before the early
    // returns below (rules of hooks).
    const paramWiring = facts.paramWiring
    const curveDrivenRef = useRef(paramWiring.curveDrivenParams)
    curveDrivenRef.current = paramWiring.curveDrivenParams
    const ctxRef = useRef(ctx)
    ctxRef.current = ctx
    const paramChangeWithCurveWrite = useCallback((
        nodeId: string, paramId: string, value: unknown, phase?: ChangePhase, transient?: boolean,
    ) => {
        const c = ctxRef.current
        if (routeParamWriteToCurve(curveDrivenRef.current, c.getNodeMap(), c.playbackStore, c.onParamChange, paramId, value, phase)) return
        c.onParamChange(nodeId, paramId, value, phase, transient)
    }, [])

    // Subgraph port reorder. Owned HERE, not in <Node>, because the gesture has
    // to displace two things this component renders as siblings: the label rows
    // inside <Node> and the port CIRCLES below (positioned from the port's index
    // by portPosition.ts). A preview that lived inside <Node> would slide the
    // labels and leave every dot behind.
    const portReorder = useSubgraphPortReorder(node, paramChangeWithCurveWrite)

    // Memoized: a memoized body keeps the same object. No rename on an
    // instance: the source owns the label (the pill renders plain Text).
    const nodeIsInstance = !!node.instanceOf
    const chrome = useMemo<NodeChromeHandlers>(() => (
        hideBrushNodes || nodeIsInstance
            ? {
                ...ctx.chrome,
                onHover: hideBrushNodes ? undefined : ctx.chrome.onHover,
                onHoverEnd: hideBrushNodes ? undefined : ctx.chrome.onHoverEnd,
                onRename: nodeIsInstance ? undefined : ctx.chrome.onRename,
            }
            : ctx.chrome
    ), [ctx.chrome, hideBrushNodes, nodeIsInstance])

    // Paint mode: hide all non-image nodes (when setting enabled)
    if (hideBrushNodes && node.type !== "image" && node.type !== "brush") {
        return null
    }

    const isHidden = !!(node.hidden && showHiddenNodes)

    // Generate-button feedback: merge the live status into a render-time copy
    // of the node (never written back to graphRef / .mage) so the Generate
    // button's statusParam ("genStatus") reads it and re-renders with the new
    // node — this drives the busy/Cancel state. Definition-driven (any node
    // with a genStatus button param), matching the useGraphPipelineSync press
    // handler, so new generation node types can't silently miss the merge —
    // the audio node shipped with exactly that gap when this was a type list.
    const genStatus = facts.genStatus
    const statusNode = genStatus
        ? ({ ...node, params: { ...(node.params as Record<string, unknown>), genStatus } } as typeof node)
        : node

    // Params whose alignWithParam input port is wired from a NON-curve
    // source — the inline control renders read-only (the upstream value
    // drives them). Curve-driven keys are deliberately NOT here: their
    // controls stay live and write through to the curve (#467 K2).
    const { connectedParamKeys, curveDrivenParamKeys } = paramWiring

    // Single-selection detection for markdown control bar
    const singleSelected = soleSelected

    // Use memoized popover element — hide during drag/resize
    const layersOpenForThisNode = facts.layersOpen
    const layersPopoverEl = layersOpenForThisNode
        && !isDragging && resizingNodeIdRef.current !== node.id
        ? facts.layersPopover : undefined

    // Instance link badge (for image-node bottom pill trailingContent,
    // rightmost): InstanceLinkBadge (NodeBadges.tsx) picks source / local /
    // library / missing-source (#77).
    const nodeInstanceCount = facts.instanceCount
    const sourceHasInstances = !node.instanceOf && nodeInstanceCount > 0
    const isLocalInstance = nodeIsInstance && !isCrossDocRef(node.instanceOf!)
    const imageLinkBadge = node.type === "image" && (sourceHasInstances || nodeIsInstance) ? (
        <InstanceLinkBadge
            nodeId={node.id}
            instanceOf={node.instanceOf}
            count={sourceHasInstances ? nodeInstanceCount : 0}
            onNavigateToSource={ctx.onNavigateToSource}
            libraryLinkColors={ctx.libraryLinkColors}
        />
    ) : undefined

    // Identity + drag + rename props shared by both ImageTitlePillRow call
    // sites (the popover branch and the plain branch). Hoisted so the pair
    // cannot drift, and so adding a prop is one edit rather than two.
    const imagePillShared = {
        nodeId: node.id,
        label: node.label,
        nodeType: node.type,
        isSelected,
        isDragging,
        dragSharedTransform,
        chrome,
        editTrigger: renameTarget?.nodeId === node.id ? renameTarget.nonce : undefined,
        leadingCompact: isLocalInstance,
    }

    const Body = getNodeBody(node.type)
    const bodyProps: NodeBodyProps = {
        node, facts, ctx, isSelected, isDragging, soleSelected, takesKeys, isHidden,
        connections, nodeMap, timelineWiring,
        sharedTransform: isDragging ? dragSharedTransform : undefined,
        chrome,
        renameTrigger: renameTarget?.nodeId === node.id ? renameTarget.nonce : undefined,
    }
    const nodeEl = Body ? (
        <Body key={node.id} {...bodyProps} />
    ) : (
        <Node
            hasInputConnection={facts.hasInput}
            key={node.id}
            node={statusNode}
            portReorder={portReorder}
            onPortRename={ctx.onPortRename}
            isSelected={isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            playbackStore={playbackStore}
            getNodeInstanceState={getNodeInstanceState}
            cropSourceNodeId={facts.cropSourceNodeId}
            videoFed={facts.videoPorts.size > 0}
            renderStale={facts.fedRenderStale}
            fedPosition={facts.fedPosition}
            onParamPositions={ctx.onParamPositions}
            chrome={chrome}
            onParamChange={paramChangeWithCurveWrite}
            onButtonPress={ctx.onButtonPress}
            onOpenDropdown={ctx.openDropdown}
            connectedParamKeys={connectedParamKeys}
            curveDrivenParamKeys={curveDrivenParamKeys}
            onParamAltClick={ctx.onParamAltClick}
            sharedTransform={isDragging ? dragSharedTransform : undefined}
            readOnly={!!node.managedBy}
            onMeasuredHeight={ctx.onMeasuredHeight}
            instanceCount={facts.instanceCount}
            onToggleExport={rendersExportBadge(node.type) ? ctx.onToggleExport : undefined}
            exportClassification={facts.exportClassification}
            onToggleMinimal={ctx.onToggleMinimal}
            renameTrigger={renameTarget?.nodeId === node.id ? renameTarget.nonce : undefined}
            onNavigateToSource={isLocalInstance ? ctx.onNavigateToSource : undefined}
        />
    )

    // Paint mode (setting on): hide all ports, only render title pill + dim
    // label + layers popover. Instances don't own layers/controls — but
    // still show their pill (title + link icon) so the instancing
    // relationship reads at a glance.
    if (hideBrushNodes) {
        const isSourceImage = node.type === "image" && !node.instanceOf
        const isInstanceImage = node.type === "image" && !!node.instanceOf
        // Pill-only gate keeps the pill mounted during drag so the user can
        // drag from the pill itself. The pill follows the body via sharedTransform.
        const notInteractingForPill = resizingNodeIdRef.current !== node.id
        const showPop = isSourceImage && !isDragging && !!layersPopoverEl
        const showTimelapsePop = isSourceImage && !isDragging && historyPopoverNodeId === node.id
        // A failing image keeps its pill up: the error chip is on it.
        const showSourcePill = isSourceImage && notInteractingForPill
            && (singleSelected || showPop || showTimelapsePop || sourceHasInstances || !!facts.nodeError)
        const showInstancePill = isInstanceImage && notInteractingForPill
        const showPill = showSourcePill || showInstancePill

        if (showPill || showPop || showTimelapsePop) {
            const nodeW = node.width ?? NODE_WIDTH
            const nodeH = node.height ?? NODE_HEIGHT
            const rot = node.rotation ?? 0
            const absS = Math.abs(Math.sin(rot))
            const absC = Math.abs(Math.cos(rot))
            const visualPad = 12
            const aabbHalfH = ((nodeW + visualPad) * absS + (nodeH + visualPad) * absC) / 2
            const barGap = 8
            const D = aabbHalfH + barGap
            const extras: React.ReactNode[] = []

            if (showPill) {
                const displaySize = ctx.getImageNodeDisplaySize(node)
                extras.push(
                    <ImageTitlePillRow
                        key={`pill-${node.id}`}
                        {...imagePillShared}
                        left={node.x}
                        top={node.y + nodeH / 2 + D - 8}
                        width={nodeW}
                        showBadges={showSourcePill}
                        showDimLabel={showPill && !showPop && !showTimelapsePop}
                        displaySize={displaySize}
                        layersOpen={layersOpenForThisNode}
                        historyOpen={historyPopoverNodeId === node.id}
                        exported={!!node.exported}
                        exportClassification={facts.exportClassification}
                        leadingContent={imageLinkBadge}
                        onToggleLayers={ctx.handleTogglePillLayers}
                        onToggleTimelapse={ctx.handleTogglePillTimelapse}
                        onToggleExport={ctx.onToggleExport}
                    />
                )
            }

            if (showPop) {
                const ww = 500
                extras.push(
                    <ImageNodePopover
                        key={`layers-${node.id}`}
                        node={node} nodeW={nodeW} nodeH={nodeH}
                        pillTop={nodeH / 2 + D} hasPill={showPill} getScale={ctx.getScale}
                        width={ww}
                        maxHeight={LAYERS_PANEL_MAX_HEIGHT}
                        alignItems="center"
                        sharedTransform={isDragging ? dragSharedTransform : undefined}
                    >
                        {layersPopoverEl}
                    </ImageNodePopover>
                )
            }

            if (showTimelapsePop) {
                const ww = 440
                extras.push(
                    <ImageNodePopover
                        key={`timelapse-${node.id}`}
                        node={node} nodeW={nodeW} nodeH={nodeH}
                        pillTop={nodeH / 2 + D} hasPill={showPill} getScale={ctx.getScale}
                        width={ww}
                        maxHeight={HISTORY_PANEL_MAX_HEIGHT}
                        alignItems="stretch"
                        sharedTransform={isDragging ? dragSharedTransform : undefined}
                    >
                        {(() => {
                            // Slider directly reflects the unified ActionLog's
                            // per-scope cursor (issue #147 R9): paint strokes AND
                            // layer ops (graph-snapshots) both count. DRAGGING
                            // previews read-only frames (`handleHistoryPreview`
                            // -> renderHistoryFrame, #458); RELEASING calls
                            // `handleHistoryScrub` which walks global undo/redo
                            // until scope cursor = N; layer state and paint
                            // pixels rewind together on commit.
                            const scope = imagePaintScope(node)
                            const historySize = actionLog.getActionsByScope(scope).length
                            const cursor = actionLog.getCursorByScope(scope)
                            const params = node.params as Record<string, unknown> | undefined
                            return (
                                <HistoryPopover
                                    imageNodeId={node.id}
                                    historySize={historySize}
                                    localCursor={cursor}
                                    onLocalCursorChange={(c) => ctx.handleHistoryScrub(node.id, c)}
                                    onPreviewCursor={(c) => ctx.handleHistoryPreview(node.id, c)}
                                    onMakeTimelapse={() => ctx.handleMakeTimelapse(node.id)}
                                    {...buildTimelapseControlProps(node, ctx, nativeSessionsRef)}
                                    previewTextureId={facts.historyPreviewTextureId ?? null}
                                />
                            )
                        })()}
                    </ImageNodePopover>
                )
            }

            return <>{nodeEl}{extras}</>
        }
        return <>{nodeEl}</>
    }

    const portEls = renderNodePortCircles({
        node, facts, ctx, portReorder,
        sharedTransform: isDragging ? dragSharedTransform : undefined,
        timelineLeftEdgePortIds: timelineWiring?.leftEdgePortIds ?? [],
    })

    // Title pill + dimension label + layers popover rendered as siblings below
    // the image node. Pill stays visible whenever the layers popover is open,
    // since the popover's toggle lives on the pill — closing the pill would
    // orphan the popover. Instances don't own layers/controls but still get a
    // pill (title + link icon) so the instancing relationship reads at a glance.
    const isSourceImage = node.type === "image" && !node.instanceOf
    const isInstanceImage = node.type === "image" && !!node.instanceOf
    const notInteracting = !isDragging && resizingNodeIdRef.current !== node.id
    // Pill stays mounted during both drag and resize. During drag the pill
    // follows via sharedTransform. During resize, nudgeNode fires each frame
    // so the slot re-renders and getLiveNodeSize returns the updated height
    // from nodeMapRef — the pill tracks the resize handle live.
    const notInteractingForPill = true
    const showLayersPopover = !!layersPopoverEl && isSourceImage
        && !facts.imageUpstreamDriven
    const showHistoryPopover = isSourceImage && notInteracting
        && historyPopoverNodeId === node.id
        && !facts.imageUpstreamDriven
    const showSourceTitlePill = isSourceImage && notInteractingForPill
        && (singleSelected || showLayersPopover || showHistoryPopover || sourceHasInstances || !!facts.nodeError)
    const showInstanceTitlePill = isInstanceImage && notInteractingForPill
    const showTitlePill = showSourceTitlePill || showInstanceTitlePill

    if (showTitlePill || showLayersPopover || showHistoryPopover) {
        // During resize, use the live dimensions from nodeMapRef so the pill
        // tracks the handle in real time. During steady state, node props are
        // up to date so either source gives the same value.
        const liveSize = resizingNodeIdRef.current === node.id
            ? ctx.getLiveNodeSize(node.id)
            : null
        const nodeW = liveSize?.width ?? node.width ?? NODE_WIDTH
        const nodeH = liveSize?.height ?? node.height ?? NODE_HEIGHT
        const rot = node.rotation ?? 0
        const absS = Math.abs(Math.sin(rot))
        const absC = Math.abs(Math.cos(rot))
        const visualPad = 12
        const aabbHalfH = ((nodeW + visualPad) * absS + (nodeH + visualPad) * absC) / 2
        const barGap = 8
        const D = aabbHalfH + barGap
        const extras: React.ReactNode[] = []

        if (showTitlePill) {
            const displaySize = ctx.getImageNodeDisplaySize(node)
            extras.push(
                <ImageTitlePillRow
                    key={`pill-${node.id}`}
                    {...imagePillShared}
                    left={node.x}
                    top={node.y + nodeH / 2 + D - 8}
                    width={nodeW}
                    showBadges={showSourceTitlePill}
                    showDimLabel={showTitlePill && !showLayersPopover && !showHistoryPopover}
                    displaySize={displaySize}
                    layersOpen={layersOpenForThisNode}
                    historyOpen={historyPopoverNodeId === node.id}
                    exported={!!node.exported}
                    exportClassification={facts.exportClassification}
                    leadingContent={imageLinkBadge}
                    onToggleLayers={ctx.handleTogglePillLayers}
                    onToggleTimelapse={ctx.handleTogglePillTimelapse}
                    onToggleExport={ctx.onToggleExport}
                />
            )
        }

        if (showLayersPopover) {
            const ww = 500
            extras.push(
                <ImageNodePopover
                    key={`layers-${node.id}`}
                    node={node} nodeW={nodeW} nodeH={nodeH}
                    pillTop={nodeH / 2 + D} hasPill={showTitlePill} getScale={ctx.getScale}
                    width={ww}
                    maxHeight={LAYERS_PANEL_MAX_HEIGHT}
                    alignItems="center"
                    sharedTransform={isDragging ? dragSharedTransform : undefined}
                >
                    {layersPopoverEl}
                </ImageNodePopover>
            )
        }

        if (showHistoryPopover) {
            const ww = 440
            extras.push(
                <ImageNodePopover
                    key={`timelapse-${node.id}`}
                    node={node} nodeW={nodeW} nodeH={nodeH}
                    pillTop={nodeH / 2 + D} hasPill={showTitlePill} getScale={ctx.getScale}
                    width={ww}
                    maxHeight={HISTORY_PANEL_MAX_HEIGHT}
                    alignItems="stretch"
                    sharedTransform={isDragging ? dragSharedTransform : undefined}
                >
                    {(() => {
                        // See the brush-overlay branch above — slider is a
                        // direct window into the unified ActionLog's scope
                        // cursor. Drag previews (`handleHistoryPreview`,
                        // #458); release commits via `handleHistoryScrub`.
                        const scope = imagePaintScope(node)
                        const historySize = actionLog.getActionsByScope(scope).length
                        const cursor = actionLog.getCursorByScope(scope)
                        const params = node.params as Record<string, unknown> | undefined
                        return (
                            <HistoryPopover
                                imageNodeId={node.id}
                                historySize={historySize}
                                localCursor={cursor}
                                onLocalCursorChange={(c) => ctx.handleHistoryScrub(node.id, c)}
                                onPreviewCursor={(c) => ctx.handleHistoryPreview(node.id, c)}
                                    onMakeTimelapse={() => ctx.handleMakeTimelapse(node.id)}
                                    {...buildTimelapseControlProps(node, ctx, nativeSessionsRef)}
                                previewTextureId={facts.historyPreviewTextureId ?? null}
                            />
                        )
                    })()}
                </ImageNodePopover>
            )
        }

        return <>{nodeEl}{extras}{portEls}</>
    }

    return <>{nodeEl}{portEls}</>
})
