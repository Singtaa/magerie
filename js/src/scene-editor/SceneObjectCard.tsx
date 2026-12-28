// The picked object's card under the Hierarchy (Scene editing,
// pieces 3 and 4; the Scene editor mock's properties card): its name and
// kind, and the few things a person does to it here, each one undo step
// through runSceneOps (the Action Bar can bind it). Hang from: None, or a
// body (a mesh object with a rig) or one of its joints by name under its
// limb (Animate's limbs: "Right Arm", then "Right hand"; Face, Props and
// Other Joints one row each, both sides in it), one `parent` op; a
// joint picked, the object sits at it (its place there nothing) and
// follows its clip.
// Play: a mesh object with clips picks one, and a clip block lands at the
// playhead on its row in the timeline. Fire (an effect): a Fire block at
// the playhead; the effect is held until it, plays once from it and lets
// go of what it hangs from there.

import React, { useCallback } from "react"
import { PropertyCard, PropertyRow, PropertySection, PropertyValue, useContextMenu } from "../components"
import type { PropertyAnchor } from "../components"
import type { ActionLog } from "../actions"
import type { MenuItem, MenuItemOrSeparator } from "../components"
import type { SceneObjectRow, SceneOp } from "../magerie"
import { controlDefaultsOf, jointsByLimb, limbLabel, plainJointName } from "../mesh"
import type { Limb } from "../mesh"
import { runSceneOps } from "./sceneCommands"
import { playheadFrame, sceneFps } from "./sceneTimeline"

const KIND_WORD: Record<SceneObjectRow["kind"], string> = { folder: "Folder", mesh: "Mesh", set: "Instances", effect: "Effect", light: "Light" }

export interface SceneObjectCardProps {
    nodeId: string
    sceneId: string
    object: SceneObjectRow
    /** Every object of the scene: the parent's name and the bodies. */
    objects: readonly SceneObjectRow[]
    getLog: () => ActionLog | null
}

const SEP = { separator: true as const }

/** What Hang from says: "None" (no parent, or only its folder), the body's
 *  name, or its joint: "Left hand" in a scene of one body ("hangs from
 *  Left hand"), "Caster · Left hand" where two bodies have one. */
function hangText(object: SceneObjectRow, objects: readonly SceneObjectRow[]): string {
    const parent = object.parent === null ? undefined : objects.find(r => r.id === object.parent)
    if (!parent || parent.kind === "folder") return "None"
    const name = parent.name || `Object ${parent.id}`
    if (!object.joint) return name
    const joint = plainJointName(object.joint)
    const bodies = objects.filter(r => r.kind === "mesh" && r.id !== object.id && (r.joints?.length ?? 0) > 0)
    return bodies.length > 1 ? `${name} · ${joint}` : joint
}

/** Groups listed as one row, their sides inside it (left, right, then the
 *  middle): a hand is picked by side, a face joint by name. */
const ONE_ROW: ReadonlySet<Limb["group"]> = new Set(["face", "props", "extras"])

/** A body's joints under its limbs, as Animate folds them: the rig's
 *  controls (stored, else its template's) say each joint's limb. Face,
 *  Props and Other Joints are one row each. */
function bodyLimbs(sceneId: string, body: SceneObjectRow): Array<{ limb: Limb; joints: string[] }> {
    const bare = magerie.scene?.rig(sceneId, body.id) ?? null
    if (!bare) return []
    const defaults = controlDefaultsOf(bare.settings, bare.joints.map(j => j.name))
    const rig = defaults.length > 0 ? magerie.scene!.rig(sceneId, body.id, defaults) ?? bare : bare
    const out: Array<{ limb: Limb; joints: string[] }> = []
    for (const g of jointsByLimb(rig.joints, rig.controls)) {
        const names = g.joints.map(j => j.name)
        const last = out[out.length - 1]
        if (!ONE_ROW.has(g.limb.group)) out.push({ limb: g.limb, joints: names })
        else if (last && last.limb.group === g.limb.group) last.joints.push(...names)
        else out.push({ limb: { group: g.limb.group, side: "centre" }, joints: names })
    }
    return out
}

