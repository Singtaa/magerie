// The Effect node's body (docs/design/effect-node.md 2, E1b): the effect
// drawn through the Scene's glow sprites over a dark ground, framed to what
// it throws over its loop, with play, the time and Loop below. An empty
// effect offers the presets.
//
// Cost: stopped, the body is one rendered frame at
// the loop's busiest moment (effectStill), drawn again only when the effect
// or the size changes, so an idle board draws nothing. Playing, a 30 fps timer steps it,
// and only while previewRuns says so: on screen, the window focused, the
// body big enough to see. The play state is effect/effectPlayback's alone.

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Image, Text, Button, stopUnlessContextClick } from "../../components"
import { useColors, useNodeGraph, useSpacing, useTypography } from "../../theme"
import {
    effectForNode, onEffectChange, isEffectPlaying, setEffectPlaying, toggleEffectPlaying, onEffectPlaybackChange, previewRuns, PREVIEW_MIN_PX,
    renderEffectPreview, effectStill,
} from "../../effect"
import { effectOpStep } from "./effectOpStep"
import type { EffectInfo, ImageElement, TextElement } from "../../magerie"
import { isWindowFocused, onWindowFocusChange } from "../windowFocus"
import { useScope } from "../../keybindings"
import { useNodeKey } from "../nodeKeys"
import { useNodeShell, useResize } from "../hooks"
import { calculateNodeMinSize } from "../nodeFactory"
import { NodeTitlePill } from "../Node"
import { NODE_WIDTH, NODE_HEIGHT, RESIZE_HANDLE_SIZE } from "../types"
import type { NodeBodyProps } from "../graphNodeSlotCtx"
import { useRasterScale } from "../rasterScale"
import { useNodePanelBoard } from "../NodePanelLayer"
import { TransportButton } from "../TransportButton"
import { boardNow } from "../../determinism"

const TRANSPORT_H = 28
const TICK_MS = 1000 / 30
/** The preview's longest side in texture pixels: past it the body scales. */
const PREVIEW_MAX_PX = 1024
/** Up to this many pixels a side the preview box-filters a 2x render. */
const SUPERSAMPLE_MAX_PX = 512

/** The node's effect info, re-read on each change to it. */
function useEffectInfo(nodeId: string, effectId: string | undefined): EffectInfo | null {
    const [, bump] = useState(0)
    useEffect(() => onEffectChange(changed => {
        if (changed === nodeId || changed === "*") bump(n => n + 1)
    }), [nodeId])
    return effectId !== undefined ? magerie.effect?.info(effectId) ?? null : null
}

function usePlaying(nodeId: string): boolean {
    const [playing, setPlaying] = useState(() => isEffectPlaying(nodeId))
    useEffect(() => {
        setPlaying(isEffectPlaying(nodeId))
        return onEffectPlaybackChange(changed => {
            if (changed === nodeId || changed === "*") setPlaying(isEffectPlaying(nodeId))
        })
    }, [nodeId])
    return playing
}

/** Where the body is for previewRuns: on the board's screen, the window
 *  focused, its short side in screen px. Listened for only while `listen`
 *  (a stopped body needs none); a zoom re-renders the body only when the
 *  short side crosses PREVIEW_MIN_PX. */
function useWhereItIs(listen: boolean, x: number, y: number, width: number, height: number, previewW: number, previewH: number): { onScreen: boolean; focused: boolean; shortSidePx: number } {
    const board = useNodePanelBoard()
    const [state, setState] = useState({ onScreen: true, focused: true, shortSidePx: Infinity })
    const rect = useRef({ x, y, width, height, previewW, previewH })
    rect.current = { x, y, width, height, previewW, previewH }
    const measure = useCallback(() => {
        const r = rect.current
        let onScreen = true, shortSidePx = Math.min(r.previewW, r.previewH)
        if (board) {
            const a = board.worldToScreen(r.x, r.y), b = board.worldToScreen(r.x + r.width, r.y + r.height)
            shortSidePx *= r.width > 0 ? (b.x - a.x) / r.width : 1
            const view = magerie.findElementByTestId("node-graph")?.getScreenRect()
            if (view) onScreen = b.x > 0 && b.y > 0 && a.x < view.width && a.y < view.height
        }
        const focused = isWindowFocused()
        setState(s => (s.onScreen === onScreen && s.focused === focused && (s.shortSidePx >= PREVIEW_MIN_PX) === (shortSidePx >= PREVIEW_MIN_PX)
            ? s : { onScreen, focused, shortSidePx }))
    }, [board])
    useEffect(() => {
        if (!listen) return
        measure()
        const offView = board?.subscribeView(measure)
        const offFocus = onWindowFocusChange(measure)
        return () => { offView?.(); offFocus() }
    }, [listen, board, measure])
    // A move or a resize while listening.
    useEffect(() => {
        if (listen) measure()
    }, [listen, measure, x, y, width, height, previewW, previewH])
    return state
}

