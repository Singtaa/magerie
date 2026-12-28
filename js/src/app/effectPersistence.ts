// Effects in the .mage (docs/design/effect-node.md): each Effect node's
// effect is one `effect` asset named for its node, `effect-<nodeId>.json`
// (the native ToJson), named by no param. A save writes it when the effect
// changed through that handle (its revision moved); opening parks the
// readers, and the first use loads.

import type { DocumentHandle, MagerieDocument } from "../document"
import { effectAssetId, parseEffectAssetId } from "../document"
import { liveEffectForNode, hasUnloadableEffect, parkEffectJson, releaseAllEffects } from "../effect"

const written = new WeakMap<DocumentHandle, Map<string, number>>()

/** The save's Effect bake: a function of a node id. */
export function effectNodeBaker(handle: DocumentHandle): (nodeId: string) => void {
    let mine = written.get(handle)
    if (!mine) {
        mine = new Map()
        written.set(handle, mine)
    }
    const revisions = mine
    return (nodeId: string) => {
        if (hasUnloadableEffect(nodeId)) return
        const effectId = liveEffectForNode(nodeId)
        const info = effectId !== undefined ? magerie.effect?.info(effectId) : null
        if (!info) return
        const asset = effectAssetId(nodeId)
        if (revisions.get(nodeId) === info.revision && handle.hasAsset(asset)) return
        const json = magerie.effect!.toJson(effectId!)
        if (json === null || !handle.writeAssetText(asset, "effect", json)) {
            console.warn(`effect: node ${nodeId}'s effect was not saved (${magerie.effect!.lastError() || "the write failed"})`)
            return
        }
        revisions.set(nodeId, info.revision)
        handle.onSaveRollback(() => {
            if (revisions.get(nodeId) === info.revision) revisions.delete(nodeId)
        })
    }
}

/** An opened document: release the old effects, park the saved ones. */
export function restoreEffects(mageDoc: MagerieDocument, handle: DocumentHandle): void {
    releaseAllEffects()
    for (const asset of mageDoc.assets) {
        if (asset.type !== "effect") continue
        const nodeId = parseEffectAssetId(asset.id)
        if (nodeId === null) continue
        parkEffectJson(nodeId, () => handle.readAssetText(asset.id))
    }
}
