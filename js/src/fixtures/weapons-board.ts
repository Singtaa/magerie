// The weapons board (docs/design/3d-body-parts.md, the Weapon section): the
// held kinds as live nodes to open and change, a row of the Weapon
// nodes, each into a Mesh node wearing its painted picture. In a build with
// the body parts, the villagers board adds each in a fist.
//
// The pictures are `art/weapons/` (read from the repo root; painted by
// art/weapons/scripts/paint.py).

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph, DocumentHandle, DocumentNode } from "../document"
import { assetRefFor } from "../assets"
import type { NodeType } from "../node-types"

/** The kinds, by the Kind dial's value; their pictures (art/weapons/). */
export const WEAPON_ART: ReadonlyArray<{ kind: string; name: string; file: string; size: [number, number] }> = [
    { kind: "0", name: "Greatsword", file: "greatsword.png", size: [128, 256] },
    { kind: "1", name: "Ladle", file: "ladle.png", size: [128, 256] },
    { kind: "2", name: "Wand", file: "wand.png", size: [64, 256] },
    { kind: "3", name: "Spellbook", file: "book.png", size: [256, 256] },
    { kind: "4", name: "Shield", file: "shield.png", size: [256, 256] },
    { kind: "5", name: "Sword", file: "sword.png", size: [128, 256] },
    { kind: "6", name: "Dagger", file: "dagger.png", size: [64, 128] },
    { kind: "7", name: "Staff", file: "staff.png", size: [64, 256] },
    { kind: "8", name: "Bow", file: "bow.png", size: [64, 256] },
]

export const MESH_W = 520
export const MESH_H = 620

/** Each Weapon into a Mesh node wearing its painted picture. Answers the
 *  kinds' materials, for a board that puts them in a fist too. */
export function addWeaponsAlone(g: FixtureBuilder): Map<string, DocumentNode<NodeType>> {
    const material = new Map<string, DocumentNode<NodeType>>()

    // The pictures and their materials, a column at the left, and each Weapon alone.
    WEAPON_ART.forEach((art, i) => {
        const x = i * (MESH_W + 40)
        const picture = g.addNode({
            type: "image", x: -3400, y: -1500 + i * 300, label: `${art.name} picture`,
            params: { assetRef: assetRefFor(art.file), canvasWidth: art.size[0], canvasHeight: art.size[1] },
        })
        const mat = g.addNode({ type: "material", x: -3000, y: -1500 + i * 300, label: art.name })
        g.connect(picture, "out-image", mat, "in-albedo")
        material.set(art.kind, mat)
        const weapon = g.addNode({ type: "bodyWeapon", x, y: -1500, label: art.name, params: { kind: art.kind } as never })
        const mesh = g.addNode({ type: "mesh", x, y: -1200, width: MESH_W, height: MESH_H, label: `${art.name}, alone` })
        g.connect(weapon, "out-mesh", mesh, "in-mesh")
        g.connect(mat, "out-material", mesh, "in-material")
    })
    return material
}

/** The board: each Weapon alone. */
export function buildWeaponsBoard(): DocumentGraph {
    const g = new FixtureBuilder()
    addWeaponsAlone(g)
    return g.build()
}

/** A picture of `art/weapons/`, read from the repo root. */
function readArt(path: string): ArrayBuffer {
    const r = magerie.fs.readFileBuffer(path)
    if (!r.ok) throw new Error(`weapons-board: cannot read ${path} (${r.error.message}); run from the repo root`)
    return r.value
}

/** The kinds' pictures into the document. */
export function embedWeaponArt(handle: DocumentHandle): void {
    for (const art of WEAPON_ART) handle.writeAsset(art.file, "importedImage", readArt(`art/weapons/${art.file}`))
}

export const weaponsBoardSpec: FixtureSpec = {
    name: "weapons-board",
    description: "The held weapons, each alone, painted on the board",
    outputPath: "fixtures/weapons-board.mage",

    build(): DocumentGraph {
        return buildWeaponsBoard()
    },

    embedAssets(handle: DocumentHandle): DocumentGraph {
        embedWeaponArt(handle)
        return buildWeaponsBoard()
    },
}
