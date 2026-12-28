// Fantasy Button UI - engine stress test (#576 follow-up)
//
// Deliberately OFF-THEME. This is not app chrome; it is a torture test for the
// parts of the renderer that ornate game UI leans on hardest:
//
//   - stacked 2-stop gradients faking a multi-stop metal ramp
//   - thin bright/dark bevel bands at 1-2px
//   - small corner radii with borders
//   - SVG filigree + rivets under minification
//   - glow + boxShadow around a rounded rect
//   - engraved text (offset dark copy under a light copy)
//
// Engine defects this surfaced, worked around inline below:
//   #577  Path had a viewBox prop that did nothing; ornaments go through
//         <Svg source=...>. Resolved by deleting the prop - Path is point-units.
//   #578  backgroundGradient: CSS angle strings are rotated 90deg, rgba()
//         stops are unparseable, and a `transparent` end stop darkens the
//         ramp. Everything here uses the OBJECT form with an explicit
//         rgba(255,255,255,0) end stop for that reason.
//   #575  gradients are 2-stop only, hence the separate specular layer.
//
// Run: ./run.sh fantasy-buttons

import { useState } from "react"
import { createApp, View, Text, Svg } from "magerie-react"
import type { TransformOperation } from "magerie-react"

// Metal ramps
// The engine's backgroundGradient takes exactly TWO colors, so a real metal
// ramp (dark rim -> mid -> specular band -> mid -> dark rim) has to be built
// by stacking layers. Each entry here is one 2-stop band.
interface Metal {
    name: string
    rimDark: string
    bodyTop: string
    bodyBottom: string
    specular: string
    shadowLine: string
    inner: [string, string]
    gem: [string, string]
    glow: string
    text: string
    textShadow: string
}

const GOLD: Metal = {
    name: "Gold",
    rimDark: "#2b1d07",
    bodyTop: "#f7e2a0",
    bodyBottom: "#8a6317",
    specular: "#fffbe8",
    shadowLine: "#4a3410",
    inner: ["#3d2c0d", "#6b4f18"],
    gem: ["#ffe9a8", "#c8951f"],
    glow: "#ffc94a",
    text: "#fff6d8",
    textShadow: "#3a2708",
}

const STEEL: Metal = {
    name: "Steel",
    rimDark: "#14181d",
    bodyTop: "#dfe6ee",
    bodyBottom: "#6c7a8a",
    specular: "#ffffff",
    shadowLine: "#2b333c",
    inner: ["#1d242b", "#39434e"],
    gem: ["#cfe4ff", "#3d6ea8"],
    glow: "#7fb4ff",
    text: "#eef4fb",
    textShadow: "#1b2128",
}

const BLOOD: Metal = {
    name: "Blood Iron",
    rimDark: "#1a0708",
    bodyTop: "#e0a3a3",
    bodyBottom: "#7a2b2b",
    specular: "#ffe6e6",
    shadowLine: "#3a1212",
    inner: ["#240a0b", "#4a1a1b"],
    gem: ["#ffc9c9", "#a52222"],
    glow: "#ff5c5c",
    text: "#ffe8e8",
    textShadow: "#280a0b",
}

// Corner filigree, drawn in a 32x32 box and mirrored per corner via scale.
// A leaf scroll that reads at 16px: one sweeping spine plus a small curl.
// NOTE: routed through <Svg source=...> rather than a raw <Path>, because Path
// is POINT-UNITS by contract (#577) - it would draw these at 1 unit = 1 point
// and spill 32px out of a 16px corner. Svg parses the viewBox and scales.
const FILIGREE_SVG = (fill: string) =>
    `<svg viewBox="0 0 32 32">` +
    `<path fill="${fill}" d="M 3 29 C 3 17 9 8 21 4 C 14 11 10 19 9 29 Z` +
    ` M 12 27 C 14 21 18 17 25 15 C 19 19 16 23 15 28 Z"/></svg>`

const RIVET_SVG = (fill: string) =>
    `<svg viewBox="0 0 16 16"><path fill="${fill}" ` +
    `d="M 8 2 A 6 6 0 1 1 8 14 A 6 6 0 1 1 8 2 Z"/></svg>`

