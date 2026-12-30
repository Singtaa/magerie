// The Effect editor over the board (docs/design/effect-node.md 3, the first
// cut): the 3D editors' backdrop and native viewport, which draws the
// editor's stage (effectStage.ts: a ground, a 1.8 m stand-in and the node's
// effect, the Scene's own draw and light), the parts in the hierarchy panel
// at the left, the picked part's properties on the property kit at the
// right, and at the preview's foot the test motions (Still, Moving), the
// light (Dusk by default) and the transport. Every edit is one undo step in
// the board's history. The board stays mounted under it.

import React, { useCallback, useEffect, useRef, useState } from "react"
import { Text, View, Pressable, Icon, useContextMenu, useOverlayFocus } from "../components"
import type { PropertyAnchor } from "../components"
import { useColors, useSizing, useSpacing, useTheme, useTypography } from "../theme"
import { useScope } from "../keybindings"
import type { MeshCamera, MeshViewElement, SceneLightPreset } from "../magerie"
import { effectForNode, onEffectChange } from "../effect"
import { HIERARCHY_PANEL_WIDTH } from "../editor3d"
import { useEffectKey } from "./effectKeys"
import { readEffect } from "./effectModel"
import type { EffectView } from "./effectModel"
import { createEffectStage, stageDistance } from "./effectStage"
import type { EffectStage, StageMotion } from "./effectStage"
import { EffectProperties } from "./EffectProperties"
import { EffectPartsPanel } from "./EffectPartsPanel"
import type { EffectEditorController, EffectEditorProps, EffectEditorSession } from "./types"

// eslint-disable-next-line magerie/no-raw-hex-colors -- the 3D editor's backdrop (3d-mesh.md 9.3): dark, lighter toward the horizon; no theme token for a 3D sky
const BACKDROP = { type: "linear" as const, angle: 90, colors: ["#1d1f22", "#33353a"] as [string, string] }
// eslint-disable-next-line magerie/no-raw-hex-colors -- the legibility shadow under text over the 3D view (TitleBar.tsx ICON_SHADOW)
const SHADOW = { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.6)" }
// eslint-disable-next-line magerie/no-raw-hex-colors -- a chip's fill over the 3D view, as the mock's (effect-editor-mock-content.tsx)
const CHIP_BACK = "rgba(0,0,0,0.45)"
const FILL = { position: "absolute" as const, left: 0, top: 0, right: 0, bottom: 0 }
/** The properties column (the mock's PROPS_W). */
const EFFECT_PROPERTIES_WIDTH = 340
const FPS = 30
const TICK_MS = 1000 / FPS
/** A side view a little above, the effect at a hand's height: a flight
 *  along +z crosses it. The distance is the least; a framing backs off until
 *  the motion's stage clears the panels (stageDistance). */
const CAMERA: MeshCamera = { yaw: 70, pitch: 10, distance: 7, fovY: 40, target: [0, 1, 0] }
/** Room kept between the framed stage and a panel, points. */
const CLEAR_MARGIN = 16

/** Turns the view to the stage's side and backs off until the motion's
 *  stage shows between the Parts and Properties panels, over the foot. */
function frameStage(view: MeshViewElement | null, motion: StageMotion): void {
    if (!view) return
    view.setCamera(CAMERA)
    const cam = view.paintCamera()
    const at = (id: string) => magerie.findElementByTestId(id)?.getScreenRect()
    const v = at("effect-editor-viewport"), parts = at("effect-editor-parts-dock"), props = at("effect-editor-properties-dock")
    const foot = at("effect-editor-foot")
    if (!cam || !v || !parts || !props || !foot) return
    const clear = {
        left: parts.x + parts.width - v.x + CLEAR_MARGIN,
        right: props.x - v.x - CLEAR_MARGIN,
        top: parts.y - v.y + CLEAR_MARGIN,
        bottom: foot.y - v.y - CLEAR_MARGIN,
    }
    if (clear.right <= clear.left || clear.bottom <= clear.top) return
    view.setCamera({ distance: stageDistance(cam, CAMERA.target, motion, clear, CAMERA.distance) })
}
const LIGHTS: Array<{ preset: SceneLightPreset; label: string }> = [
    { preset: "dusk", label: "Dusk" }, { preset: "night", label: "Night" }, { preset: "day", label: "Day" }, { preset: "studio", label: "Studio" },
]

export function EffectEditor({ editor }: EffectEditorProps) {
    if (!editor.session) return null
    return <OpenEffectEditor key={editor.session.nodeId} editor={editor} session={editor.session} />
}

/** The node's effect id and its model, read again on each change. */
function useEffectModel(nodeId: string): { effectId: string; model: EffectView | null; revision: number } {
    const [effectId] = useState(() => effectForNode(nodeId) ?? "")
    const [revision, setRevision] = useState(0)
    useEffect(() => onEffectChange(changed => {
        if (changed === nodeId || changed === "*") setRevision(r => r + 1)
    }), [nodeId])
    // Read again only when the effect's own revision moved (a preview time
    // moving is none); `revision` is what renders this to look.
    const read = useRef<{ at: number; model: EffectView | null }>({ at: -1, model: null })
    const at = effectId && revision >= 0 ? magerie.effect?.info(effectId)?.revision ?? 0 : 0
    if (read.current.at !== at) read.current = { at, model: effectId ? readEffect(effectId) : null }
    return { effectId, model: read.current.model, revision: at }
}

