// Board ingestion from outside the graph: OS file drops and Omni Assets-tab
// library drops. Commits through NodeGraph's node-creation primitives, which
// is why the options interface is wide.

import { useCallback, useRef } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, Connection, NodeGraphAction } from "../types"
import { NODE_WIDTH, NODE_HEIGHT, FILE_DROP_SPACING, FILE_DROP_JITTER_RATIO } from "../types"
import { createGraphNode } from "../nodeFactory"
import { tryCreateFlipbookFromAnimatedImage } from "../flipbook"
import { computeScatterOffsets } from "../scatterOffsets"
import { dropSize, layoutDropRow } from "../dropLayout"
import type { FrameImageElement, VectorPath, VectorGroup } from "../../graph-model"
import { isAssetTooLarge, assetTooLargeMessage, embedFileAsync } from "../../document"
import { probeVideoParams, VIDEO_FILE_EXTENSIONS, AUDIO_FILE_EXTENSIONS } from "../../video"
import { wrapDocumentAsSubgraph } from "../wrapDocumentAsSubgraph"
import { createShaderNodeFromFile, SHADER_FILE_EXTENSIONS } from "../slFileDrop"
import { TABLE_FILE_EXTENSIONS, importTableFile } from "../../spreadsheet"
import { fileStem } from "../fileStem"
import { MESH_MAX_SLOTS } from "../../mesh"
import type { NodePackage } from "../../document"
import { NODE_PACKAGE_VERSION } from "../../document"
import { embedAndProbeImage, createImportedImageNode } from "../imageImport"
import { GLB_FILE_EXTENSIONS, SCENE_IMPORT_MAX_BYTES, readGlbFile, seedMeshFromGlb, glbPictureNodes, glbOpensAsScene, meshImportTooLarge } from "../glbImport"
import { noteOpenedAsScene } from "../scene"
import { startSceneImport } from "../../scene"
import { buildAddMalAssetPayload } from "../addMalAsset"
import type { AddMalAssetAction } from "../addMalAsset"
import { copyAssetTransfers } from "../copyAssetTransfers"
import { resolveLibraryRef } from "../../library"
import type { LibraryRegistry } from "../../library"
import { runChunked } from "../../progress"
import { nodeRegistry } from "../../nodes"
import { useDocumentOptional } from "../../context"
import { useContextMenuOptional } from "../../components"
import { useSettingsOptional } from "../../settings"
import { pickVideoDrop, anyCopyable } from "./videoDropChooser"
import type { VideoDropPick } from "./videoDropChooser"
import { videoNodeFor, videoProxyNodeFor } from "../videoImport"
import { audioNodeFor } from "../audioImport"
import { forkTake, jobTurn, takeRandom } from "../../determinism"
import type { UseGraphFileDropOptions, UseGraphFileDropResult } from "./types"

/** A dropped file's category, in the order the scatter cluster places them. */
export type FileDropKind = "mage" | "svg" | "lottie" | "shader" | "table" | "image" | "video" | "audio" | "mesh"

const SVG_FILE_EXTENSIONS = [".svg"]
/** dotLottie, or bare bodymovin JSON (a non-Lottie .json gets a toast). */
const LOTTIE_FILE_EXTENSIONS = [".lottie", ".json"]
const IMAGE_FILE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".tiff", ".tif"]

/** What dropping this file makes, by its extension; null: the drop skips it. */
export function fileDropKindOf(path: string): FileDropKind | null {
    const ext = path.slice(path.lastIndexOf(".")).toLowerCase()
    if (ext === ".mage") return "mage"
    if (SVG_FILE_EXTENSIONS.includes(ext)) return "svg"
    if (LOTTIE_FILE_EXTENSIONS.includes(ext)) return "lottie"
    if (SHADER_FILE_EXTENSIONS.includes(ext)) return "shader"
    if (TABLE_FILE_EXTENSIONS.includes(ext)) return "table"
    if (IMAGE_FILE_EXTENSIONS.includes(ext)) return "image"
    if (VIDEO_FILE_EXTENSIONS.includes(ext)) return "video"
    if (AUDIO_FILE_EXTENSIONS.includes(ext)) return "audio"
    if (GLB_FILE_EXTENSIONS.includes(ext)) return "mesh"
    return null
}

