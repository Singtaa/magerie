// GoodNotes-style laser pointer: an ephemeral stroke while dragging that
// fades over FADE_DURATION_MS after pointer-up; several can fade at once.
// With Alt (Option) held, finished strokes stay at full strength; releasing
// it copies the window with them to the clipboard (laserCapture.ts), flashes,
// then lets them fade. Alt released with no stroke held does nothing. Alt on
// both platforms: Windows has no menu bar for Alt to open,
// and while the laser is up its layer takes the drag, so Alt+drag draws.
// With the viewport props it draws in board space (the board's tool); without
// them in screen space (the 3D editor's). On the board the stroke still looks
// the same size at any zoom: it points, it is not ink.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Path } from "../components"
import type { PointerEvent } from "../styles"
import { useAnimation, type SharedValue } from "../animation"
import { subscribeModifiers } from "../keybindings"
import { useColors } from "../theme"
import { voiceStrokesHeld } from "../voice"
import { captureWindowToClipboard } from "./laserCapture"

export interface LaserPointerOverlayProps {
    /** True when the laser-pointer tool is selected AND the design toolbar is visible. */
    active: boolean
    /** The board's pan and zoom: strokes stay on the board. Leave all four
     *  out to draw in screen space. */
    viewportX?: SharedValue<number>
    viewportY?: SharedValue<number>
    viewportScale?: SharedValue<number>
    /** Convert pointer coordinates (container space) to world coordinates. */
    screenToWorld?: (screenX: number, screenY: number) => { x: number; y: number }
    /** Before each testID, so a second laser (the 3D editor's over the board's) has its own. */
    testIDPrefix?: string
    /** Halo colour, default bright red. */
    color?: string
    /** Stroke width in screen pixels. Core width is derived as size/2. */
    size?: number
    /** A stroke's release, which goes no further than the overlay. */
    onRelease?: (e: PointerEvent) => void
}

const INPUT_LAYER_TEST_ID = "laser-pointer-input-layer"

const SCREEN_SPACE = (x: number, y: number) => ({ x, y })

const FADE_DURATION_MS = 800

/** The capture's flash: up at once, gone over this. */
const FLASH_MS = 220

/** ~60Hz cap on live re-renders. */
const LIVE_RENDER_INTERVAL_MS = 16

/** Minimum screen-space distance between consecutive raw samples (logical px). */
const MIN_SAMPLE_DISTANCE_PX = 1.5

// A red stroke inside a blurred wrapper is the halo, a thin near-white one on
// top the core. Screen px: blur is a screen-space effect.
const CORE_COLOR = "#fff8f8"
const GLOW_COLOR = "#ff1f1f"
const CORE_WIDTH = 2.5
const GLOW_WIDTH = 5
const GLOW_BLUR = 10

interface Point {
    x: number
    y: number
}

interface LaserStroke {
    id: string
    points: Point[]
    /** null while being drawn, timestamp when fade-out begins. */
    bornAt: number | null
    /** The box's pad in board units: the screen pad over the smallest zoom
     *  the drag saw, read at event time. */
    pad: number
}

/** The board's zoom now, at event time (1 in screen space). Never in render:
 *  a pinch moves it without one. */
function liveScale(viewportScale: SharedValue<number> | undefined): number {
    return viewportScale ? (viewportScale.value as number) || 1 : 1
}

function generateLaserStrokeId(): string {
    return `laser-${Math.random().toString(36).substring(2, 10)}`
}

/** World space, padded for the glow bleed. */
interface StrokeBbox {
    left: number
    top: number
    width: number
    height: number
}

/** Screen px: half the glow width plus several blur radii, so the halo isn't
 *  clipped at the buffer edge. In board units it is this over the zoom: a pad
 *  in board units alone shrinks on screen as the board zooms out. */
function screenPad(glowWidth: number): number {
    return glowWidth / 2 + GLOW_BLUR * 3
}

/** 128px steps (size and grid-snapped origin), so the blur buffer doesn't
 *  reallocate per point. */
const BBOX_QUANT = 128

