// The Webpage node's body (#1089): the page, rendered read-only at the node's
// size by magerie.webpage, edge to edge. Its controls are tabs in the title
// pill, the Frame's pill tabs: Address opens a panel under the pill (the
// address field; a page's Full page toggle), Refresh draws again. A render
// starts only on something the person did here (an address entered, a resize
// let go, Refresh), never on mount: opening a document shows the saved
// render and fetches nothing (docs/proposals/webpage-node.md section 4).
// Selected, the wheel scrolls a page through its full-page drawing.
// A YouTube or Vimeo address puts it in video mode (WebpageVideoArea): the
// node is the live player at the video's aspect, no page render; the
// player's own logo opens the video in the browser (docs/proposals/webpage-video.md).

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Text, Image, Icon, Pressable, Button, stopUnlessContextClick } from "../components"
import { Tooltip } from "../tooltip"
import { useColors, useNodeGraph, useSpacing, useTypography } from "../theme"
import { nodeBorderStyle } from "./nodeBorder"
import { useDocumentOptional } from "../context"
import { noteWebSnapshot } from "../record"
import { useNodeOutputTexture, type PlaybackStore } from "../pipeline"
import { webUrlOf } from "../paste"
import { videoLinkOf, clickWebVideoPlayer } from "../webvideo"
import type { WebpageNodeParams, WebpagePoster, WebpageRender } from "../node-types"
import { useNodeShell, useResize } from "./hooks"
import { useNodeKey } from "./nodeKeys"
import { useScope } from "../keybindings"
import { calculateNodeMinSize } from "./nodeFactory"
import { takeStartAsk } from "./startAsks"
import { NodeTitlePill, PILL_BELOW_GAP, NODE_TITLE_PILL_HEIGHT } from "./Node"
import { AnchoredPanel } from "./NodePanelLayer"
import { WebpageAddressPanel } from "./WebpageAddressPanel"
import { StaleDot } from "./NodeBadges"
import { NODE_WIDTH, NODE_HEIGHT, RESIZE_HANDLE_SIZE, type GraphNode, type NodeChromeHandlers } from "./types"
import type { ChangePhase, PressTime } from "../utils"
import { pressTime, isDoublePress } from "../utils"
import type { NodeBodyProps } from "./graphNodeSlotCtx"
import type { SharedTransform, PointerEvent, ScrollEvent } from "../styles"
import { WebpageVideoArea, webVideoHostTestId } from "./WebpageVideoArea"

// What the Windows renderer answers on a machine with no WebView2 Runtime
// (Windows 10 can lack it; Windows 11 ships it). The installer does not bundle
// it, so the node links Microsoft's download page.
const WEBVIEW2_MISSING = "Needs the Microsoft Edge WebView2 Runtime"
const WEBVIEW2_DOWNLOAD_URL = "https://developer.microsoft.com/microsoft-edge/webview2/"
import { VIDEO_MIN_WIDTH, videoNodeHeight } from "./webpageVideoLayout"

/** A resize renders once it has been let go this long. */
const RESIZE_SETTLE_MS = 300
/** Device pixels per CSS pixel of a render. */
const RENDER_SCALE = 2
/** The Frame's pill tabs: icon size, and the panel's gap under the pill. */
const PILL_ICON = 13
const POPOVER_GAP = 6
/** The address panel's most (a field and one toggle). */
const ADDRESS_PANEL_MAX_HEIGHT = 160
/** A second click this soon, this close, is a double-click to the player. */
const DOUBLE_CLICK_MS = 500
const DOUBLE_CLICK_SLOP = 4

/** Test seam: markup every render draws instead of fetching (the native
 *  side honours it in test mode only). */
let testPageHtml: string | null = null
export function _setWebpageTestHtmlForTests(html: string | null): void {
    testPageHtml = html
}

/** Every mounted Webpage body's Refresh, for the board's Refresh Web Pages.
 *  Off-screen nodes stay mounted (culling skips paint only); hidden ones are
 *  not drawn and are not refreshed. */
const liveRefreshers = new Map<string, () => boolean>()

/** Draws every Webpage node with an address again, one at a time (the
 *  native queue). Returns how many were asked. */
export function refreshAllWebpages(): number {
    let asked = 0
    for (const refresh of liveRefreshers.values()) if (refresh()) asked++
    return asked
}

/** Whether the board has a Webpage node with an address to refresh. */
export function hasRefreshableWebpages(): boolean {
    return liveRefreshers.size > 0
}

