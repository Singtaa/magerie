// Cmd+V resolution, in order: (0) the lasso pixel clipboard, (1) in-memory
// node paste (recentred across boards), then the classifier's ranked intents
// (#1090): a NodePackage as system clipboard text, clipboard files (what
// dropping them makes), a table (a Spreadsheet node, before the picture of
// its cells), a system clipboard image, an address (a Webpage node, or an
// image fetched into an Image node), SVG markup (a Frame), one colour (a
// Color node), and any other text (a Text node).
// 0 and 1 exclude each other: each copy invalidates the other through
// `magerie.getClipboardChangeCount()`.
// A paste lands centred on the view (a keyboard paste has no cursor), but
// never over an earlier node: it takes the nearest free spot (#1138).

import { useCallback } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, Connection, NodeGraphAction } from "../types"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import { createGraphNode } from "../nodeFactory"
import { askToStartOnMount } from "../startAsks"
import { VIDEO_DEFAULT_WIDTH, videoNodeHeight } from "../webpageVideoLayout"
import { tryCreateFlipbookFromAnimatedImage } from "../flipbook"
import { computeFitRatioSize } from "../imageContainTransform"
import { probeImageDimensions, parsePackageFile, fileDropKindOf } from "./useGraphFileDrop"
import { createImportedImageNode } from "../imageImport"
import { fileStem } from "../fileStem"
import { importPackage, isAssetTooLarge, assetTooLargeMessage, embedFileAsync } from "../../document"
import type { NodePackage } from "../../document"
import { encodePixelBufferPng } from "../../lasso"
import type { PixelClipboardEntry } from "../../lasso"
import { useDocumentOptional } from "../../context"
import { classifyPaste, describePaste, pasteIntentLabel, readClipboardSnapshot } from "../../paste"
import type { MediaKind, PasteIntent, PasteIntentKind, SpreadsheetIntent } from "../../paste"
import type { VectorGroup, VectorPath } from "../../graph-model"
import { seedSpreadsheetFromPaste } from "../../spreadsheet"
import type { UsePasteNodesOptions, UsePasteNodesResult, PasteResult } from "./types"
import { notePaste, notePasteImage } from "../../record"
import { nearestFreeSpot, withNameTag } from "../spawnPlacement"
import { importVideoFile, importVideoAddress } from "../videoImport"
import type { VideoImportIO } from "../videoImport"

/** The largest table text a paste imports (the clipboard flavours' cap). */
const MAX_PASTED_TABLE_CHARS = 50 * 1024 * 1024
const TOO_LARGE_FOR_A_SHEET = "Too large for a sheet (over 50 MB)"
/** The longest text a paste puts in a Text node: it rides params and undo. */
const MAX_PASTED_TEXT_CHARS = 64 * 1024
/** How long an image address gets to answer. */
const IMAGE_URL_TIMEOUT_SECONDS = 30

/** The last board paste the classifier decided, for tests (#1090): what the
 *  clipboard matched and what the board did with it. */
let lastPasteDecision: { intents: PasteIntent[]; chosen: PasteIntent | null } | null = null
export function _lastPasteDecisionForTests(): { intents: PasteIntent[]; chosen: PasteIntent | null } | null {
    return lastPasteDecision
}

/** The text a paste carried (an address, markup, a colour), for the take. */
function pastedText(i: PasteIntent): string | undefined {
    if ("url" in i) return i.url
    if ("urls" in i) return i.urls.join("\n")
    if ("markup" in i) return i.markup
    if ("hex" in i) return i.hex
    if ("text" in i && typeof i.text === "string") return i.text
    return undefined
}

