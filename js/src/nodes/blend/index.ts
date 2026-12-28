import { nodeRegistry } from "../registry"
import { blendNode } from "./blend"
import { maskNode } from "./mask"
import { multiBlendNode } from "./multiBlend"

nodeRegistry.register(blendNode)
nodeRegistry.register(maskNode)
nodeRegistry.register(multiBlendNode)

export { blendNode, maskNode, multiBlendNode }

export { BLEND_MODE_MAP, blendChannel, type BlendMode } from "./blendUtils"
