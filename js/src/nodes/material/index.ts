import { nodeRegistry } from "../registry"
import { materialNode } from "./definition"
import { materialBlendNode } from "./materialBlend"

nodeRegistry.register(materialNode)
nodeRegistry.register(materialBlendNode)

export { materialNode, materialBlendNode }
export { bakeEmissive, NO_EMISSIVE } from "./emissive"
