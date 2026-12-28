// The Video Exporter's Export: the node's composed descriptor through the
// native composition export, always from ORIGINAL media (proxy paths are
// ignored natively).
//
// An agent cannot answer a save dialog, so its press carries `args.path`,
// never stored: an agent's export never decides where a person's next one
// lands. The path goes through the MCP file jail, an existing file is replaced
// only if it is this node's own earlier export, and every outcome lands in
// `exportResult`, never a modal.

import { useCallback } from "react"
import { applyExportOverrides } from "../video"
import type { VideoCompositionDesc, VideoExporterParams } from "../video"
import { pendingVideoMessage } from "./pendingVideo"
import { access } from "../mcp"
import { videoExporterUnavailableReason } from "../nodes"
import { isWindowsPlatform } from "../utils"
import type { UseVideoExportOptions, UseVideoExportResult } from "./types"
import { boardNow } from "../determinism"
import { confirmExportPath, isExportPathConfirmed } from "./exportPathConfirm"
import { bringUpToDate } from "../pipeline"
import { getNodeRegistry } from "../nodes"

/** png-seq writes numbered .png. */
function containerExtension(container: string): string {
    return container === "mov" ? "mov" : container === "gif" ? "gif" : container === "png-seq" ? "png" : "mp4"
}

export function useVideoExport(options: UseVideoExportOptions): UseVideoExportResult {
    const { getNodeOutput, pipeline, documentName, graphRef, dispatchGraphActionRef, documentPathRef } = options

    const handleVideoExportFromNode = useCallback((nodeId: string, args?: Record<string, unknown>) => {
        const agent = args !== undefined
        const report = (outcome: { path?: string; error?: string }) =>
            dispatchGraphActionRef.current?.({
                type: "paramChange", nodeId, paramKey: "exportResult",
                value: { ...outcome, at: boardNow() },
                interim: false, transient: true, dirties: true,
            })
        const refuse = (title: string, message: string) => {
            if (agent) report({ error: message })
            else magerie.dialog.showAlert({ title, message, buttons: ["OK"] }, () => {})
        }

        if (!magerie.video.capabilities().export) {
            refuse("Export Not Available", "Video export is not available on this system.")
            return
        }

        const node = graphRef.current.nodes.find(n => n.id === nodeId)
        if (!node) return
        const p = (node.params ?? {}) as Partial<VideoExporterParams>
        // A Mac document's MOV / HEVC (Alpha) on Windows: refused with the
        // reason before any dialog, never written as something else (#887).
        const unavailable = videoExporterUnavailableReason(p, { windows: isWindowsPlatform() })
        if (unavailable) {
            refuse("Export Not Available", unavailable)
            return
        }
        const codec = p.codec ?? "h264"
        // HEVC-alpha needs QuickTime: forced here too, so a re-picked MP4
        // can't mislabel it.
        const container = codec === "hevc-alpha" ? "mov" : (p.container ?? "mp4")
        const quality = p.quality ?? "medium"
        const filePath = p.filePath ?? ""
        const bitrateKbps = p.bitrateKbps && p.bitrateKbps > 0 ? Math.round(p.bitrateKbps) : 0
        const ext = containerExtension(container)

        let agentPath = ""
        if (agent) {
            agentPath = typeof args.path === "string" ? args.path : ""
            if (!agentPath) { report({ error: `Pass args.path: an absolute path ending in .${ext}.` }); return }
            const check = access(agentPath, "write", { extensions: [ext] })
            if (!check.ok || !check.path) { report({ error: check.error ?? "That path is not allowed." }); return }
            const ownEarlier = [p.exportResult?.path, filePath].filter((s): s is string => !!s)
            if (magerie.fs.exists(agentPath) && !ownEarlier.some(s => magerie.fs.resolve(s) === check.path)) {
                report({ error: "A file with that name exists and is not this exporter's earlier export. Choose a new name." })
                return
            }
        }

        // The exporter passes its composition through: its OWN output, read
        // from the pipeline once the exporter is up to date, never from the
        // board's display store, which lags a frame behind a change (#1362).
        const late = bringUpToDate(pipeline, graphRef.current.connections, nodeId)
        if (late) {
            const busy = graphRef.current.nodes.find(n => n.id === late)
            const name = busy?.label || (busy ? getNodeRegistry().get(busy.type)?.displayName : undefined) || "A node"
            refuse("Not Ready", `${name} is still working. Export again in a moment.`)
            return
        }
        const own = getNodeOutput(nodeId, "out-video")
        const rawDescriptor = own?.type === "video" ? JSON.stringify(own.descriptor) : undefined
        if (!rawDescriptor) {
            refuse("Nothing to Export", "Connect a video to export.")
            return
        }
        const pending = pendingVideoMessage(JSON.parse(rawDescriptor) as VideoCompositionDesc)
        if (pending) {
            refuse("Nothing to Export Yet", pending)
            return
        }
        // Overrides are a descriptor rewrite: the engines read raster and fps
        // from it, so export matches preview. Alpha outputs compose over a
        // TRANSPARENT background.
        const descriptorJson = applyExportOverrides(rawDescriptor, {
            resolution: p.resolution,
            customWidth: p.customWidth,
            customHeight: p.customHeight,
            fps: p.fps,
            transparent: container === "png-seq" || codec === "hevc-alpha",
        })

        const settingsJson = JSON.stringify({ container, codec, quality, bitrateKbps })

        // onDone gets the written path, or why nothing was written. A written
        // path that is not `outPath` is a render kept beside a destination
        // the engine could not replace (#872): the person is told where.
        const runExport = (outPath: string, onDone?: (outcome: { path?: string; error?: string }) => void) => {
            const progressId = magerie.progress.start("Exporting video", 100)
            let cancelSent = false
            let jobId = 0
            jobId = magerie.video.exportComposition(descriptorJson, settingsJson, outPath,
                (fraction: number) => {
                    magerie.progress.update(progressId, Math.round(fraction * 100))
                    if (magerie.progress.isCancelled(progressId) && !cancelSent) {
                        cancelSent = true
                        magerie.video.cancelExport(jobId)
                    }
                },
                (written: string, error?: string) => {
                    if (written) {
                        magerie.progress.done(progressId)
                        if (written !== outPath && !agent) {
                            // A sequence's base is no file of its own: the
                            // engine names the first frame it kept aside (#879).
                            magerie.dialog.showAlert(container === "png-seq" ? {
                                title: "Frames Saved Under Other Names",
                                message: `Some frames of the previous export could not be replaced (another program may have them open), so the new ones were saved beside them, starting with ${magerie.fs.basename(written)}.`,
                                buttons: ["OK"],
                            } : {
                                title: "Export Saved Under Another Name",
                                message: `${magerie.fs.basename(outPath)} could not be replaced (another program may have it open), so the export was saved as ${magerie.fs.basename(written)} in the same folder.`,
                                buttons: ["OK"],
                            }, () => {})
                        }
                        onDone?.({ path: written })
                    } else if (cancelSent) {
                        magerie.progress.clear(progressId)
                        onDone?.({ error: "The export was cancelled." })
                    } else {
                        // The engine names the failure class when it can.
                        const reason = error && error.length > 0 ? error : "Export failed"
                        magerie.progress.fail(progressId, reason)
                        onDone?.({ error: reason })
                    }
                })
        }

        if (agent) {
            runExport(agentPath, report)
            return
        }

        // A stored path this person confirmed here writes at once. One that
        // came with the document, or none, prompts (on that path's folder and
        // name) and stores and confirms the pick (exportPathConfirm.ts).
        const place = { documentPath: documentPathRef.current, nodeId }
        if (filePath && isExportPathConfirmed(place, filePath)) {
            runExport(filePath)
            return
        }

        const filterName = container === "mov" ? "QuickTime Movie"
            : container === "gif" ? "Animated GIF"
            : container === "png-seq" ? "PNG Sequence (base name)"
            : "MP4 Video"
        const proposedStem = filePath ? magerie.fs.basename(filePath).replace(/\.[^.]*$/, "") : ""
        const baseName = proposedStem || (node.label && node.label.length > 0 ? node.label : (documentName || "export"))
        magerie.dialog.showSaveDialog({
            title: "Export Video",
            defaultName: `${baseName}.${ext}`,
            ...(filePath ? { defaultPath: magerie.fs.dirname(filePath) } : {}),
            filters: [
                { name: filterName, extensions: [ext] },
            ],
        }, (path: string) => {
            if (!path) return
            runExport(path, (outcome) => {
                if (!outcome.path) return
                confirmExportPath(place, path)
                // The destination the person chose, even when this render was
                // kept beside it: the next export goes where they asked.
                // interim:false, or the path never persists to the .mage.
                dispatchGraphActionRef.current?.({
                    type: "paramChange",
                    nodeId,
                    paramKey: "filePath",
                    value: path,
                    interim: false,
                })
            })
        })
    }, [getNodeOutput, pipeline, documentName, graphRef, dispatchGraphActionRef, documentPathRef])

    return { handleVideoExportFromNode }
}
