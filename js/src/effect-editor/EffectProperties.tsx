// The picked part's properties on the property kit (effect-node.md 3 and 4,
// the first cut's fields), and the effect's own length and loop above them.
// Numbers drag and type (PropertyNumber), a range is two of them, low and
// high; colours are the board's colour row (NodeColorEditor), the ramps
// over life the board's own controls: colour and alpha the Gradient node's
// stops, a number the Animation Curve's points. A drag is live values and
// one undo step at its end (effectDragStep); a choice or a typed value one
// step (effectOpStep).

import React, { useCallback } from "react"
import { View, ScrollView, Pressable, Icon, PropertyCard, PropertyRow, PropertySection, PropertyValue, PropertyNumber, PropertyPercent, PropertySwitch, NodeColorEditor, useContextMenu } from "../components"
import { Tooltip } from "../tooltip"
import type { PropertyAnchor } from "../components"
import { useColors, useSizing, useTheme } from "../theme"
import { GradientStopsEditor, CurvePointsEditor, effectDragStep, effectOpStep } from "../node-graph"
import type { EffectOp, EffectPart, EffectTexture } from "../magerie"
import type { ActionLog } from "../actions"
import type { ChangePhase } from "../utils"
import type { EffectPartKey } from "./types"
import type { EffectRange, EffectView, EmitterView } from "./effectModel"
import { colourStops, curvePoints, pointsRamp, rgbHex, startColour, stopsRamp } from "./effectModel"

/** The edit hooks the rows share: an op as a drag's value or as one step. */
interface Edit {
    drag: (op: EffectOp, phase: ChangePhase | undefined, label: string) => void
    step: (op: EffectOp, label: string) => void
}

const SHAPES: Array<{ kind: EmitterView["shape"]["kind"]; label: string }> = [
    { kind: "point", label: "Point" }, { kind: "sphere", label: "Sphere" }, { kind: "cone", label: "Cone" },
]