// One filigree path, mirrored into each corner. Typed loosely on purpose so
// the mixed top/bottom + left/right keys stay assignable to ViewStyle.
const CORNERS: Array<Record<string, number | TransformOperation[]>> = [
    { top: 1, left: 1 },
    { top: 1, right: 1, transform: [{ scaleX: -1 }] },
    { bottom: 1, left: 1, transform: [{ scaleY: -1 }] },
    { bottom: 1, right: 1, transform: [{ scaleX: -1 }, { scaleY: -1 }] },
]

function Rivet({ metal, size = 10 }: { metal: Metal; size?: number }) {
    return (
        <View
            style={{
                width: size,
                height: size,
                borderRadius: size / 2,
                backgroundGradient: { type: "radial", centerX: 0.35, centerY: 0.3, colors: [metal.specular, metal.rimDark] },
                borderWidth: 1,
                borderColor: metal.shadowLine,
            }}
        />
    )
}

interface FantasyButtonProps {
    label: string
    metal: Metal
    width?: number
    disabled?: boolean
    testID?: string
}

function FantasyButton({ label, metal, width = 240, disabled = false, testID }: FantasyButtonProps) {
    const [hovered, setHovered] = useState(false)
    const [pressed, setPressed] = useState(false)
    const lit = hovered && !disabled
    const down = pressed && !disabled

    // Layer order matters: the frame band must stay VISIBLE, so the recessed
    // face is inset by the band width rather than being a flex:1 child that
    // paints over it. The specular strip goes on TOP of everything, otherwise
    // the face covers it.
    return (
        <View
            testID={testID}
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => { setHovered(false); setPressed(false) }}
            onPointerDown={() => setPressed(true)}
            onPointerUp={() => setPressed(false)}
            style={{
                width,
                height: 66,
                opacity: disabled ? 0.45 : 1,
                cursor: disabled ? "default" : "pointer",
                transform: down ? [{ translateY: 2 }] : undefined,
                // 1. OUTER RIM - darkest ring, carries the drop shadow + hover glow.
                borderRadius: 13,
                backgroundColor: metal.rimDark,
                boxShadow: down ? "0 1px 2px rgba(0,0,0,0.6)" : "0 7px 16px rgba(0,0,0,0.6)",
                glow: lit ? { radius: 16, color: metal.glow } : undefined,
                padding: 2,
            }}
        >
            {/* 2. FRAME BAND - the metal itself. Top-lit ramp, 9px of visible
                width on every side. This is the layer a multi-stop gradient
                would live on; with only two stops it reads flatter than it
                should and needs the separate specular strip below. */}
            <View
                style={{
                    flex: 1,
                    borderRadius: 11,
                    backgroundGradient: { type: "linear", angle: 90, colors: [metal.bodyTop, metal.bodyBottom] },
                    borderWidth: 1,
                    borderColor: metal.shadowLine,
                }}
            >
                {/* 3. RECESSED FACE - inset so the band stays visible. Inverted
                    ramp (dark at top) so it reads carved in, not domed out. */}
                <View
                    style={{
                        position: "absolute",
                        top: 9, left: 9, right: 9, bottom: 9,
                        borderRadius: 5,
                        backgroundGradient: { type: "linear", angle: 90, colors: metal.inner },
                        borderWidth: 1,
                        borderColor: metal.rimDark,
                        alignItems: "center",
                        justifyContent: "center",
                        flexDirection: "row",
                        gap: 9,
                    }}
                >
                    {/* GEM */}
                    <View
                        testID={testID ? `${testID}-gem` : undefined}
                        style={{
                            width: 13, height: 13, borderRadius: 6.5,
                            backgroundGradient: { type: "radial", centerX: 0.35, centerY: 0.3, colors: metal.gem },
                            borderWidth: 1,
                            borderColor: metal.rimDark,
                            glow: lit ? { radius: 7, color: metal.glow } : undefined,
                        }}
                    />

                    {/* ENGRAVED LABEL - dark copy 1px down, light copy on top. */}
                    <View style={{ justifyContent: "center" }}>
                        <Text
                            style={{
                                position: "absolute", top: 1, left: 0, right: 0,
                                fontSize: 14, fontWeight: "bold", letterSpacing: 1.4,
                                color: metal.textShadow, textAlign: "center",
                            }}
                        >
                            {label}
                        </Text>
                        <Text
                            testID={testID ? `${testID}-label` : undefined}
                            style={{
                                fontSize: 14, fontWeight: "bold", letterSpacing: 1.4,
                                color: metal.text, textAlign: "center",
                            }}
                        >
                            {label}
                        </Text>
                    </View>
                </View>

                {/* 4. CORNER FILIGREE - on the band, clear of the face. */}
                {CORNERS.map((pos, i) => (
                    <View
                        key={i}
                        style={{ position: "absolute", width: 16, height: 16, pointerEvents: "none", ...pos }}
                    >
                        <Svg source={FILIGREE_SVG(metal.specular)} width={16} height={16} opacity={0.55} />
                    </View>
                ))}

                {/* 5. RIVETS - centred on the left/right band. */}
                <View style={{ position: "absolute", left: 2, top: 25, pointerEvents: "none" }}>
                    <Rivet metal={metal} />
                </View>
                <View style={{ position: "absolute", right: 2, top: 25, pointerEvents: "none" }}>
                    <Rivet metal={metal} />
                </View>

                {/* 6. SPECULAR STRIP - the missing third gradient stop, faked as
                    a separate top-most layer. White fading to transparent over
                    the upper band only. */}
                <View
                    style={{
                        position: "absolute",
                        top: 1, left: 5, right: 5, height: 9,
                        borderRadius: 4,
                        // rgba(255,255,255,0) NOT "transparent": a transparent
                        // BLACK end stop interpolates in straight alpha and dips
                        // ~16 levels darker than the backdrop mid-ramp (#578).
                        backgroundGradient: { type: "linear", angle: 90, colors: [metal.specular, "rgba(255,255,255,0)"] },
                        pointerEvents: "none",
                    }}
                />
            </View>
        </View>
    )
}

