// A panel a node opens cannot render inside the node's slot: it would stack at
// the node's z, under the Frame's own art and any later node. Native zIndex
// only orders siblings, so it is PORTALED instead: NodePanel renders its
// children into one host element in a world-space layer of its own, which
// NodeGraph places above the world container (every slot, Frame art, outline
// and board chrome) and above the tool input layers (pen, laser, lasso), but
// under the transform overlays. A panel you opened takes your presses whatever
// the tool, and a floating paste stays modal. The portal keeps the panel's React
// tree (state, context, callbacks) where it was written; only the native
// element moves. The wrapper takes the node's rect and drag transform, so the
// panel's own offsets, measured from the node's top-left, are unchanged, and
// it pans, zooms and drags with the board like the node does.
//
// Outside a NodeGraph (a node mounted alone in a test) it renders in place.

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react"
import { View, FieldTabGroup } from "../components"
import { createPortal } from "../reconciler"
import type { Element } from "../magerie"
import type { SharedTransform, LayoutEvent, ScrollEvent } from "../styles"

const NodePanelHostContext = createContext<Element | null>(null)

export const NodePanelHostProvider = NodePanelHostContext.Provider

/** What a panel kept inside the board needs from it: a call on every view
 *  change (pan, zoom, fit), the view as it is at the call (the layout lags
 *  it there), and where the app's top bar's pills end. */
export interface NodePanelBoard {
    subscribeView: (listener: () => void) => () => void
    /** Board px from its top-left. */
    worldToScreen: (worldX: number, worldY: number) => { x: number; y: number }
    /** Board px from its top where the top bar's drawn pills end. */
    chromeBottom: number
}

const NodePanelBoardContext = createContext<NodePanelBoard | null>(null)

export const NodePanelBoardProvider = NodePanelBoardContext.Provider

/** The board a node body sits on (pans, zooms, where it is on screen); null
 *  off the board (a test harness without one). */
export function useNodePanelBoard(): NodePanelBoard | null {
    return useContext(NodePanelBoardContext)
}

/** One per board, panned and zoomed with the world; only the panels in it pick.
 *  The pointer on any panel is in the host, so its enter and leave say whether
 *  the pointer is on a panel (where Tab spawns, F7). It outlives its panels,
 *  so one closing under the pointer leaves nothing stale: the next move
 *  leaves the host. */
export function NodePanelHost({ onHost, worldTransform, onPointerEnter, onPointerLeave }: {
    onHost: (el: Element | null) => void
    /** The world container's viewport binding. */
    worldTransform: SharedTransform
    onPointerEnter?: () => void
    onPointerLeave?: () => void
}) {
    return (
        <View
            // The identity transform lets transformOrigin apply, as on the world container.
            style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "box-none", transform: [{ translateX: 0 }], transformOrigin: [0, 0] }}
            sharedTransform={worldTransform}
            onPointerEnter={onPointerEnter}
            onPointerLeave={onPointerLeave}
        >
            {React.createElement("magerie-box", {
                ref: onHost,
                // No testID: the layout audit reads a zero-size element WITH one as
                // collapsed, and a node slot's wrapper carries none either.
                style: { position: "absolute", left: 0, top: 0, width: 0, height: 0, pointerEvents: "box-none" },
            })}
        </View>
    )
}

interface NodePanelProps {
    /** The node root view's world rect. */
    x: number
    y: number
    width: number
    height: number
    sharedTransform?: SharedTransform
    /** Another host than the board's panel layer: a Frame's chrome host
     *  (FrameChromeLayer), for its title pill. Null renders in place. */
    host?: Element | null
    children: React.ReactNode
}

/** Children position as they would inside the node's root view. A panel's
 *  fields take Tab among themselves. */
export function NodePanel({ x, y, width, height, sharedTransform, host: ownHost, children }: NodePanelProps) {
    const panelHost = useContext(NodePanelHostContext)
    const host = ownHost === undefined ? panelHost : ownHost
    if (!host) return <FieldTabGroup>{children}</FieldTabGroup>
    return createPortal(
        <View
            style={{ position: "absolute", left: x, top: y, width, height, pointerEvents: "box-none" }}
            sharedTransform={sharedTransform}
        >
            <FieldTabGroup>{children}</FieldTabGroup>
        </View>,
        host,
    )
}

interface ScreenRect { x: number; y: number; width: number; height: number }

