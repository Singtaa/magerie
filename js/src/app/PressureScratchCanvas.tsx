// The calibration wizard's drawing surface
// (docs/archive/reviews/pressure-calibration-design.md §4): its own canvas and
// stroke coordinator, deliberately NOT usePainting, which applies the global
// calibration (the very curve being fitted, so it would fit on top of
// itself) and needs a node, undo scope and lasso.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Image } from "../components"
import { createStrokeCoordinator, generateStrokeId, createDefaultBrushDefinition } from "../brush"
import type { BrushSettings, Dab, StrokeCoordinatorLike } from "../brush"
import { brushDefinitionToSettings } from "../brush-library"
import { createNativeStrokeSession, brushSettingsToCanvasStrokeOpts } from "../canvas"
import type { NativeStrokeSession } from "../canvas"
import type { PointerEvent } from "../styles"

/** Texture pixels per point: the canvas is fixed-size, so no dpr query. */
const TEXTURE_SCALE = 2

/** TEXTURE pixels at full pressure: a brush mark, not a hairline. */
const SCRATCH_BRUSH_SIZE = 22

/** Theme-independent: a picture of a stroke, not UI. */
const INK = { r: 0.09, g: 0.09, b: 0.11 }

/** The fit wants every device sample, so coalescing is OFF while the user is
 *  down, as for a paint stroke (usePainting, #965). */
function setFullStream(on: boolean): void {
    magerie.window?.setLowLatencyInput?.(on)
}

export interface PressureScratchCanvasProps {
    width: number
    height: number
    /** Every raw pressure, with its device: which devices count is the
     *  wizard's policy, not the canvas's. */
    onSample?: (rawPressure: number, pointerType: string) => void
    onStrokeEnd?: () => void
    /** Stage 3 passes the candidate curve, tested BEFORE it is saved (the
     *  global LUT installs only from saved settings). */
    transform?: (rawPressure: number) => number
    /** A change wipes the surface. */
    clearToken?: number
    testID?: string
}

