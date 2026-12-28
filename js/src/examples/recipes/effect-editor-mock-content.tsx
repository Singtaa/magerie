// The Effect editor mock (docs/design/effect-node.md 2 and 3): still screens
// of the Effect node's editor and its node body, to react to
// before it is built. "emitter": the Fireball with its Flame emitter selected
// (parts, preview, properties, the effect's own timeline); "life": the same
// emitter with Over lifetime open (ramps, not a curve editor) and a burst
// selected on Embers; "node": the node on the board, playing its loop.
// The editor wears the 3D editors' frame: the title bar's pills (Undo and
// Redo in the menu pill, the breadcrumb and Done in the centre, tools at the
// right), the preview filling the window under rounded docks, the parts in
// the hierarchy panel, the properties on the property kit and the shared
// timeline. The preview's fire is drawn with glows, a stand-in for the
// native draw. Nothing is wired: every control is inert. Shared by the
// runnable entry (effect-editor-mock.tsx).

import React from "react"
import { View, Text, Icon, Image, Button, Pressable, PropertyCard, PropertyRow, PropertySection, PropertyValue, PropertyAxes } from "../../components"
import { useColors, useOverlay, useSizing, useSpacing, useTypography } from "../../theme"
import { useSharedValue } from "../../animation"
import { SettingsProvider } from "../../settings"
import { TitleBar } from "../../panels"
import type { TitleBarEditorContent } from "../../panels"
import { HierarchyPanel, HierarchyDock, HIERARCHY_PANEL_WIDTH } from "../../editor3d"
import type { HierarchyItem } from "../../editor3d"
import { Timeline } from "../../timeline"
import type { TimelineRow, TimelineRowKeys } from "../../timeline"

export type EffectMockScreen = "emitter" | "life" | "node"
export const EFFECT_MOCK_SCREENS: EffectMockScreen[] = ["emitter", "life", "node"]

export const EFFECT_MOCK_WIDTH = 1600
export const EFFECT_MOCK_HEIGHT = 1000

// The Scene editor's timeline dock height (SCENE_TIMELINE_HEIGHT).
const TIMELINE_H = 260
const PROPS_W = 340
const FPS = 60
const LENGTH = 72
const PLAYHEAD = 43
const FILL = { position: "absolute" as const, left: 0, top: 0, right: 0, bottom: 0 }
const NOOP = () => {}

// eslint-disable-next-line magerie/no-raw-hex-colors -- the preview's ground, mock only
const GROUND = "#3a2c20"
// eslint-disable-next-line magerie/no-raw-hex-colors -- mock callouts: a colour no UI uses, so a note never reads as part of the design
const NOTE = "#ffd166"
const NOTE_BACK = "rgba(0,0,0,0.72)"
// The notes sit in the preview's sky, clear of the fire and the figures.
const NOTES_LEFT = 420
const NOTES_TOP = 90
// How far the preview render runs past the window at each side; it is drawn
// shifted left by this, so its middle sits between the docks.
export const PREVIEW_SHIFT = 330
// eslint-disable-next-line magerie/no-raw-hex-colors -- a fire ramp, mock only
const FIRE_RAMP = { type: "linear" as const, angle: 90, colors: ["#fff4c2", "#ff7a1a"] as [string, string] }
// eslint-disable-next-line magerie/no-raw-hex-colors -- the title bar's legibility shadow (TitleBar.tsx ICON_SHADOW)
const SHADOW = { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.5)" }
// eslint-disable-next-line magerie/no-raw-hex-colors -- the port dot of the new effect family, mock only
const EFFECT_PORT = "#b5532c"

/** The Fireball's parts, in draw order: the hierarchy's items. */
const PARTS: HierarchyItem[] = [
    { key: "core", name: "Core", folder: "", count: "40/s", detail: "Sphere" },
    { key: "flame", name: "Flame", folder: "", count: "90/s", detail: "Cone" },
    { key: "embers", name: "Embers", folder: "", count: "x12", detail: "Bursts" },
    { key: "trail", name: "Trail", folder: "", count: "30/s", detail: "Trail" },
    { key: "light", name: "Light", folder: "", count: "", detail: "Light" },
]

