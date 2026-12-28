// node-graph's skeleton domain (docs/design/3d-rigging-plan.md): the Skeleton
// node's body. The joints live in the mesh module's directory (js/src/mesh);
// the rest of node-graph reaches this folder through this file only.

import { registerNodeBody } from "../nodeBodyRegistry"
import { SkeletonBody } from "./SkeletonNode"

export function registerSkeletonNodeBody(): void {
    registerNodeBody("skeleton", SkeletonBody)
}
