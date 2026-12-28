// The Scene node (docs/design/3d-scene-node.md 4.1): many objects over
// held meshes, one place. The scene lives native by node id
// (js/src/scene), saved as `scene` assets (app/scenePersistence.ts); params
// hold the preview camera and how many Objects inputs show. A Mesh node
// wired into an Objects input stands in the scene, live
// (docs/design/3d-scene-stage.md 3): its mesh and its slots' pictures. A
// Skeleton's Character stands as one object of all its meshes
// (docs/design/3d-skeleton-wiring.md); an Effect node's effect plays in it
// (docs/design/effect-node.md 2).

import type { NodeDefinition, PortDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import { gpuTextureId, meshPictures } from "../../../pipeline-core"
import type { MeshPictures } from "../../../pipeline-core"
import type { SceneNodeParams } from "../../../node-types"
import { SCENE_MAX_OBJECTS, sceneObjectPort, setSceneWired } from "../../../scene"
import type { SceneWiredInput } from "../../../scene"

function objectInputs(): PortDefinition[] {
    const ports: PortDefinition[] = []
    for (let n = 1; n <= SCENE_MAX_OBJECTS; n++) {
        ports.push({ id: sceneObjectPort(n), name: `Object ${n}`, type: "mesh", ...(n > 1 ? { visibleWhen: { param: "objects", min: n } } : {}) })
    }
    return ports
}

/** The pictures as the scene takes them: a texture id a slot, null for none. */
function pictureRows(of: MeshPictures): { albedos: Array<string | null>; glows?: Array<string | null> } {
    const ids = (list: MeshPictures["albedos"]) => list.map(h => gpuTextureId(h) ?? null)
    const glows = ids(of.glows)
    return { albedos: ids(of.albedos), ...(glows.some(id => id) ? { glows } : {}) }
}

/** Each wired Objects input's mesh (a Character's, Mesh 1 first), with a
 *  slot's picture and glow by slot, named as a person named the node wired in
 *  ("Body"), else an effect by its own name ("Fireball"), else by its port
 *  ("Object 1"). */
function wiredInputs(context: ExecutionContext): SceneWiredInput[] {
    const out: SceneWiredInput[] = []
    for (let n = 1; n <= SCENE_MAX_OBJECTS; n++) {
        const input = context.getInput(sceneObjectPort(n))
        const port = sceneObjectPort(n), name = context.getInputName?.(port) ?? `Object ${n}`
        if (input?.type === "mesh") {
            out.push({ port, name, mesh: input.handle, ...pictureRows(meshPictures(input)) })
        } else if (input?.type === "skeleton" && input.meshes?.length) {
            const [first, ...others] = input.meshes.map(m => ({ mesh: m.handle, ...pictureRows({ albedos: m.albedos, glows: m.glows ?? [] }) }))
            out.push({ port, name, ...first, ...(others.length > 0 ? { others } : {}) })
        } else if (input?.type === "effect") {
            // Unnamed, the effect's own name ("Fireball").
            out.push({ port, name: context.getInputName?.(port) ?? (magerie.effect?.info(input.handle)?.name || name), effect: input.handle })
        }
    }
    return out
}

export const sceneNode: NodeDefinition<"scene"> = {
    type: "scene",
    displayName: "Scene",
    searchAliases: ["3d", "world", "tile", "level", "place", "terrain", "glb", "gltf"],
    description: "Many 3D objects in one place. Drop a .glb of a place to open it.",
    category: "3D",
    width: 320,
    height: 240,
    minWidth: 160,
    minHeight: 120,
    capabilities: {
        // A Skeleton's Character wires into an object input, and only here.
        takesCharacter: true,
        sizing: { kind: "floor" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        userSized: true,
        growingInputs: { param: "objects", prefix: "in-object-", max: SCENE_MAX_OBJECTS },
    },

    ports: { inputs: objectInputs(), outputs: [] },

    // The scene lives outside the params, by node id.
    ownState: true,
    // Its work is setSceneWired: a wire back to an earlier input runs it.
    sideEffect: true,
    // A wired object takes its node's name; a rename re-runs only this.
    readsInputLabels: true,

    // Fully custom body (node-graph/scene).
    parameters: {},

    getDefaultParams(): SceneNodeParams {
        return {}
    },

    async execute(_params: SceneNodeParams, context: ExecutionContext): Promise<PortOutput[]> {
        setSceneWired(context.nodeId, wiredInputs(context))
        return []
    },
}
