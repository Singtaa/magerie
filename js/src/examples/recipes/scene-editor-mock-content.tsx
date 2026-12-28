// The Scene editor mock (docs/design/3d-scene-model.md 8): still screens of
// the editor's NEW UI, to react to before it is built: the Cast test
// case with the Mage selected (properties, timeline, Add), the Staff (a prop
// on a hand: full rotation), the Cast block selected (a block's settings in
// the same panel), the scene's light (the Scene row: sun, sky, a preset, the
// game's look) and a point light with its gizmo. Drawn with the app's own
// parts and tokens; the 3D view is the real scene renderer over a few
// primitives, so what it shows is today's studio light, not the lighting
// the panel describes. Nothing here is wired: every control is inert.
// Shared by the runnable entry (scene-editor-mock.tsx) and the screenshot
// driver.

import React from "react"
import { View, Text, Icon, Button, Keycap, PropertyCard, PropertyRow, PropertySection, PropertyValue, PropertyAxes, PropertySwitch } from "../../components"
import { useColors, useSizing, useSpacing, useTypography } from "../../theme"
import { HIERARCHY_PANEL_WIDTH } from "../../editor3d"
import type { MeshCamera } from "../../magerie"

export type SceneMockScreen = "mage" | "staff" | "block" | "light" | "point"
export const SCENE_MOCK_SCREENS: SceneMockScreen[] = ["mage", "staff", "block", "light", "point"]

export const SCENE_MOCK_WIDTH = 1600
export const SCENE_MOCK_HEIGHT = 1000

const TITLE_H = 56
const TIMELINE_H = 300
const PANEL_W = HIERARCHY_PANEL_WIDTH
const FILL = { position: "absolute" as const, left: 0, top: 0, right: 0, bottom: 0 }
const NOOP = () => {}

// eslint-disable-next-line magerie/no-raw-hex-colors -- the 3D editor's backdrop (SceneEditor.tsx BACKDROP)
const BACKDROP = { type: "linear" as const, angle: 90, colors: ["#1d1f22", "#33353a"] as [string, string] }
// eslint-disable-next-line magerie/no-raw-hex-colors -- mock callouts: a colour no UI uses, so a note never reads as part of the design
const NOTE = "#ffd166"
// eslint-disable-next-line magerie/no-raw-hex-colors -- block colours by track kind, mock only (the timeline's own tokens come with it)
const BLOCK = { clip: "#3a6ea5", effect: "#b5532c" }

/** Objects of the Cast test case: a tree (a child hangs from its parent,
 *  or from one of its joints: the mark), each with its type. */
interface TreeRow { key: string; name: string; type: string; depth: number; mark?: string; open?: boolean }
const ROWS: TreeRow[] = [
    { key: "scene", name: "Scene", type: "Light and sky", depth: 0 },
    { key: "mage", name: "Mage", type: "Mesh", depth: 0, open: true },
    { key: "staff", name: "Staff", type: "Mesh", depth: 1, mark: "hand.R", open: true },
    { key: "fireball", name: "Fireball", type: "Effect", depth: 2, mark: "tip" },
    { key: "dummy", name: "Target dummy", type: "Mesh", depth: 0, open: true },
    { key: "hit", name: "Hit burst", type: "Effect", depth: 1, mark: "chest" },
    { key: "torch", name: "Torch light", type: "Light", depth: 0 },
    { key: "camera", name: "Shot camera", type: "Camera", depth: 0 },
    { key: "ground", name: "Ground", type: "Mesh", depth: 0 },
]

const SELECTED: Record<SceneMockScreen, string> = { mage: "mage", staff: "staff", block: "mage", light: "scene", point: "torch" }

export interface SceneEditorMockProps {
    screen: SceneMockScreen
    /** The 3D view's scene (a scene id), or none for an empty backdrop. */
    sceneId?: string
    camera?: Partial<MeshCamera>
}

export function SceneEditorMock({ screen, sceneId, camera }: SceneEditorMockProps) {
    const colors = useColors()
    const spacing = useSpacing()
    const right = PANEL_W + spacing.md * 2
    return (
        <View testID="scene-mock" style={{ width: SCENE_MOCK_WIDTH, height: SCENE_MOCK_HEIGHT, backgroundColor: colors.background }}>
            <View style={{ ...FILL, backgroundGradient: BACKDROP }} />
            <View testID="scene-mock-view" style={{ position: "absolute", left: 0, top: 0, right, bottom: TIMELINE_H }}>
                {sceneId ? <magerie-mesh-view testID="scene-mock-viewport" sceneId={sceneId} camera={camera ?? null} style={FILL} /> : null}
                <Gizmos screen={screen} />
            </View>
            <TitleRow />
            <Timeline screen={screen} right={right} />
            <SidePanels screen={screen} />
            <Notes screen={screen} />
        </View>
    )
}

