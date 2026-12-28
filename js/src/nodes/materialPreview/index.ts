// Registers materialPreview. Its own folder so the material space grows
// without churning the filter library.

import { nodeRegistry } from "../registry"
import { materialPreviewNode } from "./definition"

nodeRegistry.register(materialPreviewNode)

export { materialPreviewNode }