function OpenEffectEditor({ editor, session }: { editor: EffectEditorController; session: EffectEditorSession }) {
    const { nodeId } = session
    const theme = useTheme()
    const sizing = useSizing()
    const { effectId, model, revision } = useEffectModel(nodeId)
    const info = effectId && revision >= 0 ? magerie.effect?.info(effectId) : undefined
    const [stage, setStage] = useState<EffectStage | null>(null)
    const view = editor.viewRef

    useScope("edit:effect", true, { modal: true })
    useOverlayFocus("effect-editor-viewport")
    useEffectKey("effect.playPreview", () => editor.setPlaying(!editor.playing))
    const motionRef = useRef(editor.motion)
    motionRef.current = editor.motion
    useEffectKey("effect.frame", () => frameStage(view.current, motionRef.current), { when: () => !(view.current?.isNavigating() ?? false) })
    useEffectKey("effect.undo", editor.undo)
    useEffectKey("effect.redo", editor.redo)
    useEffectKey("effect.escape", () => {
        if ((view.current?.escape() ?? "none") === "none") editor.leave()
    })

    // The stage lives while the editor is open on the node.
    useEffect(() => {
        if (!effectId) return
        const s = createEffectStage(effectId)
        setStage(s)
        return () => s?.release()
    }, [effectId])
    // An edit: the stage takes the effect as it is now.
    const length = model?.length ?? 1
    useEffect(() => { stage?.refresh() }, [stage, model])
    useEffect(() => { stage?.setMotion(editor.motion, length) }, [stage, editor.motion, length])
    // Opening and each motion picked frame the stage, so a flight is seen whole.
    useEffect(() => { if (stage) frameStage(view.current, editor.motion) }, [stage, editor.motion, view])
    useEffect(() => { stage?.setLight(editor.light) }, [stage, editor.light])

    const top = sizing.titlebarHeight + theme.spacing.sm
    const footLift = theme.spacing.md
    return (
        <View testID="effect-editor" style={FILL}>
            <View testID="effect-editor-backdrop" style={{ ...FILL, backgroundGradient: BACKDROP }} />
            <View testID="effect-editor-views" style={FILL}>
                {stage ? (
                    <magerie-mesh-view
                        ref={view}
                        testID="effect-editor-viewport"
                        sceneId={stage.sceneId}
                        camera={CAMERA}
                        style={FILL}
                    />
                ) : (
                    <View testID="effect-editor-viewport" style={FILL} />
                )}
            </View>
            <View testID="effect-editor-parts-dock" style={{ position: "absolute", left: theme.spacing.md, top, width: HIERARCHY_PANEL_WIDTH, bottom: footLift + sizing.controlHeightSm + theme.spacing.md }}>
                <EffectPartsPanel nodeId={nodeId} model={model} part={editor.part} setPart={editor.setPart} getLog={editor.getLog} />
            </View>
            <View testID="effect-editor-properties-dock" style={{ position: "absolute", right: theme.spacing.md, top, width: EFFECT_PROPERTIES_WIDTH, bottom: theme.spacing.md }}>
                {model ? <EffectProperties nodeId={nodeId} model={model} part={editor.part} getLog={editor.getLog} textureInputs={info?.textures ?? 0} framesInputs={info?.frames ?? 0} /> : null}
            </View>
            <EffectFoot editor={editor} stage={stage} effectId={effectId} revision={revision} length={length} loop={model?.loop ?? true}
                left={theme.spacing.md * 2 + HIERARCHY_PANEL_WIDTH} bottom={footLift} />
        </View>
    )
}

function Chip({ label, on, testID, onPress, icon }: { label: string; on?: boolean; testID: string; onPress: (anchor: PropertyAnchor) => void; icon?: string }) {
    const colors = useColors()
    const spacing = useSpacing()
    const sizing = useSizing()
    const t = useTypography()
    return (
        <Pressable testID={testID}
            onPress={() => onPress(magerie.findElementByTestId(testID)?.getScreenRect() ?? { x: 0, y: 0, width: 0, height: 0 })}
            style={({ hovered }) => ({
                height: sizing.controlHeightSm, borderRadius: sizing.radiusSm, justifyContent: "center" as const, flexDirection: "row" as const,
                alignItems: "center" as const, gap: spacing.xs, paddingLeft: spacing.sm, paddingRight: spacing.sm,
                backgroundColor: on ? colors.accentFill : hovered ? colors.backgroundTertiary : CHIP_BACK,
            })}>
            {icon ? <Icon name={icon} size={sizing.iconSizeSm} color={colors.text} /> : null}
            <Text testID={`${testID}-label`} style={{ fontSize: t.fontSizeMd, color: colors.text }}>{label}</Text>
        </Pressable>
    )
}

