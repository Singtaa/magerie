// The 3D nodes (docs/design/3d-mesh.md). Importing this registers them.

import { nodeRegistry } from "../registry"
import { meshNode } from "./mesh"
import { bakeNode } from "./bake"
import { skeletonNode } from "./skeleton"
import { sceneNode } from "./scene"
import { effectNode } from "./effect"
import { BODY_PART_NODES } from "magerie-body-parts"
import { bodyWeaponNode } from "./weapon"
import { MODIFIER_NODES } from "./modify"
import { terrainNode } from "./terrain"

nodeRegistry.register(meshNode)
nodeRegistry.register(skeletonNode)
nodeRegistry.register(bakeNode)
nodeRegistry.register(sceneNode)
nodeRegistry.register(effectNode)
for (const node of BODY_PART_NODES) nodeRegistry.register(node)
nodeRegistry.register(bodyWeaponNode)
for (const node of MODIFIER_NODES) nodeRegistry.register(node)
nodeRegistry.register(terrainNode)

export { meshNode, skeletonNode, bakeNode, sceneNode, effectNode, bodyWeaponNode, terrainNode }
export { runBakeGPU } from "./bake"