function TitleRow() {
    const colors = useColors()
    const spacing = useSpacing()
    const type = useTypography()
    return (
        <View style={{ position: "absolute", left: 0, top: 0, right: 0, height: TITLE_H, flexDirection: "row", alignItems: "center", paddingLeft: spacing.lg, paddingRight: PANEL_W + spacing.md * 2 + spacing.md, gap: spacing.md }}>
            <Button label="Board" icon="ui-chevron-left" variant="ghost" size="sm" onPress={NOOP} />
            <Text style={{ fontSize: type.fontSizeXl, fontWeight: type.fontWeightSemibold, color: colors.text }}>Cast test</Text>
            <View style={{ flex: 1 }} />
            <Button testID="scene-mock-add" label="Add" icon="ui-circle-plus" variant="solid" intent="primary" size="sm" onPress={NOOP} />
        </View>
    )
}

function SidePanels({ screen }: { screen: SceneMockScreen }) {
    const colors = useColors()
    const sizing = useSizing()
    const spacing = useSpacing()
    const card = { backgroundColor: colors.backgroundSecondary, borderRadius: sizing.radiusMd, borderWidth: 1, borderColor: colors.border, overflow: "hidden" as const }
    const props = { mage: <MageProps />, staff: <StaffProps />, block: <BlockProps />, light: <SceneLightProps />, point: <PointProps /> }[screen]
    return (
        <View style={{ position: "absolute", right: spacing.md, top: spacing.sm, bottom: spacing.md, width: PANEL_W, gap: spacing.sm }}>
            <View testID="scene-mock-hierarchy" style={{ ...card, height: 372, padding: spacing.sm }}>
                <Tree selected={SELECTED[screen]} dim={screen === "block"} />
            </View>
            {props}
        </View>
    )
}

function Tree({ selected, dim }: { selected: string; dim: boolean }) {
    const colors = useColors()
    const spacing = useSpacing()
    const sizing = useSizing()
    const t = useTypography()
    return (
        <View>
            <Text style={{ fontSize: t.fontSizeXl, fontWeight: t.fontWeightSemibold, color: colors.text, marginLeft: spacing.sm, marginTop: spacing.sm, marginBottom: spacing.md }}>Hierarchy</Text>
            {ROWS.map(r => {
                const lit = r.key === selected
                return (
                    <View key={r.key} style={{ height: sizing.rowHeight + 4, flexDirection: "row", alignItems: "center", paddingLeft: spacing.sm + r.depth * 20, paddingRight: spacing.sm, borderRadius: sizing.radiusSm, backgroundColor: lit ? (dim ? colors.surfaceActive : colors.accentFill) : undefined }}>
                        <View style={{ width: 18 }}>
                            {r.open ? <Icon name="ui-chevron-down" size={sizing.iconSizeSm} color={colors.textSecondary} /> : null}
                        </View>
                        <Text style={{ fontSize: t.fontSizeLg, color: colors.text, fontWeight: t.fontWeightMedium }}>{r.name}</Text>
                        {r.mark ? <View style={{ marginLeft: spacing.sm }}><Keycap label={r.mark} size="md" /></View> : null}
                        <View style={{ flex: 1 }} />
                        <Text style={{ fontSize: t.fontSizeMd, color: lit ? colors.text : colors.textSecondary, marginRight: spacing.sm }}>{r.type}</Text>
                        <Icon name="ui-eye" size={sizing.iconSizeSm} color={colors.textSecondary} />
                    </View>
                )
            })}
        </View>
    )
}

/** The properties card, the kit's (components/property-panel). */
function Props({ name, type, children }: { name: string; type: string; children: React.ReactNode }) {
    return <PropertyCard title={name} type={type} fill testID="scene-mock-properties">{children}</PropertyCard>
}

function Section({ title }: { title: string }) {
    return <PropertySection title={title} />
}

/** Every property is the kit's one row: a label, its value (a colour shows
 *  its swatch, a choice its chevron, a vector one box an axis), and a key
 *  mark when it can be keyed. */