export function SceneObjectCard({ nodeId, sceneId, object, objects, getLog }: SceneObjectCardProps) {
    const { openContextMenu } = useContextMenu()
    const clips = object.clips ?? []
    const hang = hangText(object, objects)
    const hangOn = useCallback((a: PropertyAnchor) => {
        const run = (op: SceneOp) => runSceneOps(getLog(), nodeId, [op])
        const parent = objects.find(r => r.id === object.parent)
        const free = !parent || parent.kind === "folder"
        const items: MenuItemOrSeparator[] = [
            // Already free (or only in its folder): nothing to do.
            { label: "None", checked: free, onSelect: () => { if (!free) run({ op: "parent", object: object.id, hangsFrom: null }) } },
        ]
        const bodies = objects.filter(r => r.kind === "mesh" && r.id !== object.id && (r.joints?.length ?? 0) > 0)
        for (const body of bodies) {
            const name = body.name || `Object ${body.id}`
            const here = object.parent === body.id
            items.push(SEP, { label: name, checked: here && !object.joint, onSelect: () => run({ op: "parent", object: object.id, hangsFrom: body.id }) })
            // A limb a submenu, its joints in it: "Right Arm", then "Right
            // hand". With two bodies the limb says whose.
            for (const { limb, joints } of bodyLimbs(sceneId, body)) {
                const rows: MenuItem[] = joints.map(j => ({
                    label: plainJointName(j),
                    checked: here && object.joint === j,
                    // A joint picked: it sits there (in the palm).
                    onSelect: () => run({ op: "parent", object: object.id, hangsFrom: body.id, joint: j, sit: true }),
                }))
                items.push({ label: bodies.length > 1 ? `${name} · ${limbLabel(limb)}` : limbLabel(limb), submenu: rows })
            }
        }
        openContextMenu(items, { x: a.x, y: a.y + a.height })
    }, [openContextMenu, objects, object.id, object.parent, object.joint, nodeId, sceneId, getLog])
    const play = useCallback((a: PropertyAnchor) => {
        openContextMenu(clips.map(c => ({
            label: c.name,
            onSelect: () => {
                const at = playheadFrame(sceneId)
                if (at === null) return
                runSceneOps(getLog(), nodeId, [{ op: "play", object: object.id, clip: c.name, at }])
            },
        })), { x: a.x, y: a.y + a.height })
    }, [openContextMenu, clips, sceneId, nodeId, object.id, getLog])
    const fps = sceneId ? sceneFps(sceneId) : 30
    const fireText = object.fire === undefined ? "Not Fired" : `At f ${Math.round(object.fire * fps)}`
    const fire = useCallback((a: PropertyAnchor) => {
        const run = (at: number | null) => runSceneOps(getLog(), nodeId, [{ op: "fire", object: object.id, at }])
        openContextMenu([
            { label: "Fire at the Playhead", onSelect: () => { const at = playheadFrame(sceneId); if (at !== null) run(at) } },
            { label: "Not Fired", checked: object.fire === undefined, onSelect: () => { if (object.fire !== undefined) run(null) } },
        ], { x: a.x, y: a.y + a.height })
    }, [openContextMenu, sceneId, nodeId, object.id, object.fire, getLog])
    return (
        <PropertyCard testID="scene-object-card" title={object.name || `Object ${object.id}`} type={KIND_WORD[object.kind]}>
            <PropertySection title="Place" />
            <PropertyRow keySlot={false} label="Hang from" testID="scene-object-hang">
                <PropertyValue testID="scene-object-hang-value" text={hang} choice onPress={hangOn} />
            </PropertyRow>
            {object.kind === "effect" && (
                <>
                    <PropertySection title="Time" />
                    <PropertyRow keySlot={false} label="Fire" testID="scene-object-fire">
                        <PropertyValue testID="scene-object-fire-value" text={fireText} choice onPress={fire} />
                    </PropertyRow>
                </>
            )}
            {clips.length > 0 && (
                <>
                    <PropertySection title="Time" />
                    <PropertyRow keySlot={false} label="Play" testID="scene-object-play">
                        <PropertyValue testID="scene-object-play-value" text="At the playhead" choice onPress={play} />
                    </PropertyRow>
                </>
            )}
        </PropertyCard>
    )
}
