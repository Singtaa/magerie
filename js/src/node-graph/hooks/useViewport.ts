import { useState, useCallback, useRef, useEffect } from "react"
import type { MutableRefObject } from "react"
import { useSharedValue, type SharedValue } from "../../animation"
import type { ScrollEvent, MagnifyEvent, LayoutEvent } from "../../styles"
import type { GraphNode } from "../types"
import { NODE_WIDTH, NODE_HEIGHT } from "../../graph-model"
import { planViewTransition, viewTransitionNow, type ViewTransitionPacing } from "../viewTransition"
import { startViewTransitionDiag } from "../viewTransitionDiag"
import { applyRasterScale } from "../rasterScale"
import type { SetViewOptions, UseViewportOptions, UseViewportResult, ViewportState } from "./types"

export const MIN_SCALE = 0.05

export const MAX_SCALE = 20.0

/** ms before the native hover gate is released: spans the gaps between a
 *  gesture's scroll/magnify events, short enough that hover settles promptly. */
const VIEWPORT_IDLE_MS = 120

/** Centres the padded box; null when the box or container is degenerate. */
export function computeFitViewport(
    bbox: { minX: number; minY: number; maxX: number; maxY: number },
    container: { width: number; height: number },
    minScale: number,
    maxScale: number,
    padding = 50,
): { x: number; y: number; scale: number } | null {
    const minX = bbox.minX - padding
    const minY = bbox.minY - padding
    const maxX = bbox.maxX + padding
    const maxY = bbox.maxY + padding
    const boxWidth = maxX - minX
    const boxHeight = maxY - minY
    if (boxWidth <= 0 || boxHeight <= 0 || container.width <= 0 || container.height <= 0) return null

    const newScale = Math.min(container.width / boxWidth, container.height / boxHeight, maxScale)
    const scale = Math.max(newScale, minScale)
    const centerX = (minX + maxX) / 2
    const centerY = (minY + maxY) / 2
    return {
        x: container.width / 2 - centerX * scale,
        y: container.height / 2 - centerY * scale,
        scale,
    }
}