export function PressureScratchCanvas({
    width,
    height,
    onSample,
    onStrokeEnd,
    transform,
    clearToken = 0,
    testID = "pressure-scratch-canvas",
}: PressureScratchCanvasProps) {
    const sessionRef = useRef<NativeStrokeSession | null>(null)
    const layerIdRef = useRef<string>("")
    const coordinatorRef = useRef<StrokeCoordinatorLike | null>(null)
    const settingsRef = useRef<BrushSettings | null>(null)
    const strokeActiveRef = useRef(false)
    // Sampling is INDEPENDENT of painting, so the wizard still gathers a
    // distribution without a GPU (the test host). `downRef` is the user's
    // stroke, `strokeActiveRef` the native one; they can diverge.
    const downRef = useRef(false)
    // The native canvas mints a new composite id on every paint.
    const [inkVersion, setInkVersion] = useState(0)

    const onSampleRef = useRef(onSample)
    const onStrokeEndRef = useRef(onStrokeEnd)
    const transformRef = useRef(transform)
    useEffect(() => { onSampleRef.current = onSample }, [onSample])
    useEffect(() => { onStrokeEndRef.current = onStrokeEnd }, [onStrokeEnd])
    useEffect(() => { transformRef.current = transform }, [transform])

    // An unmount mid-stroke turns coalescing back on.
    useEffect(() => () => { if (downRef.current) setFullStream(false) }, [])

    const texW = Math.max(1, Math.round(width * TEXTURE_SCALE))
    const texH = Math.max(1, Math.round(height * TEXTURE_SCALE))

    useEffect(() => {
        const session = createNativeStrokeSession(texW, texH)
        if (!session) return
        const layerId = session.addLayer()
        session.setActiveLayer(layerId)
        sessionRef.current = session
        layerIdRef.current = layerId
        settingsRef.current = brushDefinitionToSettings(
            createDefaultBrushDefinition(),
            SCRATCH_BRUSH_SIZE,
            INK,
            1,
        )
        setInkVersion(v => v + 1)
        return () => {
            if (strokeActiveRef.current) session.cancel()
            strokeActiveRef.current = false
            coordinatorRef.current = null
            sessionRef.current = null
            session.release()
        }
    }, [texW, texH])

    useEffect(() => {
        if (clearToken === 0) return
        const session = sessionRef.current
        if (!session) return
        if (strokeActiveRef.current) {
            session.cancel()
            strokeActiveRef.current = false
            coordinatorRef.current = null
        }
        if (downRef.current) setFullStream(false)
        downRef.current = false
        session.clear()
        setInkVersion(v => v + 1)
    }, [clearToken])

    const toTexture = (containerX: number, containerY: number) => ({
        x: containerX * TEXTURE_SCALE,
        y: containerY * TEXTURE_SCALE,
    })

    const handlePointerDown = useCallback((e: PointerEvent) => {
        e.stopPropagation()
        if (downRef.current) return
        e.currentTarget?.setPointerCapture?.()
        downRef.current = true
        setFullStream(true)
        // Raw: a re-fit starts from device pressure, not the candidate curve.
        onSampleRef.current?.(e.pressure, e.pointerType)

        const session = sessionRef.current
        const settings = settingsRef.current
        if (!session || !settings) return
        const opts = brushSettingsToCanvasStrokeOpts(settings)
        if (!session.begin(layerIdRef.current, opts)) return
        strokeActiveRef.current = true

        const coordinator = createStrokeCoordinator((dab: Dab) => {
            session.dab(dab.x, dab.y, dab.size, dab.dabOpacity, dab.rotation, true, dab.wet, dab.roundness)
        })
        coordinatorRef.current = coordinator

        const p = transformRef.current ? transformRef.current(e.pressure) : e.pressure
        const pt = toTexture(e.containerX, e.containerY)
        session.beginDabBatch()
        coordinator.beginStroke(pt.x, pt.y, p, settings, generateStrokeId(), e.timestamp || undefined)
        session.endDabBatch()
        setInkVersion(v => v + 1)
    }, [])

    const handlePointerMove = useCallback((e: PointerEvent) => {
        if (!downRef.current) return
        e.stopPropagation()
        onSampleRef.current?.(e.pressure, e.pointerType)

        const session = sessionRef.current
        const coordinator = coordinatorRef.current
        if (!session || !coordinator || !strokeActiveRef.current) return
        const p = transformRef.current ? transformRef.current(e.pressure) : e.pressure
        const pt = toTexture(e.containerX, e.containerY)
        session.beginDabBatch()
        coordinator.strokeTo(pt.x, pt.y, p, e.timestamp || undefined, e.tiltX, e.tiltY)
        session.endDabBatch()
        setInkVersion(v => v + 1)
    }, [])

    const handlePointerUp = useCallback((e: PointerEvent) => {
        if (!downRef.current) return
        e.stopPropagation()
        downRef.current = false
        setFullStream(false)

        const session = sessionRef.current
        const coordinator = coordinatorRef.current
        if (session && strokeActiveRef.current) {
            session.beginDabBatch()
            coordinator?.endStroke()
            session.endDabBatch()
            session.commit()
            strokeActiveRef.current = false
            coordinatorRef.current = null
            setInkVersion(v => v + 1)
        }
        onStrokeEndRef.current?.()
    }, [])

    // `inkVersion` is the trigger; the id is read fresh.
    const textureId = useMemo(() => sessionRef.current?.compositeTextureId ?? "", [inkVersion])

    return (
        <View
            testID={testID}
            style={{
                width,
                height,
                // eslint-disable-next-line magerie/no-raw-hex-colors -- paper-white drawing surface, theme-independent like the Brush node preview
                backgroundColor: "#ffffff",
                borderRadius: 8,
                overflow: "hidden",
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
        >
            <Image
                testID={`${testID}-ink`}
                textureId={textureId}
                style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
                resizeMode="contain"
            />
        </View>
    )
}