export function usePasteNodes(options: UsePasteNodesOptions): UsePasteNodesResult {
    const {
        latestNodesRef,
        latestConnectionsRef,
        containerSize,
        containerBounds,
        updateContainerBounds,
        importPackageAtScreenPositionRef,
        getViewport,
        pasteFromClipboard,
        setNodes,
        setConnections,
        bumpNodeZOrder,
        selectNodes,
        emitAction,
        tryPastePixelsRef,
        dropFiles,
        frameDrops,
        measuredNodeHeights,
    } = options

    const docContext = useDocumentOptional()

    /** Moves each of `made` (placed, not yet added) to the free spot nearest
     *  its own, clear of the board's nodes and of the ones before it: one
     *  where it shows whole on the view, else one with its centre on the view,
     *  else its own spot. Room counts each node's name tag (spawnPlacement). */
    const placeClear = useCallback((made: readonly GraphNode[]) => {
        const rectOf = (n: GraphNode) => ({
            x: n.x,
            y: n.y,
            width: n.width ?? NODE_WIDTH,
            height: n.height ?? measuredNodeHeights?.current.get(n.id) ?? NODE_HEIGHT,
        })
        const occupied = latestNodesRef.current.map(rectOf)
        const { width: cw, height: ch } = containerSize.current
        const vp = getViewport()
        const view = { x: -vp.x / vp.scale, y: -vp.y / vp.scale, width: cw / vp.scale, height: ch / vp.scale }
        for (const node of made) {
            const rect = rectOf(node)
            // nearestFreeSpot keeps a centre on the view it is given: inset by
            // half the node and its tag, the whole node is on the view.
            const room = withNameTag(rect)
            const whole = { x: view.x + room.width / 2, y: view.y + room.height / 2, width: view.width - room.width, height: view.height - room.height }
            let spot = whole.width > 0 && whole.height > 0 ? nearestFreeSpot(rect, occupied, whole) : rect
            if (spot.x === rect.x && spot.y === rect.y) spot = nearestFreeSpot(rect, occupied, view)
            node.x = spot.x
            node.y = spot.y
            occupied.push(rectOf(node))
        }
    }, [latestNodesRef, measuredNodeHeights, containerSize, getViewport])

    const pasteEntryAsNewImageNode = useCallback((entry: PixelClipboardEntry): boolean => {
        // embedBuffer, never a tempDir path: the OS sweeps those.
        const png = encodePixelBufferPng(entry.textureId)
        if (!png) return false
        const assetRef = docContext?.embedBuffer(png, "png")
        if (!assetRef) return false

        const { width: cw, height: ch } = containerSize.current
        const vp = getViewport()
        const worldX = (cw / 2 - vp.x) / vp.scale
        const worldY = (ch / 2 - vp.y) / vp.scale

        const newNode = createGraphNode({ type: "image", x: worldX, y: worldY })
        // The buffer's aspect, as file drop does.
        let finalW = newNode.width ?? NODE_WIDTH
        let finalH = newNode.height ?? NODE_HEIGHT
        const fitted = computeFitRatioSize(finalW, finalH, entry.width, entry.height, "image")
        finalW = fitted.width
        finalH = fitted.height
        newNode.width = finalW
        newNode.height = finalH
        newNode.x -= finalW / 2
        newNode.y -= finalH / 2
        newNode.params = {
            ...newNode.params,
            assetRef,
            canvasWidth: entry.width,
            canvasHeight: entry.height,
        }
        placeClear([newNode])

        setNodes(prev => { const next = [...prev, newNode]; latestNodesRef.current = next; return next })
        emitAction({ type: "addNode", node: newNode })
        bumpNodeZOrder([newNode.id])
        selectNodes([newNode.id])
        return true
    }, [docContext, containerSize, getViewport, setNodes, latestNodesRef, emitAction, bumpNodeZOrder, selectNodes, placeClear])

    /** Adds a node-clipboard paste to the board: from another board, recentred
     *  on the view. */
    const landPastedNodes = useCallback((result: PasteResult) => {
        const { nodes: newNodes, connections: newConnections, idMap, cloneIdMap, layerIdMaps, frameIds } = result

        // None of the originals here: from another board, so recentre.
        const currentNodeIds = new Set(latestNodesRef.current.map(n => n.id))
        const isCrossBoard = ![...idMap.keys()].some(id => currentNodeIds.has(id))
        if (isCrossBoard && newNodes.length > 0) {
            const minX = Math.min(...newNodes.map(n => n.x))
            const maxX = Math.max(...newNodes.map(n => n.x + (n.width ?? NODE_WIDTH)))
            const minY = Math.min(...newNodes.map(n => n.y))
            const maxY = Math.max(...newNodes.map(n => n.y + (n.height ?? NODE_HEIGHT)))
            const groupCenterX = (minX + maxX) / 2
            const groupCenterY = (minY + maxY) / 2

            const { width: cw, height: ch } = containerSize.current
            const vp = getViewport()
            const worldCenterX = (cw / 2 - vp.x) / vp.scale
            const worldCenterY = (ch / 2 - vp.y) / vp.scale

            const dx = worldCenterX - groupCenterX
            const dy = worldCenterY - groupCenterY
            for (const n of newNodes) {
                n.x += dx
                n.y += dy
            }
        }

        setNodes(prev => {
            const next = [...prev, ...newNodes]
            latestNodesRef.current = next
            return next
        })
        setConnections(prev => {
            const next = [...prev, ...newConnections]
            latestConnectionsRef.current = next
            return next
        })

        for (const node of newNodes) {
            emitAction({ type: "addNode", node })
        }
        for (const conn of newConnections) {
            emitAction({ type: "addConnection", connection: conn })
        }

        emitAction({ type: "clonePaintedTextures", idMap: cloneIdMap, layerIdMaps, frameIds, source: result.source })

        bumpNodeZOrder(newNodes.map(n => n.id))
        selectNodes(newNodes.map(n => n.id))
    }, [latestNodesRef, containerSize, getViewport, setNodes, setConnections, latestConnectionsRef, emitAction, bumpNodeZOrder, selectNodes])

    // `as`: only that intent of the system clipboard ("Paste as", and
    // Cmd+Shift+V for text); the pixel and node clipboards are Cmd+V's alone.
    const paste = useCallback((as?: PasteIntentKind) => {
        if (!as && tryPastePixelsRef?.current?.()) return

        const result = as ? null : pasteFromClipboard()
        // A carried video still being staged into this document on a worker:
        // the nodes land once it is, so none shows a video it does not hold.
        if (result?.ready) {
            const progressId = magerie.progress ? magerie.progress.start("Copying into the board") : 0
            void result.ready.then((ok) => {
                if (!ok) {
                    if (progressId) magerie.progress.fail(progressId, "The copied video is gone. Copy it again.")
                    return
                }
                if (progressId) magerie.progress.done(progressId)
                landPastedNodes(result)
            })
            return
        }
        if (result) {
            landPastedNodes(result)
            return
        }

        // How a brush copied on magerie.com arrives: the in-memory package is
        // invalidated the moment another app copies. After it so an in-app copy
        // wins, before files and images as the more specific match.
        // No toast for a parse failure: text starting with "{" is far more
        // often ordinary text than a broken package (it is not a package intent).
        const pastePackage = (parsed: ReturnType<typeof parsePackageFile>): boolean => {
            const importer = importPackageAtScreenPositionRef?.current
            if (parsed.ok && importer) {
                // The ASSET-AWARE importer: only it fetches and embeds the
                // { $asset: hash } shape and grain; bare importPackage
                // gives a wired brush with blank maps. Screen coords at the
                // viewport centre (a keyboard paste has no cursor).
                updateContainerBounds()
                const { width: cw, height: ch } = containerSize.current
                const handled = importer(
                    parsed.pkg,
                    containerBounds.current.x + cw / 2,
                    containerBounds.current.y + ch / 2,
                )
                if (handled) return true
            }
            return false
        }

        // A pasted video goes inside the document: a Video node (videoImport).
        const videoIO = (): VideoImportIO => ({ embed: (path) => embedFileAsync(docContext?.handle ?? null, path), place: addCentred, fail: failPaste })

        // Pasted files become what dropping them makes (useGraphFileDrop):
        // a .mage a Subgraph, an SVG or Lottie a Frame, a shader a Shader
        // node, a table a Spreadsheet, audio an Audio Source; a video is
        // copied in (a Video node, where a drop may link to it). Image files
        // alone keep the paste's own placement below. A file that is gone
        // (deleted since the copy) is skipped, so the paste falls through to
        // the clipboard's own image.
        const pasteFiles = (filePaths: string[]): boolean => {
            const existing = filePaths.filter(f => fileDropKindOf(f) !== null && magerie.fs.exists(f))
            const videos = existing.filter(f => fileDropKindOf(f) === "video")
            for (const f of videos) importVideoFile(f, fileStem(f), videoIO())
            const present = existing.filter(f => fileDropKindOf(f) !== "video")
            if (present.length === 0) return videos.length > 0
            if (dropFiles && present.some(f => fileDropKindOf(f) !== "image")) {
                updateContainerBounds()
                const { width: cw, height: ch } = containerSize.current
                dropFiles(present, containerBounds.current.x + cw / 2, containerBounds.current.y + ch / 2)
                return true
            }
            const imageFiles = present.filter(f => fileDropKindOf(f) === "image")

            if (imageFiles.length > 0) {
                const { width: cw, height: ch } = containerSize.current
                const vp = getViewport()
                const worldX = (cw / 2 - vp.x) / vp.scale
                const worldY = (ch / 2 - vp.y) / vp.scale

                const newNodes: GraphNode[] = []
                for (let i = 0; i < imageFiles.length; i++) {
                    const filePath = imageFiles[i]
                    // Multi-frame images become a Flipbook, as on drop.
                    const fileBytes = magerie.fs.readFileBuffer(filePath)
                    if (fileBytes.ok) {
                        const fbNode = tryCreateFlipbookFromAnimatedImage(fileBytes.value, worldX + i * 40, worldY + i * 40)
                        if (fbNode) {
                            fbNode.x -= (fbNode.width ?? NODE_WIDTH) / 2
                            fbNode.y -= (fbNode.height ?? NODE_HEIGHT) / 2
                            newNodes.push(fbNode)
                            continue
                        }
                    }
                    let assetRef = filePath
                    if (docContext?.embedFile) {
                        const embeddedRef = docContext.embedFile(assetRef)
                        if (embeddedRef) assetRef = embeddedRef
                    }

                    const dims = probeImageDimensions(assetRef, filePath, docContext?.readAsset)

                    const newNode = createGraphNode({ type: "image", x: worldX + i * 40, y: worldY + i * 40 })
                    newNode.x -= (newNode.width ?? NODE_WIDTH) / 2
                    newNode.y -= (newNode.height ?? NODE_HEIGHT) / 2
                    newNode.params = {
                        ...newNode.params,
                        assetRef,
                        ...(dims ? { canvasWidth: dims.width, canvasHeight: dims.height } : {}),
                    }
                    newNodes.push(newNode)
                }
                placeClear(newNodes)

                setNodes(prev => { const next = [...prev, ...newNodes]; latestNodesRef.current = next; return next })
                for (const node of newNodes) {
                    emitAction({ type: "addNode", node })
                }
                bumpNodeZOrder(newNodes.map(n => n.id))
                selectNodes(newNodes.map(n => n.id))
                return true
            }
            return false
        }

        const pasteImage = (): boolean => {
            const tempDir = typeof magerie.fs !== "undefined" ? magerie.fs.tempDir : "/tmp"
            const tempPath = `${tempDir}/magerie-clipboard-${Date.now()}.png`
            const savedPath = magerie.getClipboardImagePath(tempPath)
            if (!savedPath) return true
            notePasteImage(savedPath)

            const { width: cw, height: ch } = containerSize.current
            const vp = getViewport()
            const worldX = (cw / 2 - vp.x) / vp.scale
            const worldY = (ch / 2 - vp.y) / vp.scale

            const commitNode = (node: GraphNode) => {
                node.x -= (node.width ?? NODE_WIDTH) / 2
                node.y -= (node.height ?? NODE_HEIGHT) / 2
                placeClear([node])
                setNodes(prev => { const next = [...prev, node]; latestNodesRef.current = next; return next })
                emitAction({ type: "addNode", node })
                bumpNodeZOrder([node.id])
                selectNodes([node.id])
            }

            // The raw GIF / APNG / WebP flavour survives in the saved file.
            const saved = magerie.fs.readFileBuffer(savedPath)
            if (saved.ok) {
                const fbNode = tryCreateFlipbookFromAnimatedImage(saved.value, worldX, worldY)
                console.log(`[Paste] clipboard image ${saved.value.byteLength}B multiFrame=${fbNode ? "yes" : "no"}`)
                if (fbNode) { commitNode(fbNode); return true }
            }

            const pasteStaticImage = () => {
                let assetRef = savedPath
                if (docContext?.embedGeneratedFile) {
                    const embeddedRef = docContext.embedGeneratedFile(savedPath)
                    if (embeddedRef) assetRef = embeddedRef
                }
                const dims = probeImageDimensions(assetRef, savedPath, docContext?.readAsset)
                const newNode = createGraphNode({ type: "image", x: worldX, y: worldY })
                newNode.params = {
                    ...newNode.params,
                    assetRef,
                    ...(dims ? { canvasWidth: dims.width, canvasHeight: dims.height } : {}),
                }
                commitNode(newNode)
            }

            // Chromium flattens an animated GIF but notes its source URL: fetch
            // the original, falling back to the static node.
            const srcUrl = typeof magerie.getClipboardImageSourceURL === "function"
                ? magerie.getClipboardImageSourceURL() : ""
            console.log(`[Paste] srcUrl=${srcUrl || "(none)"} binding=${typeof magerie.getClipboardImageSourceURL}`)
            if (/\.(gif|webp|apng)($|[?#])/i.test(srcUrl) && magerie.http) {
                magerie.http.request({ url: srcUrl, binaryResponse: true, timeoutSeconds: 15 }, (res) => {
                    const fbNode = res.ok && res.data ? tryCreateFlipbookFromAnimatedImage(res.data, worldX, worldY) : null
                    console.log(`[Paste] fetched srcUrl ok=${res.ok} bytes=${res.data?.byteLength ?? 0} multiFrame=${fbNode ? "yes" : "no"}`)
                    if (fbNode) { commitNode(fbNode); return }
                    pasteStaticImage()
                })
                return true
            }

            pasteStaticImage()
            return true
        }

        // A page address becomes a Webpage node that draws as it lands (#1089):
        // the paste is the person asking for the page.
        const pasteWebpages = (urls: string[]): boolean => {
            const { width: cw, height: ch } = containerSize.current
            const vp = getViewport()
            const worldX = (cw / 2 - vp.x) / vp.scale
            const worldY = (ch / 2 - vp.y) / vp.scale
            const newNodes = urls.map((url, i) => {
                const node = createGraphNode({ type: "webpage", x: worldX + i * 40, y: worldY + i * 40 })
                node.x -= (node.width ?? NODE_WIDTH) / 2
                node.y -= (node.height ?? NODE_HEIGHT) / 2
                node.params = { ...node.params, url }
                askToStartOnMount(node.id)
                return node
            })
            placeClear(newNodes)
            setNodes(prev => { const next = [...prev, ...newNodes]; latestNodesRef.current = next; return next })
            for (const node of newNodes) emitAction({ type: "addNode", node })
            bumpNodeZOrder(newNodes.map(n => n.id))
            selectNodes(newNodes.map(n => n.id))
            return true
        }

        // A table becomes a Spreadsheet node (#1088): from Excel, Sheets or
        // Numbers (their TSV or HTML table, ranked above the picture of the
        // cells they also copy) or CSV, TSV, Markdown or JSON rows as text. Its
        // workbook is filled before the node is added, so the table rides no
        // params and one undo removes the node.
        const failTable = (reason: string) => {
            console.warn(`[Paste] table: ${reason}`)
            if (magerie.progress) magerie.progress.fail(magerie.progress.start("Pasting table", 100), reason)
        }
        const pasteSpreadsheet = (table: SpreadsheetIntent): boolean => {
            if (table.text.length > MAX_PASTED_TABLE_CHARS) { failTable(TOO_LARGE_FOR_A_SHEET); return true }
            const { width: cw, height: ch } = containerSize.current
            const vp = getViewport()
            const node = createGraphNode({ type: "spreadsheet", x: (cw / 2 - vp.x) / vp.scale, y: (ch / 2 - vp.y) / vp.scale })
            node.x -= (node.width ?? NODE_WIDTH) / 2
            node.y -= (node.height ?? NODE_HEIGHT) / 2
            placeClear([node])
            if (!seedSpreadsheetFromPaste(node.id, table)) {
                failTable(magerie.sheet?.lastError() || "The table did not import")
                return false
            }
            setNodes(prev => { const next = [...prev, node]; latestNodesRef.current = next; return next })
            emitAction({ type: "addNode", node })
            bumpNodeZOrder([node.id])
            selectNodes([node.id])
            return true
        }

        // A YouTube or Vimeo link becomes a Webpage node in video mode
        // (docs/proposals/webpage-video.md): 16:9, its player loads live and
        // nothing renders, so no ask. Only the link is kept.
        const pasteVideoLink = (url: string): boolean => {
            const { width: cw, height: ch } = containerSize.current
            const vp = getViewport()
            const width = VIDEO_DEFAULT_WIDTH
            const height = videoNodeHeight(width)
            const node = createGraphNode({ type: "webpage", x: (cw / 2 - vp.x) / vp.scale - width / 2, y: (ch / 2 - vp.y) / vp.scale - height / 2 })
            node.width = width
            node.height = height
            node.params = { ...node.params, url }
            placeClear([node])
            setNodes(prev => { const next = [...prev, node]; latestNodesRef.current = next; return next })
            emitAction({ type: "addNode", node })
            bumpNodeZOrder([node.id])
            selectNodes([node.id])
            return true
        }

        const viewCentre = (): { x: number; y: number } => {
            const { width: cw, height: ch } = containerSize.current
            const vp = getViewport()
            return { x: (cw / 2 - vp.x) / vp.scale, y: (ch / 2 - vp.y) / vp.scale }
        }
        /** One new node at the view centre, or the free spot nearest it,
         *  selected: one undo step. */
        const addCentred = (node: GraphNode) => {
            const c = viewCentre()
            node.x = c.x - (node.width ?? NODE_WIDTH) / 2
            node.y = c.y - (node.height ?? NODE_HEIGHT) / 2
            placeClear([node])
            setNodes(prev => { const next = [...prev, node]; latestNodesRef.current = next; return next })
            emitAction({ type: "addNode", node })
            bumpNodeZOrder([node.id])
            selectNodes([node.id])
        }
        const failPaste = (title: string, reason: string) => {
            console.warn(`[Paste] ${title}: ${reason}`)
            if (magerie.progress) magerie.progress.fail(magerie.progress.start(title, 100), reason)
        }

        // SVG markup or Lottie JSON lands like the dropped file: a Frame
        // sized to it, or its shapes into the Frame under the view centre.
        // One addNodes action carries the node and the members, so one undo
        // takes back both. False when it does not parse or holds no shapes:
        // it pastes as text.
        const pasteVector = (kind: "svg" | "lottie", text: string): boolean => {
            if (!frameDrops) return false
            const c = viewCentre()
            const paths: VectorPath[] = []
            const groups: VectorGroup[] = []
            const node = frameDrops.vectorText(kind, text, c.x, c.y, latestNodesRef.current, paths, groups)
            if (!node && paths.length === 0) return false
            if (node) setNodes(prev => { const next = [...prev, node]; latestNodesRef.current = next; return next })
            frameDrops.appendMembers(paths, groups)
            emitAction({
                type: "addNodes",
                nodes: node ? [node] : [],
                ...(paths.length ? { paths } : {}),
                ...(groups.length ? { groups } : {}),
                label: kind === "svg" ? "Paste vector" : "Paste animation",
            })
            if (node) {
                bumpNodeZOrder([node.id])
                selectNodes([node.id])
            }
            return true
        }

        // An image address is fetched: its bytes become an Image node (or a
        // Flipbook, for an animated one), embedded and named for the file; an
        // SVG's become a Frame. A video or audio address opens as a Webpage:
        // Magerie plays only local files (docs/media-data-model.md).
        const pasteMediaUrl = (url: string, media: MediaKind): boolean => {
            if (media === "video") return importVideoAddress(url, videoIO())
            if (media !== "image") return pasteWebpages([url])
            if (!magerie.http) return false
            const name = fileStem(decodeURIComponentSafe(url.replace(/^https?:\/\/[^/]+/i, "").split(/[?#]/)[0]))
            const ext = url.replace(/^https?:\/\/[^/]+/i, "").split(/[?#]/)[0].split(".").pop()?.toLowerCase() ?? "png"
            const title = `Pasting ${name || "image"}`
            magerie.http.request({ url, binaryResponse: true, timeoutSeconds: IMAGE_URL_TIMEOUT_SECONDS }, (res) => {
                const bytes = res.ok ? res.data : undefined
                if (!bytes || bytes.byteLength === 0) {
                    failPaste(title, res.status > 0 ? `The address answered ${res.status}` : (res.error || "The address did not answer"))
                    return
                }
                if (isAssetTooLarge(bytes.byteLength)) { failPaste(title, assetTooLargeMessage(bytes.byteLength)); return }
                const named = (node: GraphNode): GraphNode => (name ? { ...node, label: name } : node)
                if (ext === "svg") {
                    if (!pasteVector("svg", new TextDecoder().decode(bytes))) failPaste(title, "No vector shapes found in the file")
                    return
                }
                const c = viewCentre()
                const flipbook = tryCreateFlipbookFromAnimatedImage(bytes, c.x, c.y)
                if (flipbook) { addCentred(named(flipbook)); return }
                const assetRef = docContext?.embedBuffer(bytes, ext)
                if (!assetRef) { failPaste(title, "Could not keep the image in the document"); return }
                const dims = probeImageDimensions(assetRef, undefined, docContext?.readAsset)
                if (!dims) { failPaste(title, "The address did not answer with an image"); return }
                addCentred(createImportedImageNode(assetRef, dims, c.x, c.y, name || undefined))
            })
            return true
        }

        // One colour (a hex, rgb() or hsl() from a palette site) becomes a
        // Color node of it: the general one, which feeds any colour input,
        // a Solid Color's included.
        const pasteColor = (hex: string): boolean => {
            const node = createGraphNode({ type: "color", x: 0, y: 0 })
            node.params = { ...node.params, color: hex }
            addCentred(node)
            return true
        }

        // Any other text becomes a Text node holding it (the INPUT pad other
        // nodes read), so a paste is never a silent no-op. The text rides
        // params and undo, so it is capped.
        const pasteText = (text: string): boolean => {
            if (text.length > MAX_PASTED_TEXT_CHARS) { failPaste("Pasting text", "Too long for a Text node (over 64 KB)"); return false }
            const node = createGraphNode({ type: "text", x: 0, y: 0 })
            node.params = { ...node.params, text }
            addCentred(node)
            return true
        }

        // Everything else goes through the classifier (#1090): what the
        // clipboard holds, ranked. It acts on the first intent it has a
        // handler for (docs/proposals/smart-paste.md section 2.2).
        // The package rule parses once; its handler takes that parse.
        const packageParse: { result: ReturnType<typeof parsePackageFile> | null } = { result: null }
        const snapshot = readClipboardSnapshot()
        const intents = classifyPaste(snapshot, {
            isPackage: text => {
                if (text.length <= 1 || text.charAt(0) !== "{") return false
                packageParse.result = parsePackageFile(text)
                return packageParse.result.ok
            },
        })
        let chosen: PasteIntent | null = null
        // A spreadsheet app's copy over the flavour cap: say so, rather than
        // paste the picture of its cells.
        // Numbers writes no TSV flavour; its iWork marker says the copy holds a table.
        const tabular = snapshot.types.some(t => /tab-separated|tabular|^com\.apple\.iWork\.pasteboardState\.hasTables$/i.test(t))
        if (!as && snapshot.truncated && tabular && !intents.some(i => i.kind === "spreadsheet")) {
            failTable(TOO_LARGE_FOR_A_SHEET)
            lastPasteDecision = { intents, chosen }
            console.log(describePaste(snapshot, intents, chosen))
            return
        }
        for (const intent of intents) {
            if (as && intent.kind !== as) continue
            const handled = intent.kind === "package" ? (packageParse.result !== null && pastePackage(packageParse.result))
                : intent.kind === "files" ? pasteFiles(intent.paths)
                : intent.kind === "spreadsheet" ? pasteSpreadsheet(intent)
                : intent.kind === "image" ? pasteImage()
                : intent.kind === "mediaUrl" ? pasteMediaUrl(intent.url, intent.media)
                : intent.kind === "videoLink" ? pasteVideoLink(intent.url)
                : intent.kind === "webpage" ? pasteWebpages(intent.urls)
                : intent.kind === "svg" ? pasteVector("svg", intent.markup)
                : intent.kind === "lottie" ? pasteVector("lottie", intent.text)
                : intent.kind === "color" ? pasteColor(intent.hex)
                // A file copy's text is its name: not a note to keep, unless
                // the person asked for text.
                : intent.kind === "text" ? ((as === "text" || !intents.some(i => i.kind === "files")) && pasteText(intent.text))
                : false
            if (handled) { chosen = intent; break }
        }
        // Record Mode: what was pasted, files' bytes included, so a take
        // replays on another Mac.
        if (chosen) notePaste(chosen.kind, chosen.kind === "files" ? chosen.paths : [], pastedText(chosen), snapshot)
        lastPasteDecision = { intents, chosen }
        console.log(describePaste(snapshot, intents, chosen))
    }, [pasteFromClipboard, landPastedNodes, selectNodes, emitAction, containerSize, getViewport, docContext,
        latestNodesRef, latestConnectionsRef, setNodes, setConnections, bumpNodeZOrder,
        tryPastePixelsRef, dropFiles, frameDrops, updateContainerBounds, containerBounds, placeClear])

    const pasteNodes = useCallback(() => paste(), [paste])
    const pasteAs = useCallback((kind: PasteIntentKind) => paste(kind), [paste])

    // The rows of the "Paste as" menu: each intent a handler above can act
    // on, once per label (a video address and a page both open a Webpage).
    const pasteChoices = useCallback((): { kind: PasteIntentKind; label: string }[] => {
        const intents = classifyPaste(readClipboardSnapshot(), {
            isPackage: text => text.length > 1 && text.charAt(0) === "{" && parsePackageFile(text).ok,
        })
        const hasFiles = intents.some(i => i.kind === "files")
        const out: { kind: PasteIntentKind; label: string }[] = []
        for (const intent of intents) {
            if (intent.kind === "package" && !importPackageAtScreenPositionRef?.current) continue
            if (intent.kind === "files" && !intent.paths.some(p => fileDropKindOf(p) !== null && magerie.fs.exists(p))) continue
            if (intent.kind === "text" && hasFiles) continue
            if (intent.kind === "mediaUrl" && intent.media === "image" && !magerie.http) continue
            if ((intent.kind === "svg" || intent.kind === "lottie") && !frameDrops) continue
            const label = pasteIntentLabel(intent)
            if (out.some(c => c.label === label)) continue
            out.push({ kind: intent.kind, label })
        }
        return out
    }, [importPackageAtScreenPositionRef, frameDrops])

    return { pasteNodes, pasteAs, pasteChoices, pasteEntryAsNewImageNode }
}

/** A URL path's escapes undone; the path as it was when one is malformed. */
function decodeURIComponentSafe(path: string): string {
    try { return decodeURIComponent(path) } catch { return path }
}
