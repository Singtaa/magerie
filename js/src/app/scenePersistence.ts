// Scenes in the .mage (docs/design/3d-scene-node.md 10.1), the Mesh node's
// rule (meshPersistence.ts) by one prefix. Each Scene node's scene is
// `scene` assets named for its node, named by no param: its tables
// (`scene-<nodeId>.mscene`), each held mesh (`.s<sourceId>.mmesh`) and each
// picture (`.p<index>.<ext>`). A save writes the tables when the scene
// changed through that handle (an eye included), and the meshes and
// pictures only when the content did (an import), so an eye rewrites a few
// kilobytes, not the tile. Opening parks the readers; first use loads.

import type { DocumentHandle, MagerieDocument } from "../document"
import { sceneAssetId, sceneSourceAssetId, scenePictureAssetId, parseSceneAssetId } from "../document"
import { liveSceneForNode, hasUnloadableScene, parkSceneBytes, releaseAllScenes } from "../scene"

interface Written { revision: number; contentRevision: number }
const written = new WeakMap<DocumentHandle, Map<string, Written>>()

/** The save's Scene bake: a function of a node id. */
export function sceneNodeBaker(handle: DocumentHandle): (nodeId: string) => void {
    let mine = written.get(handle)
    if (!mine) {
        mine = new Map()
        written.set(handle, mine)
    }
    const revisions = mine
    return (nodeId: string) => {
        if (hasUnloadableScene(nodeId)) return
        const sceneId = liveSceneForNode(nodeId)
        if (sceneId === undefined || !magerie.scene) return
        const info = magerie.scene.info(sceneId)
        if (!info) return
        const tables = sceneAssetId(nodeId)
        const last = revisions.get(nodeId)
        if (last?.revision === info.revision && handle.hasAsset(tables)) return
        const fail = (what: string) => {
            console.warn(`scene: node ${nodeId}'s ${what} was not saved (${magerie.scene!.lastError() || "the write failed"})`)
        }
        if (last?.contentRevision !== info.contentRevision || !handle.hasAsset(tables)) {
            for (const source of magerie.scene.sources(sceneId) ?? []) {
                if (source.wired) continue   // a Mesh node's: saved with that node
                const bytes = magerie.scene.sourceBytes(sceneId, source.id)
                if (!bytes || !handle.writeAsset(sceneSourceAssetId(nodeId, source.id), "scene", bytes)) return fail(`mesh ${source.name}`)
            }
            for (let i = 0; i < info.pictures; i++) {
                const picture = magerie.scene.pictureBytes(sceneId, i)
                if (picture && !handle.writeAsset(scenePictureAssetId(nodeId, i, picture.extension), "scene", picture.bytes)) return fail(`picture ${i}`)
            }
        }
        const bytes = magerie.scene.toBytes(sceneId)
        if (!bytes || !handle.writeAsset(tables, "scene", bytes)) return fail("scene")
        const now = { revision: info.revision, contentRevision: info.contentRevision }
        revisions.set(nodeId, now)
        handle.onSaveRollback(() => {
            if (revisions.get(nodeId) === now) revisions.delete(nodeId)
        })
    }
}

/** An opened document: release the old scenes, park the saved ones. */
export function restoreScenes(mageDoc: MagerieDocument, handle: DocumentHandle): void {
    releaseAllScenes()
    const byNode = new Map<string, { scene?: string; sources: Map<number, string>; pictures: Map<number, string> }>()
    for (const asset of mageDoc.assets) {
        if (asset.type !== "scene") continue
        const part = parseSceneAssetId(asset.id)
        if (part === null) continue
        let entry = byNode.get(part.nodeId)
        if (!entry) {
            entry = { sources: new Map(), pictures: new Map() }
            byNode.set(part.nodeId, entry)
        }
        if (part.kind === "scene") entry.scene = asset.id
        else if (part.kind === "source") entry.sources.set(part.sourceId, asset.id)
        else entry.pictures.set(part.index, asset.id)
    }
    for (const [nodeId, entry] of byNode) {
        const tables = entry.scene
        if (tables === undefined) continue
        parkSceneBytes(nodeId, {
            scene: () => handle.readAsset(tables),
            source: sourceId => {
                const id = entry.sources.get(sourceId)
                return id === undefined ? null : handle.readAsset(id)
            },
            picture: index => {
                const id = entry.pictures.get(index)
                return id === undefined ? null : handle.readAsset(id)
            },
        })
    }
}