type ParamChange = (nodeId: string, paramId: string, value: unknown, phase?: ChangePhase, transient?: boolean, dirties?: boolean) => void
type ParamsChange = (nodeId: string, entries: Array<{ paramKey: string; value: unknown }>, size?: { width: number; height: number }) => void

/** The address a typed string means: https:// added to a bare host. */
function normalizeWebpageUrl(typed: string): string | null {
    const s = typed.trim()
    if (!s) return null
    return webUrlOf(s) ?? webUrlOf(`https://${s}`)
}

/** Renders the page at `width` x `height` and writes the result quietly
 *  (no undo entry; content, so it dirties the document). One in flight per
 *  node: a newer request cancels the older. */
function useWebpageRender(node: GraphNode, onParamChange: ParamChange | undefined) {
    const doc = useDocumentOptional()
    const params = node.params as unknown as WebpageNodeParams
    const paramsRef = useRef(params)
    paramsRef.current = params
    // The render this node waits for: its request id, and a token that
    // tells a stale answer (a newer render started) from the current one.
    const inFlight = useRef(0)
    const token = useRef(0)
    /** The address being rendered now, "" when none. */
    const inFlightUrl = useRef("")
    const [busy, setBusy] = useState(false)

    useEffect(() => () => {
        if (inFlight.current) magerie.webpage?.cancel(inFlight.current)
    }, [])

    const render = useCallback((url: string, width: number, height: number, fullPageNow?: boolean) => {
        if (!magerie.webpage || !onParamChange) return
        if (inFlight.current) magerie.webpage.cancel(inFlight.current)
        const w = Math.round(width)
        const h = Math.round(height)
        const outPath = `${magerie.fs.tempDir}/magerie-webpage-${node.id}-${Date.now()}.png`
        const mine = ++token.current
        let answered = false
        inFlightUrl.current = url
        setBusy(true)
        // A refusal answers inside render(), before it returns an id.
        // The toggle passes its new value: the param lands after this call.
        const fullPage = fullPageNow ?? !!paramsRef.current.fullPage
        const id = magerie.webpage.render({ url, width: w, height: h, scale: RENDER_SCALE, fullPage, outPath, ...(testPageHtml ? { html: testPageHtml } : {}) }, result => {
            answered = true
            if (mine !== token.current) return
            inFlight.current = 0
            inFlightUrl.current = ""
            setBusy(false)
            if (result.error === "Cancelled") return
            const prev = paramsRef.current.render
            let next: WebpageRender
            // Staged into the document (in the file from the next Save); with
            // no document, the file itself, as an Image paste keeps its path.
            const asset = result.ok && result.path ? (doc?.embedGeneratedFile ? doc.embedGeneratedFile(result.path) : result.path) : null
            if (asset) {
                noteWebSnapshot(node.id, url, result.path!, { width: w, height: result.cssHeight || h, title: result.title, timedOut: result.timedOut, fullPage, capped: !!result.capped })
                next = {
                    asset, url, width: w, height: result.cssHeight || h, at: Date.now(), title: result.title, timedOut: result.timedOut, error: "",
                    ...(fullPage ? { fullPage: true, capped: result.capped } : {}),
                }
            } else {
                const error = result.ok ? "The render could not be kept" : (result.error ?? "The page could not be loaded")
                next = prev ? { ...prev, error } : { asset: "", url, width: w, height: h, at: 0, title: "", timedOut: false, error }
            }
            onParamChange(node.id, "render", next, "commit", true, true)
        })
        if (!answered && mine === token.current) inFlight.current = id
        if (!id && !answered) setBusy(false)
    }, [node.id, onParamChange, doc])

    const renderingUrl = useCallback(() => inFlightUrl.current, [])
    return { render, busy, renderingUrl }
}

interface WebpageNodeProps {
    node: GraphNode
    getScale: () => number
    isSelected: boolean
    soleSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    chrome: NodeChromeHandlers
    onParamChange?: ParamChange
    onParamsChange?: ParamsChange
    playbackStore?: PlaybackStore
    sharedTransform?: SharedTransform
    renameTrigger?: number
}