function Field({ label, value, keyed, swatch, choice, axes }: { label: string; value?: string; keyed?: "on" | "off"; swatch?: string; choice?: boolean; axes?: string[] }) {
    return (
        <PropertyRow label={label} keyMark={keyed}>
            {axes ? <PropertyAxes values={axes} /> : <PropertyValue text={value ?? ""} swatch={swatch} choice={choice} />}
        </PropertyRow>
    )
}

function MageProps() {
    return (
        <Props name="Mage" type="Mesh">
            <Section title="Place" />
            <Field label="Position" axes={["0.0", "0.0", "0.0"]} keyed="on" />
            <Field label="Turn" value="35°" keyed="on" />
            <Field label="Size" value="1.00" keyed="off" />
            <Field label="Hangs from" value="Nothing" choice />
            <Section title="From the board" />
            <Field label="Mesh node" value="Mage" />
            <Field label="Clips" value="Idle, Cast, Hit (3)" />
            <PropertySwitch label="Shown" value onChange={NOOP} />
        </Props>
    )
}

function StaffProps() {
    return (
        <Props name="Staff" type="Mesh">
            <Section title="Place" />
            <Field label="Hangs from" value="Mage · hand.R" choice />
            <Field label="Position" axes={["0.0", "0.1", "0.0"]} keyed="off" />
            <Field label="Turn" axes={["-90°", "0°", "12°"]} keyed="on" />
            <Field label="Size" value="1.00" keyed="off" />
            <Section title="From the board" />
            <Field label="Mesh node" value="Staff" />
            <PropertySwitch label="Shown" value onChange={NOOP} />
        </Props>
    )
}

function BlockProps() {
    return (
        <Props name="Cast" type="Clip block">
            <Field label="Object" value="Mage" />
            <Field label="Clip" value="Cast" choice />
            <Field label="Starts" value="f 12" />
            <Field label="Length" value="36 f (1.20 s)" />
            <Field label="Speed" value="1.0x" />
            <Field label="Blend in" value="4 f" />
            <Field label="Loop" value="Off" choice />
            <Section title="Its marks" />
            <Field label="release" value="f 32" />
        </Props>
    )
}

function SceneLightProps() {
    return (
        <Props name="Scene" type="Light and sky">
            <Field label="Preset" value="Dusk" choice />
            <Field label="Look" value="As the game" choice />
            <Section title="Sun" />
            <Field label="Colour" value="Warm orange" swatch="#ffb070" keyed="on" />
            <Field label="Strength" value="0.80" keyed="on" />
            <Field label="Direction" value="220°, 18° high" keyed="on" />
            <Section title="Sky" />
            <Field label="Sky" value="Dusk blue" swatch="#40507a" keyed="off" />
            <Field label="Ambient" value="Violet" swatch="#6a5a80" keyed="off" />
            <Field label="Fog" value="20 m to 80 m" keyed="off" />
        </Props>
    )
}

function PointProps() {
    return (
        <Props name="Torch light" type="Light">
            <Field label="Kind" value="Point" choice />
            <Section title="Place" />
            <Field label="Position" axes={["-1.4", "1.8", "0.6"]} keyed="off" />
            <Field label="Hangs from" value="Nothing" choice />
            <Section title="Light" />
            <Field label="Colour" value="Torch orange" swatch="#ff8a3d" keyed="on" />
            <Field label="Strength" value="2.5" keyed="on" />
            <Field label="Reach" value="4.0 m" keyed="off" />
            <Field label="Flicker" value="0.30" keyed="off" />
        </Props>
    )
}

// The timeline: a transport row, a ruler in frames at 30 fps (events and
// the loop range on it), and one row a track, folded per object. The Cast
// test case is 72 frames (2.4 s).
const FRAMES = 72
const FPS = 30
const TRACK_H = 26
const NAME_W = 180
const RULER_TOP = 37
const RULER_H = 40
const ROWS_TOP = RULER_TOP + RULER_H

interface Block { from: number; to: number; label: string; color: string; marks?: number[]; lit?: boolean }
interface Track { name: string; depth: number; fold?: "open" | "closed"; blocks?: Block[]; keys?: number[]; lit?: boolean }