/** Where an anchored panel sits under its anchor, world. */
export interface PanelPlace {
    /** Shift right from its aligned spot. */
    dx: number
    /** Height cap, then it scrolls; null when it fits. */
    maxHeight: number | null
}

const BOARD_MARGIN = 8

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)

const PanelRevealContext = createContext<(testID: string) => void>(() => {})

/** Inside an AnchoredPanel: `reveal(testID)`, called as that element is about
 *  to grow (a section opening), scrolls a capped panel once its content next
 *  lays out, so the element's bottom is in view (its top kept in view first).
 *  The element's rect is read at the call: when the content lays out, its
 *  children's rects still lag, so the new bottom is the old one plus what the
 *  content grew by. A no-op elsewhere. */
export function usePanelReveal(): (testID: string) => void {
    return useContext(PanelRevealContext)
}

const PanelWheelPassContext = createContext<(() => void) | null>(null)

/** Inside a capped AnchoredPanel: called by a scroll handler about to decline
 *  a wheel so the platform zooms what is under the pointer (useTimelineWheel
 *  on Windows), so the panel's own scroll, next in the same dispatch, declines
 *  it too instead of scrolling the panel. Null where nothing would take it. */
export function usePanelWheelPass(): (() => void) | null {
    return useContext(PanelWheelPassContext)
}

let viewportSeq = 0

/** Across: aligned to the anchor, shifted onto the board. Screen px. */
function shiftAcross(anchor: ScreenRect, board: ScreenRect, w: number, align: "center" | "end"): number {
    const left = board.x + BOARD_MARGIN
    const right = board.x + board.width - BOARD_MARGIN
    const x = align === "end" ? anchor.x + anchor.width - w : anchor.x + anchor.width / 2 - w / 2
    return (w <= right - left ? clamp(x, left, right - w) : left) - x
}

/** Always below the anchor, never above it, at most `maxHeight` (world)
 *  tall and scrolled past it, whatever room the window leaves. Across,
 *  aligned to the anchor and shifted onto the board; `across` null (no
 *  anchor on screen), not shifted. The panel's world size in. */
export function placeSouthPanel(panel: { width: number; height: number }, maxHeight: number, across: { anchor: ScreenRect; board: ScreenRect; scale: number; align: "center" | "end" } | null): PanelPlace {
    return {
        dx: across ? shiftAcross(across.anchor, across.board, panel.width * across.scale, across.align) / across.scale : 0,
        maxHeight: panel.height > maxHeight ? maxHeight : null,
    }
}

/** Where a side panel sits beside its node, world. */
export interface SidePlace {
    /** Moved from its spot beside the node, top-aligned with it. */
    dx: number
    dy: number
}

/** SidePanel's place and its own scale in the world: 1 / zoom past 100%. */
type SidePanelPlace = SidePlace & { k: number }

/** Which side of its node a side panel takes: the inspector east, Contents
 *  west, behaving just like the inspector. */
export type PanelSide = "east" | "west"

/** Always on its side of the node, never the other, its top at the node's
 *  top. It stops at the board's edge on its side, and below the top bar's
 *  pills, the same margin in from both: no bottom limit, and it never
 *  flips. Never larger on screen than at 100%, nor its gap (it stops
 *  growing past normal size on zoom in); zoomed out it shrinks with the
 *  board. Screen px in, world out; `at` null (the node not on screen), not
 *  moved. */
export function placeSidePanel(side: PanelSide, panelWidth: number, at: { node: ScreenRect; board: ScreenRect; chromeBottom: number; scale: number; gap: number } | null): SidePlace {
    if (!at) return { dx: 0, dy: 0 }
    const { node, board, chromeBottom, scale, gap } = at
    // The panel's own scale on screen.
    const s = sideScale(scale)
    const w = panelWidth * s
    const right = board.x + board.width - BOARD_MARGIN
    const left = board.x + BOARD_MARGIN
    const top = board.y + chromeBottom + BOARD_MARGIN
    const x = side === "east" ? node.x + node.width + gap * s : node.x - gap * s - w
    const toX = side === "east"
        ? (x + w > right ? Math.max(left, right - w) : x)
        : (x < left ? Math.min(left, right - w) : x)
    const toY = Math.max(node.y, top)
    return { dx: (toX - x) / scale, dy: (toY - node.y) / scale }
}

/** A side panel's scale on screen at board `scale`: the board's, up to 100%. */
const sideScale = (scale: number) => Math.min(scale, 1)

