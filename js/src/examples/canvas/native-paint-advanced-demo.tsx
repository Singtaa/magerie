// Native Paint Advanced Demo — visual proof that the N2c-advanced
// features work end-to-end. Paint with every stroke option turned on
// or off; the JS BrushEngine is NOT involved at all.
//
// What this exercises beyond `native-paint-demo`:
//   - Brush blend modes (normal / erase / multiply / smudge)
//   - Per-stroke opacity (the strokeLayer composite multiplier)
//   - alphaLock — paint clamped to where the layer was opaque at
//     stroke start
//   - Wet-blur — Gaussian-blur the underlying layer at lift
//   - Wet edges + burnt edges (post-stroke composites)
//   - Pull — sample canvas color into the brush color per dab
//
// Run: ./run.sh native-paint-advanced-demo

import { useEffect, useRef, useState } from "react"
import { createApp, View, Text, Image, Pressable } from "magerie-react"
import type { PointerEvent } from "magerie-react"
import type { CanvasBlendMode, CanvasHandle } from "../../magerie"

const CANVAS_W = 800
const CANVAS_H = 520

const PALETTE: ReadonlyArray<{ name: string; r: number; g: number; b: number }> = [
    { name: "Red",    r: 0.92, g: 0.27, b: 0.34 },
    { name: "Orange", r: 0.96, g: 0.55, b: 0.20 },
    { name: "Yellow", r: 0.96, g: 0.85, b: 0.27 },
    { name: "Green",  r: 0.35, g: 0.74, b: 0.45 },
    { name: "Blue",   r: 0.27, g: 0.55, b: 0.95 },
]

const SIZES = [10, 20, 40] as const
const BLEND_MODES: ReadonlyArray<CanvasBlendMode> = ["normal", "erase", "multiply", "smudge"]
const OPACITIES = [0.25, 0.5, 0.75, 1.0] as const
const EFFECT_LEVELS = [0, 0.5, 1.0] as const

function Chip({
    label, active, onPress, accent,
}: {
    label: string
    active: boolean
    onPress: () => void
    accent?: string
}) {
    return (
        <Pressable
            onPress={onPress}
            style={{
                paddingHorizontal: 10, paddingVertical: 5,
                backgroundColor: active ? (accent ?? "#3a3a5a") : "#1f1f2e",
                borderRadius: 4,
                borderWidth: 1,
                borderColor: active ? (accent ? "#ffffff" : "#888") : "#333",
            }}
        >
            <Text style={{ color: active ? "#ffffff" : "#bbb", fontSize: 11 }}>{label}</Text>
        </Pressable>
    )
}

