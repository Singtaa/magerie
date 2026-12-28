// How the selected joint may turn, on the Skeleton editor's joint card
// (Build): Motion Ball or Hinge; a hinge's axis (X, Y or Z of the joint's
// frame, the Animate rings' colours) and its range; a ball's range on each
// axis. Each change is one jointMotion op (src/core/mesh/MeshJoints.cpp);
// a range field sends it when a drag ends or a typed number lands, showing
// the dragged value meanwhile.

import React, { useEffect, useState } from "react"
import { PropertyNumber, PropertyRow, PropertyValue, Text, View } from "../components"
import type { MenuItemOrSeparator, PropertyAnchor } from "../components"
import { useColors, useSpacing, useTypography } from "../theme"
import type { MeshJointInfo, MeshJointMotion, MeshOp } from "../magerie"

type Axis = "x" | "y" | "z"
type Range = [number, number, number]
const AXES: Axis[] = ["x", "y", "z"]
const FREE_MIN: Range = [-180, -180, -180]
const FREE_MAX: Range = [180, 180, 180]
// A new hinge stops at once: free all the way round it looks like no hinge
// So: a quarter turn one way, as a lamp's elbow bends.
const HINGE_MIN = 0
const HINGE_MAX = 90

/** The joint's motion as the rows show it: a free joint is a ball from -180 to 180. */
function shown(motion: MeshJointMotion | undefined): MeshJointMotion {
    return motion ?? { kind: "ball", min: FREE_MIN, max: FREE_MAX }
}

/** The op that makes the joint move as `m`. */
function motionOp(joint: number, m: MeshJointMotion): MeshOp {
    return m.kind === "hinge"
        ? { op: "jointMotion", joint, motion: "hinge", axis: m.axis, min: m.min, max: m.max }
        : { op: "jointMotion", joint, motion: "ball", min: m.min, max: m.max }
}

const degrees = (v: number) => `${Math.round(v)}°`
const parseDegrees = (text: string) => parseFloat(text.replace("°", ""))

export interface JointMotionRowsProps {
    joint: MeshJointInfo
    /** Runs the op; false when it was refused. */
    run: (op: MeshOp) => boolean
    /** Opens a menu at a value box. */
    openMenu: (items: MenuItemOrSeparator[], at: PropertyAnchor) => void
}

export function JointMotionRows({ joint, run, openMenu }: JointMotionRowsProps) {
    const colors = useColors()
    const spacing = useSpacing()
    const t = useTypography()
    const now = shown(joint.motion)
    // A drag's values before its commit.
    const [draft, setDraft] = useState<MeshJointMotion | null>(null)
    useEffect(() => setDraft(null), [joint.id, joint.motion])
    const m = draft ?? now
    const set = (next: MeshJointMotion, phase: "live" | "commit") => {
        if (phase === "live") {
            setDraft(next)
            return
        }
        setDraft(null)
        if (JSON.stringify(next) !== JSON.stringify(now)) run(motionOp(joint.id, next))
    }
    const range = (lo: number, hi: number, onLo: (v: number, p: "live" | "commit") => void, onHi: (v: number, p: "live" | "commit") => void, id: string) => (
        <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: spacing.xs }}>
            <PropertyNumber testID={`${id}-min`} value={lo} step={1} min={-180} max={hi} format={degrees} parse={parseDegrees} onChange={onLo} />
            <Text style={{ fontSize: t.fontSizeSm, color: colors.textSecondary }}>to</Text>
            <PropertyNumber testID={`${id}-max`} value={hi} step={1} min={lo} max={180} format={degrees} parse={parseDegrees} onChange={onHi} />
        </View>
    )
    const kindMenu = (at: PropertyAnchor) => openMenu([
        { label: "Ball", checked: m.kind === "ball", onSelect: () => set({ kind: "ball", min: FREE_MIN, max: FREE_MAX }, "commit") },
        { label: "Hinge", checked: m.kind === "hinge", onSelect: () => { if (m.kind !== "hinge") set({ kind: "hinge", axis: "x", min: HINGE_MIN, max: HINGE_MAX }, "commit") } },
    ], at)
    return (
        <View testID="skeleton-editor-motion" style={{ marginTop: spacing.sm }}>
            <PropertyRow label="Motion" keySlot={false} testID="skeleton-editor-motion-kind">
                <PropertyValue testID="skeleton-editor-motion-kind-value" text={m.kind === "hinge" ? "Hinge" : "Ball"} choice onPress={kindMenu} />
            </PropertyRow>
            {m.kind === "hinge" ? (
                <>
                    <PropertyRow label="Axis" keySlot={false} testID="skeleton-editor-motion-axis">
                        <PropertyValue testID="skeleton-editor-motion-axis-value" text={m.axis.toUpperCase()} choice onPress={at => openMenu(AXES.map(a => ({
                            label: a.toUpperCase(), checked: a === m.axis, onSelect: () => set({ ...m, axis: a }, "commit"),
                        })), at)} />
                    </PropertyRow>
                    <PropertyRow label="Range" keySlot={false} testID="skeleton-editor-motion-range">
                        {range(m.min, m.max, (v, p) => set({ ...m, min: Math.min(v, m.max) }, p), (v, p) => set({ ...m, max: Math.max(v, m.min) }, p), "skeleton-editor-motion-range")}
                    </PropertyRow>
                </>
            ) : AXES.map((a, k) => (
                <PropertyRow key={a} label={`${a.toUpperCase()} range`} keySlot={false} testID={`skeleton-editor-motion-${a}`}>
                    {range(m.min[k], m.max[k], (v, p) => {
                        const min = [...m.min] as Range
                        min[k] = Math.min(v, m.max[k])
                        set({ ...m, min }, p)
                    }, (v, p) => {
                        const max = [...m.max] as Range
                        max[k] = Math.max(v, m.min[k])
                        set({ ...m, max }, p)
                    }, `skeleton-editor-motion-${a}`)}
                </PropertyRow>
            ))}
        </View>
    )
}
