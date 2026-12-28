// BrushCursor - Hybrid hardware/software brush cursor
//
// Uses a Photoshop-style approach:
// - Small brush (≤128px screen): Hardware cursor (OS-level, zero input latency)
// - Large brush (>128px screen): the precise cursor bitmap + software circle
// - Tiny brush (<4px screen): the precise cursor alone, never the OS crosshair
// - During stroke: the same cursor as while hovering, ring included (#911)
// - Under a pen on Windows: the software ring (or the precise cursor under
//   4 px) in the frame, and no OS cursor at all (#911)
//
// The hardware cursor is generated as RGBA pixel data and set via
// magerie.setCustomCursor(). SharedValue transforms still drive the
// software fallback for smooth, lag-free tracking.

import React, { useEffect, useLayoutEffect, useRef, useMemo, useState, useSyncExternalStore } from "react"
import { useStrokeActive } from "./hooks/strokeActive"

import { View, Path } from "../components"
import type { SharedValue } from "../animation"
import type { BrushSettingsSource } from "../brush"
import {
    generateBrushCursorImage,
    generateShapeCursorImage,
    generateEyedropperCursorImage,
    eyedropperCursorPaths,
    generatePreciseCursorImage,
    preciseCursorPaths,
    getShapeOutline,
    shapeContentKey,
    transformOutline,
    MAX_HARDWARE_CURSOR_SIZE,
    MIN_HARDWARE_CURSOR_SIZE,
    subscribeInterimBrushSettings,
    getInterimBrushSettings,
} from "../brush"
import { resolveShapeTextureForNative } from "../canvas"
import { isWindowsPlatform, useCursorClaim } from "../utils"
import { subscribeModifiers } from "../keybindings"
import type { RingPointerStore, RingPointerKind } from "./ringPointer"
import type { StrokeActiveChannel } from "./hooks/types"

/** Buffer pixels per logical pixel for the hardware cursor bitmap: the
 *  display scale. Win32 renders HCURSOR bitmaps 1:1 in DEVICE pixels; the Mac
 *  sizes the image in points by the scale passed with it, so a 2x bitmap is
 *  crisp on a 2x display, and a replay's video draws that same bitmap
 *  (record/ExportCursor.h). Read per call: the window can move between
 *  monitors with different DPI. */
const hardwareCursorPixelScale = () => magerie.getDevicePixelRatio?.() ?? 1

/** Check if the native custom cursor API is available */
const hasCustomCursorAPI = typeof magerie.setCustomCursor === "function"

const noSubscribe = () => () => {}
let eyedropperPathsCache: ReturnType<typeof eyedropperCursorPaths> | null = null
const eyedropperPaths = () => (eyedropperPathsCache ??= eyedropperCursorPaths())
let precisePathsCache: ReturnType<typeof preciseCursorPaths> | null = null
const precisePaths = () => (precisePathsCache ??= preciseCursorPaths())
const mouseKind = (): RingPointerKind => "mouse"
const pressesBoard = () => true
const noCanvasPixel = (): number | null => null
const unitZoom = () => 1
/** A square Pixel tip's ring, in dab-quad space (cursorShape's loops). */
const SQUARE_OUTLINE = [new Float32Array([-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5])]

