// The named lights a Mesh node's views and picture() can light a mesh with
// (docs/design/mesh-light.md), the one place they are named: working names,
// not yet final. Studio is the editor's light as it is; every other row
// is a MeshLight the native view draws under Lit in its place.
//
// Warm Noon carries the texture study's comparison light (docs/design/
// mesh-light.md, agreed by the lanes on 29 Nov 2026): a warm sun 55 degrees
// up over a cool sky ambient, clamped before the albedo takes it as a
// fixed-function game light is. Its id, label and these words stay neutral:
// nothing the app ships names another company's game.

import type { MeshLight } from "../magerie"
import type { MeshLightId, MeshLightRow } from "./types"

/** Towards a sun `height` degrees above the ground, turned `heading` degrees
 *  from the front (+z) towards +x. */
function sunFrom(height: number, heading: number): [number, number, number] {
    const h = height * Math.PI / 180
    const t = heading * Math.PI / 180
    return [Math.cos(h) * Math.sin(t), Math.sin(h), Math.cos(h) * Math.cos(t)]
}

const WARM_NOON: MeshLight = {
    sunDirection: sunFrom(55, 30),
    sunColor: [1.0, 0.533, 0.0],
    ambient: [0x68 / 255, 0x82 / 255, 0x9a / 255],
    lightFirst: true,
}

/** The lights, in menu order. `light` null: the editor's own. */
export const MESH_LIGHTS: ReadonlyArray<MeshLightRow> = [
    { id: "studio", label: "Studio", light: null },
    { id: "warm-noon", label: "Warm Noon", light: WARM_NOON },
]

/** The menu group's word. */
export const MESH_LIGHT_GROUP_LABEL = "Light"

/** The light a named row draws with: null for Studio, undefined for an id
 *  that names none. */
export function meshLightNamed(id: string): MeshLight | null | undefined {
    const row = MESH_LIGHTS.find(r => r.id === id)
    return row === undefined ? undefined : row.light
}

/** The ids, for an error that lists them. */
export function meshLightIds(): MeshLightId[] {
    return MESH_LIGHTS.map(r => r.id)
}