/** Frames the Scene rendered, as texture ids: the fireball in flight
 *  (Moving), its burst on the dummy (Hit), and the node body's close-up. */
export interface EffectMockFrames { flight?: string; hit?: string; node?: string }

export interface EffectEditorMockProps { screen: EffectMockScreen; frames?: EffectMockFrames }

export function EffectEditorMock({ screen, frames = {} }: EffectEditorMockProps) {
    const colors = useColors()
    if (screen === "node") return <NodeOnBoard frame={frames.node} />
    return (
        <SettingsProvider>
            <View testID="effect-mock" style={{ width: EFFECT_MOCK_WIDTH, height: EFFECT_MOCK_HEIGHT, backgroundColor: colors.background }}>
                {screen === "life" ? <Preview frame={frames.hit} motion="Hit" /> : <Preview frame={frames.flight} motion="Moving" />}
                <PartsDock />
                <PropsDock screen={screen} />
                <EffectTimeline screen={screen} />
                <Notes screen={screen} />
                <TitleBar documentName="Spell tests" onAction={NOOP} editorContent={TITLE_CONTENT} />
            </View>
        </SettingsProvider>
    )
}

const CELL = { width: 34, height: 38, justifyContent: "center" as const, alignItems: "center" as const }

/** One icon in a title bar pill, as the Scene editor's. */
function PillIcon({ icon, active }: { icon: string; active?: boolean }) {
    const overlay = useOverlay()
    const colors = useColors()
    return (
        <Pressable style={CELL} onPress={NOOP}>
            <Icon name={icon} size={18} shadow={SHADOW} color={active ? colors.accent : overlay.titlebarText} />
        </Pressable>
    )
}

/** The centre pill: the board, the node, a preset chooser and Done. */
function Center() {
    const overlay = useOverlay()
    const colors = useColors()
    const text = { fontSize: 15, color: overlay.titlebarText, textShadow: SHADOW }
    return (
        <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Text style={{ ...text, opacity: 0.7, paddingHorizontal: 4 }}>Spell tests</Text>
            <Text style={{ ...text, opacity: 0.4, marginHorizontal: 6 }}>{"›"}</Text>
            <Text style={{ ...text, fontWeight: 600, paddingHorizontal: 4 }}>Fireball</Text>
            <View style={{ width: 1, height: 20, marginHorizontal: 6, backgroundColor: colors.border }} />
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6 }}>
                <Text style={{ ...text, opacity: 0.7 }}>Preset</Text>
                <Icon name="ui-chevron-down" size={14} shadow={SHADOW} color={overlay.titlebarText} />
            </View>
            <View style={{ width: 1, height: 20, marginHorizontal: 6, backgroundColor: colors.border }} />
            <View style={{ height: 28, paddingHorizontal: 12, borderRadius: 6, justifyContent: "center", backgroundColor: overlay.titlebarButtonHover }}>
                <Text style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>Done</Text>
            </View>
        </View>
    )
}

const TITLE_CONTENT: TitleBarEditorContent = {
    meta: (<><PillIcon icon="ui-undo" /><PillIcon icon="ui-redo" /></>),
    center: <Center />,
    tools: (<><PillIcon icon="ui-layers" active /><PillIcon icon="ui-sliders" active /></>),
}

/** The preview fills the window under the docks, as the Scene editor's
 *  viewport: a frame the Scene renders (the stand-in cast under Dusk, the
 *  real fireball in flight or its burst on the dummy), the light and motion
 *  chips at its foot. */