function timeText(t: number, length: number): string {
    return `${t.toFixed(2)} s / ${length.toFixed(2)} s`
}

/** The preview's picture and time. React draws the still (stopped: the
 *  loop's busiest moment) and the frame an edit or a resize asks for; while the body
 *  runs, a 30 fps lane draws each frame and writes it and the time straight
 *  onto the native Image and Text, so a tick costs no React render (as
 *  in the Frame's playback lane). One owner holds the texture
 *  shown and releases it once the next one is on the element. */
function usePreview(nodeId: string, effectId: string | undefined, info: EffectInfo | null, playing: boolean, running: boolean, width: number, height: number): { texture: string | null; t: number } {
    const rasterScale = useRasterScale()
    const length = info?.length ?? 1
    const parts = info?.parts ?? 0
    const revision = info?.revision ?? 0
    const still = effectId !== undefined && info !== null ? effectStill(effectId) : 0
    const [shown, setShown] = useState<{ texture: string | null; t: number }>({ texture: null, t: still })
    const owned = useRef<string | null>(null)
    const tNow = useRef(still)

    const factor = rasterScale * (magerie.getDevicePixelRatio?.() ?? 1)
    const fit = Math.min(1, PREVIEW_MAX_PX / Math.max(1, width * factor, height * factor))
    const w = Math.max(1, Math.round(width * factor * fit))
    const h = Math.max(1, Math.round(height * factor * fit))
    const supersample: 1 | 2 = Math.max(w, h) <= SUPERSAMPLE_MAX_PX ? 2 : 1
    const drawable = effectId !== undefined && parts > 0 && width >= 1 && height >= 1

    const show = useCallback((t: number, viaReact: boolean) => {
        tNow.current = t
        const texture = drawable ? renderEffectPreview(effectId!, t, w, h, supersample) : null
        if (texture !== null) {
            (magerie.findElementByTestId(`effect-preview-${nodeId}`) as ImageElement | undefined)?.setTextureId(texture)
            ;(magerie.findElementByTestId(`effect-time-${nodeId}`) as TextElement | undefined)?.setText(timeText(t, length))
        }
        if (owned.current !== null) magerie.gpu?.releaseTexture(owned.current)
        owned.current = texture
        if (viaReact) setShown({ texture, t })
    }, [nodeId, effectId, drawable, w, h, supersample, length])

    // Stopped, the still; playing, the frame where it is, drawn again for an
    // edit or a resize.
    useEffect(() => {
        show(playing ? tNow.current : still, true)
    }, [show, playing, still, revision])
    useEffect(() => () => {
        if (owned.current !== null) magerie.gpu?.releaseTexture(owned.current)
        owned.current = null
    }, [])

    // Running: the lane, stepped by the board clock.
    useEffect(() => {
        if (!running || !drawable || length <= 0) return
        let from = boardNow() - tNow.current * 1000
        // Named: the tests count this timer (none while the body rests).
        const effectPreviewTick = () => {
            const now = boardNow()
            let t = (now - from) / 1000
            if (t >= length) {
                t %= length
                from = now - t * 1000
            }
            show(t, false)
        }
        const timer = setInterval(effectPreviewTick, TICK_MS)
        return () => clearInterval(timer)
    }, [running, drawable, length, show])

    return shown
}

const Presets = memo(function Presets({ nodeId, onPick }: { nodeId: string; onPick: (name: string) => void }) {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()
    const names = useMemo(() => magerie.effect?.presets() ?? [], [])
    return (
        <View testID={`effect-presets-${nodeId}`} style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", gap: sp.sm }}>
            <Text style={{ fontSize: typo.fontSizeBase, color: colors.textSecondary }}>Pick a preset</Text>
            <View style={{ flexDirection: "row", gap: sp.sm }} onPointerDown={stopUnlessContextClick}>
                {names.map(name => (
                    <Button key={name} testID={`effect-preset-${nodeId}-${name.replace(/ /g, "-")}`} label={name} variant="outline" size="sm" onPress={() => onPick(name)} />
                ))}
            </View>
        </View>
    )
})

