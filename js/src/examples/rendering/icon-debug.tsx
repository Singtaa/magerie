// Icon Debug — Isolate why filled icons aren't rendering
// Run: ./run.sh icon-debug
//
// Tests every variable: fill vs stroke, path vs polygon vs rect,
// different colors, backgrounds, and sizes.

import React from "react"
import { createApp, View, Text, ScrollView, Icon, registerIcon, registerUiIcons } from "magerie-react"

registerUiIcons()

// Register test icons inline to isolate the issue
// Each tests a specific SVG feature

// 1. Stroke-only path (known working pattern)
registerIcon("test-stroke-triangle", `<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5">
    <path d="M 2 2 L 12 7 L 2 12 Z"/>
</svg>`)

// 2. Fill-only path (the pattern that seems broken)
registerIcon("test-fill-triangle", `<svg viewBox="0 0 14 14" fill="currentColor">
    <path d="M 2 2 L 12 7 L 2 12 Z"/>
</svg>`)

// 3. Fill + stroke path
registerIcon("test-both-triangle", `<svg viewBox="0 0 14 14" fill="currentColor" stroke="currentColor" stroke-width="0.5">
    <path d="M 2 2 L 12 7 L 2 12 Z"/>
</svg>`)

// 4. Filled rect via path
registerIcon("test-fill-rect", `<svg viewBox="0 0 14 14" fill="currentColor">
    <path d="M 2 2 L 12 2 L 12 12 L 2 12 Z"/>
</svg>`)

// 5. Stroked rect via path
registerIcon("test-stroke-rect", `<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5">
    <path d="M 2 2 L 12 2 L 12 12 L 2 12 Z"/>
</svg>`)

// 6. Filled circle (known working from brush icon)
registerIcon("test-fill-circle", `<svg viewBox="0 0 14 14" fill="currentColor">
    <circle cx="7" cy="7" r="5"/>
</svg>`)

// 7. Polygon element (original play icon format)
registerIcon("test-polygon", `<svg viewBox="0 0 14 14" fill="currentColor">
    <polygon points="2,2 12,7 2,12"/>
</svg>`)

// 8. Rect element
registerIcon("test-rect-element", `<svg viewBox="0 0 14 14" fill="currentColor">
    <rect x="2" y="2" width="10" height="10"/>
</svg>`)

// 9. Two rects (pause pattern)
registerIcon("test-two-rects", `<svg viewBox="0 0 14 14" fill="currentColor">
    <rect x="2" y="2" width="3" height="10"/>
    <rect x="9" y="2" width="3" height="10"/>
</svg>`)

// 10. Fill with explicit stroke="none"
registerIcon("test-fill-no-stroke", `<svg viewBox="0 0 14 14" fill="currentColor" stroke="none">
    <path d="M 2 2 L 12 7 L 2 12 Z"/>
</svg>`)

// 11. Hardcoded white fill (no currentColor)
registerIcon("test-hardcoded-white", `<svg viewBox="0 0 14 14" fill="#ffffff">
    <path d="M 2 2 L 12 7 L 2 12 Z"/>
</svg>`)

// 12. Hardcoded red fill
registerIcon("test-hardcoded-red", `<svg viewBox="0 0 14 14" fill="#ff0000">
    <path d="M 2 2 L 12 7 L 2 12 Z"/>
</svg>`)

// 13. Donut — two circles, nonzero winding (default).
// In SVG's default nonzero rule, if both circles have the same winding
// direction, both render filled — so no hole appears.
registerIcon("test-donut-nonzero", `<svg viewBox="0 0 14 14" fill="currentColor">
    <circle cx="7" cy="7" r="6"/>
    <circle cx="7" cy="7" r="3"/>
</svg>`)

// 14. Donut — same two circles, but with fill-rule="evenodd".
// Should render as a ring (inner circle cut out).
// If this renders solid, the tessellator is ignoring fill-rule.
registerIcon("test-donut-evenodd", `<svg viewBox="0 0 14 14" fill="currentColor" fill-rule="evenodd">
    <circle cx="7" cy="7" r="6"/>
    <circle cx="7" cy="7" r="3"/>
</svg>`)

