// A node that gives a rig and the mesh wearing it (out-mesh, out-skeleton),
// for tests of what takes them: the made body (made-body.ts), its `length`
// dial its height. Registered by the test file that uses it.

import type { MeshOp } from "../src/magerie"
import { nodeRegistry } from "../src/nodes"
import type { NodeDefinition } from "../src/nodes"
import { RIGGED_OUTPUTS, riggedFailure, riggedOutputs } from "../src/nodes/3d/skeleton"
import type { ExecutionContext, PortOutput } from "../src/pipeline"
import { generatedMeshForNode, noteBuiltAs, noteMeshChanged, wearBuilt } from "../src/mesh"
import type { NodeType } from "../src/node-types"
import { bodyOps } from "./made-body"

export const RIG_SOURCE = "test:rig" as NodeType

type V = [number, number, number]

/** The made body, `length` times as tall. */
export function rigOps(length = 1): MeshOp[] {
    const tall = (v: V): V => [v[0], v[1] * length, v[2]]
    return bodyOps().map(op => {
        if (op.op === "skeleton") return { ...op, joints: op.joints.map(j => ({ ...j, at: tall(j.at as V) })) }
        if (op.op === "build") return { ...op, verts: op.verts?.map(v => tall(v as V)) }
        return op
    }) as MeshOp[]
}

function run(params: { length?: number }, context: ExecutionContext): PortOutput[] {
    const engine = magerie.mesh!
    const id = generatedMeshForNode(context.nodeId)!
    const made = engine.create()!
    try {
        for (const op of rigOps(params.length)) if (!engine.apply(made, op)) return riggedFailure({ type: "error", message: engine.lastError() })
        const whole = engine.snapshot(made)!
        const copied = engine.copyFrom(id, whole)
        engine.releaseSnapshot(whole)
        if (!copied) return riggedFailure({ type: "error", message: engine.lastError() })
    } finally {
        engine.release(made)
    }
    engine.clearHistory(id)
    wearBuilt(context.nodeId)
    noteMeshChanged(context.nodeId, { ran: true })
    const snapshot = engine.snapshot(id)!
    noteBuiltAs(context.nodeId, snapshot)
    return riggedOutputs(snapshot, 1024)
}

const definition = {
    type: RIG_SOURCE,
    displayName: "Rig",
    description: "A made body on its own skeleton.",
    category: "3D",
    ports: { inputs: [], outputs: RIGGED_OUTPUTS },
    parameters: {},
    getDefaultParams: () => ({ length: 1 }),
    execute: async (params: { length?: number }, context: ExecutionContext) => run(params, context),
} as unknown as NodeDefinition

export const registerRigSource = (): void => nodeRegistry.register(definition)
export const unregisterRigSource = (): void => { nodeRegistry.unregister(RIG_SOURCE) }