export interface BrushCursorProps {
    /** Whether brush mode is active (determines if cursor management is on) */
    visible: boolean
    /** The committed brush settings, subscribed here so a change (a [ / ]
     *  press) re-renders the ring, not NodeGraph (#912). The ring's diameter
     *  is 2 x size (a RADIUS in screen pixels; painting is screen-constant:
     *  stroke start divides by viewportScale, see usePainting) x the Size Max
     *  pressure-dynamics multiplier, with NO viewport scale: the painted
     *  footprint is zoom-invariant on screen, so the ring is too. During a
     *  PaintToolbar size drag the interim store's live value overrides the
     *  size (#503 P0-F). */
    settings: BrushSettingsSource
    /** SharedValue IDs for cursor position (updated natively, no React re-render) */
    cursorTranslateX: SharedValue<number>
    cursorTranslateY: SharedValue<number>
    /** Whether a stroke is in progress: the channel NodeGraph sets at a
     *  stroke's begin and end. The cursor subscribes itself, so a pen-down
     *  re-renders this component and not the board (#784 option 2). */
    strokeActive?: StrokeActiveChannel
    /** When true, temporarily hide brush cursor and show default OS cursor.
     *  Used when pointer hovers over UI elements (control bar, toolbar, titlebar). */
    suspended?: boolean
    /** Show the dab silhouette (the settings' shape texture, with their
     *  roundness, rotation in RADIANS and flip) when its outline extracts,
     *  instead of a circle. */
    shapeCursor?: boolean
    /** Draw the ring into the FRAMEBUFFER and never touch the OS cursor.
     *
     *  For a normal brush the ring above is an OS cursor bitmap, and an OS
     *  cursor is composited by the window server AFTER the frame is read back
     *  - so `magerie.captureScreenshot` contains no brush indicator at all.
     *  A captured surface therefore has to ask for the software ring
     *  explicitly, at every size, and to keep it up DURING the stroke: the
     *  crosshair this normally falls back to mid-stroke is the real pointer
     *  the viewer of a recording does not have.
     *
     *  The demo-video recorder (js/tests/video-recorder.test.tsx) is the only
     *  consumer. It is a prop rather than a probe of the environment because
     *  "my output is a captured framebuffer" is something only the caller
     *  knows. */
    softwareOnly?: boolean
    /** The tool picks a colour on Alt (Alt-to-pick): while Alt is held the
     *  cursor is an eyedropper. */
    pickOnAlt?: boolean
    /** Which kind of pointer last moved over the board (#911). Windows stops
     *  drawing the OS cursor while a pen is in use, so an OS-cursor ring is
     *  invisible under a pen: on Windows a pen gets the in-frame ring at every
     *  size. Absent = always the mouse. */
    ringPointer?: RingPointerStore
    /** The board's zoom and its ticks. A Pixel brush's size is a width in
     *  canvas pixels, so its ring is that many pixels of the canvas under the
     *  pointer (`ringPointer.canvasPixel`) at this zoom. Absent: zoom 1. */
    viewportScale?: SharedValue<number>
    subscribeScale?: (listener: () => void) => () => void
}