function Preview({ frame, motion }: { frame?: string; motion: "Moving" | "Hit" }) {
    const colors = useColors()
    const spacing = useSpacing()
    const sizing = useSizing()
    const t = useTypography()
    const chip = (label: string, on?: boolean) => (
        <View key={label} style={{ height: sizing.controlHeightSm, borderRadius: sizing.radiusSm, backgroundColor: on ? colors.accentFill : "rgba(0,0,0,0.45)", justifyContent: "center", paddingLeft: spacing.sm, paddingRight: spacing.sm }}>
            <Text style={{ fontSize: t.fontSizeMd, color: colors.text }}>{label}</Text>
        </View>
    )
    const stage = HIERARCHY_PANEL_WIDTH + spacing.md * 2
    return (
        <View testID="effect-mock-preview" style={FILL}>
            {/* The render is wider than the window and shifted left, so its middle sits between the docks. */}
            <View style={{ position: "absolute", left: -PREVIEW_SHIFT, top: 0, bottom: 0, width: EFFECT_MOCK_WIDTH + 2 * PREVIEW_SHIFT }}>
                <Frame textureId={frame} />
            </View>
            <View style={{ position: "absolute", left: stage, bottom: TIMELINE_H + spacing.md * 2, flexDirection: "row", gap: spacing.xs }}>
                {chip("Still")}
                {chip("Moving", motion === "Moving")}
                {chip("Hit", motion === "Hit")}
                <View style={{ width: spacing.md }} />
                {chip("Dusk")}
                {chip("412 particles")}
            </View>
        </View>
    )
}

/** A rendered frame filling its box; with none, a plain ground that says
 *  where it comes from (a mock never draws a render with UI). */
function Frame({ textureId }: { textureId?: string }) {
    const colors = useColors()
    const t = useTypography()
    if (textureId) return <Image textureId={textureId} resizeMode="cover" style={FILL} />
    return (
        <View style={{ ...FILL, backgroundColor: GROUND, alignItems: "center", justifyContent: "center" }}>
            <Text style={{ fontSize: t.fontSizeMd, color: colors.textSecondary }}>The rendered frame: ./test.sh --filter _scratch-effect-mock</Text>
        </View>
    )
}

/** The parts in the hierarchy panel, docked left. */
function PartsDock() {
    const sizing = useSizing()
    const spacing = useSpacing()
    return (
        <View style={{ position: "absolute", left: spacing.md, top: sizing.titlebarHeight + spacing.sm, width: HIERARCHY_PANEL_WIDTH, bottom: TIMELINE_H + spacing.md * 2 }}>
            <HierarchyPanel
                title="Parts"
                items={PARTS}
                shown={() => true}
                lit={key => (key === "flame" ? "all" : "none")}
                readOnly
                onAction={NOOP}
                testID="effect-mock-parts"
                rowTestID="effect-mock-parts"
                itemWord="part"
                emptyText="No parts yet."
                noMatchText="No part matches."
                searchPlaceholder="Search parts"
                footer={<Button label="Add part" icon="ui-circle-plus" variant="ghost" size="sm" onPress={NOOP} />}
            />
        </View>
    )
}

function Field({ label, value, swatch, choice }: { label: string; value: string; swatch?: string; choice?: boolean }) {
    return (
        <PropertyRow label={label}>
            <PropertyValue text={value} swatch={swatch} choice={choice} />
        </PropertyRow>
    )
}

/** A range: the kit's two-value row, low and high. */
function Range({ label, low, high }: { label: string; low: string; high: string }) {
    return (
        <PropertyRow label={label}>
            <PropertyAxes values={[low, high]} />
        </PropertyRow>
    )
}

/** A ramp: a strip with 2 to 8 points dragged along it, the value under each. */
function Ramp({ label, colour, points }: { label: string; colour?: boolean; points: Array<[number, string]> }) {
    const colors = useColors()
    const spacing = useSpacing()
    const t = useTypography()
    const W = PROPS_W - spacing.md * 2 - 12
    return (
        <View style={{ paddingTop: spacing.sm, paddingBottom: spacing.sm, paddingLeft: 6 }}>
            <Text style={{ fontSize: t.fontSizeMd, color: colors.textSecondary, marginBottom: spacing.sm }}>{label}</Text>
            <View style={{ width: W, height: 22, borderRadius: 4, borderWidth: 1, borderColor: colors.border, backgroundGradient: colour ? FIRE_RAMP : undefined, backgroundColor: colour ? undefined : colors.backgroundTertiary, overflow: "hidden" }}>
                {colour ? null : <View style={{ position: "absolute", left: 0, right: 0, top: 4, height: 2, backgroundColor: colors.accent, transform: [{ rotate: "4deg" }] }} />}
            </View>
            <View style={{ width: W, height: 34 }}>
                {points.map(([at, value]) => (
                    <View key={`${at}`} style={{ position: "absolute", left: at * (W - 40), top: 2, width: 40, alignItems: at === 1 ? "flex-end" : at === 0 ? "flex-start" : "center" }}>
                        <View style={{ width: 12, height: 12, borderRadius: 2, backgroundColor: colors.text, transform: [{ rotate: "45deg" }] }} />
                        <Text style={{ fontSize: t.fontSizeSm, color: colors.textSecondary, marginTop: 4 }}>{value}</Text>
                    </View>
                ))}
            </View>
        </View>
    )
}