function NativePaintAdvancedDemo() {
    const [handle, setHandle] = useState<CanvasHandle | null>(null)
    const [layerId, setLayerId] = useState<string>("")

    const [colorIdx, setColorIdx] = useState(0)
    const [size, setSize] = useState<number>(20)
    const [blendMode, setBlendMode] = useState<CanvasBlendMode>("normal")
    const [opacity, setOpacity] = useState<number>(1.0)
    const [alphaLock, setAlphaLock] = useState<boolean>(false)
    const [wetBlur, setWetBlur] = useState<number>(0)
    const [wetEdges, setWetEdges] = useState<number>(0)
    const [burntEdges, setBurntEdges] = useState<number>(0)
    const [pull, setPull] = useState<number>(0)

    const isStrokingRef = useRef(false)
    const lastDabRef = useRef<{ x: number; y: number } | null>(null)
    const [rerenderTick, setRerenderTick] = useState(0)

    const hasRuntime = typeof magerie !== "undefined" && magerie.canvas !== undefined

    useEffect(() => {
        if (!hasRuntime) return
        const h = magerie.canvas!.create(CANVAS_W, CANVAS_H)
        if (!h) return
        const layer = h.addLayer({ name: "Paint" })
        setHandle(h)
        setLayerId(layer)
        return () => h.release()
    }, [hasRuntime])

    if (!hasRuntime) {
        return (
            <View style={{ flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: "#16161e" }}>
                <Text style={{ color: "#ff6b6b", fontSize: 14 }}>
                    Native canvas runtime not available. Build with the N2c-advanced canvas bindings.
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

    // Step between dabs along an interpolated segment. Production
    // StrokeCoordinator uses settings.spacing (fraction of diameter).
    const SPACING_FRACTION = 0.25

    const handleDown = (e: PointerEvent) => {
        const ok = handle.beginStroke(layerId, {
            size: size * 2,
            opacity,
            flow: 1,
            spacing: 0.1,
            blendMode,
            color: { r: color.r, g: color.g, b: color.b, a: 1 },
            alphaLock,
            wetBlur,
            wetEdges,
            burntEdges,
            pull,
        })
        if (!ok) return
        isStrokingRef.current = true
        e.currentTarget.setPointerCapture()
        handle.dab(e.containerX, e.containerY, size, 1, 0)
        lastDabRef.current = { x: e.containerX, y: e.containerY }
    }

    const handleMove = (e: PointerEvent) => {
        if (!isStrokingRef.current) return
        const last = lastDabRef.current
        const cx = e.containerX
        const cy = e.containerY
        if (last) {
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

    const handleLeave = (_e: PointerEvent) => {
        if (!isStrokingRef.current) return
        handle.commitStroke()
        isStrokingRef.current = false
        lastDabRef.current = null
    }

    const handleClear = () => {
        handle.removeLayer(layerId)
        const fresh = handle.addLayer({ name: "Paint" })
        setLayerId(fresh)
        setRerenderTick(t => t + 1)
    }

    const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text style={{ color: "#666", fontSize: 10, width: 80 }}>{label}</Text>
            <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>{children}</View>
        </View>
    )

    return (
        <View style={{ flex: 1, backgroundColor: "#16161e", padding: 20, gap: 10 }}>
            <View style={{ flexDirection: "column", gap: 2 }}>
                <Text style={{ fontSize: 16, color: "#ffffff", fontWeight: "bold" }}>
                    Native Paint Advanced Demo
                </Text>
                <Text style={{ fontSize: 10, color: "#888888" }}>
                    N2c-advanced features: blend modes, per-stroke opacity, alphaLock, wet-blur, edge effects, pull.
                </Text>
            </View>

            <Row label="Color">
                {PALETTE.map((c, i) => (
                    <Pressable
                        key={c.name}
                        onPress={() => setColorIdx(i)}
                        style={{
                            width: 24, height: 24, borderRadius: 12,
                            backgroundColor: `rgb(${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)})`,
                            borderWidth: colorIdx === i ? 2 : 1,
                            borderColor: colorIdx === i ? "#ffffff" : "#444444",
                        }}
                    />
                ))}
                <View style={{ width: 16 }} />
                <Text style={{ color: "#666", fontSize: 10 }}>Size</Text>
                {SIZES.map(s => (
                    <Chip key={s} label={String(s)} active={size === s} onPress={() => setSize(s)} />
                ))}
                <View style={{ width: 16 }} />
                <Pressable
                    onPress={handleClear}
                    style={{
                        paddingHorizontal: 12, paddingVertical: 5,
                        backgroundColor: "#3a1a1a",
                        borderRadius: 4,
                        borderWidth: 1,
                        borderColor: "#aa3a3a",
                    }}
                >
                    <Text style={{ color: "#ffaaaa", fontSize: 11 }}>Clear</Text>
                </Pressable>
            </Row>

            <Row label="Blend">
                {BLEND_MODES.map(bm => (
                    <Chip
                        key={bm}
                        label={bm}
                        active={blendMode === bm}
                        onPress={() => setBlendMode(bm)}
                        accent={
                            bm === "erase"    ? "#aa3a3a" :
                            bm === "multiply" ? "#5a3a8a" :
                            bm === "smudge"   ? "#3a6a8a" : undefined
                        }
                    />
                ))}
                <View style={{ width: 16 }} />
                <Text style={{ color: "#666", fontSize: 10 }}>Opacity</Text>
                {OPACITIES.map(o => (
                    <Chip key={o} label={String(o)} active={opacity === o} onPress={() => setOpacity(o)} />
                ))}
                <View style={{ width: 16 }} />
                <Chip
                    label={alphaLock ? "alphaLock: on" : "alphaLock: off"}
                    active={alphaLock}
                    onPress={() => setAlphaLock(v => !v)}
                    accent="#6a8a3a"
                />
            </Row>

            <Row label="Wet-blur">
                {EFFECT_LEVELS.map(v => (
                    <Chip key={v} label={String(v)} active={wetBlur === v} onPress={() => setWetBlur(v)} />
                ))}
                <View style={{ width: 16 }} />
                <Text style={{ color: "#666", fontSize: 10 }}>WetEdges</Text>
                {EFFECT_LEVELS.map(v => (
                    <Chip key={v} label={String(v)} active={wetEdges === v} onPress={() => setWetEdges(v)} />
                ))}
                <View style={{ width: 16 }} />
                <Text style={{ color: "#666", fontSize: 10 }}>BurntEdges</Text>
                {EFFECT_LEVELS.map(v => (
                    <Chip key={v} label={String(v)} active={burntEdges === v} onPress={() => setBurntEdges(v)} />
                ))}
                <View style={{ width: 16 }} />
                <Text style={{ color: "#666", fontSize: 10 }}>Pull</Text>
                {EFFECT_LEVELS.map(v => (
                    <Chip key={v} label={String(v)} active={pull === v} onPress={() => setPull(v)} />
                ))}
            </Row>

            {/* Paint surface — white background so transparent strokes
                are obvious; erase brush will reveal it through painted
                strokes. */}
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

            <View style={{ flexDirection: "row", gap: 16, flexWrap: "wrap" }}>
                <Text style={{ fontSize: 10, color: "#666" }}>
                    Try: paint red, switch to <Text style={{ color: "#ffaaaa" }}>erase</Text> and rub it out.
                </Text>
                <Text style={{ fontSize: 10, color: "#666" }}>
                    Paint red, switch to <Text style={{ color: "#caa8e8" }}>multiply</Text> + green over it → near-black.
                </Text>
                <Text style={{ fontSize: 10, color: "#666" }}>
                    Paint a blob, lock alpha, paint a different color on top → stays in shape.
                </Text>
                <Text style={{ fontSize: 10, color: "#666" }}>
                    <Text style={{ color: "#a8c8e8" }}>Smudge</Text> uses Opacity as Strength - drop to 0.5 for a natural feel; 1.0 fully replaces.
                </Text>
            </View>
        </View>
    )
}

createApp(<NativePaintAdvancedDemo />, { nativeTitlebar: true })