export function useViewport(options: UseViewportOptions = {}): UseViewportResult {
    const {
        initialX = 0,
        initialY = 0,
        initialScale = 1,
        minScale = MIN_SCALE,
        maxScale = MAX_SCALE,
    } = options
    const viewTickRef = options.viewTickRef
    const animateTransitionsRef = useRef(options.animateTransitions ?? false)
    animateTransitionsRef.current = options.animateTransitions ?? false

    const viewportX = useSharedValue(initialX)
    const viewportY = useSharedValue(initialY)
    const viewportScale = useSharedValue(initialScale)

    const [, setRenderTrigger] = useState(0)
    const viewportIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

    const scaleListenersRef = useRef(new Set<() => void>())
    const notifyScale = useCallback(() => {
        for (const listener of scaleListenersRef.current) listener()
    }, [])
    const subscribeScale = useCallback((listener: () => void) => {
        scaleListenersRef.current.add(listener)
        return () => { scaleListenersRef.current.delete(listener) }
    }, [])

    // Every view change funnels through triggerRender, so flag the native
    // hover gate here: each commit dirties layout, and the O(viewport) hover
    // catch-up in App::Update is wasteful every frame of a pan/zoom over big
    // images. Clearing once idle runs one settle walk natively.
    const markViewportBusy = useCallback(() => {
        if (typeof magerie !== "undefined" && magerie.setViewportInteracting) {
            magerie.setViewportInteracting(true)
            if (viewportIdleTimerRef.current !== null) clearTimeout(viewportIdleTimerRef.current)
            viewportIdleTimerRef.current = setTimeout(() => {
                viewportIdleTimerRef.current = null
                magerie.setViewportInteracting(false)
            }, VIEWPORT_IDLE_MS)
        }
    }, [])
    const triggerRender = useCallback(() => {
        setRenderTrigger(n => n + 1)
        notifyScale()
        markViewportBusy()
    }, [notifyScale, markViewportBusy])

    // Or it sticks when the graph unmounts mid-gesture.
    useEffect(() => () => {
        if (viewportIdleTimerRef.current !== null) {
            clearTimeout(viewportIdleTimerRef.current)
            viewportIdleTimerRef.current = null
            if (typeof magerie !== "undefined" && magerie.setViewportInteracting) {
                magerie.setViewportInteracting(false)
            }
        }
    }, [])

    const containerSize = useRef({ width: 800, height: 600 })

    // One transition at most. `written` is what it last put in the
    // shared values: if they hold anything else at the next frame, some other
    // input moved the view and owns it now, so the transition stops there.
    const transitionRef = useRef<{ token: number; written: ViewportState } | null>(null)
    const transitionTokenRef = useRef(0)

    const writeView = useCallback((v: ViewportState) => {
        viewportX.value = v.x
        viewportY.value = v.y
        viewportScale.value = v.scale
    }, [viewportX, viewportY, viewportScale])

    /** One render, text re-rastered at the new zoom. */
    const settleView = useCallback(() => {
        triggerRender()
        applyRasterScale(viewportScale.value as number)
    }, [triggerRender, viewportScale])

    // A held gesture snapshotted the view at its press: never move it under it.
    const gestureActive = () =>
        typeof magerie !== "undefined" && magerie.window?.isPointerCaptured?.() === true

    const viewMovedByOther = useCallback((written: ViewportState): boolean => {
        // Stored as float32: anything but fround(written) is another write.
        return (viewportX.value as number) !== Math.fround(written.x)
            || (viewportY.value as number) !== Math.fround(written.y)
            || (viewportScale.value as number) !== Math.fround(written.scale)
    }, [viewportX, viewportY, viewportScale])

    const setView = useCallback((target: ViewportState, opts?: SetViewOptions) => {
        const token = ++transitionTokenRef.current
        transitionRef.current = null
        const from: ViewportState = {
            x: viewportX.value as number,
            y: viewportY.value as number,
            scale: viewportScale.value as number,
        }
        const animate = (opts?.animate ?? animateTransitionsRef.current) && !gestureActive()
        const plan = animate && typeof requestAnimationFrame === "function"
            ? planViewTransition(from, target, containerSize.current, { minScale }, opts)
            : null
        if (!plan || plan.durationMs <= 0) {
            writeView(target)
            settleView()
            return
        }
        transitionRef.current = { token, written: from }
        const diag = startViewTransitionDiag("view", plan.durationMs)
        let start: number | null = null
        const step = (now: number) => {
            const t = transitionRef.current
            if (!t || t.token !== token) {
                diag?.end("yielded")
                return
            }
            diag?.frameStart(now)
            if (viewMovedByOther(t.written) || gestureActive()) {
                transitionRef.current = null
                settleView()
                diag?.end("yielded")
                return
            }
            const t0 = viewTransitionNow(now)
            if (start === null) start = t0
            const u = plan.durationMs > 0 ? (t0 - start) / plan.durationMs : 1
            const v = plan.sample(u)
            writeView(v)
            t.written = v
            if (u >= 1) {
                transitionRef.current = null
                settleView()
                diag?.end("landed")
                return
            }
            // The world container follows natively; the rest as on a pinch tick.
            if (viewTickRef?.current) viewTickRef.current()
            else notifyScale()
            markViewportBusy()
            diag?.frameEnd()
            requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
    }, [viewportX, viewportY, viewportScale, minScale, writeView, settleView, viewMovedByOther, notifyScale, markViewportBusy, viewTickRef])

    const isViewTransitioning = useCallback(() => transitionRef.current !== null, [])

    useEffect(() => () => { transitionRef.current = null }, [])

    const getViewport = useCallback((): ViewportState => ({
        x: viewportX.value as number,
        y: viewportY.value as number,
        scale: viewportScale.value as number,
    }), [viewportX, viewportY, viewportScale])

    const worldToScreen = useCallback((worldX: number, worldY: number) => {
        const v = getViewport()
        return {
            x: worldX * v.scale + v.x,
            y: worldY * v.scale + v.y,
        }
    }, [getViewport])

    const screenToWorld = useCallback((screenX: number, screenY: number) => {
        const v = getViewport()
        return {
            x: (screenX - v.x) / v.scale,
            y: (screenY - v.y) / v.scale,
        }
    }, [getViewport])

    const handleLayout = useCallback((e: LayoutEvent) => {
        containerSize.current = { width: e.width, height: e.height }
    }, [])

    const handleScroll = useCallback((e: ScrollEvent) => {
        viewportX.value = (viewportX.value as number) + e.deltaX
        viewportY.value = (viewportY.value as number) + e.deltaY
        triggerRender()
    }, [viewportX, viewportY, triggerRender])

    const handleMagnify = useCallback((e: MagnifyEvent) => {
        const zoomFactor = 1 + e.magnification

        const currentX = viewportX.value as number
        const currentY = viewportY.value as number
        const currentScale = viewportScale.value as number

        const newScale = Math.max(minScale, Math.min(maxScale, currentScale * zoomFactor))
        if (Math.abs(newScale - currentScale) < 0.0001) return

        const worldX = (e.x - currentX) / currentScale
        const worldY = (e.y - currentY) / currentScale
        const newX = e.x - worldX * newScale
        const newY = e.y - worldY * newScale

        viewportX.value = newX
        viewportY.value = newY
        viewportScale.value = newScale
        triggerRender()
    }, [viewportX, viewportY, viewportScale, minScale, maxScale, triggerRender])

    const zoomToFit = useCallback((nodes: GraphNode[], selectedIds?: Set<string>) => {
        const targetNodes = selectedIds && selectedIds.size > 0
            ? nodes.filter(n => selectedIds.has(n.id))
            : nodes

        if (targetNodes.length === 0) {
            viewportX.value = 0
            viewportY.value = 0
            viewportScale.value = 1
            triggerRender()
            return
        }

        let minX = Infinity, minY = Infinity
        let maxX = -Infinity, maxY = -Infinity

        for (const node of targetNodes) {
            const nodeWidth = node.width ?? NODE_WIDTH
            const nodeHeight = node.height ?? NODE_HEIGHT
            minX = Math.min(minX, node.x)
            minY = Math.min(minY, node.y)
            maxX = Math.max(maxX, node.x + nodeWidth)
            maxY = Math.max(maxY, node.y + nodeHeight)
        }

        const fit = computeFitViewport({ minX, minY, maxX, maxY }, containerSize.current, minScale, maxScale)
        if (!fit) return
        viewportX.value = fit.x
        viewportY.value = fit.y
        viewportScale.value = fit.scale
        triggerRender()
    }, [viewportX, viewportY, viewportScale, minScale, maxScale, triggerRender])

    // Scale is clamped to the viewport range.
    const centerOnWorldPoint = useCallback((worldX: number, worldY: number, scale = 1) => {
        const { width: containerWidth, height: containerHeight } = containerSize.current
        if (containerWidth <= 0 || containerHeight <= 0) return
        const clampedScale = Math.max(Math.min(scale, maxScale), minScale)
        viewportScale.value = clampedScale
        viewportX.value = containerWidth / 2 - worldX * clampedScale
        viewportY.value = containerHeight / 2 - worldY * clampedScale
        triggerRender()
    }, [viewportX, viewportY, viewportScale, minScale, maxScale, triggerRender])

    return {
        viewportX,
        viewportY,
        viewportScale,
        getViewport,
        worldToScreen,
        screenToWorld,
        handleScroll,
        handleMagnify,
        handleLayout,
        zoomToFit,
        centerOnWorldPoint,
        triggerRender,
        setView,
        isViewTransitioning,
        subscribeScale,
        notifyScale,
        containerSize,
    }
}

/**
 * For a MEMOIZED overlay anchoring screen-constant chrome to world coords: a
 * render-time `viewportScale.value` read would freeze, so this re-renders the
 * caller on each zoom tick and fit. NodeGraph does not re-render.
 */
export function useWorldScale(
    viewportScale: SharedValue<number>,
    subscribeScale: (listener: () => void) => () => void,
): number {
    const [, setTick] = useState(0)
    useEffect(() => subscribeScale(() => setTick(t => t + 1)), [subscribeScale])
    return (viewportScale.value as number) || 1
}