/** The selected part's properties on the kit, docked right. */
function PropsDock({ screen }: { screen: EffectMockScreen }) {
    const sizing = useSizing()
    const spacing = useSpacing()
    return (
        <View style={{ position: "absolute", right: spacing.md, top: sizing.titlebarHeight + spacing.sm, bottom: TIMELINE_H + spacing.md * 2, width: PROPS_W }}>
            <PropertyCard title="Flame" type="Emitter" fill testID="effect-mock-properties">
                <PropertySection title="Emission" />
                <Field label="Rate" value="90 / s" />
                <Field label="Bursts" value="None" />
                <PropertySection title="Shape" />
                <Field label="Shape" value="Cone" choice />
                <Field label="Angle" value="15 deg" />
                {screen === "emitter" ? (
                    <>
                        <PropertySection title="Start" />
                        <Range label="Lifetime" low="0.30 s" high="0.45 s" />
                        <Field label="Speed" value="0.6 m/s" />
                        <Range label="Size" low="0.18 m" high="0.24 m" />
                        <Field label="Colour" value="Warm white" swatch="#fff1c4" />
                        <PropertySection title="Look" />
                        <Field label="Render" value="Billboard" choice />
                        <Field label="Texture" value="Texture 1" choice />
                        <Field label="Blend" value="Additive" choice />
                        <PropertySection title="Over lifetime" />
                        <PropertySection title="Forces" />
                    </>
                ) : (
                    <>
                        <PropertySection title="Over lifetime" />
                        <Ramp label="Colour and alpha" colour points={[[0, "white"], [0.35, "orange"], [1, "red, 0"]]} />
                        <Ramp label="Size" points={[[0, "0.2"], [0.6, "0.45"], [1, "0.3"]]} />
                        <PropertySection title="Forces" />
                        <Field label="Gravity" value="+0.8 (rises)" />
                        <Field label="Drag" value="1.5" />
                    </>
                )}
            </PropertyCard>
        </View>
    )
}

/** The effect's own time on the shared timeline: a part's run as a block,
 *  Embers' bursts as keys on its Bursts track. */
function EffectTimeline({ screen }: { screen: EffectMockScreen }) {
    const spacing = useSpacing()
    const playhead = useSharedValue(PLAYHEAD)
    const run = (id: string, label: string, from: number, to: number): TimelineRow =>
        ({ id, label, depth: 0, kind: "blocks", blocks: [{ from, to, label: "Run", kind: "effect" }] })
    const rows: TimelineRow[] = [
        run("core", "Core", 0, 72),
        run("flame", "Flame", 3, 72),
        { id: "embers", label: "Embers", depth: 0, kind: "group", folded: false },
        { id: "embers:bursts", label: "Bursts", depth: 1, kind: "track", keyMark: "off" },
        run("trail", "Trail", 3, 69),
        run("light", "Light", 0, 72),
    ]
    const bursts = [0, 30, 54]
    const keys: Record<string, TimelineRowKeys> = {
        "embers:bursts": {
            frames: Float32Array.from(bursts),
            eases: new Uint8Array(bursts.length),
            flags: Uint8Array.from(bursts, (_, i) => (screen === "life" && i === 1 ? 1 : 0)),
        },
    }
    return (
        <Timeline testID="effect-mock-timeline" rows={rows} keys={keys} length={LENGTH} fps={FPS}
            playhead={playhead} frame={PLAYHEAD} playing loop={[0, LENGTH]} onAction={NOOP}
            style={{ position: "absolute", left: spacing.md, right: spacing.md, bottom: spacing.md, height: TIMELINE_H }} />
    )
}

