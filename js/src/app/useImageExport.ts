import { useCallback, useState } from "react"
import {
    exportFormatUnavailableReason, extensionForFormat, rewriteExtension,
    EXPORT_ALPHA_PORT, MATERIAL_ALPHA_REFUSAL, exportImageWithAlpha, type ExportTextureRef,
} from "../nodes"
import {
    channelPath, presentChannels, formatForChannel, stripKnownSuffix, splitPath,
    resolveMaterialChannels,
    type MaterialChannel, type ChannelNaming,
} from "../nodes"
import { isWindowsPlatform } from "../utils"
import { atFullSize, bringUpToDate } from "../pipeline"
import type { NodeOutput } from "../pipeline"
import { getNodeRegistry } from "../nodes"
import { ojplayCodeFor, ojplayCodePath } from "./ojplayCode"
import { confirmExportPath, isExportPathConfirmed, proposedDialogPlace } from "./exportPathConfirm"
import type { UseImageExportOptions, UseImageExportResult } from "./types"
import type { ButtonPressOutcome } from "../node-graph"

type Report = (outcome: ButtonPressOutcome) => void

/** A picture an export writes: its texture (and the Image Exporter's Alpha),
 *  or why there is none yet (`busy` names the node still working). */
interface ExportPicture {
    textureId?: string
    alpha?: ExportTextureRef
    busy?: string
    refusal?: string
}

/** An alert with an OK, and the same words to the agent whose press it was. */
function refuse(title: string, message: string, report?: Report): void {
    magerie.dialog.showAlert({ title, message, buttons: ["OK"] }, () => {})
    report?.({ kind: "refused", message: `${title}: ${message}` })
}

