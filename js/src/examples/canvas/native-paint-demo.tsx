// Native Paint Demo — visual proof that the C++ canvas runtime works
// end-to-end. The JS BrushEngine is NOT involved at all; every stroke
// goes through `magerie.canvas` directly.
//
// What this exercises:
//   - `magerie.canvas.create(w, h)` + `handle.addLayer()` lifecycle
//   - `handle.beginStroke / dab / commitStroke / cancelStroke`
//   - `<Image textureId={layerTex} />` rendering of a native texture
//     whose pixels mutate under the dab call
//   - Pointer-capture on the paint surface so move events mark the
//     frame render-dirty (App::OnPointerEvent skips dirty-marking for
//     Move events unless an element is captured — see
//     src/core/app/App.cpp around line 544)
//   - Linear interpolation between consecutive pointer events so fast
//     strokes fill in without gaps (StrokeCoordinator does the
//     equivalent in production)
//
// Run: ./run.sh native-paint-demo

import { useEffect, useRef, useState } from "react"
import { createApp, View, Text, Image, Pressable } from "magerie-react"
import type { PointerEvent } from "magerie-react"
import type { CanvasHandle } from "../../magerie"

const CANVAS_W = 800
const CANVAS_H = 540

// Five swatches that are enough to demo color switching without
// pulling in a full picker.
const PALETTE: ReadonlyArray<{ name: string; r: number; g: number; b: number }> = [
    { name: "Red",    r: 0.92, g: 0.27, b: 0.34 },
    { name: "Orange", r: 0.96, g: 0.55, b: 0.20 },
    { name: "Yellow", r: 0.96, g: 0.85, b: 0.27 },
    { name: "Green",  r: 0.35, g: 0.74, b: 0.45 },
    { name: "Blue",   r: 0.27, g: 0.55, b: 0.95 },
]

const SIZES = [4, 10, 20, 40] as const

