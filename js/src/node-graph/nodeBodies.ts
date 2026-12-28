// The built-in node bodies: node type -> the adapter beside its component.
// Kept out of nodeBodyRegistry.ts: the components reach the registry through
// nodeFactory -> nodeSizing, so importing them there would be a cycle.

import { registerNodeBody, registerCapabilityNodeBody } from "./nodeBodyRegistry"
import { ImageBody } from "./ImageNode"
import { Renderer2DBody } from "./Renderer2DNode"
import { MaterialPreviewBody } from "./MaterialPreviewNode"
import { ChartBody } from "./ChartNode"
import { TerminalBody } from "./TerminalNode"
import { TextBody } from "./TextNode"
import { MarkdownBody } from "./MarkdownNode"
import { WebpageBody } from "./WebpageNode"
import { CodeBody } from "./CodeNode"
import { FrameBakerBody } from "./FrameBakerNode"
import { registerVideoNodeBodies } from "./video"
import { registerBrushNodeBody } from "./brush"
import { registerFlipbookNodeBody } from "./flipbook"
import { registerFrameNodeBody } from "./frame"
import { registerSpreadsheetNodeBody } from "./spreadsheet"
import { registerMeshNodeBody } from "./mesh"
import { registerSkeletonNodeBody } from "./skeleton"
import { registerSceneNodeBody } from "./scene"
import { registerEffectNodeBody } from "./effect"
import type { NodeBodyComponent } from "./types"

const NODE_BODIES: Record<string, NodeBodyComponent> = {
    image: ImageBody,
    renderer2d: Renderer2DBody,
    materialPreview: MaterialPreviewBody,
    chart: ChartBody,
    terminal: TerminalBody,
    text: TextBody,
    markdown: MarkdownBody,
    webpage: WebpageBody,
    frameBaker: FrameBakerBody,
}

for (const [type, body] of Object.entries(NODE_BODIES)) registerNodeBody(type, body)
// The domains register their own (#926 A10).
registerVideoNodeBodies()
registerBrushNodeBody()
registerFlipbookNodeBody()
registerFrameNodeBody()
registerSpreadsheetNodeBody()
registerMeshNodeBody()
registerSkeletonNodeBody()
registerSceneNodeBody()
registerEffectNodeBody()
// Every code node (JavaScript, Plot, Shader, any later one).
registerCapabilityNodeBody("codeSource", CodeBody)

export { getNodeBody, hasNodeBody } from "./nodeBodyRegistry"