const seconds = (v: number) => `${v.toFixed(2)} s`
const metres = (v: number) => `${v.toFixed(2)} m`
const signed = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}`

function hexToRgb01(hex: string): [number, number, number] {
    const h = hex.replace("#", "")
    const n = parseInt(h.slice(0, 6), 16)
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

export interface EffectPropertiesProps {
    nodeId: string
    model: EffectView
    part: EffectPartKey | null
    getLog: () => ActionLog | null
    /** The node's Texture and Frames inputs, each up to its last wired one. */
    textureInputs: number
    framesInputs: number
}

/** A part's picture as a menu key ("dot", "noise", "flame", "1" to "8" a
 *  Texture input, "f1" to "f4" a Frames input), and back. */
const textureKey = (t: EffectTexture) => (typeof t === "object" ? `f${t.frames}` : String(t))
const keyTexture = (k: string): EffectTexture =>
    k === "dot" || k === "noise" || k === "flame" ? k : k.startsWith("f") ? { frames: Number(k.slice(1)) } : Number(k)

/** The pictures a part can pick: the dot, the noise, the built-in flame
 *  frames, and each Texture and Frames input shown (an unwired one says so;
 *  it draws as the dot). */
function textureChoices(textures: number, frames: number, picked: EffectTexture): Array<{ kind: string; label: string }> {
    const choices = [{ kind: "dot", label: "Soft dot" }, { kind: "noise", label: "Noise" }, { kind: "flame", label: "Flame" }]
    const lastTexture = Math.max(1, textures, typeof picked === "number" ? picked : 0)
    for (let k = 1; k <= lastTexture; k++) choices.push({ kind: String(k), label: k <= textures ? `Texture ${k}` : `Texture ${k} (not wired)` })
    const lastFrames = Math.max(1, frames, typeof picked === "object" ? picked.frames : 0)
    for (let k = 1; k <= lastFrames; k++) choices.push({ kind: `f${k}`, label: k <= frames ? `Frames ${k}` : `Frames ${k} (not wired)` })
    return choices
}

export function EffectProperties({ nodeId, model, part, getLog, textureInputs, framesInputs }: EffectPropertiesProps) {
    const theme = useTheme()
    const edit: Edit = {
        drag: (op, phase, label) => { effectDragStep(getLog(), nodeId, op, phase, label) },
        step: (op, label) => { effectOpStep(getLog(), nodeId, op, label) },
    }
    const emitter = part?.kind === "emitter" ? model.emitters[part.index] : undefined
    return (
        <View testID="effect-editor-properties-column" style={{ flex: 1, gap: theme.spacing.sm }}>
            <PropertyCard title={model.name || "Effect"} type="Effect" testID="effect-editor-effect-card">
                <PropertyRow label="Length" testID="effect-prop-length">
                    <PropertyNumber testID="effect-prop-length-value" value={model.length} step={0.05} min={0.1} max={10} format={seconds} parse={parseFloat}
                        onChange={(v, phase) => edit.drag({ op: "set", field: "length", value: v }, phase, "Length")} />
                </PropertyRow>
                <PropertySwitch label="Loop" value={model.loop} testID="effect-prop-loop"
                    onChange={v => edit.step({ op: "set", field: "loop", value: v }, v ? "Loop on" : "Loop off")} />
            </PropertyCard>
            {emitter && part?.kind === "emitter"
                ? <EmitterCard key={`e${part.index}`} emitter={emitter} part={part.index} length={model.length} edit={edit} textureInputs={textureInputs} framesInputs={framesInputs} />
                : part?.kind === "light" ? <LightCard model={model} edit={edit} /> : null}
        </View>
    )
}

function NumberRow({ label, value, step, min, max, format, testID, onChange }: {
    label: string; value: number; step: number; min?: number; max?: number; format?: (v: number) => string; testID: string
    onChange: (v: number, phase: ChangePhase) => void
}) {
    return (
        <PropertyRow label={label} testID={testID}>
            <PropertyNumber testID={`${testID}-value`} value={value} step={step} min={min} max={max} format={format} parse={parseFloat} onChange={onChange} />
        </PropertyRow>
    )
}

/** A range: the low and the high a particle picks between. */
function RangeRow({ label, value, step, min, max, format, testID, onChange }: {
    label: string; value: EffectRange; step: number; min?: number; max?: number; format?: (v: number) => string; testID: string
    onChange: (v: EffectRange, phase: ChangePhase) => void
}) {
    const theme = useTheme()
    const [lo, hi] = value
    return (
        <PropertyRow label={label} testID={testID}>
            <View style={{ flex: 1, flexDirection: "row", gap: theme.spacing.xs }}>
                <PropertyNumber testID={`${testID}-low`} value={lo} step={step} min={min} max={max} format={format} parse={parseFloat}
                    onChange={(v, phase) => onChange([v, Math.max(v, hi)], phase)} />
                <PropertyNumber testID={`${testID}-high`} value={hi} step={step} min={min} max={max} format={format} parse={parseFloat}
                    onChange={(v, phase) => onChange([Math.min(lo, v), v], phase)} />
            </View>
        </PropertyRow>
    )
}

function ChoiceRow<T extends string>({ label, value, choices, testID, onPick }: {
    label: string; value: T; choices: Array<{ kind: T; label: string }>; testID: string; onPick: (v: T) => void
}) {
    const { openContextMenu } = useContextMenu()
    const open = useCallback((a: PropertyAnchor) => {
        openContextMenu(choices.map(c => ({ id: c.kind, label: c.label, checked: c.kind === value, onSelect: () => { if (c.kind !== value) onPick(c.kind) } })),
            { x: a.x, y: a.y + a.height })
    }, [openContextMenu, choices, value, onPick])
    return (
        <PropertyRow label={label} testID={testID}>
            <PropertyValue testID={`${testID}-value`} text={choices.find(c => c.kind === value)?.label ?? value} choice onPress={open} />
        </PropertyRow>
    )
}

function ColourRow({ label, value, testID, onChange }: { label: string; value: [number, number, number]; testID: string; onChange: (rgb: [number, number, number], phase: ChangePhase | undefined) => void }) {
    return (
        <PropertyRow label={label} testID={testID}>
            <NodeColorEditor value={rgbHex(value[0], value[1], value[2])} testIDPrefix={`${testID}-colour`} swatchTestID={`${testID}-swatch`}
                onChange={(hex, phase) => onChange(hexToRgb01(hex), phase)} />
        </PropertyRow>
    )
}

/** The part's bursts: each a time in the effect's loop and a count born
 *  at once, in their own rows, with Add Burst below. The whole list is one
 *  field, so each edit is one step (a drag one step at its end). */
function BurstRows({ bursts, length, edit, set }: {
    bursts: Array<[number, number]>; length: number; edit: Edit; set: (field: string, value: unknown) => EffectOp
}) {
    const theme = useTheme()
    const colors = useColors()
    const sizing = useSizing()
    const put = (i: number, b: [number, number] | null) => bursts.flatMap((x, k) => (k !== i ? [x] : b ? [b] : []))
    const add = () => {
        const at = bursts.length === 0 ? 0 : Math.min(length, Math.max(...bursts.map(b => b[0])) + 0.1)
        edit.step(set("bursts", [...bursts, [Math.round(at * 100) / 100, 10]]), "Add burst")
    }
    return (
        <>
            <PropertySection title="Bursts" />
            {bursts.map(([at, count], i) => (
                <PropertyRow key={i} label={`Burst ${i + 1}`} testID={`effect-prop-burst-${i}`} keySlot={false}>
                    <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: theme.spacing.xs }}>
                        <PropertyNumber testID={`effect-prop-burst-${i}-at`} value={at} step={0.01} min={0} max={length} format={seconds} parse={parseFloat}
                            onChange={(v, phase) => edit.drag(set("bursts", put(i, [v, count])), phase, "Burst time")} />
                        <PropertyNumber testID={`effect-prop-burst-${i}-count`} value={count} step={1} min={1} max={20000} format={v => `x${Math.round(v)}`}
                            parse={t => parseFloat(t.replace(/^x/i, ""))}
                            onChange={(v, phase) => edit.drag(set("bursts", put(i, [at, Math.max(1, Math.round(v))])), phase, "Burst count")} />
                        <Tooltip id="effect.burst.remove">
                            <Pressable testID={`effect-prop-burst-${i}-remove`} onPress={() => edit.step(set("bursts", put(i, null)), "Remove burst")}
                                style={({ hovered }) => ({ width: sizing.controlHeight, height: sizing.controlHeight, alignItems: "center" as const, justifyContent: "center" as const,
                                                           borderRadius: sizing.radiusSm, backgroundColor: hovered ? colors.surfaceHover : "transparent" })}>
                                <Icon name="ui-trash" size={sizing.iconSizeSm} color={colors.textSecondary} />
                            </Pressable>
                        </Tooltip>
                    </View>
                </PropertyRow>
            ))}
            <PropertyRow label={bursts.length === 0 ? "None" : ""} testID="effect-prop-burst-add-row">
                <PropertyValue testID="effect-prop-burst-add" text="Add Burst" onPress={add} />
            </PropertyRow>
        </>
    )
}

/** A ramp over a particle's life, under its own label, the card's width. */
function RampBlock({ children }: { children: React.ReactNode }) {
    const theme = useTheme()
    return <View style={{ paddingTop: theme.spacing.xs, paddingBottom: theme.spacing.sm }}>{children}</View>
}

function EmitterCard({ emitter: e, part, length, edit, textureInputs, framesInputs }: {
    emitter: EmitterView; part: number; length: number; edit: Edit; textureInputs: number; framesInputs: number
}) {
    const at = part as EffectPart
    const set = (field: string, value: unknown): EffectOp => ({ op: "set", part: at, field: field as never, value })
    const sizeTop = Math.max(2, Math.ceil(Math.max(...e.life.size.map(p => p[1]), 1) * 1.25))
    const speedTop = Math.max(2, Math.ceil(Math.max(...e.life.speed.map(p => p[1]), 1) * 1.25))
    const c = startColour(e)
    return (
        <PropertyCard title={e.name} type="Emitter" fill testID="effect-editor-properties">
            <ScrollView testID="effect-editor-properties-scroll" style={{ flex: 1, overflow: "hidden" }}>
                <PropertySection title="Emission" />
                <NumberRow label="Rate" testID="effect-prop-rate" value={e.rate} step={1} min={0} max={2000} format={v => `${Math.round(v)} / s`}
                    onChange={(v, phase) => edit.drag(set("rate", Math.round(v)), phase, "Rate")} />
                <NumberRow label="Max" testID="effect-prop-max" value={e.max} step={10} min={1} max={20000} format={v => `${Math.round(v)}`}
                    onChange={(v, phase) => edit.drag(set("max", Math.round(v)), phase, "Max")} />
                <BurstRows bursts={e.bursts} length={length} edit={edit} set={set} />
                <PropertySection title="Shape" />
                <ChoiceRow label="Shape" testID="effect-prop-shape" value={e.shape.kind} choices={SHAPES} onPick={v => edit.step(set("shape", v), "Shape")} />
                {e.shape.kind !== "point" ? (
                    <NumberRow label="Size" testID="effect-prop-shape-size" value={e.shape.size} step={0.01} min={0} max={20} format={metres}
                        onChange={(v, phase) => edit.drag(set("shape.size", v), phase, "Shape size")} />
                ) : null}
                {e.shape.kind === "cone" ? (
                    <NumberRow label="Angle" testID="effect-prop-angle" value={e.shape.angle} step={1} min={0} max={180} format={v => `${Math.round(v)}°`}
                        onChange={(v, phase) => edit.drag(set("shape.angle", v), phase, "Angle")} />
                ) : null}
                <PropertySection title="Start" />
                <RangeRow label="Lifetime" testID="effect-prop-life" value={e.start.life} step={0.01} min={0.02} max={20} format={seconds}
                    onChange={(v, phase) => edit.drag(set("start.life", v), phase, "Lifetime")} />
                <RangeRow label="Speed" testID="effect-prop-speed" value={e.start.speed} step={0.05} min={-50} max={50} format={v => `${v.toFixed(2)} m/s`}
                    onChange={(v, phase) => edit.drag(set("start.speed", v), phase, "Speed")} />
                <RangeRow label="Size" testID="effect-prop-size" value={e.start.size} step={0.01} min={0} max={20} format={metres}
                    onChange={(v, phase) => edit.drag(set("start.size", v), phase, "Size")} />
                <RangeRow label="Spin" testID="effect-prop-spin" value={e.start.spin} step={1} min={-3600} max={3600} format={v => `${Math.round(v)}°/s`}
                    onChange={(v, phase) => edit.drag(set("start.spin", v), phase, "Spin")} />
                <ColourRow label="Colour" testID="effect-prop-colour" value={[c[0], c[1], c[2]]}
                    onChange={(rgb, phase) => edit.drag(set("start.colour", [rgb[0], rgb[1], rgb[2], c[3]]), phase, "Colour")} />
                <PropertySection title="Over lifetime" />
                <RampBlock>
                    <View testID="effect-prop-colour-ramp">
                        <GradientStopsEditor label="Colour and alpha" value={colourStops(e.life.colour)} alpha maxStops={8}
                            onChange={(stops, phase) => edit.drag(set("life.colour", stopsRamp(stops)), phase, "Colour over life")} />
                    </View>
                </RampBlock>
                <RampBlock>
                    <CurvePointsEditor label="Size" testID="effect-prop-size-ramp" value={curvePoints(e.life.size)} duration={1} vMin={0} vMax={sizeTop}
                        onChange={(points, phase) => edit.drag(set("life.size", pointsRamp(points)), phase, "Size over life")} />
                </RampBlock>
                <RampBlock>
                    <CurvePointsEditor label="Speed" testID="effect-prop-speed-ramp" value={curvePoints(e.life.speed)} duration={1} vMin={0} vMax={speedTop}
                        onChange={(points, phase) => edit.drag(set("life.speed", pointsRamp(points)), phase, "Speed over life")} />
                </RampBlock>
                <RampBlock>
                    <CurvePointsEditor label="Erosion" testID="effect-prop-erosion-ramp" value={curvePoints(e.life.erosion, 0)} duration={1} vMin={0} vMax={1}
                        onChange={(points, phase) => edit.drag(set("life.erosion", pointsRamp(points, 1)), phase, "Erosion over life")} />
                </RampBlock>
                <PropertySection title="Forces" />
                <NumberRow label="Gravity" testID="effect-prop-gravity" value={e.gravity} step={0.1} min={-50} max={50} format={signed}
                    onChange={(v, phase) => edit.drag(set("gravity", v), phase, "Gravity")} />
                <PropertySection title="Look" />
                <ChoiceRow label="Blend" testID="effect-prop-blend" value={e.blend}
                    choices={[{ kind: "additive", label: "Additive" }, { kind: "alpha", label: "Alpha" }]} onPick={v => edit.step(set("blend", v), "Blend")} />
                <ChoiceRow label="Texture" testID="effect-prop-texture" value={textureKey(e.texture)} choices={textureChoices(textureInputs, framesInputs, e.texture)}
                    onPick={v => edit.step(set("texture", keyTexture(v)), "Texture")} />
                <PropertyRow label="Softness" testID="effect-prop-softness">
                    <PropertyPercent testID="effect-prop-softness-value" value={e.softness} onChange={(v, phase) => edit.drag(set("softness", v), phase, "Softness")} />
                </PropertyRow>
                <ChoiceRow label="Space" testID="effect-prop-space" value={e.space}
                    choices={[{ kind: "world", label: "World" }, { kind: "local", label: "Local" }]} onPick={v => edit.step(set("space", v), "Space")} />
                <NumberRow label="Stretch" testID="effect-prop-stretch" value={e.stretch} step={0.005} min={0} max={1} format={seconds}
                    onChange={(v, phase) => edit.drag(set("stretch", v), phase, "Stretch")} />
            </ScrollView>
        </PropertyCard>
    )
}

function LightCard({ model, edit }: { model: EffectView; edit: Edit }) {
    const l = model.light
    const set = (field: "light.colour" | "light.strength" | "light.reach" | "light.flicker", value: unknown): EffectOp => ({ op: "set", field, value })
    return (
        <PropertyCard title="Light" type="Light" fill testID="effect-editor-properties">
            <ColourRow label="Colour" testID="effect-prop-light-colour" value={l.colour}
                onChange={(rgb, phase) => edit.drag(set("light.colour", rgb), phase, "Light colour")} />
            <NumberRow label="Strength" testID="effect-prop-light-strength" value={l.strength} step={0.1} min={0} max={20}
                onChange={(v, phase) => edit.drag(set("light.strength", v), phase, "Light strength")} />
            <NumberRow label="Reach" testID="effect-prop-light-reach" value={l.reach} step={0.1} min={0.1} max={50} format={metres}
                onChange={(v, phase) => edit.drag(set("light.reach", v), phase, "Light reach")} />
            <PropertyRow label="Flicker" testID="effect-prop-light-flicker">
                <PropertyPercent testID="effect-prop-light-flicker-value" value={l.flicker} onChange={(v, phase) => edit.drag(set("light.flicker", v), phase, "Flicker")} />
            </PropertyRow>
        </PropertyCard>
    )
}
