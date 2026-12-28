// What import_images does on the board (importTool.ts asks): a picture, a
// video or a sound file from disk becomes a node, as a person's drop or paste
// makes it, and lands where import_images says: at its position, else placed
// clear of the others, with place "view" where the person is looking, or
// beside a node it names (an answer beside what it answers), then selected.
// A picture is copied in at once (imageImport); a video is copied in by a
// worker, or linked, and lands later (videoImport); a sound is copied in by a
// worker, never linked (audioImport); a .glb becomes one Scene node, read on
// a worker (scene); a table a Spreadsheet node (spreadsheet). All pass the
// same read jail (importRefusal), each with its own endings.

import type { MCPAppRefs, MCPContext, NodePlacementView } from "./types"
import type { GraphNode } from "../graph-model"
import { NODE_WIDTH, NODE_HEIGHT } from "../graph-model"
import type { GraphCommandBridge, MediaImportIO } from "../node-graph"
import { embedAndProbeImage, createImportedImageNode, importVideoFile, importVideoAddress, linkVideoFile, importAudioFile, importAudioAddress, fileStem, createGraphNode, readGlbFile, GLB_FILE_EXTENSIONS, SCENE_IMPORT_MAX_BYTES } from "../node-graph"
import { VIDEO_FILE_EXTENSIONS, AUDIO_FILE_EXTENSIONS } from "../video"
import { startSceneImport } from "../scene"
import { TABLE_FILE_EXTENSIONS, importTableFile } from "../spreadsheet"
import { importRefusal } from "./pathPolicy"
import { placeImportedImageInView, placeUnpositionedNode } from "./automaticPlacement"
import { besideNode, placeBeside } from "./placeBeside"

/** What the context lends the imports. */
export interface BoardImportDeps {
    validateWindow: (windowId: string) => boolean
    emit: (event: string, ...args: unknown[]) => void
    placementView: (windowId: string) => NodePlacementView | null
}

const VIDEO_ENDINGS = VIDEO_FILE_EXTENSIONS.map(e => e.slice(1))
const AUDIO_ENDINGS = AUDIO_FILE_EXTENSIONS.map(e => e.slice(1))
const MODEL_ENDINGS = GLB_FILE_EXTENSIONS.map(e => e.slice(1))
const TABLE_ENDINGS = TABLE_FILE_EXTENSIONS.map(e => e.slice(1))

/** The board the person sees, in world units (screen = world * scale + offset). */
function worldView(bridge: GraphCommandBridge): { x: number; y: number; width: number; height: number } | null {
    const vp = bridge.getViewport()
    if (!vp || vp.scale <= 0 || vp.width <= 0 || vp.height <= 0) return null
    return { x: -vp.x / vp.scale, y: -vp.y / vp.scale, width: vp.width / vp.scale, height: vp.height / vp.scale }
}