/** The preview's foot: the motions, the light and the transport. The
 *  transport owns its clock, so a tick re-renders only the time it shows. */
function EffectFoot({ editor, stage, effectId, revision, length, loop, left, bottom }: {
    editor: EffectEditorController; stage: EffectStage | null; effectId: string; revision: number; length: number; loop: boolean; left: number; bottom: number
}) {
    const spacing = useSpacing()
    const { openContextMenu } = useContextMenu()
    const light = LIGHTS.find(l => l.preset === editor.light) ?? LIGHTS[0]
    return (
        <View testID="effect-editor-foot" style={{ position: "absolute", left, right: EFFECT_PROPERTIES_WIDTH + spacing.md * 2, bottom, flexDirection: "row", alignItems: "center", gap: spacing.xs }}>
            <Chip testID="effect-editor-motion-still" label="Still" on={editor.motion === "still"} onPress={() => editor.setMotion("still")} />
            <Chip testID="effect-editor-motion-moving" label="Moving" on={editor.motion === "moving"} onPress={() => editor.setMotion("moving")} />
            <View style={{ width: spacing.md }} />
            <Chip testID="effect-editor-light" label={light.label} icon="ui-chevron-down"
                onPress={a => openContextMenu(LIGHTS.map(l => ({ id: l.preset, label: l.label, checked: l.preset === editor.light, onSelect: () => editor.setLight(l.preset) })), { x: a.x, y: a.y - 4 }, { placement: "above" })} />
            <View style={{ width: spacing.md }} />
            <Transport editor={editor} stage={stage} effectId={effectId} revision={revision} length={length} loop={loop} />
        </View>
    )
}

/** Play or stop, and the time in the loop. Still plays on through the
 *  loop's seam (the stage's time runs on, as a Scene's does); Moving starts
 *  each loop's flight afresh; an effect that does not loop plays once. */
function Transport({ editor, stage, effectId, revision, length, loop }: {
    editor: EffectEditorController; stage: EffectStage | null; effectId: string; revision: number; length: number; loop: boolean
}) {
    const colors = useColors()
    const t = useTypography()
    const [shown, setShown] = useState({ time: 0, count: 0 })
    const clock = useRef(0)
    const live = useRef({ length, loop, motion: editor.motion, effectId })
    live.current = { length, loop, motion: editor.motion, effectId }
    /** Sets the stage's time from the clock; `readout` shows it too. */
    const place = useCallback((s: EffectStage, readout: boolean) => {
        const { length: len, loop: loops, motion, effectId: id } = live.current
        const inLoop = loops ? clock.current % len : Math.min(clock.current, len)
        s.setTime(motion === "moving" || !loops ? inLoop : clock.current)
        if (readout) setShown({ time: inLoop, count: magerie.effect?.particles(id, inLoop, motion)?.count ?? 0 })
        return inLoop
    }, [])
    // A new motion starts the clock again.
    const motionRef = useRef(editor.motion)
    useEffect(() => {
        if (!stage) return
        if (motionRef.current !== editor.motion) {
            motionRef.current = editor.motion
            clock.current = 0
        }
        place(stage, true)
        if (!editor.playing) return
        let ticks = 0
        let last = Date.now()
        const timer = setInterval(function effectEditorTick() {
            const now = Date.now()
            clock.current += Math.min(0.1, (now - last) / 1000)
            last = now
            // The readout a few times a second.
            place(stage, ++ticks % 6 === 0)
        }, TICK_MS)
        return () => clearInterval(timer)
    }, [stage, editor.playing, editor.motion, place])
    // An edit (or its undo) while stopped: the readout counts the effect as
    // it is now, at the same time. Playing, the next tick does.
    useEffect(() => {
        if (stage && !editor.playing) place(stage, true)
    }, [stage, revision, editor.playing, place])
    /** Stops, then steps `frames` frames (from the start when `fromStart`). */
    const step = useCallback((frames: number, fromStart = false) => {
        editor.setPlaying(false)
        const at = fromStart ? 0 : Math.round(clock.current * FPS)
        clock.current = Math.max(0, at + frames) / FPS
        if (stage) place(stage, true)
    }, [editor, stage, place])
    useEffectKey("effect.start", () => step(0, true))
    useEffectKey("effect.stepBack", () => step(-1))
    useEffectKey("effect.stepForward", () => step(1))
    return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Chip testID="effect-editor-play" label={editor.playing ? "Stop" : "Play"} icon={editor.playing ? "ui-pause" : "ui-play"}
                onPress={() => editor.setPlaying(!editor.playing)} />
            <Text testID="effect-editor-time" style={{ fontSize: t.fontSizeMd, color: colors.text, textShadow: SHADOW, fontFamily: "monospace" }}>
                {`${shown.time.toFixed(2)} / ${length.toFixed(2)} s`}
            </Text>
            <Text testID="effect-editor-count" style={{ fontSize: t.fontSizeMd, color: colors.textSecondary, textShadow: SHADOW }}>
                {`${shown.count} particles`}
            </Text>
        </View>
    )
}