function NativePaintDemo() {
    const [handle, setHandle] = useState<CanvasHandle | null>(null)
    const [layerId, setLayerId] = useState<string>("")
    const [colorIdx, setColorIdx] = useState(0)
    const [size, setSize] = useState<number>(20)
    const isStrokingRef = useRef(false)
    // Last dab position, in canvas-pixel coords. Used to interpolate
    // intermediate dabs between consecutive pointer-move events at
    // brush-spacing granularity. StrokeCoordinator does this in
    // production; the demo replicates the minimum needed.
    const lastDabRef = useRef<{ x: number; y: number } | null>(null)
    // Bump when we want React to re-read the layer texture id (after
    // clear-by-recreate). Texture content changes during a stroke
    // don't need this — pointer capture marks the frame dirty per
    // event so the renderer redraws naturally.
    const [rerenderTick, setRerenderTick] = useState(0)

    // Track whether the runtime is even available, separate from the
    // canvas handle, so we can show a clear error if `magerie.canvas`
    // is missing (older binary).
    const hasRuntime = typeof magerie !== "undefined" && magerie.canvas !== undefined

    // Set up the canvas once. Release on unmount.
    useEffect(() => {
        if (!hasRuntime) return
        const h = magerie.canvas!.create(CANVAS_W, CANVAS_H)
        if (!h) {
            console.error("magerie.canvas.create returned null")
            return
        }
        const layer = h.addLayer({ name: "Paint" })
        setHandle(h)
        setLayerId(layer)
        return () => h.release()
    }, [hasRuntime])

    if (!hasRuntime) {
        return (
            <View style={{ flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: "#16161e" }}>
                <Text style={{ color: "#ff6b6b", fontSize: 14 }}>
                    Native canvas runtime not available. Build with the N1+ Canvas bindings.
                </Text>
            </View>
        )
    }

    if (!handle || !layerId) {
        return (
            <View style={{ flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: "#16161e" }}>
                <Text style={{ color: "#888" }}>Setting up canvas…</Text>
            </View>
        )
    }

    const layerTex = handle.layerTextureId(layerId)
    const color = PALETTE[colorIdx]

    // Interpolation step — fraction of brush radius between dabs.
    // 0.25 ≈ 4 dabs per radius, dense enough for smooth round-brush
    // strokes. Production `StrokeCoordinator` uses `settings.spacing`
    // (fraction of diameter, default 0.1) — equivalent at 0.2 here.
    const SPACING_FRACTION = 0.25

    const handleDown = (e: PointerEvent) => {
        const ok = handle.beginStroke(layerId, {
            size: size * 2,
            opacity: 1,
            flow: 1,
            spacing: 0.1,
            blendMode: "normal",
            color: { r: color.r, g: color.g, b: color.b, a: 1 },
        })
        if (!ok) return
        isStrokingRef.current = true
        // Capture pointer events to the paint surface so move events
        // mark the render frame dirty (see file header). Without
        // capture, App::OnPointerEvent skips dirty-marking for Move
        // events and the screen only updates on pointer up.
        e.currentTarget.setPointerCapture()
        // First dab at the click point. Radius = size; we treat the
        // toolbar value as the resolved radius (no pressure dynamics
        // in the demo).
        handle.dab(e.containerX, e.containerY, size, 1, 0)
        lastDabRef.current = { x: e.containerX, y: e.containerY }
    }

    const handleMove = (e: PointerEvent) => {
        if (!isStrokingRef.current) return
        const last = lastDabRef.current
        const cx = e.containerX
        const cy = e.containerY
        if (last) {
            // Interpolate intermediate dabs between the last position
            // and the current one. Without this, fast strokes show
            // gaps because the OS coalesces move events at the display
            // refresh rate while strokes can cross many radii in a
            // single frame.
            const dx = cx - last.x
            const dy = cy - last.y
            const dist = Math.sqrt(dx * dx + dy * dy)
            const spacing = Math.max(0.5, size * SPACING_FRACTION)
            const steps = Math.max(1, Math.ceil(dist / spacing))
            for (let i = 1; i <= steps; i++) {
                const t = i / steps
                handle.dab(last.x + dx * t, last.y + dy * t, size, 1, 0)
            }
        } else {
            handle.dab(cx, cy, size, 1, 0)
        }
        lastDabRef.current = { x: cx, y: cy }
    }

    const handleUp = (e: PointerEvent) => {
        if (!isStrokingRef.current) return
        handle.commitStroke()
        isStrokingRef.current = false
        lastDabRef.current = null
        e.currentTarget.releasePointerCapture()
    }

    // Pointer capture means pointer-leave on the paint surface won't
    // fire while we're mid-stroke (the surface still owns the pointer
    // even off-screen). We keep the handler for the non-captured
    // edge case: e.g. a stroke that never started because beginStroke
    // returned false but somehow we got here.
    const handleLeave = (_e: PointerEvent) => {
        if (!isStrokingRef.current) return
        handle.commitStroke()
        isStrokingRef.current = false
        lastDabRef.current = null
    }

    const handleClear = () => {
        // Cleanest "clear" — remove the layer and add a fresh one. The
        // texture id changes, so we bump the rerender tick to force
        // React to re-read `layerTextureId` from the handle.
        handle.removeLayer(layerId)
        const fresh = handle.addLayer({ name: "Paint" })
        setLayerId(fresh)
        setRerenderTick(t => t + 1)
    }

    return (
        <View style={{ flex: 1, backgroundColor: "#16161e", padding: 24, gap: 16 }}>
            <View style={{ flexDirection: "column", gap: 4 }}>
                <Text style={{ fontSize: 18, color: "#ffffff", fontWeight: "bold" }}>
                    Native Paint Demo
                </Text>
                <Text style={{ fontSize: 11, color: "#888888" }}>
                    Drag to paint. Every dab routes through magerie.canvas.dab - JS BrushEngine is not involved.
                </Text>
            </View>

            {/* Toolbar */}
            <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                {/* Color swatches */}
                {PALETTE.map((c, i) => (
                    <Pressable
                        key={c.name}
                        onPress={() => setColorIdx(i)}
                        style={{
                            width: 28, height: 28, borderRadius: 14,
                            backgroundColor: `rgb(${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)})`,
                            borderWidth: colorIdx === i ? 2 : 1,
                            borderColor: colorIdx === i ? "#ffffff" : "#444444",
                        }}
                    />
                ))}

                <View style={{ width: 16 }} />

                {/* Size buttons */}
                {SIZES.map(s => (
                    <Pressable
                        key={s}
                        onPress={() => setSize(s)}
                        style={{
                            paddingHorizontal: 10, paddingVertical: 6,
                            backgroundColor: size === s ? "#2a2a3e" : "#1f1f2e",
                            borderRadius: 4,
                            borderWidth: 1,
                            borderColor: size === s ? "#888" : "#333",
                        }}
                    >
                        <Text style={{ color: "#ddd", fontSize: 11 }}>{s}</Text>
                    </Pressable>
                ))}

                <View style={{ flex: 1 }} />

                <Pressable
                    onPress={handleClear}
                    style={{
                        paddingHorizontal: 14, paddingVertical: 6,
                        backgroundColor: "#3a1a1a",
                        borderRadius: 4,
                        borderWidth: 1,
                        borderColor: "#aa3a3a",
                    }}
                >
                    <Text style={{ color: "#ffaaaa", fontSize: 11 }}>Clear</Text>
                </Pressable>
            </View>

            {/* Paint surface — checkerboard background so transparent
                strokes are visible. */}
            <View
                testID="paint-surface"
                style={{
                    width: CANVAS_W, height: CANVAS_H,
                    backgroundColor: "#ffffff",
                    borderRadius: 4,
                    borderWidth: 1,
                    borderColor: "#2a2a3e",
                    cursor: "crosshair",
                }}
                onPointerDown={handleDown}
                onPointerMove={handleMove}
                onPointerUp={handleUp}
                onPointerLeave={handleLeave}
            >
                <Image
                    key={rerenderTick}
                    textureId={layerTex}
                    style={{
                        position: "absolute",
                        left: 0, top: 0,
                        width: CANVAS_W, height: CANVAS_H,
                        pointerEvents: "none",
                    }}
                />
            </View>

            <View style={{ flexDirection: "row", gap: 16 }}>
                <Text style={{ fontSize: 10, color: "#666" }}>
                    Canvas: <Text style={{ color: "#aaa" }}>{handle.id}</Text>
                </Text>
                <Text style={{ fontSize: 10, color: "#666" }}>
                    Layer: <Text style={{ color: "#aaa" }}>{layerId}</Text>
                </Text>
                <Text style={{ fontSize: 10, color: "#666" }}>
                    Texture: <Text style={{ color: "#aaa" }}>{layerTex}</Text>
                </Text>
            </View>
        </View>
    )
}

createApp(<NativePaintDemo />, { nativeTitlebar: true })