function computeBbox(points: Point[], pad: number): StrokeBbox | null {
    const n = points.length
    if (n === 0) return null
    let minX = points[0].x
    let minY = points[0].y
    let maxX = points[0].x
    let maxY = points[0].y
    for (let i = 1; i < n; i++) {
        const p = points[i]
        if (p.x < minX) minX = p.x
        else if (p.x > maxX) maxX = p.x
        if (p.y < minY) minY = p.y
        else if (p.y > maxY) maxY = p.y
    }
    const rawLeft = minX - pad
    const rawTop = minY - pad
    const left = Math.floor(rawLeft / BBOX_QUANT) * BBOX_QUANT
    const top = Math.floor(rawTop / BBOX_QUANT) * BBOX_QUANT
    const rawRight = maxX + pad
    const rawBottom = maxY + pad
    const right = Math.ceil(rawRight / BBOX_QUANT) * BBOX_QUANT
    const bottom = Math.ceil(rawBottom / BBOX_QUANT) * BBOX_QUANT
    return { left, top, width: right - left, height: bottom - top }
}

/**
 * Local to the bbox wrapper: the blur wrapper clips to its layout rect and
 * anything outside rasterizes to nothing. PenOverlay's path shape.
 */
function pointsToLocalPath(points: Point[], origin: Point): string {
    const n = points.length
    if (n === 0) return ""
    const ox = origin.x
    const oy = origin.y
    if (n === 1) {
        const x = points[0].x - ox
        const y = points[0].y - oy
        return `M ${x} ${y} L ${x} ${y}`
    }
    if (n === 2) {
        const x0 = points[0].x - ox
        const y0 = points[0].y - oy
        const x1 = points[1].x - ox
        const y1 = points[1].y - oy
        return `M ${x0} ${y0} L ${x1} ${y1}`
    }

    const parts: (string | number)[] = ["M", points[0].x - ox, points[0].y - oy, "Q"]
    for (let i = 1; i < n - 1; i++) {
        const curr = points[i]
        const next = points[i + 1]
        parts.push(
            curr.x - ox,
            curr.y - oy,
            (curr.x + next.x) / 2 - ox,
            (curr.y + next.y) / 2 - oy,
        )
    }
    parts.push("L", points[n - 1].x - ox, points[n - 1].y - oy)
    return parts.join(" ")
}

const LAYER_STYLE = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    pointerEvents: "none" as const,
}

const PATH_STYLE = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    fill: "none" as const,
    strokeCap: "round" as const,
    strokeJoin: "round" as const,
}

const GLOW_LAYER_STYLE = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    pointerEvents: "none" as const,
    blur: GLOW_BLUR,
    overflow: "visible" as const,
}

/**
 * The blur works on the rasterized buffer, so self-intersections don't
 * compound into saturated red. The outer wrapper's opacity fade (once `bornAt`
 * is set) cascades to halo and core.
 *
 * CRITICAL: the wrapper is sized to the stroke bbox (+ its pad) with path
 * coords made local: the blur buffer clips to the layout rect, so a
 * viewport-sized wrapper loses the stroke once the view pans off the origin.
 *
 * `screenSpace` (the board) draws both widths in screen px under the board's
 * zoom: the engine divides them by the live world scale at render
 * (strokeScreenSpace), so a pinch needs no React render. The blur already
 * works in screen px.
 */
const LaserStrokeView = React.memo(function LaserStrokeView({
    stroke,
    glowColor,
    glowWidth,
    coreWidth,
    screenSpace,
}: {
    stroke: LaserStroke
    glowColor: string
    glowWidth: number
    coreWidth: number
    screenSpace: boolean
}) {
    const bbox = useMemo(() => computeBbox(stroke.points, stroke.pad), [stroke.points, stroke.pad])
    const d = useMemo(
        () => (bbox ? pointsToLocalPath(stroke.points, { x: bbox.left, y: bbox.top }) : ""),
        [stroke.points, bbox],
    )
    const isActive = stroke.bornAt === null

    const animStyle = useAnimation(
        { opacity: isActive ? 1 : 0 },
        { type: "timing", duration: FADE_DURATION_MS, easing: "easeOut" },
    )

    const wrapperStyle = useMemo(
        () =>
            bbox
                ? {
                      position: "absolute" as const,
                      left: bbox.left,
                      top: bbox.top,
                      width: bbox.width,
                      height: bbox.height,
                      pointerEvents: "none" as const,
                      ...animStyle,
                  }
                : null,
        [bbox, animStyle],
    )

    if (!d || !wrapperStyle) return null

    return (
        <View testID={`laser-stroke-${stroke.id}`} style={wrapperStyle}>
            {/* Glow layer — blurred stroke in the configured color. Blur
                renders the Path to an offscreen buffer at solid color, then
                applies Gaussian blur, then composites. */}
            <View style={GLOW_LAYER_STYLE}>
                <Path
                    d={d}
                    style={{
                        ...PATH_STYLE,
                        stroke: glowColor,
                        strokeWidth: glowWidth,
                        strokeScreenSpace: screenSpace,
                    }}
                />
            </View>
            {/* Sharp white core on top */}
            <Path
                testID={`laser-stroke-core-${stroke.id}`}
                d={d}
                style={{
                    ...PATH_STYLE,
                    stroke: CORE_COLOR,
                    strokeWidth: coreWidth,
                    strokeScreenSpace: screenSpace,
                }}
            />
        </View>
    )
})

