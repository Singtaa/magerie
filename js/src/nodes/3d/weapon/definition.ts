// The Weapon node (docs/design/3d-body-parts.md, the Weapon section): a held
// thing on its own, built by the native bodyPart op from its own table in
// its held frame (the fist at the origin, +Y to the working end, +Z the
// striking side): one mesh, its submesh and slot named as its kind, no
// skeleton. A
// Hand's Weapon input joins it into the fist on the hand joint; alone, its
// Mesh exports as the game's held prop.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { BodyWeaponParams } from "../../../node-types"
import type { MeshWeaponSettings } from "../../../magerie"
import { buildAlone, BODY_CATEGORY, recallGrown, dialSettings } from "../part"
import { MESH_OUTPUT } from "../skeleton"

/** The kinds, in the op's order (Weapon.h WeaponSettings::kind). */
export const WEAPON_KINDS = ["Greatsword", "Ladle", "Wand", "Spellbook", "Shield", "Sword", "Dagger", "Staff", "Bow"] as const

/** The dials as the bodyPart op reads them. */
export function weaponSettings(params: Partial<BodyWeaponParams>): MeshWeaponSettings {
    return dialSettings<MeshWeaponSettings>(params)
}

export const bodyWeaponNode: NodeDefinition<"bodyWeapon"> = {
    type: "bodyWeapon",
    displayName: "Weapon",
    searchAliases: ["3d", "body", "character", "held", "prop", "sword", "greatsword", "ladle", "wand", "book", "spellbook", "shield", "dagger", "knife", "staff", "bow", "lowpoly", "body part"],
    description: "A held weapon on its own: wire it into a Hand's Weapon input to put it in the fist.",
    category: BODY_CATEGORY,
    capabilities: { sideFloatingPorts: true, noPortRows: true },
    width: 240,

    ports: {
        inputs: [],
        outputs: [MESH_OUTPUT],
    },

    parameters: {
        kind: {
            type: "select", label: "Kind", default: "0",
            options: WEAPON_KINDS.map((label, i) => ({ label, value: String(i) })),
            description: "Greatsword, Ladle, Wand, Sword and Staff: the main hand. Spellbook, Shield and Bow: the off hand. Dagger: either, as a pair.",
        },
        length: {
            type: "slider", label: "Length", min: 0.5, max: 1.5, step: 0.01, default: 1, display: "percent",
            description: "The working part along the handle: a blade, a shaft, a bow's limbs, a book's or a shield's height. The grip keeps its size.",
        },
        width: {
            type: "slider", label: "Width", min: 0.5, max: 1.5, step: 0.01, default: 1, display: "percent",
            description: "The working part across: a blade, a bowl, a gem, a staff's head, a bow's limbs, a book's pages, a shield.",
        },
        grip: {
            type: "slider", label: "Grip", min: 0.5, max: 2, step: 0.01, default: 1, display: "percent",
            description: "The handle's thickness in the fist, to fill a bigger hand. A Shield's strap round the forearm, to fit a bigger arm. A Spellbook's spine keeps its own.",
        },
    },

    getDefaultParams(): BodyWeaponParams {
        return { kind: "0", length: 1, width: 1, grip: 1 }
    },

    recall: recallGrown,

    async execute(params: BodyWeaponParams, context: ExecutionContext): Promise<PortOutput[]> {
        return buildAlone({ part: "weapon", settings: weaponSettings(params) }, "weapon", context, [], { meshOnly: true })
    },
}