/** The inspector's rule: placeSidePanel on the east. */
export const placeEastPanel = (panelWidth: number, at: Parameters<typeof placeSidePanel>[2]): SidePlace => placeSidePanel("east", panelWidth, at)

const sameSide = (a: SidePanelPlace, b: SidePanelPlace) => a.dx === b.dx && a.dy === b.dy && a.k === b.k

/** A node's panel beside it on `side`, top-aligned (placeSidePanel), through
 *  NodePanel, drawn at its 100% size past 100% zoom. At most `maxHeight`
 *  (its own px) tall, then a wheel scrolls it; it
 *  scrolls on until only `keepShown` of its end is left, so its last field
 *  can come up to its top. Keeps every wheel over it. Re-placed on each view
 *  change, from the node's world rect and the view, never its own rect. */
export function SidePanel({ side, node, sharedTransform, gap, getScale, width, maxHeight, keepShown, testID, children }: {
    side: PanelSide
    /** The node root view's world rect. */
    node: { x: number; y: number; width: number; height: number }
    sharedTransform?: SharedTransform
    gap: number
    getScale: () => number
    width: number
    maxHeight: number
    keepShown: number
    testID: string
    children: React.ReactNode
}) {
    const board = useContext(NodePanelBoardContext)
    const [place, setPlace] = useState<SidePanelPlace>({ dx: 0, dy: 0, k: 1 })
    const [contentHeight, setContentHeight] = useState(0)
    const [scrollY, setScrollY] = useState(0)
    const { x: nx, y: ny, width: nw, height: nh } = node
    const replace = useCallback(() => {
        const b = magerie.findElementByTestId("node-graph")?.getScreenRect()
        const scale = getScale()
        const at = board && b ? board.worldToScreen(nx, ny) : null
        const next = {
            ...placeSidePanel(side, width, at && b && board
                ? { node: { x: b.x + at.x, y: b.y + at.y, width: nw * scale, height: nh * scale }, board: b, chromeBottom: board.chromeBottom, scale, gap }
                : null),
            k: sideScale(scale) / scale,
        }
        setPlace(prev => sameSide(prev, next) ? prev : next)
    }, [side, nx, ny, nw, nh, width, board, getScale, gap])
    // On each view change, and when the node moves or resizes.
    useEffect(() => { replace(); return board?.subscribeView(replace) }, [board, replace])
    const onLayout = useCallback((e: LayoutEvent) => {
        setContentHeight(e.height)
        setScrollY(y => clamp(y, 0, Math.max(0, e.height - keepShown)))
        replace()
    }, [keepShown, replace])
    const onScroll = useCallback((e: ScrollEvent) => {
        // Natural direction, as ScrollView, in the panel's own px.
        setScrollY(y => clamp(y - e.deltaY / sideScale(getScale()), 0, Math.max(0, contentHeight - keepShown)))
        return true
    }, [contentHeight, keepShown, getScale])
    return (
        <NodePanel x={node.x} y={node.y} width={node.width} height={node.height} sharedTransform={sharedTransform}>
            <View
                testID={testID}
                onScroll={onScroll}
                style={{
                    // Laid out at its own size, then drawn at k from its top
                    // left corner: the world's 1 / zoom past 100%.
                    position: "absolute", left: side === "east" ? node.width + gap * place.k : -(gap + width) * place.k, top: 0, width,
                    height: Math.min(contentHeight, maxHeight) || undefined, overflow: "hidden",
                    transform: place.dx || place.dy || place.k !== 1
                        ? [{ translateX: place.dx }, { translateY: place.dy }, ...(place.k !== 1 ? [{ scale: place.k }] : [])]
                        : undefined,
                    transformOrigin: [0, 0],
                }}
            >
                <View onLayout={onLayout} style={{ transform: scrollY ? [{ translateY: -scrollY }] : undefined }}>
                    {children}
                </View>
            </View>
        </NodePanel>
    )
}

const samePlace = (a: PanelPlace | null, b: PanelPlace | null) =>
    a === b || (!!a && !!b && a.dx === b.dx && a.maxHeight === b.maxHeight)

/** A node's panel under an anchor (its title pill, a toolbar row), at
 *  `anchorTop + anchorHeight + gap` (placeSouthPanel), through NodePanel.
 *  Placed from the anchor's screen rect and the content's own size, never the
 *  panel's position, so the move can't undo itself. No `anchorTestId`: not
 *  shifted across. */