// 15. Single path with two subpaths forming a square with a square hole.
// Outer square CCW, inner square CW — nonzero rule should produce a hole.
registerIcon("test-squarehole-nonzero", `<svg viewBox="0 0 14 14" fill="currentColor">
    <path d="M 1 1 L 13 1 L 13 13 L 1 13 Z M 4 10 L 10 10 L 10 4 L 4 4 Z"/>
</svg>`)

// 16. Same square-with-square-hole, but with fill-rule="evenodd".
registerIcon("test-squarehole-evenodd", `<svg viewBox="0 0 14 14" fill="currentColor" fill-rule="evenodd">
    <path d="M 1 1 L 13 1 L 13 13 L 1 13 Z M 4 4 L 10 4 L 10 10 L 4 10 Z"/>
</svg>`)

// 17. The exact Eraser icon path, but with fill-rule="evenodd" forced on.
// This is ui-eraser's own path data with the fill-rule attribute added —
// if the tessellator ever grows even-odd support, the tip should cut out.
registerIcon("test-eraser-evenodd", `<svg viewBox="0 0 640 640" fill="currentColor">
    <path fill-rule="evenodd" d="M210.5 480L333.5 480L398.8 414.7L225.3 241.2L98.6 367.9L210.6 479.9zM256 544L210.5 544C193.5 544 177.2 537.3 165.2 525.3L49 409C38.1 398.1 32 383.4 32 368C32 352.6 38.1 337.9 49 327L295 81C305.9 70.1 320.6 64 336 64C351.4 64 366.1 70.1 377 81L559 263C569.9 273.9 576 288.6 576 304C576 319.4 569.9 334.1 559 345L424 480L544 480C561.7 480 576 494.3 576 512C576 529.7 561.7 544 544 544L256 544z"/>
</svg>`)

function IconTest({ name, label, size, color, bg }: {
    name: string
    label: string
    size?: number
    color?: string
    bg?: string
}) {
    return (
        <View style={{
            alignItems: "center",
            gap: 4,
            width: 100,
        }}>
            <View style={{
                width: 40,
                height: 40,
                justifyContent: "center",
                alignItems: "center",
                backgroundColor: bg ?? "rgba(255,255,255,0.08)",
                borderRadius: 6,
                overflow: "hidden",
                borderWidth: 1,
                borderColor: "rgba(255,255,255,0.1)",
            }}>
                <Icon name={name} size={size ?? 20} color={color ?? "#ffffff"} />
            </View>
            <Text style={{ color: "#999", fontSize: 9 }}>
                {label}
            </Text>
        </View>
    )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <View style={{ gap: 8 }}>
            <Text style={{ color: "#ccc", fontSize: 13, fontWeight: "semibold" }}>{title}</Text>
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                {children}
            </View>
        </View>
    )
}