export function boardImports(refs: MCPAppRefs, deps: BoardImportDeps): Pick<MCPContext, "importImage" | "importVideo" | "importAudio" | "importModel" | "importTable"> {
    const { validateWindow, emit } = deps

    /** The node `beside` names, before any work: a throw is the refusal. */
    function anchorFor(beside?: string): GraphNode | null {
        return beside === undefined ? null : besideNode(refs.getGraph(), beside)
    }

    /** The node onto the board, as import_images asks. Its id. */
    function land(windowId: string, node: GraphNode, position?: { x: number; y: number }, place?: "view", anchor?: GraphNode | null): string {
        const placement = !position && !anchor ? deps.placementView(windowId) : null
        const bridge = (place === "view" || anchor) && !position ? refs.getBridge() : null
        const view = placement?.view ?? (bridge ? worldView(bridge) : null)
        if (anchor && !position) {
            // Where it stands when it lands: an earlier answer may sit there now.
            placeBeside(refs.getGraph(), node, refs.getGraph().nodes.find(n => n.id === anchor.id) ?? anchor)
        } else if (bridge && view) {
            placeImportedImageInView(refs.getGraph(), node, view, placement)
        } else if (placement) {
            placeUnpositionedNode(refs.getGraph(), node, placement)
        }
        refs.dispatchAction({ type: "addNode", node })
        if (bridge && view) {
            const width = node.width ?? NODE_WIDTH
            const height = node.height ?? NODE_HEIGHT
            const shown = node.x >= view.x && node.y >= view.y && node.x + width <= view.x + view.width && node.y + height <= view.y + view.height
            // The board knows the node once it has rendered it (a selection
            // of an id it has not seen is dropped as stale), so two frames
            // on, as picture_board waits. Moved only when the picture is not
            // all on screen, and eased, so the person sees where it went.
            requestAnimationFrame(() => requestAnimationFrame(() => {
                const live = refs.getBridge()
                if (!live) return
                live.setSelection([node.id])
                if (!shown) live.frameBounds({ minX: node.x, minY: node.y, maxX: node.x + width, maxY: node.y + height }, { animate: true })
            }))
        }
        emit("graphChanged", windowId)
        return node.id
    }

    /** A node that lands once `start`'s copy-in or probe is done: at
     *  `position`, else beside the node `beside` names, and named `label`
     *  when given. Its id, or why not (a `beside` naming no node refuses
     *  before any work). */
    function later(
        windowId: string,
        position: { x: number; y: number } | undefined,
        label: string | undefined,
        place: "view" | undefined,
        beside: string | undefined,
        start: (io: MediaImportIO, refuse: (why: string) => void) => void,
    ): Promise<string> {
        return new Promise<string>((resolve, reject) => {
            const refuse = (why: string) => reject(new Error(why))
            if (!validateWindow(windowId)) return refuse(`Window not found: ${windowId}`)
            let anchor: GraphNode | null
            try { anchor = anchorFor(beside) } catch (e) { return refuse(e instanceof Error ? e.message : String(e)) }
            start({
                embed: (path: string) => refs.embedFileAsync?.(path) ?? Promise.resolve(null),
                place: (made: GraphNode) => {
                    if (!validateWindow(windowId)) return refuse(`Window not found: ${windowId}`)
                    const node = { ...made, ...(label ? { label } : {}), x: position?.x ?? 0, y: position?.y ?? 0 }
                    resolve(land(windowId, node, position, place, anchor))
                },
                fail: (_title: string, reason: string) => refuse(reason),
            }, refuse)
        })
    }

    return {
        importImage(windowId, filePath, position, label, place, beside) {
            if (!validateWindow(windowId)) return null
            // Jailed and there (importRefusal); a throw surfaces the reason
            // through import_images. As a drop does: the node references an
            // asset inside the document, so the board survives the file moving,
            // and the canvas takes the image's size. Same inode as the jailed
            // resolved path. Not a picture: no node (#1342).
            const refused = importRefusal(filePath)
            if (refused) throw new Error(refused)
            const anchor = anchorFor(beside)
            const { assetRef, dims } = embedAndProbeImage(filePath, { embedFile: refs.embedFile, readAsset: refs.readAsset })
            if (magerie.gpu && !dims) throw new Error(`${filePath} is not a picture Magerie can read.`)
            const pos = position ?? { x: 0, y: 0 }
            return land(windowId, createImportedImageNode(assetRef, dims, pos.x, pos.y, label), position, place, anchor)
        },

        importVideo(windowId, source, how, position, label, place, beside) {
            // As a paste copies (videoImport): probed, copied in by a worker,
            // the node landing once the copy is in; linked, a Video Proxy on
            // the file, as the drop's Link to File.
            return later(windowId, position, label, place, beside, (io, refuse) => {
                const copyable = refs.embedFileAsync ? null : "There is no document to copy the video into here."
                if ("url" in source) {
                    if (how === "link") return refuse("A web address can only be copied into the board: leave video out (or \"copy\"), or download the video and link the file.")
                    if (!/^https?:\/\/\S+$/i.test(source.url)) return refuse(`${source.url} is not a web address (http or https).`)
                    if (copyable) return refuse(copyable)
                    if (!importVideoAddress(source.url, io)) refuse("Downloading is unavailable here.")
                    return
                }
                const refused = importRefusal(source.filePath, VIDEO_ENDINGS)
                if (refused) return refuse(refused)
                const name = fileStem(source.filePath)
                if (how === "link") return linkVideoFile(source.filePath, name, io)
                if (copyable) return refuse(copyable)
                importVideoFile(source.filePath, name, io)
            })
        },

        importAudio(windowId, source, position, label, place, beside) {
            // As a drop embeds a sound (audioImport): probed, copied in by a
            // worker, the node landing once the copy is in. Never linked.
            return later(windowId, position, label, place, beside, (io, refuse) => {
                if (!refs.embedFileAsync) return refuse("There is no document to copy the sound into here.")
                if ("url" in source) {
                    if (!/^https?:\/\/\S+$/i.test(source.url)) return refuse(`${source.url} is not a web address (http or https).`)
                    if (!importAudioAddress(source.url, io)) refuse("Downloading is unavailable here.")
                    return
                }
                const refused = importRefusal(source.filePath, AUDIO_ENDINGS)
                if (refused) return refuse(refused)
                importAudioFile(source.filePath, fileStem(source.filePath), io)
            })
        },

        importModel(windowId, filePath, position, label, place, beside) {
            return later(windowId, position, label, place, beside, (io, refuse) => {
                const refused = importRefusal(filePath, MODEL_ENDINGS)
                if (refused) return refuse(refused)
                const file = readGlbFile(filePath, SCENE_IMPORT_MAX_BYTES)
                if (!file.ok) return refuse(file.error)
                // The scene first, the node once it is in: a file that does
                // not open leaves nothing on the board.
                const node = createGraphNode({ type: "scene", x: 0, y: 0, label: fileStem(filePath) })
                const notStarted = startSceneImport(node.id, file.bytes, result => {
                    if ("facts" in result) io.place(node)
                    else refuse(result.error)
                })
                if (notStarted !== null) refuse(notStarted)
            })
        },

        importTable(windowId, filePath, position, label, place, beside) {
            if (!validateWindow(windowId)) throw new Error(`Window not found: ${windowId}`)
            const refused = importRefusal(filePath, TABLE_ENDINGS)
            if (refused) throw new Error(refused)
            const anchor = anchorFor(beside)
            const node = createGraphNode({ type: "spreadsheet", x: position?.x ?? 0, y: position?.y ?? 0, label: label ?? fileStem(filePath) })
            const why = importTableFile(node.id, filePath)
            if (why !== null) throw new Error(why)
            return land(windowId, node, position, place, anchor)
        },
    }
}