export const BrushCursor = React.memo(function BrushCursor({
    visible,
    settings: settingsSource,
    cursorTranslateX,
    cursorTranslateY,
    strokeActive,
    suspended: suspendedProp = false,
    shapeCursor = true,
    softwareOnly = false,
    pickOnAlt = false,
    ringPointer,
    viewportScale,
    subscribeScale,
}: BrushCursorProps) {
    const settings = useSyncExternalStore(settingsSource.subscribe, settingsSource.get)
    const interim = useSyncExternalStore(subscribeInterimBrushSettings, getInterimBrushSettings)
    const isStroking = useStrokeActive(strokeActive)
    const shapeTextureId = shapeCursor ? settings.shapeTextureId : undefined
    const shapeTexturePath = shapeCursor ? settings.shapeTexturePath : undefined
    const shapeRoundness = settings.roundness
    const shapeRotation = settings.rotation
    const shapeFlipX = settings.flipX
    const pointerKind = useSyncExternalStore(ringPointer?.subscribe ?? noSubscribe, ringPointer?.get ?? mouseKind)
    // Windows suppresses the OS cursor after pen input (CURSOR_SUPPRESSED in
    // GetCursorInfo) until the mouse moves again; the Mac keeps drawing it.
    const penDriven = pointerKind === "pen" && isWindowsPlatform()
    // Over a node's control, port or title pill a press does something else
    // (#912): the ring yields to the arrow there, as over the board's chrome.
    // Not mid-stroke: that press went to the board, and the ring follows it.
    const pressReachesBoard = useSyncExternalStore(ringPointer?.subscribe ?? noSubscribe, ringPointer?.pressReachesBoard ?? pressesBoard)
    const suspended = suspendedProp || (!pressReachesBoard && !isStroking)
    const [altHeld, setAltHeld] = useState(false)
    useEffect(() => {
        if (!pickOnAlt) {
            setAltHeld(false)
            return
        }
        return subscribeModifiers(state => setAltHeld(state.altKey))
    }, [pickOnAlt])
    // Alt mid-stroke keeps painting, so the ring stays until the lift.
    const picking = pickOnAlt && altHeld && !isStroking
    const pixelShape = settings.pixelShape
    const canvasPixel = useSyncExternalStore(pixelShape && ringPointer ? ringPointer.subscribe : noSubscribe, ringPointer?.canvasPixel ?? noCanvasPixel)
    const zoom = useSyncExternalStore(pixelShape && subscribeScale ? subscribeScale : noSubscribe,
        viewportScale ? () => (viewportScale.value as number) || 1 : unitZoom)
    const size = interim?.size ?? settings.size
    const sizeMax = settings.dynamics?.size?.max ?? 1
    // A Pixel brush's size is its width in canvas pixels (docs/brush-pixel.md):
    // that many pixels of the canvas under the pointer, 1:1 off any canvas.
    const diameter = pixelShape
        ? Math.max(1, Math.round(size * sizeMax)) * (canvasPixel ?? 1) * zoom
        : size * 2 * sizeMax
    const lastHwKey = useRef("")
    const hwCursorActive = useRef(false)

    // Shape outline (Photoshop-style tip silhouette). Extraction reads the
    // texture back ONCE per texture content (cached in cursorShape); the local
    // transform is a few hundred points, memoized per identity. null =
    // extraction unavailable -> circle fallback. A Shape port fed by a painted
    // Image keeps its texture id while strokes repaint it (#493), so the memo
    // and the OS bitmap key on the content, not the id.
    const shapeKey = shapeTextureId ? shapeContentKey(shapeTextureId) : undefined
    const outline = useMemo(() => {
        if (!visible) return null
        // A Pixel tip is a disc or a box of whole pixels, whatever the texture.
        if (pixelShape) return pixelShape === "square" ? SQUARE_OUTLINE : null
        const texId = shapeTextureId ?? resolveShapeTextureForNative(shapeTexturePath)
        if (!texId) return null
        const raw = getShapeOutline(texId)
        if (!raw) return null
        return transformOutline(raw, {
            roundness: shapeRoundness,
            rotation: shapeRotation,
            flipX: shapeFlipX,
        })
    // shapeKey moves with the texture's pixels, which the id does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [visible, pixelShape, shapeTextureId, shapeKey, shapeTexturePath, shapeRoundness, shapeRotation, shapeFlipX])

    // Determine cursor mode based on screen-space diameter.
    // Fall back to software-only if native custom cursor API isn't available.
    const useHardwareCursor = !softwareOnly && !penDriven && hasCustomCursorAPI && diameter >= MIN_HARDWARE_CURSOR_SIZE && diameter <= MAX_HARDWARE_CURSOR_SIZE
    // Software circle: shown when hardware cursor is NOT used (large brushes or
    // API unavailable), or unconditionally when the caller captures the frame
    // and so has no OS cursor to fall back to. Under a pen on Windows it is
    // the only ring there is, so it shows at every size a ring is drawn at;
    // under 4 px the precise cursor marks the spot, as for the mouse. A stroke
    // changes none of it: the ring stays up from the press to the lift, as
    // while hovering (#911: it must not disappear when drawing starts).
    const showSoftwareCursor = softwareOnly
        ? visible && !suspended
        : penDriven
            ? visible && !suspended && !picking && diameter >= MIN_HARDWARE_CURSOR_SIZE
            : visible && !suspended && !picking && !useHardwareCursor && diameter >= MIN_HARDWARE_CURSOR_SIZE
    // Under a pen on Windows the frame's ring, precise cursor or eyedropper is
    // the whole cursor, as the OS bitmap is for the mouse. Some tablets leave
    // the OS cursor on under the pen (one Wintab tablet does), so it is hidden.
    const showPreciseInFrame = penDriven && visible && !suspended && !picking && !softwareOnly
        && diameter < MIN_HARDWARE_CURSOR_SIZE
    // The brush's ask of the cursor override, as the active tool's
    // (docs/cursor-states.md). A pan, a held Space or the lasso transform asks
    // above it and hands it back when done.
    const osCursor = useCursorClaim("tool")

    // Hardware cursor lifecycle management. A LAYOUT effect: it only makes
    // native cursor calls, and a legacy root runs passive effects at the start
    // of the NEXT event, so as a passive effect the crosshair waited for some
    // later render once the pen-down stopped rendering the board (#784).
    useLayoutEffect(() => {
        // Nothing to manage when the ring is drawn in-frame: the OS cursor is
        // left exactly as the host set it, so a capture host never has to undo
        // a crosshair override it did not ask for.
        if (!hasCustomCursorAPI || softwareOnly) {
            osCursor.release()
            return
        }

        if (!visible) {
            // Not in brush mode: no ring, and none of the brush's cursor. Its
            // claim goes too, or the next tool inherits it (a pen's "none" left
            // V with no cursor at all).
            if (hwCursorActive.current) {
                magerie.clearCustomCursor()
                hwCursorActive.current = false
                lastHwKey.current = ""
            }
            osCursor.release()
            return
        }

        if (suspended) {
            // Cursor is over UI elements — clear brush cursor and show default OS cursor
            if (hwCursorActive.current) {
                magerie.clearCustomCursor()
                hwCursorActive.current = false
                lastHwKey.current = ""
            }
            osCursor.release()
            return
        }

        // A stroke keeps the hover cursor (#911): a crosshair in its place
        // hides the ring on contact.

        // Under a pen on Windows the eyedropper is drawn in the frame (below)
        // and the OS cursor goes the way of the ring's: an OS eyedropper is
        // hidden there just as an OS ring is (#911).
        if (picking && !penDriven) {
            const pixelScale = hardwareCursorPixelScale()
            const hwKey = `eyedropper|${pixelScale}`
            if (hwKey !== lastHwKey.current) {
                const { buffer, size, hotspotX, hotspotY } = generateEyedropperCursorImage(pixelScale)
                magerie.setCustomCursor(buffer, size, size, hotspotX, hotspotY, pixelScale)
                hwCursorActive.current = true
                lastHwKey.current = hwKey
            }
            osCursor.release()
            return
        }

        // Brush mode active, not suspended
        const pixelScale = hardwareCursorPixelScale()
        if (useHardwareCursor) {
            // Small brush: generate and set the hardware cursor (shape
            // silhouette when an outline extracted, circle otherwise). The
            // key tracks diameter AND the shape's content and transform, so a
            // repainted or retransformed shape regenerates at the same size.
            const hwKey = `${Math.round(diameter)}|${pixelScale}|${outline ? outline.length : "circle"}|${shapeKey ?? shapeTexturePath ?? ""}|${shapeRoundness ?? 1}|${shapeRotation ?? 0}|${shapeFlipX ? 1 : 0}`
            if (hwKey !== lastHwKey.current) {
                const { buffer, size, hotspot } = outline
                    ? generateShapeCursorImage(diameter, pixelScale, outline)
                    : generateBrushCursorImage(diameter, pixelScale)
                magerie.setCustomCursor(buffer, size, size, hotspot, hotspot, pixelScale)
                hwCursorActive.current = true
                lastHwKey.current = hwKey
            }
            // No override, so the custom cursor shows through
            osCursor.release()
        } else if (penDriven) {
            // Under a pen on Windows the frame draws the cursor, alone: the
            // ring, or the precise cursor under 4 px. The ask goes BEFORE the
            // ring bitmap is cleared: the clear re-resolves the window's
            // cursor, and with the old ask still in place it set the arrow
            // beside the in-frame ring (#966).
            osCursor.set("none")
            if (hwCursorActive.current) {
                magerie.clearCustomCursor()
                hwCursorActive.current = false
                lastHwKey.current = ""
            }
        } else {
            // The mouse: the precise cursor, alone under 4 px or at the centre
            // of a big brush's in-frame ring. Never the OS crosshair, thick
            // and big beside a 1-3 px brush.
            const hwKey = `precise|${pixelScale}`
            if (hwKey !== lastHwKey.current) {
                const { buffer, size, hotspot } = generatePreciseCursorImage(pixelScale)
                magerie.setCustomCursor(buffer, size, size, hotspot, hotspot, pixelScale)
                hwCursorActive.current = true
                lastHwKey.current = hwKey
            }
            osCursor.release()
        }
    }, [visible, diameter, useHardwareCursor, penDriven, suspended, softwareOnly, picking, outline, shapeKey, shapeTexturePath, shapeRoundness, shapeRotation, shapeFlipX, osCursor])

    // Clean up on unmount
    useEffect(() => {
        if (!hasCustomCursorAPI) return
        return () => {
            if (hwCursorActive.current) {
                magerie.clearCustomCursor()
                hwCursorActive.current = false
            }
        }
    }, [])

    // SharedTransform for software cursor path
    const sharedTransform = useMemo(() => ({
        translateX: cursorTranslateX.id,
        translateY: cursorTranslateY.id,
    }), [cursorTranslateX.id, cursorTranslateY.id])

    if (penDriven && picking && visible && !suspended && !softwareOnly) {
        const eye = eyedropperPaths()
        return (
            <View
                testID="brush-cursor-eyedropper"
                style={{
                    position: "absolute",
                    left: -eye.tipX,
                    top: -eye.tipY,
                    width: eye.size,
                    height: eye.size,
                    pointerEvents: "none",
                }}
                sharedTransform={sharedTransform}
            >
                <Path
                    d={eye.halo}
                    // eslint-disable-next-line magerie/no-raw-hex-colors -- fixed dark outline, the OS eyedropper's halo
                    style={{ position: "absolute", left: 0, top: 0, fill: "#000000d9", pointerEvents: "none" }}
                />
                <Path
                    d={eye.body}
                    // eslint-disable-next-line magerie/no-raw-hex-colors -- fixed white body, the OS eyedropper's
                    style={{ position: "absolute", left: 0, top: 0, fill: "#ffffff", pointerEvents: "none" }}
                />
            </View>
        )
    }

    if (showPreciseInFrame) {
        const p = precisePaths()
        return (
            <View
                testID="brush-cursor-precise"
                style={{
                    position: "absolute",
                    left: -p.size / 2,
                    top: -p.size / 2,
                    width: p.size,
                    height: p.size,
                    pointerEvents: "none",
                }}
                sharedTransform={sharedTransform}
            >
                <Path
                    d={p.halo}
                    // eslint-disable-next-line magerie/no-raw-hex-colors -- fixed dark halo, the precise cursor bitmap's
                    style={{ position: "absolute", left: 0, top: 0, fill: "#00000099", pointerEvents: "none" }}
                />
                <Path
                    d={p.body}
                    // eslint-disable-next-line magerie/no-raw-hex-colors -- fixed white ticks, the precise cursor bitmap's
                    style={{ position: "absolute", left: 0, top: 0, fill: "#ffffffe6", pointerEvents: "none" }}
                />
            </View>
        )
    }

    if (!showSoftwareCursor) return null

    const displayDiameter = Math.max(diameter, 3)
    const halfSize = displayDiameter / 2
    // The OS-cursor ring's look (generateBrushCursorImage /
    // generateShapeCursorImage), so the ring looks the same in the frame as
    // it does as a cursor (#911: the in-frame ring's 3 px halo centred
    // on the white was too dark). The bitmap's lines are 1 px triangle
    // falloffs, the dark one half under the white; as two solid strokes that
    // is a white line 0.75 px wide inset 1.5 px from the box and a dark one
    // 0.6 px wide just outside it, fitted to the bitmap's pixels over light,
    // mid and dark canvases (brush-ring-look.test.tsx).
    // Stroked Paths avoid the per-pixel SDF cost a large borderRadius View pays.
    const circle = (r: number) =>
        `M ${halfSize - r},${halfSize} ` +
        `A ${r},${r} 0 1,0 ${halfSize + r},${halfSize} ` +
        `A ${r},${r} 0 1,0 ${halfSize - r},${halfSize} Z`
    // Shape outline when extracted (dab silhouette), circle otherwise.
    let whiteD: string, darkD: string, whiteWidth: number, darkWidth: number
    if (outline) {
        const scale = displayDiameter - 3
        const parts: string[] = []
        for (const loop of outline) {
            const n = loop.length / 2
            for (let i = 0; i < n; i++) {
                const x = (halfSize + loop[i * 2] * scale).toFixed(1)
                const y = (halfSize + loop[i * 2 + 1] * scale).toFixed(1)
                parts.push(`${i === 0 ? "M" : "L"} ${x},${y}`)
            }
            parts.push("Z")
        }
        // The bitmap splats along the outline, white 0.8 px and dark 1.6 px
        // falloffs centred on it: the circle's fit, scaled.
        whiteD = darkD = parts.join(" ")
        whiteWidth = 0.6
        darkWidth = 1.2
    } else {
        const r = Math.max(0.5, (displayDiameter - 3) / 2)
        whiteD = circle(r)
        darkD = circle(r + 1.05)
        whiteWidth = 0.75
        darkWidth = 0.6
    }

    return (
        <View
            testID="brush-cursor"
            style={{
                position: "absolute",
                left: -halfSize,
                top: -halfSize,
                width: displayDiameter,
                height: displayDiameter,
                pointerEvents: "none",
            }}
            sharedTransform={sharedTransform}
        >
            {/* Dark halo for contrast on light canvases — drawn underneath */}
            <Path
                d={darkD}
                style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    // eslint-disable-next-line magerie/no-raw-hex-colors -- fixed black halo for cursor contrast on light canvases
                    stroke: "#00000099",
                    strokeWidth: darkWidth,
                    fill: "none",
                    pointerEvents: "none",
                }}
            />
            {/* White ring for contrast on dark canvases — drawn on top */}
            <Path
                testID={outline ? "brush-cursor-shape-path" : "brush-cursor-circle-path"}
                d={whiteD}
                style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    // eslint-disable-next-line magerie/no-raw-hex-colors -- fixed white ring for cursor contrast on dark canvases
                    stroke: "#ffffffe6",
                    strokeWidth: whiteWidth,
                    fill: "none",
                    pointerEvents: "none",
                }}
            />
        </View>
    )
})