export function AnchoredPanel({ node, sharedTransform, anchorTestId, anchorTop, anchorHeight, gap, getScale, align = "center", maxHeight, width, alignItems = "center", children }: {
    /** The node root view's world rect. */
    node: { x: number; y: number; width: number; height: number }
    sharedTransform?: SharedTransform
    anchorTestId?: string
    /** Anchor top from the node's top-left, world. */
    anchorTop: number
    anchorHeight: number
    gap: number
    getScale: () => number
    /** Centred on the anchor, or right edges aligned. */
    align?: "center" | "end"
    /** At most this tall (world), then it scrolls; picked per panel from
     *  the most it holds today. */
    maxHeight: number
    /** Fixed panel width; absent sizes to the content. */
    width?: number
    alignItems?: "center" | "stretch"
    children: React.ReactNode
}) {
    const [place, setPlace] = useState<PanelPlace | null>(null)
    const [scrollY, setScrollY] = useState(0)
    const contentHeight = useRef(0)
    const viewportId = useRef("")
    if (!viewportId.current) viewportId.current = `anchored-panel-viewport-${anchorTestId ?? ++viewportSeq}`
    const scrollYRef = useRef(0)
    scrollYRef.current = scrollY
    const pendingReveal = useRef<{ top: number; bottom: number; from: number } | null>(null)
    const reveal = useCallback((testID: string) => {
        const r = magerie.findElementByTestId(testID)?.getScreenRect()
        pendingReveal.current = r ? { top: r.y, bottom: r.y + r.height, from: contentHeight.current } : null
    }, [])
    const onLayout = useCallback((e: LayoutEvent) => {
        contentHeight.current = e.height
        const a = anchorTestId ? magerie.findElementByTestId(anchorTestId)?.getScreenRect() : undefined
        const board = magerie.findElementByTestId("node-graph")?.getScreenRect()
        const scale = getScale()
        const next = placeSouthPanel(e, maxHeight, a && board ? { anchor: a, board, scale, align } : null)
        setPlace(prev => samePlace(prev, next) ? prev : next)
        const wanted = pendingReveal.current
        pendingReveal.current = null
        if (next.maxHeight === null) { setScrollY(0); return }
        const vp = wanted && magerie.findElementByTestId(viewportId.current)?.getScreenRect()
        if (!wanted || !vp) return
        const bottom = wanted.bottom + (e.height - wanted.from) * scale
        const over = Math.min(bottom - (vp.y + next.maxHeight * scale), wanted.top - vp.y)
        if (over > 0) setScrollY(clamp(scrollYRef.current + over / scale, 0, Math.max(0, e.height - next.maxHeight)))
    }, [anchorTestId, getScale, align, maxHeight])
    const cap = place?.maxHeight ?? null
    const passNext = useRef(false)
    const passWheel = useCallback(() => { passNext.current = true }, [])
    const onScroll = useCallback((e: ScrollEvent) => {
        if (passNext.current) { passNext.current = false; return false }
        if (cap === null) return false
        // Natural direction, as ScrollView.
        setScrollY(y => clamp(y - e.deltaY / getScale(), 0, Math.max(0, contentHeight.current - cap)))
        return true
    }, [cap, getScale])
    return (
        <NodePanel x={node.x} y={node.y} width={node.width} height={node.height} sharedTransform={sharedTransform}>
            <View
                style={{
                    position: "absolute", left: 0, right: 0, alignItems: align === "end" ? "flex-end" : "center", pointerEvents: "box-none",
                    top: anchorTop + anchorHeight + gap,
                }}
            >
                <View
                    testID={viewportId.current}
                    onScroll={cap === null ? undefined : onScroll}
                    style={{
                        width, height: cap ?? undefined, overflow: cap === null ? "visible" : "hidden", pointerEvents: "box-none",
                        transform: place?.dx ? [{ translateX: place.dx }] : undefined,
                    }}
                >
                    <View
                        onLayout={onLayout}
                        style={{ alignItems, pointerEvents: "box-none", transform: scrollY ? [{ translateY: -scrollY }] : undefined }}
                    >
                        <PanelRevealContext.Provider value={reveal}>
                            <PanelWheelPassContext.Provider value={cap === null ? null : passWheel}>{children}</PanelWheelPassContext.Provider>
                        </PanelRevealContext.Provider>
                    </View>
                </View>
            </View>
        </NodePanel>
    )
}
