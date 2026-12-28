// A rig's limbs as a person reads them: "Left Arm", "Body", "Right Hand".
// A joint's or control's limb is a control's own group and side; a joint's
// is the control that drives it (its FK circle first, else a limb's IK
// chain), else Other Joints on the joint's side. Animate's timeline folds
// its rows by these (mesh-editor/skeletonTimeline.ts), and the Scene card's
// Hang from lists a body's joints under them (scene-editor/SceneObjectCard).

import type { MeshControlGroup, MeshControlInfo } from "../magerie"
import type { Limb, LimbSide, LimbTarget } from "./types"

const GROUPS: MeshControlGroup[] = ["body", "arms", "legs", "hands", "face", "props", "extras"]
const GROUP_WORD: Record<MeshControlGroup, string> = { body: "Body", arms: "Arm", legs: "Leg", hands: "Hand", face: "Face", props: "Props", extras: "Other Joints" }
const SIDE_ORDER: LimbSide[] = ["left", "right", "centre"]
const SIDE_CODE: Record<LimbSide, string> = { left: "L", right: "R", centre: "C" }
const SIDE_WORD: Record<LimbSide, string> = { left: "Left ", right: "Right ", centre: "" }

/** The limb `target` belongs to; `jointSide` places a joint no control drives. */
export function limbOf(controls: readonly MeshControlInfo[], target: LimbTarget, jointSide: LimbSide): Limb {
    if ("control" in target) {
        const c = controls.find(x => x.name === target.control)
        return c ? { group: c.group, side: c.side } : { group: "extras", side: "centre" }
    }
    const c = controls.find(x => x.kind === "fk" && x.drives[0] === target.joint) ?? controls.find(x => x.drives.includes(target.joint))
    return c ? { group: c.group, side: c.side } : { group: "extras", side: jointSide }
}

/** "Left Arm", "Body", "Right Other Joints". */
export function limbLabel(limb: Limb): string {
    return `${SIDE_WORD[limb.side]}${GROUP_WORD[limb.group]}`
}

/** A stable id: "arms.L". */
export function limbId(limb: Limb): string {
    return `${limb.group}.${SIDE_CODE[limb.side]}`
}

/** Body first, then arms, legs, hands, face, props, the rest; left, right,
 *  then the middle within a group. */
export function compareLimbs(a: Limb, b: Limb): number {
    return GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || SIDE_ORDER.indexOf(a.side) - SIDE_ORDER.indexOf(b.side)
}

/** `joints` under their limbs, the limbs in order, each limb's joints as
 *  given. */
export function jointsByLimb<J extends { id: number; side: LimbSide }>(joints: readonly J[], controls: readonly MeshControlInfo[]): Array<{ limb: Limb; joints: J[] }> {
    const byId = new Map<string, { limb: Limb; joints: J[] }>()
    for (const j of joints) {
        const limb = limbOf(controls, { joint: j.id }, j.side)
        const id = limbId(limb)
        if (!byId.has(id)) byId.set(id, { limb, joints: [] })
        byId.get(id)!.joints.push(j)
    }
    return [...byId.values()].sort((a, b) => compareLimbs(a.limb, b.limb))
}