function App() {
    return (
        <ScrollView style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
        <View style={{ padding: 30, gap: 24 }}>
            <Text style={{ color: "#fff", fontSize: 18, fontWeight: "bold" }}>
                Icon Rendering Debug
            </Text>
            <Text style={{ color: "#888", fontSize: 11 }}>
                Each icon should show a visible shape. If any are blank, note which ones.
            </Text>

            <Section title="1. Fill vs Stroke (path element)">
                <IconTest name="test-stroke-triangle" label="stroke only" />
                <IconTest name="test-fill-triangle" label="fill only" />
                <IconTest name="test-both-triangle" label="fill + stroke" />
                <IconTest name="test-fill-no-stroke" label="fill, stroke=none" />
            </Section>

            <Section title="2. Shape types with fill">
                <IconTest name="test-fill-triangle" label="path triangle" />
                <IconTest name="test-fill-rect" label="path rect" />
                <IconTest name="test-fill-circle" label="circle element" />
                <IconTest name="test-polygon" label="polygon element" />
                <IconTest name="test-rect-element" label="rect element" />
                <IconTest name="test-two-rects" label="two rects" />
            </Section>

            <Section title="3. Hardcoded colors (no currentColor)">
                <IconTest name="test-hardcoded-white" label="hardcoded #fff" />
                <IconTest name="test-hardcoded-red" label="hardcoded #f00" />
            </Section>

            <Section title="4. Registered UI icons (fill-based)">
                <IconTest name="ui-play" label="play" />
                <IconTest name="ui-pause" label="pause" />
                <IconTest name="ui-stop" label="stop" />
                <IconTest name="ui-skip-back" label="skip-back" />
                <IconTest name="ui-skip-forward" label="skip-forward" />
                <IconTest name="ui-flip-h" label="flip-h" />
                <IconTest name="ui-flip-v" label="flip-v" />
            </Section>

            <Section title="5. Registered UI icons (stroke-based, known working)">
                <IconTest name="ui-sidebar" label="sidebar" />
                <IconTest name="ui-brush" label="brush" />
                <IconTest name="ui-search" label="search" />
                <IconTest name="ui-rotate-cw" label="rotate-cw" />
                <IconTest name="ui-check" label="check" />
                <IconTest name="ui-chevron-down" label="chevron-down" />
            </Section>

            <Section title="6. Mixed (stroke + fill elements)">
                <IconTest name="ui-playback" label="playback" />
                <IconTest name="ui-select" label="select" />
                <IconTest name="ui-lock" label="lock" />
                <IconTest name="ui-unlock" label="unlock" />
            </Section>

            <Section title="7. On accent background (borderRadius: 6 + overflow hidden)">
                <IconTest name="ui-play" label="play on red" color="#fff" bg="#e94560" />
                <IconTest name="ui-pause" label="pause on red" color="#fff" bg="#e94560" />
                <IconTest name="ui-stop" label="stop on gray" color="#ccc" bg="#5a5a72" />
                <IconTest name="test-fill-triangle" label="fill tri on red" color="#fff" bg="#e94560" />
                <IconTest name="test-stroke-triangle" label="stroke tri on red" color="#fff" bg="#e94560" />
            </Section>

            <Section title="8. Opaque bg + borderRadius: 0 (z-order fix?)">
                {[
                    { name: "ui-play", label: "play", bg: "#e94560" },
                    { name: "ui-pause", label: "pause", bg: "#e94560" },
                    { name: "ui-stop", label: "stop", bg: "#5a5a72" },
                    { name: "test-stroke-triangle", label: "stroke tri", bg: "#e94560" },
                    { name: "test-fill-triangle", label: "fill tri", bg: "#e94560" },
                ].map(({ name, label, bg }) => (
                    <View key={name + "-noradius"} style={{ alignItems: "center", gap: 4, width: 100 }}>
                        <View style={{
                            width: 40, height: 40,
                            justifyContent: "center", alignItems: "center",
                            backgroundColor: bg,
                            borderRadius: 0,
                        }}>
                            <Icon name={name} size={20} color="#fff" />
                        </View>
                        <Text style={{ color: "#999", fontSize: 9 }}>{label} r=0</Text>
                    </View>
                ))}
            </Section>

            <Section title="9. Opaque bg + borderRadius: 6 + overflow hidden">
                {[
                    { name: "ui-play", label: "play", bg: "#e94560" },
                    { name: "ui-pause", label: "pause", bg: "#e94560" },
                    { name: "test-stroke-triangle", label: "stroke tri", bg: "#e94560" },
                ].map(({ name, label, bg }) => (
                    <View key={name + "-overflow"} style={{ alignItems: "center", gap: 4, width: 100 }}>
                        <View style={{
                            width: 40, height: 40,
                            justifyContent: "center", alignItems: "center",
                            backgroundColor: bg,
                            borderRadius: 6,
                            overflow: "hidden",
                        }}>
                            <Icon name={name} size={20} color="#fff" />
                        </View>
                        <Text style={{ color: "#999", fontSize: 9 }}>{label} overflow</Text>
                    </View>
                ))}
            </Section>

            <Section title="10. Icon on separate layer (bg View + absolute icon + overflow hidden)">
                {[
                    { name: "ui-play", label: "play", bg: "#e94560" },
                    { name: "ui-pause", label: "pause", bg: "#e94560" },
                    { name: "ui-stop", label: "stop", bg: "#5a5a72" },
                ].map(({ name, label, bg }) => (
                    <View key={name + "-layer"} style={{ alignItems: "center", gap: 4, width: 100 }}>
                        <View style={{ width: 40, height: 40, overflow: "hidden", borderRadius: 6 }}>
                            <View style={{
                                position: "absolute",
                                top: 0, left: 0, right: 0, bottom: 0,
                                backgroundColor: bg,
                            }} />
                            <View style={{
                                position: "absolute",
                                top: 0, left: 0, right: 0, bottom: 0,
                                justifyContent: "center", alignItems: "center",
                            }}>
                                <Icon name={name} size={20} color="#fff" />
                            </View>
                        </View>
                        <Text style={{ color: "#999", fontSize: 9 }}>{label} layered</Text>
                    </View>
                ))}
            </Section>

            <Section title="11. Size comparison">
                <IconTest name="ui-play" label="size 24" size={24} />
                <IconTest name="ui-play" label="size 20" size={20} />
                <IconTest name="ui-play" label="size 16" size={16} />
                <IconTest name="ui-play" label="size 12" size={12} />
                <IconTest name="ui-play" label="size 10" size={10} />
            </Section>

            <Section title="12. Export icon (ui-share) at various sizes">
                <IconTest name="ui-share" label="size 24" size={24} />
                <IconTest name="ui-share" label="size 20" size={20} />
                <IconTest name="ui-share" label="size 16" size={16} />
                <IconTest name="ui-share" label="size 14" size={14} />
                <IconTest name="ui-share" label="size 12" size={12} />
                <IconTest name="ui-share" label="size 10" size={10} />
                <IconTest name="ui-share" label="on accent" size={14} color="#fff" bg="#4a9eff" />
                <IconTest name="ui-share" label="on dark" size={14} color="#999" bg="#2a2a3e" />
            </Section>

            <Section title="13. Export icon - color alpha test (semi-transparent vs solid)">
                <IconTest name="ui-share" label="solid #fff" size={14} color="#ffffff" />
                <IconTest name="ui-share" label="solid #999" size={14} color="#999999" />
                <IconTest name="ui-share" label="solid #666" size={14} color="#666666" />
                <IconTest name="ui-share" label="rgba 1.0" size={14} color="rgba(255,255,255,1.0)" />
                <IconTest name="ui-share" label="rgba 0.7" size={14} color="rgba(255,255,255,0.7)" />
                <IconTest name="ui-share" label="rgba 0.5" size={14} color="rgba(255,255,255,0.5)" />
                <IconTest name="ui-share" label="rgba 0.3" size={14} color="rgba(255,255,255,0.3)" />
                <IconTest name="ui-share" label="rgba 0.15" size={14} color="rgba(255,255,255,0.15)" />
            </Section>

            <Section title="14. Other icons with rgba 0.3 (to confirm alpha issue)">
                <IconTest name="ui-eye" label="eye rgba .3" size={14} color="rgba(255,255,255,0.3)" />
                <IconTest name="ui-lock" label="lock rgba .3" size={14} color="rgba(255,255,255,0.3)" />
                <IconTest name="ui-check" label="check rgba .3" size={14} color="rgba(255,255,255,0.3)" />
                <IconTest name="ui-search" label="search rgba .3" size={14} color="rgba(255,255,255,0.3)" />
                <IconTest name="ui-layers" label="layers rgba .3" size={14} color="rgba(255,255,255,0.3)" />
            </Section>

            <Section title="15. Multi-subpath / holes - fill-rule bug (Eraser)">
                <IconTest name="ui-eraser" label="eraser (broken)" size={40} />
                <IconTest name="test-eraser-evenodd" label="eraser + evenodd" size={40} />
                <IconTest name="test-donut-nonzero" label="donut nonzero" size={40} />
                <IconTest name="test-donut-evenodd" label="donut evenodd" size={40} />
                <IconTest name="test-squarehole-nonzero" label="square hole nz" size={40} />
                <IconTest name="test-squarehole-evenodd" label="square hole eo" size={40} />
            </Section>

            <Section title="16. Multi-subpath (no overlap) - these should be fine">
                <IconTest name="ui-eyedropper" label="eyedropper" size={40} />
                <IconTest name="ui-paint" label="paint" size={40} />
                <IconTest name="ui-eraser" label="eraser" size={40} />
            </Section>
        </View>
        </ScrollView>
    )
}

createApp(<App />, { nativeTitlebar: true })