/** What the board takes, for the toast a skipped file gets. */
const DROP_TAKES = "images, video, sound, .glb models, .mage, .svg, Lottie, .sl shaders and spreadsheets (.xlsx, .csv, .tsv)"

/** A file the drop cannot take says so: a toast naming it, never a silent nothing. */
function noteSkipped(paths: string[]): void {
    if (paths.length === 0 || !magerie.progress) return
    const names = paths.map(p => p.split(/[\\/]/).pop() ?? p)
    const what = names.length === 1 ? names[0] : `${names.length} files`
    magerie.progress.fail(magerie.progress.start(`Can't import ${what}`, 100), `The board takes ${DROP_TAKES}.`)
}

/** A model's pictures that would not decode: one toast naming their slots,
 *  which draw in their plain colour instead. */
function noteUnreadablePictures(model: string, slots: string[]): void {
    if (!magerie.progress) return
    const what = slots.length === 1 ? `${slots[0]}'s picture` : `${slots.length} pictures`
    magerie.progress.fail(magerie.progress.start(`Can't read ${what} in ${model}`, 100), `${slots.join(", ")}: left out.`)
}

/** A model's glows by a second set of UVs that found no free slot: each takes
 *  one more in the draw (docs/design/3d-second-uvs.md). */
function noteGlowsLeftOut(model: string, slots: string[]): void {
    if (!magerie.progress) return
    const what = slots.length === 1 ? `${slots[0]}'s glow` : `${slots.length} glows`
    magerie.progress.fail(magerie.progress.start(`No room for ${what} in ${model}`, 100), `All ${MESH_MAX_SLOTS} slots are in use. ${slots.join(", ")}: glow left out.`)
}

/** A model with more materials than a mesh has slots: the rest draw with
 *  the first slot's picture, said once, by name. */
function noteFoldedMaterials(model: string, names: string[]): void {
    if (!magerie.progress || names.length === 0) return
    const what = names.length === 1 ? `${names[0]} has` : `${names.length} materials have`
    magerie.progress.fail(magerie.progress.start(`${what} no slot in ${model}`, 100), `A mesh has ${MESH_MAX_SLOTS} slots. ${names.join(", ")}: drawn with the first slot's picture.`)
}

type ProbeInfo = Parameters<Parameters<typeof probeVideoParams>[1]>[0]

/** The order a drop's kinds are placed in, so the scatter is stable. */
const DROP_KIND_ORDER: FileDropKind[][] = [["mage"], ["svg", "lottie", "shader", "table", "mesh"], ["image"], ["video", "audio"]]

/** What a drop of one kind imports, for its toast and its undo label. Every
 *  kind is named here, so a new one cannot read as an image. */
const IMPORT_NOUN: Record<FileDropKind, string> = {
    mage: "document", svg: "vector", lottie: "animation", shader: "shader", table: "table",
    image: "image", video: "video", audio: "audio", mesh: "model",
}
/** A single drop names its kind ("Importing video"); a multi-drop gives a
 *  count. */
export function importToastLabel(kinds: FileDropKind[]): string {
    return kinds.length === 1 ? `Importing ${IMPORT_NOUN[kinds[0]]}` : `Importing ${kinds.length} files`
}

/** The drop's undo label: "Import video", or "Import 3 files". */
export function importUndoLabel(kinds: FileDropKind[]): string {
    return kinds.length === 1 ? `Import ${IMPORT_NOUN[kinds[0]]}` : `Import ${kinds.length} files`
}

/**
 * Parse text into a NodePackage, or say why it is not one. Clipboard pastes
 * arrive from versions of Magerie we do not control, so this is the one place
 * that decides a blob is a package.
 */
export function parsePackageFile(
    text: string,
): { ok: true; pkg: NodePackage } | { ok: false; error: string } {
    let parsed: unknown
    try {
        parsed = JSON.parse(text)
    } catch {
        return { ok: false, error: "Not a Magerie package (unreadable file)" }
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { ok: false, error: "Not a Magerie package" }
    }
    const pkg = parsed as Partial<NodePackage>
    // importPackage walks it: a toast here, not a crash deep in the import.
    if (!Array.isArray(pkg.nodes)) {
        return { ok: false, error: "Not a Magerie package (no nodes)" }
    }
    if (pkg.nodes.length === 0) {
        return { ok: false, error: "That package is empty" }
    }
    // importPackage THROWS on a version mismatch, which would take the board
    // down.
    if (pkg.version !== NODE_PACKAGE_VERSION) {
        return {
            ok: false,
            error: pkg.version === undefined
                ? "Not a Magerie package (no format version)"
                : `That package was made by a different version of Magerie (format ${String(pkg.version)}, this build reads ${NODE_PACKAGE_VERSION})`,
        }
    }
    return { ok: true, pkg: parsed as NodePackage }
}

