import { useState, useCallback, useRef } from "react"
import type { PointerEvent } from "../../styles"
import type { UseRotateOptions, UseRotateResult } from "./types"

const SNAP_ANGLE = Math.PI / 12  // 15°

export function useRotate(options: UseRotateOptions): UseRotateResult {
    const isRotatingRef = useRef(false)
    const [isRotating, setIsRotating] = useState(false)
    const startAngleRef = useRef(0)
    const initialRotationRef = useRef(0)
    const centerRef = useRef({ x: 0, y: 0 })
    // Only Shift snaps angles, never gridSnapEnabled.

    const onPointerDown = useCallback((e: PointerEvent) => {
        if (e.button !== 0) return

        const rot = options.initialRotation
        const cos = Math.cos(rot)
        const sin = Math.sin(rot)
        const hx = options.handleOffset.x
        const hy = options.handleOffset.y
        const rotatedX = hx * cos - hy * sin
        const rotatedY = hx * sin + hy * cos

        const center = {
            x: e.x - rotatedX,
            y: e.y - rotatedY,
        }
        centerRef.current = center

        startAngleRef.current = Math.atan2(e.y - center.y, e.x - center.x)
        initialRotationRef.current = rot

        isRotatingRef.current = true
        setIsRotating(true)

        e.currentTarget?.setPointerCapture?.()
        e.stopPropagation()
    }, [options.initialRotation, options.handleOffset.x, options.handleOffset.y])

    // The capture-loss end has no pointer position to recompute from.
    const lastRotationRef = useRef<number | null>(null)

    const onPointerMove = useCallback((e: PointerEvent) => {
        if (!isRotatingRef.current) return

        const center = centerRef.current
        const currentAngle = Math.atan2(e.y - center.y, e.x - center.x)
        const delta = currentAngle - startAngleRef.current
        let newRotation = initialRotationRef.current + delta

        if (e.shiftKey) {
            newRotation = Math.round(newRotation / SNAP_ANGLE) * SNAP_ANGLE
        }

        lastRotationRef.current = newRotation
        options.onRotate(newRotation)
    }, [options.onRotate])

    const onPointerUp = useCallback((e: PointerEvent) => {
        if (!isRotatingRef.current) return

        const center = centerRef.current
        const currentAngle = Math.atan2(e.y - center.y, e.x - center.x)
        const delta = currentAngle - startAngleRef.current
        let finalRotation = initialRotationRef.current + delta

        if (e.shiftKey) {
            finalRotation = Math.round(finalRotation / SNAP_ANGLE) * SNAP_ANGLE
        }

        isRotatingRef.current = false
        setIsRotating(false)
        lastRotationRef.current = null

        options.onRotateEnd?.(finalRotation)
    }, [options.onRotateEnd])

    // Finalize at the last angle so the caller's bookkeeping is never
    // stranded. Same contract as useResize.
    const onLostPointerCapture = useCallback(() => {
        if (!isRotatingRef.current) return
        const last = lastRotationRef.current ?? initialRotationRef.current
        isRotatingRef.current = false
        setIsRotating(false)
        lastRotationRef.current = null
        options.onRotateEnd?.(last)
    }, [options.onRotateEnd])

    return {
        isRotating,
        handlers: {
            onPointerDown,
            onPointerMove,
            onPointerUp,
            onLostPointerCapture,
        },
    }
}
