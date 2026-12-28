// node-graph's effect domain (docs/design/effect-node.md): the Effect node's
// body. The effect itself is the effect module's (js/src/effect); the rest
// of node-graph reaches this folder through this file only.

import { registerNodeBody } from "../nodeBodyRegistry"
import { EffectBody } from "./EffectNode"

export { effectOpStep, effectDragStep } from "./effectOpStep"

export function registerEffectNodeBody(): void {
    registerNodeBody("effect", EffectBody)
}