export function useImageExport(options: UseImageExportOptions): UseImageExportResult {
    const { documentName, graphRef, dispatchGraphActionRef, getNodeOutput, documentPathRef, pipeline } = options

    const nameOf = useCallback((id: string): string => {
        const n = graphRef.current.nodes.find(x => x.id === id)
        return n?.label || (n ? getNodeRegistry().get(n.type)?.displayName : undefined) || "A node"
    }, [graphRef])

    /** A node's own picture as the board stands now, for the menu's Export
     *  Image... and Copy Image (an agent reaches both with ui clicks, right
     *  after a change): the node brought up to date, then its first image
     *  output from the pipeline, the one its preview shows (#1362). `busy`
     *  names the node it still waits on. */
    const currentPicture = useCallback((nodeId: string): ExportPicture => {
        const late = bringUpToDate(pipeline, graphRef.current.connections, nodeId)
        if (late) return { busy: nameOf(late) }
        const node = graphRef.current.nodes.find(n => n.id === nodeId)
        const port = node ? getNodeRegistry().get(node.type)?.ports.outputs.find(p => p.type === "image") : undefined
        const out = port ? getNodeOutput(nodeId, port.id) : null
        return out?.type === "image" && out.handle.isGPU && out.handle.textureId ? { textureId: out.handle.textureId } : {}
    }, [pipeline, graphRef, getNodeOutput, nameOf])

    const [exportModalNodeId, setExportModalNodeId] = useState<string | null>(null)

    // A `fixedPath` skips the dialog, its extension rewritten to the current
    // format (`bar.png` becomes `bar.webp`). Otherwise the dialog asks, on
    // `proposedPath`'s folder and name when given, and `onPathChosen` gets
    // the pick after a successful write.
    const performTextureExport = useCallback((
        nodeId: string,
        format: string,
        quality: number,
        opts?: {
            fixedPath?: string
            proposedPath?: string
            onPathChosen?: (path: string) => void
            missingTextureMessage?: string
            /** `onNote` gets the Alpha input's status line. */
            onNote?: (note: string) => void
            /** After a successful write, with the path written. */
            onWritten?: (path: string) => void
            /** The picture to write (and the Image Exporter's Alpha), read
             *  once at the press and again at the write, at Full size;
             *  otherwise the node's own (currentPicture). */
            picture?: () => ExportPicture
            /** What the press did, for an agent (ButtonPressOutcome). */
            report?: Report
        },
    ) => {
        const report = opts?.report
        // Only EXR can't write on Windows. Gated before the dialog, with a
        // reason, rather than the encoder's bare false surfacing as "Failed to
        // export image", which reads like a transient I/O problem.
        const unavailable = exportFormatUnavailableReason(format, { windows: isWindowsPlatform() })
        if (unavailable) {
            refuse("Export Not Available", unavailable, report)
            return
        }

        const picture = opts?.picture ?? (() => currentPicture(nodeId))
        // Refused at the press when there is nothing to write, before any
        // dialog; a refusal of the picture's own wins over a missing one.
        const notReady = (p: ExportPicture): boolean => {
            if (p.busy) {
                refuse("Not Ready", `${p.busy} is still working. Export again in a moment.`, report)
                return true
            }
            if (p.refusal) {
                refuse("Export Failed", p.refusal, report)
                return true
            }
            if (!p.textureId) {
                refuse("Export Failed", opts?.missingTextureMessage
                    ?? "No image to export. Make sure the node has been executed and has an image output.", report)
                return true
            }
            return false
        }
        if (notReady(picture())) return

        const ext = extensionForFormat(format as any)

        // The file is written at Full size whatever the board's Working Size:
        // the picture is read again here, after any dialog, with the graph
        // at Full (pipeline/workingSize.ts).
        const writeAndAlertOnFailure = (targetPath: string): boolean => atFullSize(pipeline, () => {
            const p = picture()
            if (notReady(p)) return false
            const textureId = p.textureId!
            const gpu = magerie.gpu
            const size = gpu?.getTextureSize(textureId)
            const result = gpu && size
                ? exportImageWithAlpha(gpu, { textureId, ...size }, p.alpha ?? null, targetPath, format, quality)
                : { ok: false, note: "" }
            opts?.onNote?.(result.note)
            const success = result.ok
            if (!success) {
                refuse("Export Failed", result.error ?? `Failed to export image to ${targetPath}.`, report)
                return false
            }
            opts?.onWritten?.(targetPath)
            report?.({ kind: "wrote", path: targetPath })
            return true
        })

        if (opts?.fixedPath && opts.fixedPath.length > 0) {
            writeAndAlertOnFailure(rewriteExtension(opts.fixedPath, ext))
            return
        }

        const formatNames: Record<string, string> = {
            png: "PNG Image", jpeg: "JPEG Image", webp: "WebP Image", tiff: "TIFF Image", exr: "OpenEXR Image"
        }

        report?.({ kind: "asks", dialog: "Export Image" })
        magerie.dialog.showSaveDialog({
            title: "Export Image",
            defaultName: `${documentName}.${ext}`,
            ...(opts?.proposedPath ? proposedDialogPlace(rewriteExtension(opts.proposedPath, ext)) : {}),
            filters: [
                { name: formatNames[format] ?? format.toUpperCase(), extensions: [ext] },
            ],
        }, (path: string) => {
            if (!path) return
            if (writeAndAlertOnFailure(path)) {
                opts?.onPathChosen?.(path)
            }
        })
    }, [currentPicture, documentName, pipeline])

    /**
     * One file per channel. Empty: nothing was written and the caller already
     * alerted. A partial write is reported as one, not as success: a set
     * missing its normal imports as a flat surface with no error anywhere.
     */
    const writeMaterialChannels = useCallback((
        channelIds: Partial<Record<MaterialChannel, string>>,
        basePath: string,
        format: string,
        quality: number,
        naming: ChannelNaming,
    ): string[] => {
        const channels = presentChannels(channelIds)
        if (channels.length === 0) {
            magerie.dialog.showAlert({
                title: "Export Failed",
                message: "The material has no channels to export.",
                buttons: ["OK"],
            }, () => {})
            return []
        }

        const written: string[] = []
        const failed: string[] = []
        for (const channel of channels) {
            const texId = channelIds[channel]!
            // Normal and height avoid lossy formats: banding there is
            // destructive, not merely lossy.
            const chFormat = formatForChannel(channel, format)
            const path = channelPath(basePath, channel, naming, extensionForFormat(chFormat as never))
            const ok = magerie.gpu?.exportTexture(texId, path, chFormat, quality)
            if (ok) written.push(path)
            else failed.push(path)
        }

        if (failed.length > 0) {
            magerie.dialog.showAlert({
                title: written.length > 0 ? "Export Incomplete" : "Export Failed",
                message: written.length > 0
                    ? `Wrote ${written.length} of ${channels.length} channels.\n\nFailed: ${failed.join("\n")}`
                    : `Failed to write ${failed.join("\n")}`,
                buttons: ["OK"],
            }, () => {})
        }
        return written
    }, [])

    /** The output wired into one of an exporter's inputs, from the pipeline. */
    const wiredOutput = useCallback((nodeId: string, inputPort: string): NodeOutput | null => {
        const conn = graphRef.current.connections.find(
            c => c.toNodeId === nodeId && c.toPortId === `${nodeId}-${inputPort}`)
        if (!conn) return null
        const prefix = `${conn.fromNodeId}-`
        const port = conn.fromPortId.startsWith(prefix) ? conn.fromPortId.slice(prefix.length) : conn.fromPortId
        return getNodeOutput(conn.fromNodeId, port)
    }, [graphRef, getNodeOutput])

    /** From the UPSTREAM node: Export's own output is a single preview image,
     *  so the channel map belongs to whatever produced the bundle. */
    const materialChannelsFor = useCallback(
        (nodeId: string) => resolveMaterialChannels(
            graphRef.current.connections,
            nodeId,
            () => {
                const m = wiredOutput(nodeId, "in-material")
                if (m?.type !== "material") return undefined
                const ids: Record<string, string> = {}
                for (const [k, h] of Object.entries({ albedo: m.albedo, normal: m.normal, roughness: m.roughness, metallic: m.metallic, height: m.height, ao: m.ao, emissive: m.emissive, opacity: m.opacity })) {
                    if (h?.isGPU && h.textureId) ids[k] = h.textureId
                }
                return JSON.stringify(ids)
            },
        ),
        [graphRef, wiredOutput],
    )

    // A stored filePath this person confirmed here writes at once; one that
    // came with the document, or none, prompts (on that path's folder and
    // name) and stores and confirms the pick (exportPathConfirm.ts). Through
    // the dispatcher, not the bridge's `updateNodeParam`, which
    // skips onActionApplied and leaves graphRef stale (the next press reads
    // "" again). An existing file gets an overwrite prompt.
    /** "Picture + OJPlay code": the chain behind the exporter, beside the picture. */
    const writeCodeBeside = useCallback((nodeId: string, picturePath: string) => {
        const path = ojplayCodePath(picturePath)
        const { code } = ojplayCodeFor({ graph: graphRef.current, documentName, getNodeOutput }, [nodeId])
        const written = magerie.fs.writeFile(path, code)
        if (!written.ok) {
            magerie.dialog.showAlert({
                title: "Code Not Written",
                message: `The picture was written, but not ${path}. ${written.error.message}`,
                buttons: ["OK"],
            }, () => {})
        }
    }, [graphRef, documentName, getNodeOutput])

    const handleRequestCopyOJPlayCode = useCallback((selection: readonly string[] | null) => {
        const { code } = ojplayCodeFor({ graph: graphRef.current, documentName, getNodeOutput }, selection ?? undefined)
        magerie.copyToClipboard(code)
    }, [graphRef, documentName, getNodeOutput])

    const handleExportFromNode = useCallback((nodeId: string, report?: Report) => {
        const node = graphRef.current.nodes.find(n => n.id === nodeId)
        if (!node) return
        // A press right after a change (an agent's batch does both at once)
        // writes the board as it stands now: the pass runs to its end here,
        // and every picture below comes from the pipeline, not the board's
        // display store, which takes it a frame later (#1362).
        const late = bringUpToDate(pipeline, graphRef.current.connections, nodeId)
        if (late) {
            refuse("Not Ready", `${nameOf(late)} is still working. Export again in a moment.`, report)
            return
        }
        const format = (node.params as any)?.format ?? "png"
        const quality = (node.params as any)?.quality ?? 100
        const filePath = (node.params as any)?.filePath ?? ""
        const place = { documentPath: documentPathRef.current, nodeId }
        const confirmed = isExportPathConfirmed(place, filePath)
        const naming: ChannelNaming = (node.params as any)?.channelNaming ?? "substance"
        const withCode = (node.params as any)?.code === "pictureCode"

        // A channel map exists only when a material is wired: it IS the mode
        // switch.
        const channelIds = materialChannelsFor(nodeId)
        const alphaConn = graphRef.current.connections.find(
            c => c.toNodeId === nodeId && c.toPortId === `${nodeId}-${EXPORT_ALPHA_PORT}`)
        if (channelIds && alphaConn) {
            refuse("Export Not Available", MATERIAL_ALPHA_REFUSAL, report)
            return
        }
        if (channelIds) {
            const unavailableMat = exportFormatUnavailableReason(format, { windows: isWindowsPlatform() })
            if (unavailableMat) {
                refuse("Export Not Available", unavailableMat, report)
                return
            }
            // Written at Full size: the channels are read again at the write.
            const runMaterial = (base: string, persist: boolean) => atFullSize(pipeline, () => {
                const late = bringUpToDate(pipeline, graphRef.current.connections, nodeId)
                if (late) {
                    refuse("Not Ready", `${nameOf(late)} is still working. Export again in a moment.`, report)
                    return
                }
                const ids = materialChannelsFor(nodeId) ?? channelIds
                const written = writeMaterialChannels(ids, base, format, quality, naming)
                const all = presentChannels(ids).length
                // writeMaterialChannels alerted on a short set.
                report?.(written.length === all && all > 0
                    ? { kind: "wrote", path: written[0] }
                    : { kind: "refused", message: `Export Failed: wrote ${written.length} of ${all} material channels.` })
                if (written.length > 0 && withCode) writeCodeBeside(nodeId, base)
                if (written.length > 0 && persist) {
                    confirmExportPath(place, written[0])
                    dispatchGraphActionRef.current?.({
                        type: "paramChange", nodeId, paramKey: "filePath",
                        value: written[0], interim: false,
                    })
                }
            })
            if (filePath && confirmed) {
                runMaterial(filePath, false)
                return
            }
            const { stem } = splitPath(filePath || `${documentName}.png`)
            report?.({ kind: "asks", dialog: "Export Material" })
            magerie.dialog.showSaveDialog({
                title: "Export Material",
                // The dialog picks a BASE name; each channel appends its suffix.
                defaultName: `${stripKnownSuffix(stem)}.${extensionForFormat(format as never)}`,
                ...(filePath ? { defaultPath: magerie.fs.dirname(filePath) } : {}),
                filters: [{ name: "Material channels", extensions: [extensionForFormat(format as never)] }],
            }, (path: string) => {
                if (!path) return
                runMaterial(path, true)
            })
            return
        }

        // The picture and the Alpha input's texture: the wired ports' own
        // outputs, with the exporter brought up to date first. Read at the
        // press and again at the write (at Full size).
        const image = wiredOutput(nodeId, "in-image")
        const picture = (): ExportPicture => {
            const late = bringUpToDate(pipeline, graphRef.current.connections, nodeId)
            if (late) return { busy: nameOf(late) }
            const img = wiredOutput(nodeId, "in-image")
            const textureId = img?.type === "image" && img.handle.isGPU ? img.handle.textureId : undefined
            if (!alphaConn) return { textureId }
            const out = wiredOutput(nodeId, EXPORT_ALPHA_PORT)
            if (!out || out.type !== "image" || !out.handle.isGPU || !out.handle.textureId) {
                return { refusal: "The Alpha input has no image yet." }
            }
            return { textureId, alpha: { textureId: out.handle.textureId, width: out.handle.width, height: out.handle.height } }
        }
        const status = (node.params as any)?.status ?? ""
        const onNote = (note: string) => {
            if (note === status) return
            dispatchGraphActionRef.current?.({
                type: "paramChange", nodeId, paramKey: "status", value: note, interim: false,
            })
        }

        const proceed = () => {
            performTextureExport(nodeId, format, quality, {
                picture,
                report,
                onNote,
                onWritten: withCode ? (path) => writeCodeBeside(nodeId, path) : undefined,
                fixedPath: confirmed ? filePath : "",
                proposedPath: confirmed ? "" : filePath,
                onPathChosen: (chosen) => {
                    confirmExportPath(place, chosen)
                    // interim:false: interim skips setIsDirty, so the path would
                    // never persist to the .mage.
                    dispatchGraphActionRef.current?.({
                        type: "paramChange",
                        nodeId,
                        paramKey: "filePath",
                        value: chosen,
                        interim: false,
                    })
                },
                missingTextureMessage: image ? "The Image input has no picture yet." : "Connect an image to the Export node's input.",
            })
        }

        if (filePath && confirmed) {
            const ext = extensionForFormat(format as any)
            const targetPath = rewriteExtension(filePath, ext)
            const existsCheck = magerie.fs?.exists?.(targetPath) ?? false
            if (existsCheck) {
                report?.({ kind: "asks", dialog: "Overwrite file?" })
                magerie.dialog.showAlert({
                    title: "Overwrite file?",
                    message: `${targetPath}\n\nA file with that name already exists. Overwrite it?`,
                    buttons: ["Overwrite", "Cancel"],
                    // Cancel: reflexive Enter must not overwrite (Apple HIG).
                    defaultButtonIndex: 1,
                    cancelButtonIndex: 1,
                    isDestructive: true,
                }, (idx?: number) => {
                    if (idx === 0) proceed()
                })
                return
            }
        }
        proceed()
    }, [performTextureExport, graphRef, dispatchGraphActionRef, materialChannelsFor, writeMaterialChannels, writeCodeBeside, documentName, wiredOutput, documentPathRef, pipeline, nameOf])

    // Ad-hoc: nothing stored on the node.
    const handleRequestExport = useCallback((nodeId: string) => {
        setExportModalNodeId(nodeId)
    }, [])

    const closeExportModal = useCallback(() => {
        setExportModalNodeId(null)
    }, [])

    const confirmExportModal = useCallback((format: string, quality: number) => {
        if (!exportModalNodeId) return
        const id = exportModalNodeId
        setExportModalNodeId(null)
        performTextureExport(id, format, quality)
    }, [exportModalNodeId, performTextureExport])

    // The temp PNG stays on disk: pasting back into ourselves (or apps with
    // delayed rendering) reads it lazily. On Windows the clipboard gets
    // CF_DIBV5 with bV5AlphaMask set, so alpha survives.
    const handleRequestCopyImage = useCallback((nodeId: string) => atFullSize(pipeline, () => {
        const { textureId } = currentPicture(nodeId)
        if (!textureId) return

        const tempDir = magerie.fs?.tempDir ?? "/tmp"
        const tempPath = magerie.fs?.join
            ? magerie.fs.join(tempDir, `magerie-copy-${Date.now()}.png`)
            : `${tempDir}/magerie-copy-${Date.now()}.png`

        const wrote = magerie.gpu?.exportTexture(textureId, tempPath, "png", 100)
        if (!wrote) return

        magerie.copyImageToClipboard(tempPath)
    }), [currentPicture, pipeline])

    return {
        performTextureExport,
        handleExportFromNode,
        handleRequestExport,
        handleRequestCopyImage,
        handleRequestCopyOJPlayCode,
        exportModalNodeId,
        closeExportModal,
        confirmExportModal,
    }
}
