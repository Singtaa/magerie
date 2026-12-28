// The Effect node (docs/design/effect-node.md, E1): one effect, its
// emitters and light, played in a loop in its body. The effect lives native
// by node id (js/src/effect), saved as an `effect` asset
// (app/effectPersistence.ts). Its Effect output wires into a Scene node's
// Objects input, where the effect plays at the scene's time
// (scene/wired.ts). Its Texture inputs (E3, effect/textureInputs.ts) are
// pictures from the board a part draws its particles with; its Frames
// inputs a Flipbook's frames, composed into one sheet (effect/frameSheets.ts)
// that a part plays over each particle's life. Both grow as they are wired,
// one spare past the last.

import type { NodeDefinition, PortDefinition } from "../../types"
import type { ExecutionContext, ImageHandle, PortOutput } from "../../../pipeline"
import { passThroughGPUHandle } from "../../imageHandles"
import { effectForNode, noteEffectChanged, EFFECT_MAX_TEXTURES, effectTexturePort, EFFECT_MAX_FRAMES, effectFramesPort, effectSheet, EFFECT_GROWING_INPUTS } from "../../../effect"
import type { EffectSheet } from "../../../magerie"
import type { EffectNodeParams } from "../../../node-types"
import { keyTable } from "./keys"

function textureInputs(): PortDefinition[] {
    const ports: PortDefinition[] = []
    for (let n = 1; n <= EFFECT_MAX_TEXTURES; n++) {
        ports.push({ id: effectTexturePort(n), name: `Texture ${n}`, type: "image", ...(n > 1 ? { visibleWhen: { param: "textures", min: n } } : {}) })
    }
    for (let n = 1; n <= EFFECT_MAX_FRAMES; n++) {
        ports.push({ id: effectFramesPort(n), name: `Frames ${n}`, type: "imageArray", ...(n > 1 ? { visibleWhen: { param: "frames", min: n } } : {}) })
    }
    return ports
}

/** Each Frames input's sheet (a Flipbook's frames in one grid), kept by the
 *  effect module and composed again only when the frames change. */
function wiredSheets(context: ExecutionContext): Array<EffectSheet | null> {
    const out: Array<EffectSheet | null> = []
    const gpu = context.gpu
    if (!gpu) return out
    const ctx = { readAsset: (ref: string) => context.readAsset(ref), gpu }
    for (let n = 1; n <= EFFECT_MAX_FRAMES; n++) {
        const input = context.getInput(effectFramesPort(n))
        const sheet = effectSheet(context.nodeId, n, input?.type === "imageArray" ? input.descriptor : null, ctx)
        out.push(sheet ? { texture: sheet.textureId, columns: sheet.columns, rows: sheet.rows, frames: sheet.shown } : null)
    }
    return out
}

/** Each wired Texture input's picture on the GPU, by input, with a
 *  reference of its own (the output holds it while a Scene draws it). */
function wiredTextures(context: ExecutionContext): Array<ImageHandle | undefined> {
    const out: Array<ImageHandle | undefined> = []
    const gpu = context.gpu
    if (!gpu) return out
    for (let n = 1; n <= EFFECT_MAX_TEXTURES; n++) {
        const input = context.getInput(effectTexturePort(n))
        if (input?.type === "image" && input.handle.isGPU) out[n - 1] = passThroughGPUHandle("effectTex", input.handle, gpu)
    }
    return out
}

export const effectNode: NodeDefinition<"effect"> = {
    type: "effect",
    displayName: "Effect",
    searchAliases: ["vfx", "particles", "particle", "fire", "fireball", "spell", "burst", "sparks", "emitter"],
    description: "A particle effect: a fireball, a hit burst. Plays in a loop.",
    category: "3D",
    width: 280,
    height: 240,
    minWidth: 160,
    minHeight: 140,
    capabilities: {
        sizing: { kind: "floor" },
        userSized: true,
        // Texture and Frames grow as they are wired, each its own count.
        growingInputs: EFFECT_GROWING_INPUTS,
    },

    ports: {
        inputs: textureInputs(),
        outputs: [{ id: "out-effect", name: "Effect", type: "effect" }],
    },

    // The effect lives outside the params, by node id.
    ownState: true,
    keyTable,

    // Fully custom body (node-graph/effect).
    parameters: {},

    getDefaultParams(): EffectNodeParams {
        return {}
    },

    // The effect by id and its revision: an edit (a new revision) re-runs
    // the node (app/useGraphPipelineSync.ts), so a Scene takes the new one.
    // Its Texture inputs go to the effect (setTextures) before the revision
    // is read, so a new picture is a new revision too; a change is told to
    // what shows the effect outside the pipeline (the editor's stage, the
    // body) as from a run, so the run is not asked for again.
    async execute(_params: EffectNodeParams, context: ExecutionContext): Promise<PortOutput[]> {
        const id = effectForNode(context.nodeId)
        if (id === undefined || !magerie.effect?.info(id)) return [{ portId: "out-effect", output: { type: "empty" } }]
        const textures = wiredTextures(context)
        const changedTextures = magerie.effect.setTextures(id, Array.from(textures, h => (h?.isGPU ? h.textureId : null)))
        const changedFrames = magerie.effect.setFrames(id, wiredSheets(context))
        if (changedTextures || changedFrames) noteEffectChanged(context.nodeId, { ran: true })
        const info = magerie.effect.info(id)!
        return [{ portId: "out-effect", output: { type: "effect", handle: id, revision: info.revision, ...(textures.some(h => h) ? { textures } : {}) } }]
    },
}