/** The node on the board: its body plays the effect in a loop. */
function NodeOnBoard({ frame }: { frame?: string }) {
    const colors = useColors()
    const spacing = useSpacing()
    const sizing = useSizing()
    const t = useTypography()
    const port = (label: string, right?: boolean) => (
        <View key={label} style={{ flexDirection: right ? "row-reverse" : "row", alignItems: "center", gap: spacing.sm, height: 24 }}>
            <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: right ? EFFECT_PORT : colors.accent }} />
            <Text style={{ fontSize: t.fontSizeMd, color: colors.textSecondary }}>{label}</Text>
        </View>
    )
    return (
        <View testID="effect-mock" style={{ width: EFFECT_MOCK_WIDTH, height: EFFECT_MOCK_HEIGHT, backgroundColor: colors.background }}>
            <View style={{ position: "absolute", left: 560, top: 260, width: 420, borderRadius: sizing.radiusMd, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.backgroundSecondary, padding: spacing.md, gap: spacing.sm }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                    <Text style={{ fontSize: t.fontSizeLg, fontWeight: t.fontWeightSemibold, color: colors.text }}>Fireball</Text>
                    <Text style={{ fontSize: t.fontSizeMd, color: colors.textSecondary }}>Effect</Text>
                    <View style={{ flex: 1 }} />
                    <Button label="Open" variant="ghost" size="sm" onPress={NOOP} />
                </View>
                <View style={{ height: 230, borderRadius: sizing.radiusSm, overflow: "hidden" }}>
                    <Frame textureId={frame} />
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                    <Icon name="ui-pause" size={sizing.iconSizeSm} color={colors.text} />
                    <Text style={{ fontSize: t.fontSizeMd, color: colors.text, fontFamily: "monospace" }}>0.72 / 1.20 s</Text>
                    <View style={{ flex: 1 }} />
                    <Text style={{ fontSize: t.fontSizeMd, color: colors.accent }}>Loop</Text>
                </View>
                <View style={{ flexDirection: "row" }}>
                    <View style={{ flex: 1 }}>{port("Texture 1")}{port("Texture 2")}{port("Texture 3")}</View>
                    <View>{port("effect", true)}</View>
                </View>
            </View>
            <Notes screen="node" />
        </View>
    )
}

/** Callouts: the mock's own notes, in a colour the design never uses. */
function Notes({ screen }: { screen: EffectMockScreen }) {
    const t = useTypography()
    const notes: Record<EffectMockScreen, string[]> = {
        emitter: [
            "1  Parts: emitters, trails and the light, in draw order",
            "2  Click a part: its fields at the right, groups folded",
            "3  Still, Moving, Hit: see it as it will fly and land",
            "4  Each part's run on the effect's own timeline",
        ],
        life: [
            "1  Over lifetime: ramps of 2 to 8 points, no curve editor",
            "2  Colour and alpha share one ramp",
            "3  A burst is a tick: drag it, click for its count",
        ],
        node: [
            "1  The body plays the effect in a loop",
            "2  Textures in: paint them live on Image nodes",
            "3  effect out: wire it into any Scene",
        ],
    }
    return (
        <View style={{ ...FILL, pointerEvents: "none" }}>
            {notes[screen].map((text, i) => (
                <Text key={text} style={{ position: "absolute", left: screen === "node" ? 120 : NOTES_LEFT, top: (screen === "node" ? 120 : NOTES_TOP) + i * 32, fontSize: t.fontSizeXl, fontWeight: t.fontWeightSemibold, color: NOTE, backgroundColor: NOTE_BACK, backgroundRadius: 4, backgroundPaddingX: 6, backgroundPaddingY: 2 }}>{text}</Text>
            ))}
        </View>
    )
}