function tracksFor(screen: SceneMockScreen): Track[] {
    const mageOpen = screen === "mage" || screen === "block" || screen === "staff"
    const clips: Block[] = [
        { from: 0, to: 12, label: "Idle", color: BLOCK.clip },
        { from: 12, to: 48, label: "Cast", color: BLOCK.clip, marks: [32], lit: screen === "block" },
        { from: 48, to: 72, label: "Idle", color: BLOCK.clip },
    ]
    const mage: Track[] = mageOpen
        ? [
            { name: "Mage", depth: 0, fold: "open", lit: screen === "mage" },
            { name: "Clips", depth: 1, blocks: clips, lit: screen === "block" },
            { name: "Place", depth: 1, keys: [0, 12, 48] },
            { name: "Staff", depth: 1, fold: "closed", keys: [30, 36], lit: screen === "staff" },
        ]
        : [{ name: "Mage", depth: 0, fold: "closed", blocks: clips, keys: [0, 12, 48] }]
    return [
        ...mage,
        { name: "Fireball", depth: 0, fold: "closed", blocks: [{ from: 32, to: 51, label: "Fireball: to Target dummy", color: BLOCK.effect }] },
        { name: "Hit burst", depth: 0, fold: "closed", blocks: [{ from: 51, to: 69, label: "Hit burst", color: BLOCK.effect }] },
        { name: "Scene", depth: 0, fold: "closed", lit: screen === "light", keys: [50, 53, 58] },
        { name: "Torch light", depth: 0, fold: "closed", keys: [2, 51, 69], lit: screen === "point" },
        { name: "Shot camera", depth: 0, fold: "closed", keys: [2, 36, 69] },
    ]
}

function Transport() {
    const colors = useColors()
    const spacing = useSpacing()
    const sizing = useSizing()
    const t = useTypography()
    const chip = (label: string, choice?: boolean) => (
        <View style={{ height: sizing.controlHeightSm, borderRadius: sizing.radiusSm, backgroundColor: colors.backgroundTertiary, flexDirection: "row", alignItems: "center", paddingLeft: spacing.sm, paddingRight: spacing.sm, gap: spacing.xs }}>
            <Text style={{ fontSize: t.fontSizeMd, color: colors.text }}>{label}</Text>
            {choice ? <Icon name="ui-chevron-down" size={sizing.iconSizeSm} color={colors.textSecondary} /> : null}
        </View>
    )
    // One look for every transport control: a square button, one icon size.
    const icon = (name: string, on?: boolean) => (
        <View style={{ width: sizing.controlHeight, height: sizing.controlHeight, borderRadius: sizing.radiusSm, backgroundColor: on ? colors.accentFill : colors.backgroundTertiary, alignItems: "center", justifyContent: "center" }}>
            <Icon name={name} size={sizing.iconSizeSm} color={on ? colors.accent : colors.text} />
        </View>
    )
    return (
        <View style={{ height: 36, flexDirection: "row", alignItems: "center", paddingLeft: spacing.sm, gap: spacing.xs }}>
            {icon("ui-skip-back")}
            {icon("ui-chevron-left")}
            {icon("ui-play")}
            {icon("ui-chevron-right")}
            {icon("ui-repeat", true)}
            <View style={{ width: spacing.sm }} />
            <Text style={{ fontSize: t.fontSizeMd, color: colors.text, fontFamily: "monospace" }}>f 32 / 72</Text>
            <Text style={{ fontSize: t.fontSizeMd, color: colors.textSecondary, fontFamily: "monospace", marginLeft: spacing.sm, marginRight: spacing.sm }}>1.07 s</Text>
            {chip("Speed 0.25x", true)}
            <View style={{ flex: 1 }} />
            {chip("Show: All", true)}
            <View style={{ width: spacing.xs }} />
        </View>
    )
}