const WebpageNode = memo(function WebpageNode({
    node, getScale, isSelected, soleSelected, isDragging: isDraggingProp, isHidden, chrome, onParamChange, onParamsChange, playbackStore, sharedTransform, renameTrigger,
}: WebpageNodeProps) {
    const { onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd, onHover, onHoverEnd, onRename } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const sp = useSpacing()
    const type = useTypography()
    const params = node.params as unknown as WebpageNodeParams
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT
    // A YouTube or Vimeo address: video mode.
    const link = useMemo(() => videoLinkOf(params.url), [params.url])
    const isVideo = link !== null
    const isVideoRef = useRef(isVideo)
    isVideoRef.current = isVideo
    const pageMinSize = useMemo(() => calculateNodeMinSize(node.type), [node.type])
    const minSize = isVideo ? { width: VIDEO_MIN_WIDTH, height: videoNodeHeight(VIDEO_MIN_WIDTH) } : pageMinSize
    // Refresh in video mode loads the player again.
    const [playerReload, setPlayerReload] = useState(0)
    const texture = useNodeOutputTexture(playbackStore, node.id)
    const { render, busy, renderingUrl } = useWebpageRender(node, onParamChange)
    // The address panel. A new empty node (selected as it is made) opens it
    // at once, so the first thing typed is the address.
    const [addressOpen, setAddressOpen] = useState(() => !params.url && isSelected)
    const toggleAddress = useCallback(() => setAddressOpen(o => !o), [])
    const closeAddress = useCallback(() => setAddressOpen(false), [])

    // A resize renders once it is let go and still for RESIZE_SETTLE_MS.
    const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    useEffect(() => () => { if (settleTimer.current) clearTimeout(settleTimer.current) }, [])
    const urlRef = useRef(params.url)
    urlRef.current = params.url
    const shownRef = useRef(params.render)
    shownRef.current = params.render

    // Video mode: the board takes every press on the player. One that ends
    // without moving (useNodeShell's click-end) is handed on to the player
    // where it was pressed, so play, pause and the player's buttons work;
    // one that moves drags the node.
    const playerIdRef = useRef(0)
    const pressRef = useRef<{ x: number; y: number } | null>(null)
    const lastClickRef = useRef<{ t: PressTime | null; x: number; y: number; count: number }>({ t: null, x: 0, y: 0, count: 0 })
    const handOnClick = useCallback((at: PressTime) => {
        const p = pressRef.current
        pressRef.current = null
        const r = magerie.findElementByTestId(webVideoHostTestId(node.id))?.getScreenRect()
        if (!p || !r || r.width <= 0 || r.height <= 0) return
        if (p.x < r.x || p.y < r.y || p.x > r.x + r.width || p.y > r.y + r.height) return
        const last = lastClickRef.current
        const count = last.count === 1 && isDoublePress(last.t, at, DOUBLE_CLICK_MS)
            && Math.abs(p.x - last.x) <= DOUBLE_CLICK_SLOP && Math.abs(p.y - last.y) <= DOUBLE_CLICK_SLOP ? 2 : 1
        lastClickRef.current = { t: at, x: p.x, y: p.y, count }
        // Screen px to the host's layout units: the host is the whole node.
        const w = node.width ?? NODE_WIDTH
        const h = node.height ?? NODE_HEIGHT
        clickWebVideoPlayer(playerIdRef.current, (p.x - r.x) * w / r.width, (p.y - r.y) * h / r.height, count)
    }, [node.id, node.width, node.height])
    const onBodyClickEnd = useCallback((id: string, at?: PressTime) => {
        onClickEnd?.(id, at)
        if (isVideoRef.current) handOnClick(at ?? pressTime())
    }, [onClickEnd, handOnClick])
    // After click-end, and the end of a drag: a press that moved hands nothing on.
    const onBodyDragEnd = useCallback((id: string) => {
        pressRef.current = null
        onDragEnd?.(id)
    }, [onDragEnd])

    const { isDragging, dragHandlers, bodyHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id, isSelected, onSelect, onMove, onDragStart, onDragEnd: onBodyDragEnd, onClickEnd: onBodyClickEnd, onContextMenu, isDragging: isDraggingProp,
    })
    const shellDown = bodyHandlers.onPointerDown
    // Under a paint tool the body stands down: no handler at all (#912).
    const onBodyPointerDown = useMemo(() => shellDown ? (e: PointerEvent) => {
        pressRef.current = { x: e.x, y: e.y }
        shellDown(e)
    } : undefined, [shellDown])

    const { isResizing, currentWidth: resizeWidth, currentHeight: resizeHeight, handlers: resizeHandlers } = useResize({
        initialX: node.x,
        initialY: node.y,
        initialWidth: nodeWidth,
        initialHeight: nodeHeight,
        getScale,
        minWidth: minSize.width,
        minHeight: minSize.height,
        // A video keeps its aspect: the width leads, the height follows.
        onResize: (_x, _y, width, height) => {
            if (settleTimer.current) { clearTimeout(settleTimer.current); settleTimer.current = null }
            onResize?.(node.id, width, isVideoRef.current ? videoNodeHeight(width) : height)
        },
        onResizeEnd: (_x, _y, width, height) => {
            if (isVideoRef.current) {
                onResizeEnd?.(node.id, width, videoNodeHeight(width))
                return
            }
            onResizeEnd?.(node.id, width, height)
            if (!urlRef.current) return
            // A full page already has every height: only a new width lays it
            // out again, so a taller node just shows more of it.
            const shownNow = shownRef.current
            if (shownNow?.fullPage && !shownNow.error && shownNow.width === Math.round(width)) return
            if (settleTimer.current) clearTimeout(settleTimer.current)
            settleTimer.current = setTimeout(() => {
                settleTimer.current = null
                render(urlRef.current, width, height)
            }, RESIZE_SETTLE_MS)
        },
    })

    const width = isResizing ? resizeWidth : nodeWidth
    const height = isResizing ? (isVideo ? videoNodeHeight(resizeWidth) : resizeHeight) : nodeHeight

    const commitUrl = useCallback((typed: string) => {
        const url = normalizeWebpageUrl(typed)
        if (!url) return
        // One render at most, and none for what is already showing.
        if (url === renderingUrl()) return
        if (videoLinkOf(url)) {
            // A video link: the player loads; nothing renders. The address,
            // the dropped page picture and the video's aspect at this width
            // are one undo step.
            if (url === params.url) return
            const width = Math.max(nodeWidth, VIDEO_MIN_WIDTH)
            if (onParamsChange) onParamsChange(node.id, [{ paramKey: "url", value: url }, { paramKey: "render", value: null }], { width, height: videoNodeHeight(width) })
            else onParamChange?.(node.id, "url", url)
            return
        }
        if (url === params.url && params.render?.url === url && !params.render.error) return
        if (url !== params.url) onParamChange?.(node.id, "url", url)
        render(url, nodeWidth, nodeHeight)
    }, [params.url, params.render, onParamChange, onParamsChange, node.id, render, renderingUrl, nodeWidth, nodeHeight])

    // An address the person just pasted draws at once; a page that arrives
    // any other way (a file opened, a paste of copied nodes, an agent's add)
    // shows its saved picture until Refresh (#1384).
    useEffect(() => {
        if (takeStartAsk(node.id) && params.url && !isVideo) render(params.url, nodeWidth, nodeHeight)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // One click, one undo step: the param is the person's edit; the render it
    // asks for lands quietly.
    const fullPage = !!params.fullPage
    const toggleFullPage = useCallback(() => {
        const next = !fullPage
        onParamChange?.(node.id, "fullPage", next)
        if (params.url) render(params.url, nodeWidth, nodeHeight, next)
    }, [fullPage, onParamChange, node.id, params.url, render, nodeWidth, nodeHeight])

    // A video's poster as last fetched: kept quietly, with no undo entry, and
    // not dirtying the document (a cache of the host's card that rides the
    // next save; opening a board must not leave it unsaved).
    const keepPoster = useCallback((next: WebpagePoster) => {
        onParamChange?.(node.id, "poster", next, "commit", true, false)
    }, [onParamChange, node.id])

    const refresh = useCallback(() => {
        if (isVideo) setPlayerReload(n => n + 1)
        else if (params.url) render(params.url, nodeWidth, nodeHeight)
    }, [isVideo, params.url, render, nodeWidth, nodeHeight])
    // Selected, the node's keys (Cmd+R) are live.
    useScope("node:webpage", isSelected)
    useNodeKey("webpage", "webpage.refresh", refresh, { enabled: isSelected })

    // The board's Refresh Web Pages reaches this node while it has an address.
    const refreshRef = useRef(refresh)
    refreshRef.current = refresh
    const hasUrl = !!params.url
    useEffect(() => {
        if (!hasUrl) return
        liveRefreshers.set(node.id, () => { refreshRef.current(); return true })
        return () => { liveRefreshers.delete(node.id) }
    }, [node.id, hasUrl])

    const shown = params.render
    // A full-page render: its height at the node's width.
    const fullImageHeight = shown?.fullPage && shown.width > 0 ? Math.round(width * shown.height / shown.width) : 0
    // Selected, the wheel moves through the page: the full-page
    // drawing, cropped to the node. The first scroll of a page drawn at the
    // node's height draws the full page, which the person asked for by
    // scrolling; that switch is quiet, no undo step of its own.
    const [scrollY, setScrollY] = useState(0)
    const maxScroll = Math.max(0, fullImageHeight - height)
    const pageTop = Math.min(scrollY, maxScroll)
    const scrollPage = useCallback((e: ScrollEvent) => {
        if (!params.url || !shown?.asset) return false
        if (busy) return
        if (!fullImageHeight) {
            onParamChange?.(node.id, "fullPage", true, "commit", true, true)
            render(params.url, nodeWidth, nodeHeight, true)
            return
        }
        setScrollY(y => Math.max(0, Math.min(maxScroll, Math.min(y, maxScroll) - e.deltaY)))
    }, [params.url, shown?.asset, busy, fullImageHeight, maxScroll, onParamChange, node.id, render, nodeWidth, nodeHeight])
    const status = isVideo ? ""
        : busy ? "Rendering…"
        : shown?.error ? shown.error
        : shown && shown.url !== params.url ? "Showing an earlier address. Refresh to load this one."
        : shown?.timedOut ? "The page was still loading when it was drawn."
        : ""
    const statusIsError = !busy && !!shown?.error
    const needsRuntime = !busy && shown?.error === WEBVIEW2_MISSING

    // The pill's tabs, the Frame's look (VectorFrameNode tabButton).
    const tab = (id: string, icon: string, on: boolean, title: string, description: string, onPress: () => void) => (
        <Tooltip title={title} description={description}>
            <Pressable
                testID={`webpage-tab-${id}-${node.id}`}
                onPress={onPress}
                onPointerDown={stopUnlessContextClick}
                style={{
                    flexDirection: "row", alignItems: "center", height: 22, paddingHorizontal: 5, borderRadius: 4,
                    backgroundColor: on ? colors.surfaceHover : "transparent",
                }}
            >
                <Icon name={icon} size={PILL_ICON} color={on ? colors.text : colors.textSecondary} />
            </Pressable>
        </Tooltip>
    )
    const tabs = (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            {tab("address", "ui-link", addressOpen, "Address", isVideo ? "Change the video's address" : "Change the page's address, or draw the full page", toggleAddress)}
            {params.url ? tab("refresh", "ui-rotate-cw", false, "Refresh", isVideo ? "Load the player again" : "Draw the page again", refresh) : null}
        </View>
    )

    return (
        <View style={{ position: "absolute", left: node.x, top: node.y, width, height }} sharedTransform={sharedTransform}>
            <View
                testID={nodeTestId}
                style={{
                    position: "absolute", top: 0, left: 0, width, height,
                    backgroundColor: colors.nodeBackground,
                    ...nodeBorderStyle(ng, colors, { selected: isSelected, hidden: isHidden }),
                    glow: isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                    overflow: "hidden",
                }}
                onPointerEnter={() => onHover?.(node.id)}
                onPointerLeave={() => onHoverEnd?.(node.id)}
                onPointerDown={onBodyPointerDown}
                onPointerMove={bodyHandlers.onPointerMove}
                onPointerUp={bodyHandlers.onPointerUp}
                onLostPointerCapture={bodyHandlers.onLostPointerCapture}
                onScroll={isSelected && !link ? scrollPage : undefined}
            >
                {link ? (
                    <WebpageVideoArea nodeId={node.id} link={link} reload={playerReload} keptPoster={params.poster} onKeepPoster={keepPoster} soleSelected={soleSelected} playerIdRef={playerIdRef} />
                ) : (
                <View style={{ flex: 1, backgroundColor: colors.nodeBackground, overflow: "hidden" }}>
                    {shown?.asset ? (
                        // Cropped at the node's edge, nothing drawn over it.
                        <Image
                            testID={`webpage-render-${node.id}`}
                            textureId={texture}
                            resizeMode={fullImageHeight ? "stretch" : "cover"}
                            style={fullImageHeight
                                // The whole page at the node's width, scrolled to pageTop.
                                ? { position: "absolute", top: -pageTop, left: 0, width, height: fullImageHeight, pointerEvents: "none" }
                                : { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "none" }}
                        />
                    ) : (
                        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: sp.md, gap: sp.sm }}>
                            <Text testID={`webpage-empty-${node.id}`} style={{ color: colors.imageNodeText, fontSize: type.fontSizeBase, textBoxTrim: "none" }}>
                                {params.url ? "Press Refresh to draw this page" : "A web page, drawn at this node's size"}
                            </Text>
                            {needsRuntime ? (
                                <View onPointerDown={stopUnlessContextClick}>
                                    <Button testID={`webpage-get-runtime-${node.id}`} label="Get the WebView2 Runtime" icon="ui-share" onPress={() => magerie.shell.openUrl(WEBVIEW2_DOWNLOAD_URL)} />
                                </View>
                            ) : null}
                            {params.url ? null : (
                                // Or the node's drag takes the press first.
                                <View onPointerDown={stopUnlessContextClick}>
                                    <Button testID={`webpage-add-address-${node.id}`} label="Add a web address" icon="ui-link" onPress={() => setAddressOpen(true)} />
                                </View>
                            )}
                        </View>
                    )}
                    {status ? (
                        <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, paddingLeft: sp.sm, paddingRight: sp.sm, paddingTop: sp.xs, paddingBottom: sp.xs, backgroundColor: colors.nodeBackground }}>
                            <Text
                                testID={`webpage-status-${node.id}`}
                                style={{ color: statusIsError ? colors.errorText : colors.textSecondary, fontSize: type.fontSizeXs, textBoxTrim: "none" }}
                            >
                                {status}
                            </Text>
                        </View>
                    ) : null}
                </View>
                )}
                <StaleDot testID={`node-stale-dot-${node.id}`} />
            </View>

            <View style={{ position: "absolute", left: 0, top: height, width, pointerEvents: "box-none" }}>
                <NodeTitlePill
                    nodeId={node.id}
                    nodeType={node.type}
                    label={node.label}
                    dragHandlers={dragHandlers}
                    onRename={onRename}
                    editTrigger={renameTrigger}
                    trailingContent={tabs}
                    onContextMenu={onContextMenu ? (pos) => onContextMenu(node.id, pos) : undefined}
                />
            </View>
            {addressOpen && (
                <AnchoredPanel
                    node={{ x: node.x, y: node.y, width, height }}
                    sharedTransform={sharedTransform}
                    anchorTestId={`node-title-pill-${node.id}`}
                    anchorTop={height + PILL_BELOW_GAP}
                    anchorHeight={NODE_TITLE_PILL_HEIGHT}
                    gap={POPOVER_GAP}
                    getScale={getScale}
                    maxHeight={ADDRESS_PANEL_MAX_HEIGHT}
                >
                    <WebpageAddressPanel
                        nodeId={node.id}
                        url={params.url}
                        isPage={!isVideo}
                        fullPage={fullPage}
                        onCommit={commitUrl}
                        onToggleFullPage={toggleFullPage}
                        onClose={closeAddress}
                    />
                </AnchoredPanel>
            )}

            {isSelected && onResize && !isDragging && (
                // Over a live player the handle sits just outside the corner:
                // the player's view is drawn above the board and, selected,
                // takes presses on its control strip, which would cover it.
                <View
                    testID={`resize-handle-${node.id}`}
                    style={{
                        position: "absolute",
                        right: link ? -RESIZE_HANDLE_SIZE : 0,
                        bottom: link ? -RESIZE_HANDLE_SIZE : 0,
                        width: RESIZE_HANDLE_SIZE,
                        height: RESIZE_HANDLE_SIZE,
                        backgroundColor: colors.nodeSelected,
                    }}
                    onPointerDown={resizeHandlers.onPointerDown}
                    onPointerMove={resizeHandlers.onPointerMove}
                    onPointerUp={resizeHandlers.onPointerUp}
                    onLostPointerCapture={resizeHandlers.onLostPointerCapture}
                />
            )}
        </View>
    )
})

export function WebpageBody({ node, ctx, isSelected, soleSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    return (
        <WebpageNode
            node={node}
            getScale={ctx.getScale}
            isSelected={isSelected}
            soleSelected={soleSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            chrome={chrome}
            onParamChange={ctx.onParamChange}
            onParamsChange={ctx.onParamsChange}
            playbackStore={ctx.playbackStore}
            sharedTransform={sharedTransform}
            renameTrigger={renameTrigger}
        />
    )
}