// A small icon-only variant, to see how the same treatment survives at 40px.
function FantasyIconButton({ metal, testID }: { metal: Metal; testID?: string }) {
    return (
        <View
            testID={testID}
            style={{
                width: 44,
                height: 44,
                borderRadius: 10,
                backgroundColor: metal.rimDark,
                boxShadow: "0 4px 10px rgba(0,0,0,0.5)",
                padding: 3,
            }}
        >
            <View
                style={{
                    flex: 1,
                    borderRadius: 7,
                    backgroundGradient: { type: "linear", angle: 90, colors: [metal.bodyTop, metal.bodyBottom] },
                    borderWidth: 1,
                    borderColor: metal.shadowLine,
                    alignItems: "center",
                    justifyContent: "center",
                }}
            >
                <Svg source={RIVET_SVG(metal.rimDark)} width={16} height={16} />
            </View>
        </View>
    )
}

export function FantasyButtons() {
    return (
        <View
            testID="fantasy-root"
            style={{
                flex: 1,
                backgroundGradient: { type: "radial", colors: ["#2a2620", "#0d0c0a"] },
                padding: 40,
                gap: 26,
                flexDirection: "column",
                alignItems: "flex-start",
            }}
        >
            <Text style={{ fontSize: 19, fontWeight: "bold", color: "#d8c9a0", letterSpacing: 2 }}>
                FANTASY UI STRESS TEST
            </Text>

            <View style={{ flexDirection: "row", gap: 22, alignItems: "center" }}>
                <FantasyButton testID="btn-gold" label="ENTER" metal={GOLD} />
                <FantasyButton testID="btn-steel" label="INVENTORY" metal={STEEL} />
                <FantasyButton testID="btn-blood" label="ATTACK" metal={BLOOD} />
            </View>

            <View style={{ flexDirection: "row", gap: 22, alignItems: "center" }}>
                <FantasyButton testID="btn-disabled" label="LOCKED" metal={STEEL} disabled />
                <FantasyButton testID="btn-wide" label="ACCEPT QUEST" metal={GOLD} width={300} />
            </View>

            <View style={{ flexDirection: "row", gap: 14, alignItems: "center" }}>
                <FantasyIconButton testID="icon-gold" metal={GOLD} />
                <FantasyIconButton testID="icon-steel" metal={STEEL} />
                <FantasyIconButton testID="icon-blood" metal={BLOOD} />
                {/* The lightest tone of the old #8b8171 that reads at 4.5:1 on the backdrop's lighter stop (#922 H8). */}
                <Text style={{ fontSize: 12, color: "#978c7b" }}>
                    44px variants - same treatment, one third the size
                </Text>
            </View>
        </View>
    )
}

createApp(<FantasyButtons />, { nativeTitlebar: true })
