// The six primitives as the board names them, in the dropdown's order, and
// The rule for when picking one asks first (docs/design/3d-mesh.md 8.2,
// 8.3), read from the mesh's own origin (magerie.mesh.info).

import type { MeshShape, MeshOrigin } from "../magerie"
import type { MeshPrimitiveRow } from "./types"

export const MESH_PRIMITIVES: readonly MeshPrimitiveRow[] = [
    { shape: "cube", label: "Cube" },
    { shape: "sphere", label: "Sphere" },
    { shape: "cylinder", label: "Cylinder" },
    { shape: "cone", label: "Cone" },
    { shape: "torus", label: "Torus" },
    { shape: "plane", label: "Plane" },
]

const SHAPES = new Set<string>(MESH_PRIMITIVES.map(p => p.shape))

export function isMeshShape(value: unknown): value is MeshShape {
    return typeof value === "string" && SHAPES.has(value)
}

function primitiveLabel(shape: MeshShape): string {
    return MESH_PRIMITIVES.find(p => p.shape === shape)?.label ?? shape
}

/** What a new Mesh node starts as. */
export const NEW_MESH_SHAPE: MeshShape = "cube"

/** The primitive the mesh still is, or null once it is empty or edited. */
export function currentPrimitive(origin: MeshOrigin | undefined): MeshShape | null {
    return origin?.kind === "primitive" ? origin.shape : null
}

/** The rule: replacing an empty mesh or a primitive (any shape, any
 *  settings) never asks; replacing edited work does. */
export function replaceNeedsConfirm(origin: MeshOrigin | undefined): boolean {
    return origin?.kind === "edited"
}

/** The replace prompt's words (section 17). */
export function replacePromptCopy(nodeName: string, shape: MeshShape): { title: string; message: string; confirmLabel: string } {
    return {
        title: "Replace this mesh?",
        message: `Your edits to "${nodeName}" will be replaced by a ${primitiveLabel(shape)}.`,
        confirmLabel: "Replace",
    }
}