export { probeImageDimensions } from "../imageImport"

/** A drop keeps its point (no `placeGroup`); an Omni click / keyboard add
 *  first moves the group clear of existing nodes. */
export interface AddAssetPlacement {
    placeGroup?: (nodes: GraphNode[]) => void
}

export function useGraphFileDrop(options: UseGraphFileDropOptions): UseGraphFileDropResult {
    const {
        latestNodesRef,
        latestConnectionsRef,
        selectedNodeIdsRef,
        isMountedRef,
        containerBounds,
        updateContainerBounds,
        screenToWorld,
        documentRegistry,
        setNodes,
        setConnections,
        bumpNodeZOrder,
        emitAction,
        selectNodes,
        setNodeInstanceState,
        onAction,
        frameDrops,
    } = options

    const docContext = useDocumentOptional()
    // Read at drop time: both context values change identity every render.
    const menu = useContextMenuOptional()
    const menuRef = useRef(menu)
    menuRef.current = menu
    const settings = useSettingsOptional()
    const settingsRef = useRef(settings)
    settingsRef.current = settings

    /** A .glb's Mesh node (its picture wired in when the file has one),
     *  centred on (x, y); null with the reason logged and toasted. */
    const meshFromGlb = useCallback((path: string, bytes: ArrayBuffer, x: number, y: number, extraNodes: GraphNode[], extraConnections: Connection[]): GraphNode | null => {
        const fail = (reason: string) => {
            console.warn(`[NodeGraph] Model import failed for ${path}: ${reason}`)
            if (magerie.progress) magerie.progress.fail(magerie.progress.start(`Importing ${path.split(/[\\/]/).pop() ?? "model"}`, 100), reason)
            return null
        }
        const tooLarge = meshImportTooLarge(bytes)
        if (tooLarge) return fail(tooLarge)
        const created = createGraphNode({ type: "mesh", x, y })
        const seeded = seedMeshFromGlb(created.id, bytes)
        if (!seeded.ok) return fail(seeded.error)
        const stem = fileStem(path)
        let node: GraphNode = {
            ...created,
            ...(stem ? { label: stem } : {}),
            x: created.x - (created.width ?? NODE_WIDTH) / 2,
            y: created.y - (created.height ?? NODE_HEIGHT) / 2,
        }
        if (docContext) {
            const picture = glbPictureNodes(node, bytes, docContext)
            if (picture) {
                extraNodes.push(...picture.nodes)
                extraConnections.push(...picture.connections)
                // A Material input for each of the file's slots.
                if (picture.materialSlots) node = { ...node, params: { ...node.params, materialSlots: picture.materialSlots } }
                if (picture.unreadable) noteUnreadablePictures(stem || "the model", picture.unreadable)
                if (picture.noRoom) noteGlowsLeftOut(stem || "the model", picture.noRoom)
            }
        }
        noteFoldedMaterials(stem || "the model", magerie.mesh?.glbFoldedMaterials?.(bytes) ?? [])
        return node
    }, [docContext])

    /** The drop's way back (6.1): the Scene node swapped for a Mesh node of
     *  the same file, where it stood. A removal and an add: two undo steps. */
    const openSceneAsMesh = useCallback((sceneNodeId: string, path: string) => {
        const scene = latestNodesRef.current.find(n => n.id === sceneNodeId)
        if (!scene) return
        const file = readGlbFile(path)
        if (!file.ok) {
            console.warn(`[NodeGraph] Model import failed for ${path}: ${file.error}`)
            if (magerie.progress) magerie.progress.fail(magerie.progress.start("Opening as one Mesh", 100), file.error)
            return
        }
        const extraNodes: GraphNode[] = []
        const extraConnections: Connection[] = []
        const cx = scene.x + (scene.width ?? NODE_WIDTH) / 2, cy = scene.y + (scene.height ?? NODE_HEIGHT) / 2
        const mesh = meshFromGlb(path, file.bytes, cx, cy, extraNodes, extraConnections)
        if (!mesh) return
        const added = [mesh, ...extraNodes]
        setNodes(prev => {
            const next = [...prev.filter(n => n.id !== sceneNodeId), ...added]
            latestNodesRef.current = next
            return next
        })
        setConnections(prev => {
            const next = [...prev.filter(c => c.fromNodeId !== sceneNodeId && c.toNodeId !== sceneNodeId), ...extraConnections]
            latestConnectionsRef.current = next
            return next
        })
        emitAction({ type: "removeNodes", nodeIds: [sceneNodeId] })
        emitAction({ type: "addNodes", nodes: added, ...(extraConnections.length ? { connections: extraConnections } : {}), label: "Open as one Mesh" })
        bumpNodeZOrder(added.map(n => n.id))
        selectNodes([mesh.id])
    }, [latestNodesRef, latestConnectionsRef, meshFromGlb, setNodes, setConnections, emitAction, bumpNodeZOrder, selectNodes])

    /**
     *   brush    -> the Brush node is always cloned. MAL shape / grain deps
     *               are instanced (`mal:<id>` refs, no bytes); userLib /
     *               embedded deps are cloned with their bytes so the saved
     *               doc is self-contained.
     *   image    -> instance: assetRef points at the source library, no bytes.
     *   subgraph -> instance with portSlots / assetSlots copied; the interior
     *               graph comes from the source's `subgraph` sidecar at runtime
     *               (syncInstanceSharedState).
     */
    const handleAddMalAsset = useCallback((
        action: AddMalAssetAction,
        worldX: number,
        worldY: number,
        opts?: AddAssetPlacement,
    ) => {
        const registry = action.ref.kind === "embedded"
            ? documentRegistry
            : resolveLibraryRef(action.ref)
        if (!registry) return
        const handle = docContext?.handle ?? null
        const payload = buildAddMalAssetPayload(action, {
            world: { x: worldX, y: worldY },
            hasDocHandle: !!handle,
            registry,
        })
        if (!payload) return
        opts?.placeGroup?.(payload.nodes)

        // Without a doc handle the refs already point at the source library.
        // A transfer's `sourceLibId` reads another userLib's blobs, so a saved
        // .mage depends only on itself and MAL.
        if (handle) copyAssetTransfers(handle, payload.assetWrites, registry)

        setNodes(prev => {
            const next = [...prev, ...payload.nodes]
            latestNodesRef.current = next
            return next
        })
        bumpNodeZOrder(payload.nodes.map(n => n.id))
        if (payload.connections.length > 0) {
            setConnections(prev => {
                const next = [...prev, ...payload.connections]
                latestConnectionsRef.current = next
                return next
            })
        }
        // One grouped action, one undo entry: per-node emits made the first
        // Cmd+Z silently unplug a grained brush's grain wire.
        const primary = payload.nodes.find(n => n.id === payload.primarySelectionId)
        emitAction({
            type: "addNodes",
            nodes: payload.nodes,
            connections: payload.connections,
            label: `Add ${primary?.label || primary?.type || action.assetType}`,
        })
        selectNodes([payload.primarySelectionId])
    }, [docContext, emitAction, selectNodes, documentRegistry])

    // .mage -> Subgraph node; .svg / Lottie -> Frame; .sl -> Shader node;
    // .csv / .tsv -> Spreadsheet node;
    // video -> Video (copied in) or Video Proxy (linked), as the person picks;
    // audio -> Audio Source; images -> Image or Flipbook.
    const handleFileDrop = useCallback((files: string[], screenX: number, screenY: number) => {
        updateContainerBounds()

        const containerX = screenX - containerBounds.current.x
        const containerY = screenY - containerBounds.current.y

        const worldPos = screenToWorld(containerX, containerY)

        const filesArray = Array.isArray(files) ? files : Array.from(files as ArrayLike<string>)

        // Ordered by kind so the scatter places them stably.
        type DropItem = { kind: FileDropKind; path: string }
        const drops: DropItem[] = []
        const kinds = filesArray.map(fileDropKindOf)
        for (const group of DROP_KIND_ORDER) {
            for (let i = 0; i < filesArray.length; i++) {
                const kind = kinds[i]
                if (kind && group.includes(kind)) drops.push({ kind, path: filesArray[i] })
            }
        }

        noteSkipped(filesArray.filter((_, i) => kinds[i] === null))
        if (drops.length === 0) return

        // One scatter for every kind, so a mixed drop reads as one cluster;
        // tuned to overlap images heavily (a stack) without a diagonal pile.
        const dropOffsets = computeScatterOffsets(drops.length, FILE_DROP_SPACING, FILE_DROP_JITTER_RATIO, takeRandom("dropScatter") ?? Math.random)
        let dropOffsetIdx = 0

        // A selection changed mid-drop wins over auto-selecting the drop.
        const selectionAtStart = new Set(selectedNodeIdsRef.current)

        // The drop makes its nodes across event-loop turns; it mints from a
        // stream of its own, so an edit made meanwhile shifts no id of either,
        // and takes a turn per file and one at the commit, so a replay lands
        // each among the clicks where its take did.
        const inDrop = forkTake("drop")

        // SVG members ride the nodes' addNodes action: one undo entry.
        const importedPaths: VectorPath[] = []
        const importedGroups: VectorGroup[] = []
        // A model's pictures and materials, wired in, ride the same entry.
        const extraNodes: GraphNode[] = []
        const extraConnections: Connection[] = []
        // Each model's own of them, by its node.
        const brought = new Map<string, GraphNode[]>()

        // Fire-and-forget: the native callback is void, and the user keeps
        // working behind the progress toast.
        void (async () => {
            // A video asks what it becomes before anything lands; closing the
            // chooser without a pick drops the videos, and the rest still land.
            const videoPaths = drops.filter(d => d.kind === "video").map(d => d.path)
            let videoPick: VideoDropPick | null = null
            if (videoPaths.length > 0) {
                const settingsCtx = settingsRef.current
                videoPick = await pickVideoDrop(
                    settingsCtx?.settings.droppedVideos ?? "ask",
                    menuRef.current,
                    { x: screenX, y: screenY },
                    anyCopyable(videoPaths),
                    (pick) => settingsCtx?.updateSettings({ droppedVideos: pick }),
                )
                if (!videoPick) {
                    for (let i = drops.length - 1; i >= 0; i--) if (drops[i].kind === "video") drops.splice(i, 1)
                    if (drops.length === 0) return
                }
            }

            const label = importToastLabel(drops.map(d => d.kind))

            // A video picked for copying, copied in by a worker; a file too
            // large to hold, or one that fails to copy, links instead and says so.
            const copyVideoIn = async (path: string): Promise<string | null> => {
                const st = magerie.fs.stat(path)
                const size = st.ok ? st.value.size : 0
                const why = isAssetTooLarge(size) ? assetTooLargeMessage(size) : null
                const ref = why ? null : await embedFileAsync(docContext?.handle ?? null, path)
                if (!ref && magerie.progress) {
                    const name = fileStem(path) || "video"
                    magerie.progress.fail(magerie.progress.start(`Linked ${name} to its file`, 100), why ?? "Could not copy it into the board")
                }
                return ref
            }

            // One file's node, synchronously: `info` is a video or sound's probe.
            const makeNode = (item: DropItem, info: ProbeInfo | null, copiedRef: string | null): GraphNode | null => {
                    const offset = dropOffsets[dropOffsetIdx]
                    if (item.kind === "mage") {
                    const result = wrapDocumentAsSubgraph(item.path, docContext?.handle ?? null, {
                        x: worldPos.x + offset.dx,
                        y: worldPos.y + offset.dy,
                        registry: nodeRegistry,
                    })
                    if (!result.ok) {
                        console.warn(`[NodeGraph] Failed to import ${item.path}: ${result.error.message}`)
                        return null
                    }
                    dropOffsetIdx++
                    const node = result.value.node
                    node.x -= (node.width ?? NODE_WIDTH) / 2
                    node.y -= (node.height ?? NODE_HEIGHT) / 2
                    for (const w of result.value.warnings) {
                        console.warn(`[NodeGraph] Import warning (${item.path}): ${w}`)
                    }
                    // So painted Image nodes inside render at once.
                    if (setNodeInstanceState) {
                        for (const r of result.value.canvasStateRestores) {
                            setNodeInstanceState(r.nodeId, r.key, r.value)
                        }
                    }
                    return node
                }

                if (item.kind === "svg" || item.kind === "lottie") {
                    // Into the Frame under the drop, or a new Frame: the Frame port's.
                    const node = frameDrops.vector(item.kind, item.path, worldPos.x + offset.dx, worldPos.y + offset.dy, latestNodesRef.current, importedPaths, importedGroups)
                    dropOffsetIdx++
                    return node
                }

                if (item.kind === "shader") {
                    const node = createShaderNodeFromFile(item.path, worldPos.x + offset.dx, worldPos.y + offset.dy)
                    dropOffsetIdx++
                    return node
                }

                if (item.kind === "mesh") {
                    // The import rule (docs/design/3d-scene-node.md 6.1): a
                    // place opens as a Scene node, one object as a Mesh node,
                    // named for the file and made before the node is added:
                    // the add is the one undo step. The drop asks nothing.
                    dropOffsetIdx++
                    const fail = (reason: string) => {
                        console.warn(`[NodeGraph] Model import failed for ${item.path}: ${reason}`)
                        if (magerie.progress) magerie.progress.fail(magerie.progress.start(`Importing ${item.path.split(/[\\/]/).pop() ?? "model"}`, 100), reason)
                        return null
                    }
                    const file = readGlbFile(item.path, SCENE_IMPORT_MAX_BYTES)
                    if (!file.ok) return fail(file.error)
                    const x = worldPos.x + offset.dx, y = worldPos.y + offset.dy
                    if (!glbOpensAsScene(file.bytes)) {
                        const before = extraNodes.length
                        const mesh = meshFromGlb(item.path, file.bytes, x, y, extraNodes, extraConnections)
                        if (mesh) brought.set(mesh.id, extraNodes.slice(before))
                        return mesh
                    }
                    // On a worker: the node lands now and shows the import's
                    // progress and a Cancel; a file that does not open says
                    // why in its body and in a toast.
                    const created = createGraphNode({ type: "scene", x, y })
                    const path = item.path
                    const notStarted = startSceneImport(created.id, file.bytes, result => {
                        if ("facts" in result) noteOpenedAsScene(created.id, () => openSceneAsMesh(created.id, path))
                        else if (!result.cancelled) fail(result.error)
                    })
                    if (notStarted !== null) return fail(notStarted)
                    const stem = fileStem(item.path)
                    let node: GraphNode = {
                        ...created,
                        ...(stem ? { label: stem } : {}),
                        x: created.x - (created.width ?? NODE_WIDTH) / 2,
                        y: created.y - (created.height ?? NODE_HEIGHT) / 2,
                    }
                    return node
                }

                if (item.kind === "table") {
                    // A Spreadsheet node named for the file, its workbook
                    // filled before the node is added: the table rides no
                    // params and no undo entry.
                    dropOffsetIdx++
                    const created = createGraphNode({ type: "spreadsheet", x: worldPos.x + offset.dx, y: worldPos.y + offset.dy })
                    const reason = importTableFile(created.id, item.path)
                    if (reason !== null) {
                        console.warn(`[NodeGraph] Table import failed for ${item.path}: ${reason}`)
                        if (magerie.progress) magerie.progress.fail(magerie.progress.start(`Importing ${item.path.split(/[\\/]/).pop() ?? "table"}`, 100), reason)
                        return null
                    }
                    const stem = fileStem(item.path)
                    return {
                        ...created,
                        ...(stem ? { label: stem } : {}),
                        x: created.x - (created.width ?? NODE_WIDTH) / 2,
                        y: created.y - (created.height ?? NODE_HEIGHT) / 2,
                    }
                }

                if (item.kind === "video") {
                    // Copied in: a Video node holding the bytes.
                    if (info && copiedRef) {
                        const node = videoNodeFor(copiedRef, info, "")
                        node.x = worldPos.x + offset.dx - (node.width ?? NODE_WIDTH) / 2
                        node.y = worldPos.y + offset.dy - (node.height ?? NODE_HEIGHT) / 2
                        dropOffsetIdx++
                        return node
                    }
                    // Linked: a Video Proxy references the path plus a stable
                    // GUID (relinking matches on it).
                    if (!info) {
                        // The probe decides acceptance: .mkv on macOS
                        // (AVFoundation can't read it) gets a toast.
                        console.warn(`[NodeGraph] Failed to read video ${item.path}`)
                        if (magerie.progress) {
                            const pid = magerie.progress.start(`Importing ${item.path.split("/").pop() ?? "video"}`, 100)
                            magerie.progress.fail(pid, "Format not supported on this platform. Convert to MP4")
                        }
                        return null
                    }
                    const newNode = videoProxyNodeFor(item.path, info, "")
                    newNode.x = worldPos.x + offset.dx - (newNode.width ?? NODE_WIDTH) / 2
                    newNode.y = worldPos.y + offset.dy - (newNode.height ?? NODE_HEIGHT) / 2
                    dropOffsetIdx++
                    return newNode
                }

                // Audio is embedded.
                if (item.kind === "audio") {
                    if (!info) {
                        console.warn(`[NodeGraph] Failed to read audio ${item.path}`)
                        return null
                    }
                    // No path fallback: the executor reads assetRef through
                    // readAsset, so a path makes a healthy-looking node that
                    // never sounds. A failed embed fails the DROP.
                    const audioRef = docContext?.embedFile?.(item.path) ?? null
                    if (!audioRef) {
                        const name = item.path.split(/[\\/]/).pop() ?? "audio"
                        // Unreadable vs over the limit (uncompressed audio: a
                        // 3 hour WAV is ~1.9 GB): the user's next step differs.
                        const st = magerie.fs.stat(item.path)
                        const size = st.ok ? st.value.size : 0
                        const reason = isAssetTooLarge(size)
                            ? assetTooLargeMessage(size)
                            : "Could not read the file"
                        console.warn(`[NodeGraph] Could not embed audio ${item.path}: ${reason}`)
                        if (magerie.progress) {
                            const pid = magerie.progress.start(`Importing ${name}`, 100)
                            magerie.progress.fail(pid, reason)
                        }
                        return null
                    }
                    const newNode = audioNodeFor(audioRef, info, "")
                    newNode.x = worldPos.x + offset.dx - (newNode.width ?? NODE_WIDTH) / 2
                    newNode.y = worldPos.y + offset.dy - (newNode.height ?? NODE_HEIGHT) / 2
                    dropOffsetIdx++
                    return newNode
                }

                // Multi-frame images (GIF / WebP / APNG) become a Flipbook;
                // its per-frame PNGs are the durable copy, so the original is
                // not embedded.
                const fileBytes = magerie.fs.readFileBuffer(item.path)
                if (fileBytes.ok) {
                    const fbNode = tryCreateFlipbookFromAnimatedImage(
                        fileBytes.value, worldPos.x + offset.dx, worldPos.y + offset.dy)
                    if (fbNode) {
                        fbNode.x -= (fbNode.width ?? NODE_WIDTH) / 2
                        fbNode.y -= (fbNode.height ?? NODE_HEIGHT) / 2
                        dropOffsetIdx++
                        return fbNode
                    }
                }
                // Shared with an agent's import_images.
                const { assetRef, dims } = embedAndProbeImage(item.path, docContext)
                // ONTO a Frame: a member element (the Frame port's drops).
                if (frameDrops.image({ kind: "asset", assetRef }, dims, worldPos.x + offset.dx, worldPos.y + offset.dy, latestNodesRef.current)) {
                    dropOffsetIdx++
                    return null
                }
                const newNode = createImportedImageNode(assetRef, dims, worldPos.x + offset.dx, worldPos.y + offset.dy)
                // A drop centres the node on the pointer.
                newNode.x -= (newNode.width ?? NODE_WIDTH) / 2
                newNode.y -= (newNode.height ?? NODE_HEIGHT) / 2
                dropOffsetIdx++
                return newNode
            }

            let processed: (GraphNode | null)[]
            try {
                processed = await runChunked<DropItem, GraphNode | null>(drops, async (item, index) => {
                    const turn = jobTurn(inDrop, index)
                    if (turn) await turn
                    // Unmounted (a document switch): throwing fails the toast
                    // and skips the commit. Bytes already embedded in the old
                    // document are orphaned there.
                    if (!isMountedRef.current) {
                        throw new Error("Document changed during import; aborting")
                    }
                    // A video or sound is probed first, so its node lands in one
                    // committed shape; the ORIGINAL, as an embedded ref is not
                    // probeable.
                    const info = item.kind === "video" || item.kind === "audio"
                        ? await new Promise<ProbeInfo>(resolve => probeVideoParams(item.path, resolve))
                        : null
                    const copiedRef = item.kind === "video" && info && videoPick === "copy" ? await copyVideoIn(item.path) : null
                    return inDrop(() => makeNode(item, info, copiedRef))
                }, { label, total: drops.length })
            } catch (err) {
                // runWithProgress already failed the toast; swallow so the
                // closure does not reject unhandled.
                console.warn("[NodeGraph] file drop aborted:", err)
                return
            }

            const commitTurn = jobTurn(inDrop, drops.length)
            if (commitTurn) await commitTurn
            if (!isMountedRef.current) return

            // Every dropped node is named for its file here and nowhere else,
            // so no kind can forget. A .mage keeps its document's name.
            processed.forEach((node, j) => {
                if (node && drops[j].kind !== "mage") node.label = fileStem(drops[j].path) || node.label
            })

            const dropped = processed.filter((n): n is GraphNode => n !== null)
            // Two or more side by side, by their own sizes (dropLayout.ts); a
            // file that went into a Frame is a member, not one of these. The
            // nodes a model brings keep their place beside it.
            if (dropped.length > 1) {
                const rect = (n: GraphNode) => ({ x: n.x, y: n.y, width: n.width ?? NODE_WIDTH, height: n.height ?? NODE_HEIGHT })
                const own = (n: GraphNode) => brought.get(n.id) ?? []
                const at = layoutDropRow(dropped.map(n => dropSize(rect(n), own(n).map(rect))), worldPos.x, worldPos.y)
                dropped.forEach((n, i) => {
                    const dx = at[i].x - n.x, dy = at[i].y - n.y
                    for (const m of own(n)) { m.x += dx; m.y += dy }
                    n.x = at[i].x
                    n.y = at[i].y
                })
            }
            const newNodes = [...dropped, ...extraNodes]
            const hasMembers = importedPaths.length > 0 || importedGroups.length > 0
            if (newNodes.length === 0 && !hasMembers) return

            if (newNodes.length > 0) {
                setNodes((prev) => {
                    const next = [...prev, ...newNodes]
                    latestNodesRef.current = next
                    return next
                })
            }
            if (extraConnections.length > 0) {
                setConnections(prev => {
                    const next = [...prev, ...extraConnections]
                    latestConnectionsRef.current = next
                    return next
                })
            }
            // The local half; the action below is history and pipeline.
            if (hasMembers) frameDrops.appendMembers(importedPaths, importedGroups)

            if (onAction) {
                // Cmd+Z reverts the whole drop, or a cancelled drop's part.
                const label = importUndoLabel(drops.map(d => d.kind))
                emitAction({
                    type: "addNodes",
                    nodes: newNodes,
                    ...(extraConnections.length ? { connections: extraConnections } : {}),
                    ...(importedPaths.length ? { paths: importedPaths } : {}),
                    ...(importedGroups.length ? { groups: importedGroups } : {}),
                    label,
                })
            }

            if (newNodes.length === 0) return
            bumpNodeZOrder(newNodes.map(n => n.id))

            // Every way the selection changes mid-drop flows through
            // selectedNodeIdsRef, so comparing to the snapshot covers them.
            const currentSelection = selectedNodeIdsRef.current
            let selectionUnchanged = currentSelection.size === selectionAtStart.size
            if (selectionUnchanged) {
                for (const id of selectionAtStart) {
                    if (!currentSelection.has(id)) { selectionUnchanged = false; break }
                }
            }
            if (selectionUnchanged) {
                selectNodes(dropped.map(n => n.id))
            }
        })()
    }, [screenToWorld, selectNodes, emitAction, updateContainerBounds, onAction, docContext, frameDrops, meshFromGlb, openSceneAsMesh])

    const handleFileDropRef = useRef(handleFileDrop)
    handleFileDropRef.current = handleFileDrop

    const stableHandleFileDrop = useCallback((files: string[], x: number, y: number) => {
        handleFileDropRef.current(files, x, y)
    }, [])

    return { handleAddMalAsset, stableHandleFileDrop }
}