function Timeline({ screen, right }: { screen: SceneMockScreen; right: number }) {
    const colors = useColors()
    const spacing = useSpacing()
    const sizing = useSizing()
    const t = useTypography()
    const width = SCENE_MOCK_WIDTH - right - spacing.md * 2
    const lane = width - NAME_W - spacing.md
    const x = (f: number) => NAME_W + (f / FRAMES) * lane
    const playhead = 32
    const loop = [12, 60]
    const tracks = tracksFor(screen)
    const events: Array<[number, string]> = [[32, "release"], [51, "hit"]]
    return (
        <View testID="scene-mock-timeline" style={{ position: "absolute", left: spacing.md, bottom: spacing.md, width, height: TIMELINE_H - spacing.md, backgroundColor: colors.backgroundSecondary, borderRadius: sizing.radiusMd, borderWidth: 1, borderColor: colors.border, overflow: "hidden" }}>
            <Transport />
            <View style={{ height: 1, backgroundColor: colors.border }} />
            {/* The ruler: frames; the loop range a band with handles; the events as flags you drag. */}
            <View style={{ position: "absolute", left: 0, right: 0, top: RULER_TOP, height: RULER_H }}>
                <View style={{ position: "absolute", left: x(loop[0]), width: x(loop[1]) - x(loop[0]), top: 0, height: 6, backgroundColor: colors.accentFill }} />
                <View style={{ position: "absolute", left: x(loop[0]) - 1, top: 0, width: 3, height: 12, backgroundColor: colors.accent }} />
                <View style={{ position: "absolute", left: x(loop[1]) - 2, top: 0, width: 3, height: 12, backgroundColor: colors.accent }} />
                {[0, 12, 24, 36, 48, 60, 72].map(f => (
                    <Text key={f} style={{ position: "absolute", left: x(f) + (f === FRAMES ? -18 : 5), top: 10, fontSize: t.fontSizeSm, color: colors.textSecondary }}>{`${f}`}</Text>
                ))}
                {events.map(([f, name]) => (
                    <View key={name} style={{ position: "absolute", left: x(f) - 1, top: 24, flexDirection: "row", alignItems: "center" }}>
                        <View style={{ width: 2, height: 14, backgroundColor: NOTE_FLAG }} />
                        <Text style={{ fontSize: t.fontSizeSm, fontWeight: t.fontWeightMedium, color: colors.text, marginLeft: 4 }}>{name}</Text>
                    </View>
                ))}
            </View>
            {tracks.map((track, i) => (
                <View key={`${track.name}${i}`} style={{ position: "absolute", left: 0, right: 0, top: ROWS_TOP + i * TRACK_H, height: TRACK_H, backgroundColor: track.lit ? colors.surfaceActive : undefined }}>
                    <View style={{ position: "absolute", left: spacing.sm + track.depth * 16, top: 5, flexDirection: "row", alignItems: "center", gap: 4 }}>
                        <View style={{ width: 14 }}>
                            {track.fold ? <Icon name={track.fold === "open" ? "ui-chevron-down" : "ui-chevron-right"} size={sizing.iconSizeSm} color={colors.textSecondary} /> : null}
                        </View>
                        <Text style={{ fontSize: t.fontSizeMd, color: track.lit ? colors.text : colors.textSecondary }}>{track.name}</Text>
                    </View>
                    {(track.blocks ?? []).map(b => (
                        <View key={`${b.label}${b.from}`} style={{ position: "absolute", left: x(b.from), width: x(b.to) - x(b.from) - 2, top: 3, height: TRACK_H - 6, borderRadius: sizing.radiusSm, backgroundColor: b.color, borderWidth: b.lit ? 2 : 0, borderColor: colors.text, justifyContent: "center", paddingLeft: spacing.sm, overflow: "hidden" }}>
                            <Text style={{ fontSize: t.fontSizeSm, fontWeight: t.fontWeightMedium, color: colors.text }}>{b.label}</Text>
                            {(b.marks ?? []).map(m => <View key={m} style={{ position: "absolute", left: x(m) - x(b.from) - 1, top: 0, bottom: 0, width: 2, backgroundColor: colors.text }} />)}
                        </View>
                    ))}
                    {(track.keys ?? []).map(k => <View key={k} style={{ position: "absolute", left: x(k) - 5, top: 8, width: 10, height: 10, backgroundColor: colors.text, transform: [{ rotate: "45deg" }] }} />)}
                </View>
            ))}
            <View style={{ position: "absolute", left: x(playhead) - 1, top: RULER_TOP, bottom: 0, width: 2, backgroundColor: colors.accent }} />
            {/* Rows past the bottom scroll; the bar shows where. */}
            <View style={{ position: "absolute", right: 3, top: ROWS_TOP + 4, width: 4, height: 120, borderRadius: 2, backgroundColor: colors.border }} />
        </View>
    )
}

// eslint-disable-next-line magerie/no-raw-hex-colors -- an event flag's colour, mock only
const NOTE_FLAG = "#e8c547"

