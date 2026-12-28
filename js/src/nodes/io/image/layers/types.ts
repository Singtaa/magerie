// `Layer` itself is in `node-types/types/index.ts`, so node param types don't
// depend on `nodes/`.

import { BLEND_MODE_MAP, type BlendMode } from "../../../blend"
export type { Layer } from "../../../../node-types"

export type LayerBlendMode = BlendMode

export const LAYER_BLEND_MODE_MAP: Record<LayerBlendMode, number> = BLEND_MODE_MAP

export type LayerAction =
    | { type: "select"; layerId: string }
    | { type: "add" }
    | { type: "duplicate"; layerId: string }
    | { type: "delete"; layerId: string }
    | { type: "reorder"; fromIndex: number; toIndex: number }
    | { type: "rename"; layerId: string; name: string }
    | { type: "toggleVisible"; layerId: string }
    | { type: "toggleLocked"; layerId: string }
    | { type: "toggleAlphaLock"; layerId: string }
    | { type: "toggleClippingMask"; layerId: string }
    | { type: "setOpacity"; layerId: string; opacity: number; interim?: boolean }
    | { type: "setBlendMode"; layerId: string; blendMode: LayerBlendMode }
    | { type: "setFilter"; layerId: string; filterNodeId: string | undefined }
    | { type: "mergeDown"; layerId: string }
    | { type: "compositeImage"; layerId: string; sourceNodeId: string }
    /** A new layer above the active one holding a picture at the canvas's
     *  top left (Add Layout to Picture). The action owns `textureId` and
     *  releases it once used or dropped. `guide`: a guide layer (Layer.guide)
     *  on top, locked, the active layer kept; one of that name already there
     *  takes the picture instead. */
    | { type: "addPicture"; name: string; textureId: string; guide?: boolean }

export type CompositingGPU = Pick<
    NonNullable<typeof magerie.gpu>,
    | "createBlankTexture"
    | "blendTextures"
    | "blendTexturesMasked"
    | "blendTexturesRegion"
    | "releaseTexture"
    | "retainTexture"
    | "hasTexture"
    | "getTextureSize"
    | "compositeLayers"
>

/** Why Merge Down on a layer would change the picture. */
export type MergeDownBlocker =
    | "bottom"          // nothing below to merge into
    | "hidden"          // a hidden layer has no look to keep
    | "guide"           // a guide layer stays out of the output
    | "clipped"         // a clip involves a layer outside the pair
    | "blendModeBelow"  // the lower layer is not Normal and something shows under it
    | "blendMode"       // the upper layer is not Normal and something shows under the pair