export const LaserPointerOverlay = React.memo(function LaserPointerOverlay({
    active,
    viewportX,
    viewportY,
    viewportScale,
    screenToWorld = SCREEN_SPACE,
    color = GLOW_COLOR,
    size = GLOW_WIDTH,
    testIDPrefix = "",
    onRelease,
}: LaserPointerOverlayProps) {
    const inputLayerTestID = testIDPrefix + INPUT_LAYER_TEST_ID
    // Core width scales with requested size so small/medium/large visually
    // differ in both halo and core thickness.
    const coreWidth = Math.max(1, size * (CORE_WIDTH / GLOW_WIDTH))
    const glowWidth = size
    const [strokes, setStrokes] = useState<LaserStroke[]>([])
    const activePointerIdRef = useRef<number | null>(null)
    const activeStrokeIdRef = useRef<string | null>(null)
    const lastRenderTsRef = useRef(0)
    const lastSamplePointRef = useRef<Point | null>(null)
    const removeTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
    // Alt held: strokes finished meanwhile wait here instead of fading.
    const holdingRef = useRef(false)
    const heldIdsRef = useRef<string[]>([])
    const [flash, setFlash] = useState(false)
    const colors = useColors()

    useEffect(() => {
        const timers = removeTimersRef.current
        return () => {
            timers.forEach(t => clearTimeout(t))
            timers.clear()
        }
    }, [])

    const scheduleRemoval = useCallback((id: string) => {
        // Add a small buffer over FADE_DURATION_MS so the final opacity=0
        // frame has rendered before the element is unmounted.
        const timer = setTimeout(() => {
            setStrokes(prev => prev.filter(s => s.id !== id))
            removeTimersRef.current.delete(id)
        }, FADE_DURATION_MS + 50)
        removeTimersRef.current.set(id, timer)
    }, [])

    const handlePointerDown = useCallback((e: PointerEvent) => {
        if (!active) return
        if (e.button !== 0) return
        if (activePointerIdRef.current !== null) return

        const world = screenToWorld(e.containerX, e.containerY)
        const id = generateLaserStrokeId()
        const pad = screenPad(glowWidth) / liveScale(viewportScale)
        setStrokes(prev => [
            ...prev,
            { id, points: [{ x: world.x, y: world.y }], bornAt: null, pad },
        ])
        activePointerIdRef.current = e.pointerId
        activeStrokeIdRef.current = id
        lastRenderTsRef.current = Date.now()
        lastSamplePointRef.current = { x: world.x, y: world.y }

        ;(globalThis as { magerie?: { findElementByTestId?: (id: string) => { setPointerCapture?: () => void } | null } })
            .magerie?.findElementByTestId?.(inputLayerTestID)
            ?.setPointerCapture?.()

        e.stopPropagation()
    }, [active, screenToWorld, inputLayerTestID, glowWidth, viewportScale])

    const handlePointerMove = useCallback((e: PointerEvent) => {
        if (activePointerIdRef.current !== e.pointerId) return
        const activeId = activeStrokeIdRef.current
        if (!activeId) return

        const world = screenToWorld(e.containerX, e.containerY)

        // Distance filter in screen pixels (so at high zoom we still capture
        // fine detail, and at low zoom we don't oversample).
        const scale = liveScale(viewportScale)
        const last = lastSamplePointRef.current
        if (last) {
            const dxWorld = world.x - last.x
            const dyWorld = world.y - last.y
            const distSqPx = (dxWorld * dxWorld + dyWorld * dyWorld) * scale * scale
            if (distSqPx < MIN_SAMPLE_DISTANCE_PX * MIN_SAMPLE_DISTANCE_PX) return
        }

        const now = Date.now()
        if (now - lastRenderTsRef.current < LIVE_RENDER_INTERVAL_MS) return
        lastRenderTsRef.current = now
        lastSamplePointRef.current = { x: world.x, y: world.y }
        const padWorld = screenPad(glowWidth) / scale

        setStrokes(prev =>
            prev.map(s =>
                s.id === activeId && s.bornAt === null
                    ? { ...s, points: [...s.points, { x: world.x, y: world.y }], pad: Math.max(s.pad, padWorld) }
                    : s,
            ),
        )
        e.stopPropagation()
    }, [screenToWorld, viewportScale, glowWidth])

    const handlePointerUp = useCallback((e: PointerEvent) => {
        if (activePointerIdRef.current !== e.pointerId) return
        const activeId = activeStrokeIdRef.current
        if (!activeId) return

        activePointerIdRef.current = null
        activeStrokeIdRef.current = null
        lastSamplePointRef.current = null

        // Mark the stroke as fading. The opacity-1→0 transition starts on the
        // next render; scheduleRemoval unmounts it after the fade completes.
        if (holdingRef.current) {
            heldIdsRef.current.push(activeId)
            voiceStrokesHeld(true)
        } else {
            setStrokes(prev =>
                prev.map(s => (s.id === activeId ? { ...s, bornAt: Date.now() } : s)),
            )
            scheduleRemoval(activeId)
        }

        onRelease?.(e)
        e.stopPropagation()
    }, [scheduleRemoval, onRelease])

    /** The held strokes start their fade. */
    const releaseHeld = useCallback(() => {
        const ids = heldIdsRef.current
        heldIdsRef.current = []
        if (ids.length === 0) return
        voiceStrokesHeld(false)
        const now = Date.now()
        setStrokes(prev => prev.map(s => (ids.includes(s.id) && s.bornAt === null ? { ...s, bornAt: now } : s)))
        for (const id of ids) scheduleRemoval(id)
    }, [scheduleRemoval])

    // Alt down holds; Alt up captures what is held (the strokes still at full
    // strength on screen), flashes, then lets them fade.
    useEffect(() => {
        if (!active) return
        const unsubscribe = subscribeModifiers((m) => {
            const down = m.altKey
            if (down === holdingRef.current) return
            holdingRef.current = down
            if (down || heldIdsRef.current.length === 0) return
            if (captureWindowToClipboard()) {
                setFlash(true)
                setTimeout(() => setFlash(false), 16)
            }
            releaseHeld()
        })
        return () => {
            unsubscribe()
            holdingRef.current = false
            releaseHeld()
        }
    }, [active, releaseHeld])

    const flashStyle = useAnimation(
        { opacity: flash ? 0.35 : 0 },
        { type: "timing", duration: flash ? 0 : FLASH_MS, easing: "easeOut" },
    )

    // If the tool is deactivated mid-stroke, abandon the active stroke: start
    // its fade and clear the pointer tracking so a later re-activation doesn't
    // pick up a dangling capture.
    useEffect(() => {
        if (active) return
        const activeId = activeStrokeIdRef.current
        if (activeId === null) return
        activePointerIdRef.current = null
        activeStrokeIdRef.current = null
        lastSamplePointRef.current = null
        setStrokes(prev =>
            prev.map(s => (s.id === activeId ? { ...s, bornAt: Date.now() } : s)),
        )
        scheduleRemoval(activeId)
    }, [active, scheduleRemoval])

    const sharedTransform = useMemo(
        () => (viewportX && viewportY && viewportScale
            ? { translateX: viewportX.id, translateY: viewportY.id, scale: viewportScale.id }
            : undefined),
        [viewportX?.id, viewportY?.id, viewportScale?.id], // eslint-disable-line react-hooks/exhaustive-deps -- the ids are the identity
    )

    const inputLayerStyle = useMemo(
        () => ({
            position: "absolute" as const,
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            pointerEvents: (active ? "auto" : "none") as "auto" | "none",
            cursor: active ? ("crosshair" as const) : undefined,
        }),
        [active],
    )

    return (
        <>
            <View
                testID={`${testIDPrefix}laser-pointer-strokes-layer`}
                style={{
                    ...LAYER_STYLE,
                    // Identity transform, top-left origin: sharedTransform scales
                    // from world (0, 0), or strokes drift when zoomed.
                    transform: [{ translateX: 0 }],
                    transformOrigin: [0, 0],
                }}
                sharedTransform={sharedTransform}
            >
                {strokes.map(s => (
                    <LaserStrokeView key={s.id} stroke={s} glowColor={color} glowWidth={glowWidth} coreWidth={coreWidth} screenSpace={sharedTransform !== undefined} />
                ))}
            </View>
            <View
                testID={`${testIDPrefix}laser-capture-flash`}
                style={{ ...LAYER_STYLE, backgroundColor: colors.text, ...flashStyle }}
            />
            <View
                testID={inputLayerTestID}
                style={inputLayerStyle}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
            />
        </>
    )
})