export const EffectBody = memo(function EffectBody({ node, ctx, isSelected, soleSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    const { onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd, onRename } = chrome
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()
    const ng = useNodeGraph()
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT

    const { dragHandlers, bodyHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id, isSelected, onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, isDragging,
    })
    const minSize = useMemo(() => calculateNodeMinSize(node.type), [node.type])
    const { isResizing, currentWidth, currentHeight, handlers: resizeHandlers } = useResize({
        initialX: node.x,
        initialY: node.y,
        initialWidth: nodeWidth,
        initialHeight: nodeHeight,
        getScale: ctx.getScale,
        minWidth: minSize.width,
        minHeight: minSize.height,
        onResize: (_x, _y, width, height) => onResize?.(node.id, width, height),
        onResizeEnd: (_x, _y, width, height) => onResizeEnd?.(node.id, width, height),
    })
    const width = isResizing ? currentWidth : nodeWidth
    const height = isResizing ? currentHeight : nodeHeight
    const inset = ng.nodeBorderWidthSelected
    const previewW = width - 2 * inset
    const previewH = height - 2 * inset - TRANSPORT_H

    const effectId = useMemo(() => effectForNode(node.id), [node.id])
    const info = useEffectInfo(node.id, effectId)
    const length = info?.length ?? 1
    const playing = usePlaying(node.id) && (info?.parts ?? 0) > 0
    const where = useWhereItIs(playing, node.x, node.y, width, height, previewW, previewH)
    const running = previewRuns({ playing, ...where })
    const { texture, t } = usePreview(node.id, effectId, info, playing, running, previewW, previewH)

    const log = ctx.actionLog
    const pickPreset = useCallback((name: string) => {
        if (effectOpStep(log, node.id, { op: "preset", name }, `Preset ${name}`)) setEffectPlaying(node.id, true)
    }, [log, node.id])
    const toggleLoop = useCallback(() => {
        const now = effectId !== undefined ? magerie.effect?.info(effectId) : null
        if (now) effectOpStep(log, node.id, { op: "set", field: "loop", value: !now.loop }, now.loop ? "Loop off" : "Loop on")
    }, [log, node.id, effectId])
    const togglePlay = useCallback(() => {
        if ((info?.parts ?? 0) > 0) toggleEffectPlaying(node.id)
    }, [info?.parts, node.id])
    useScope("node:effect", isSelected)
    useNodeKey("effect", "effect.play", togglePlay, { enabled: isSelected })

    const empty = info !== null && info.parts === 0
    return (
        <View style={{ position: "absolute", left: node.x, top: node.y, width, height }} sharedTransform={sharedTransform}>
            <View
                testID={nodeTestId}
                style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width,
                    height,
                    backgroundColor: colors.background,
                    borderWidth: isSelected ? ng.nodeBorderWidthSelected : (isHidden ? 1 : ng.nodeBorderWidth),
                    borderColor: isSelected ? colors.nodeSelected : (isHidden ? colors.textSecondary : colors.nodeBorder),
                    borderStyle: isHidden && !isSelected ? "dashed" : undefined,
                    glow: isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                    padding: inset,
                    overflow: "hidden",
                }}
                onPointerDown={bodyHandlers.onPointerDown}
                onPointerMove={bodyHandlers.onPointerMove}
                onPointerUp={bodyHandlers.onPointerUp}
            >
                <View testID={`effect-ground-${node.id}`} style={{ width: previewW, height: Math.max(0, previewH), backgroundColor: colors.background }}>
                    {texture !== null && (
                        <Image
                            testID={`effect-preview-${node.id}`}
                            textureId={texture}
                            resizeMode="stretch"
                            style={{ width: previewW, height: Math.max(0, previewH), pointerEvents: "none" }}
                        />
                    )}
                    {empty && <Presets nodeId={node.id} onPick={pickPreset} />}
                </View>
                <View
                    testID={`effect-transport-${node.id}`}
                    style={{ height: TRANSPORT_H, flexDirection: "row", alignItems: "center", paddingLeft: sp.xs, paddingRight: RESIZE_HANDLE_SIZE + sp.xs, gap: sp.xs }}
                >
                    <TransportButton
                        testID={`effect-play-${node.id}`}
                        icon={playing ? "ui-pause" : "ui-play"}
                        tip="effect.play"
                        active={playing}
                        onPress={togglePlay}
                        disabled={empty}
                    />
                    <Text testID={`effect-time-${node.id}`} style={{ flex: 1, fontSize: typo.fontSizeSm, color: colors.textSecondary }} numberOfLines={1}>
                        {empty ? "" : timeText(t, length)}
                    </Text>
                    <TransportButton
                        testID={`effect-loop-${node.id}`}
                        icon="ui-repeat"
                        tip="effect.loop"
                        active={info?.loop ?? true}
                        onPress={toggleLoop}
                        disabled={empty}
                    />
                </View>
            </View>

            {soleSelected && (
                <View style={{ position: "absolute", left: 0, top: height, width, pointerEvents: "box-none" }}>
                    <NodeTitlePill
                        nodeId={node.id}
                        nodeType={node.type}
                        label={node.label}
                        dragHandlers={dragHandlers}
                        onRename={onRename}
                        editTrigger={renameTrigger}
                        onContextMenu={onContextMenu ? (pos) => onContextMenu(node.id, pos) : undefined}
                        trailingContent={info && !empty ? (
                            <Text testID={`effect-name-${node.id}`} style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary, paddingRight: sp.xs }}>{info.name}</Text>
                        ) : undefined}
                    />
                </View>
            )}

            {isSelected && onResize && (
                <View
                    testID={`resize-handle-${node.id}`}
                    style={{
                        position: "absolute",
                        right: ng.nodeBorderWidthSelected,
                        bottom: ng.nodeBorderWidthSelected,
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