/** Gizmos drawn over the view, in view pixels (the view is 1276 x 700). */
function Gizmos({ screen }: { screen: SceneMockScreen }) {
    const colors = useColors()
    const t = useTypography()
    const pill = (left: number, top: number, text: string) => (
        <View style={{ position: "absolute", left, top, paddingLeft: 8, paddingRight: 8, paddingTop: 4, paddingBottom: 6, borderRadius: 4, backgroundColor: "rgba(0,0,0,0.55)" }}>
            <Text style={{ fontSize: t.fontSizeMd, color: colors.text }}>{text}</Text>
        </View>
    )
    const axes = (left: number, top: number, ring: boolean) => (
        <View style={{ position: "absolute", left, top, width: 200, height: 200 }}>
            {ring ? <View style={{ position: "absolute", left: 40, top: 58, width: 120, height: 120, borderRadius: 60, borderWidth: 3, borderColor: "rgba(235,90,90,0.9)" }} /> : null}
            {ring ? <View style={{ position: "absolute", left: 55, top: 98, width: 90, height: 40, borderRadius: 20, borderWidth: 3, borderColor: "rgba(120,220,120,0.9)" }} /> : null}
            <View style={{ position: "absolute", left: 98, top: 20, width: 4, height: 100, backgroundColor: "rgba(120,220,120,0.95)" }} />
            <View style={{ position: "absolute", left: 100, top: 118, width: 110, height: 4, backgroundColor: "rgba(235,90,90,0.95)" }} />
            <View style={{ position: "absolute", left: 48, top: 118, width: 56, height: 4, backgroundColor: "rgba(90,140,235,0.95)", transform: [{ rotate: "-30deg" }] }} />
        </View>
    )
    return (
        <View style={{ ...FILL, pointerEvents: "none" }}>
            {/* The fireball at the staff's tip, mid-flight toward the dummy. */}
            <View style={{ position: "absolute", left: 640, top: 300, width: 30, height: 30, borderRadius: 15, backgroundColor: "rgba(255,150,60,0.95)", glow: { radius: 28, color: "rgba(255,120,40,0.9)" } }} />
            {pill(600, 250, "Fireball")}
            {pill(545, 236, "Mage")}
            {pill(720, 450, "Target dummy")}
            {screen === "mage" ? axes(505, 266, false) : null}
            {screen === "staff" ? axes(545, 200, true) : null}
            {screen === "light" ? (
                <View style={{ position: "absolute", left: 980, top: 70, width: 120, height: 120 }}>
                    <View style={{ position: "absolute", left: 40, top: 40, width: 40, height: 40, borderRadius: 20, borderWidth: 3, borderColor: "rgba(255,190,110,1)", backgroundColor: "rgba(255,190,110,0.35)" }} />
                    {pill(84, 44, "Sun")}
                </View>
            ) : null}
            <View style={{ position: "absolute", left: 300, top: 250, width: 90, height: 90 }}>
                <View style={{ position: "absolute", left: 33, top: 33, width: 24, height: 24, borderRadius: 12, backgroundColor: "rgba(255,138,61,1)" }} />
                {screen === "point" ? <View style={{ position: "absolute", left: 0, top: 0, width: 90, height: 90, borderRadius: 45, borderWidth: 2, borderColor: "rgba(255,138,61,0.9)" }} /> : null}
            </View>
            {pill(screen === "point" ? 260 : 290, screen === "point" ? 350 : 215, "Torch light")}
        </View>
    )
}

/** Callouts: the mock's own notes, in a colour the design never uses. */
function Notes({ screen }: { screen: SceneMockScreen }) {
    const t = useTypography()
    const notes: Record<SceneMockScreen, string[]> = {
        mage: [
            "1  Click an object: its few fields show at the right, nothing else",
            "2  The key mark keys that field at the playhead (blue: keyed)",
            "3  Frames along the ruler; drag a flag to move an event",
            "4  Rows fold per object; Show: All, Selected or Keyed",
        ],
        staff: [
            "1  Upright things turn about up: one angle",
            "2  Hung from a joint, or turned off upright: Turn opens to three",
            "3  The gizmo shows the rings for whatever Turn shows",
        ],
        block: [
            "1  Click a block: its settings in the same panel",
            "2  Drag to move, edges to trim, overlaps blend",
            "3  The loop range: the band on the ruler, drag its ends",
        ],
        light: [
            "1  The Scene row holds the sun, the sky, ambient and fog",
            "2  A preset sets them all; Look: as the game draws",
            "3  The flash is light keys on the timeline",
        ],
        point: [
            "1  Point and spot lights are objects, made with Add",
            "2  Drag the light to move it; drag its ring for its reach",
            "3  The view here is today's studio light (lights not built)",
        ],
    }
    return (
        <View style={{ ...FILL, pointerEvents: "none" }}>
            {notes[screen].map((text, i) => (
                <Text key={text} style={{ position: "absolute", left: 24, top: 76 + i * 32, fontSize: t.fontSizeXl, fontWeight: t.fontWeightSemibold, color: NOTE }}>{text}</Text>
            ))}
        </View>
    )
}
