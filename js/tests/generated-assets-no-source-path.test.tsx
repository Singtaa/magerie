// An asset's original_path is its reimport hint: the file a person chose. A
// file Magerie wrote itself (a render's temp mp4, the staged clipboard image)
// is scratch the OS or the next run sweeps, so it must leave the hint empty.
// Boards carried those dead temp paths, which read as a dependency on scratch
// folders that the board does not have.

import React, { useEffect, useMemo, useRef } from "react"
import { skip, describe, test, expect, mountTestHarness, advanceFrames, flushAll, settle, wallSleep, stubNative, missing, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { DocumentProvider } from "../src/context"
import { createDocument, embedFileToHandle, embedGeneratedFileToHandle } from "../src/document"
import { usePipeline, toExecutableNodes, type UsePipelineResult } from "../src/pipeline"
import { useVideoRender } from "../src/app"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Connection } from "../src/graph-model"
import { stagesLikeWrites } from "./test-helpers"

// A 2x2 opaque PNG.
const PNG_2X2 = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0, 253, 212, 154, 115, 0, 0, 0, 17, 73, 68, 65, 84, 120, 156, 99, 248, 207, 192, 240, 159, 1, 140, 129, 20, 0, 31, 238, 3, 253, 210, 80, 125, 26, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130])

function scratchDir(): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-generated-asset-test")
    magerie.fs.mkdir(dir, true)
    return dir
}

function makeDoc(tag: string) {
    const created = createDocument(magerie.fs.join(scratchDir(), `${tag}-${Date.now()}.mage`), tag)
    if (!created.ok) throw new Error(`createDocument: ${created.error.message}`)
    return created.value
}

function writePng(name: string): string {
    const path = magerie.fs.join(scratchDir(), `${name}-${Date.now()}.png`)
    magerie.fs.writeFileBuffer(path, PNG_2X2.buffer as ArrayBuffer)
    return path
}

describe("generated files are embedded without a source path", () => {
    test("embedFileToHandle keeps a chosen file's path; embedGeneratedFileToHandle keeps none", () => {
        if (!magerie.fs) return skip(missing("fs"))
        const handle = makeDoc("helpers")
        const chosen = writePng("chosen")
        const generated = writePng("generated")

        const chosenRef = embedFileToHandle(handle, chosen)
        const generatedRef = embedGeneratedFileToHandle(handle, generated)
        expect(chosenRef?.startsWith("assets/")).toBe(true)
        expect(generatedRef?.startsWith("assets/")).toBe(true)
        expect(generatedRef?.endsWith(".png")).toBe(true)
        expect(handle.readAsset(generatedRef!)!.byteLength).toBe(PNG_2X2.byteLength)

        const meta = (ref: string) => handle.document.assets.find(a => ref.endsWith(a.id))
        expect(meta(chosenRef!)?.originalPath).toBe(chosen)
        expect(meta(generatedRef!)?.originalPath).toBe(undefined)
        handle.close()
    })

    test("an Image to Video render embeds its video and matte with no source path", async () => {
        if (!magerie.video.isAvailable() || !magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const writes: Array<{ id: string; bytes: number; originalPath: string | undefined }> = []
        const persisted: Array<{ paramKey?: string; value?: unknown }> = []
        let render: ((id: string) => void) | null = null

        function Harness() {
            const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
            const nodes = useMemo(() => [
                // Half transparent, so the render writes a matte beside its video.
                createGraphNode({ type: "solidColor", id: "noise1", x: 0, y: 0, params: { color: "#c8000080", width: 48, height: 48 } }),
                createGraphNode({ type: "videoRender", id: "vr", x: 200, y: 0, params: { durationSec: 0.25, fps: 8, assetRef: "", sourceGuid: "", width: 0, height: 0, lastBakeAt: 0 } }),
            ], [])
            const conns = useMemo<Connection[]>(() => [
                { id: "c1", fromNodeId: "noise1", fromPortId: "noise1-out-image", toNodeId: "vr", toPortId: "vr-in-image" },
            ], [])
            const graphRef = useRef<Graph>({ nodes, connections: conns })
            const dispatchGraphActionRef = useRef((a: { nodeId?: string; paramKey?: string; value?: unknown }) => {
                persisted.push(a)
                if (a.paramKey) graphRef.current = { ...graphRef.current, nodes: graphRef.current.nodes.map(n => n.id === a.nodeId ? { ...n, params: { ...n.params, [a.paramKey!]: a.value } } : n) }
            })
            const docHandleRef = useRef(stagesLikeWrites({
                writeAsset: (id: string, _type: string, data: ArrayBuffer, originalPath?: string) => {
                    writes.push({ id, bytes: data.byteLength, originalPath })
                    return true
                },
            }))
            const { handleVideoRenderFromNode } = useVideoRender({
                pipelineEngine: pipe.engine, playbackStore: pipe.playbackStore,
                graphRef: graphRef as never, dispatchGraphActionRef: dispatchGraphActionRef as never, docHandleRef: docHandleRef as never,
            })
            useEffect(() => {
                pipe.setGraph(toExecutableNodes(nodes), conns)
                render = handleVideoRenderFromNode
            }, [])
            return null
        }

        mountTestHarness(<Harness />)
        expect(render).toBeTruthy()
        render!("vr")
        await settle("persisted.some(p => p.paramKey === 'assetRef')", () => persisted.some(p => p.paramKey === "assetRef"), { budgetMs: 8000 })

        // Liveness: both streams were really embedded, the color video and the matte.
        expect(writes.length).toBe(2)
        for (const w of writes) {
            expect(w.id.endsWith(".mp4")).toBe(true)
            expect(w.bytes).toBeGreaterThan(0)
        }
        expect(writes.map(w => w.originalPath ?? "")).toEqual(["", ""])
    })

    test("a pasted clipboard image is embedded with no source path", async () => {
        if (!magerie.fs) return skip(missing("fs"))
        const handle = makeDoc("paste")
        const added: Array<{ type: string; params?: Record<string, unknown> }> = []
        mountTestHarness(
            <DocumentProvider handle={handle}>
                <NodeGraphTestWrapper
                    initialGraph={{ nodes: [], connections: [] }}
                    onAction={(a: NodeGraphAction) => { if (a.type === "addNode") added.push(a.node) }}
                />
            </DocumentProvider>
        )
        advanceFrames(2)

        let staged = ""
        stubNative(magerie, "hasClipboardImage", () => true)
        stubNative(magerie, "getClipboardImagePath", (destPath: string) => {
            magerie.fs.writeFileBuffer(destPath, PNG_2X2.buffer as ArrayBuffer)
            staged = destPath
            return destPath
        })
        magerie.injectKeyboardEvent("down", "v", "KeyV", primaryModifier())
        magerie.injectKeyboardEvent("up", "v", "KeyV", primaryModifier())
        advanceFrames(2)
        await settle("the pasted node", () => added.length > 0, { budgetMs: 2000 })

        // Liveness: the paste staged the image and embedded those bytes.
        expect(staged).not.toBe("")
        expect(added.length).toBe(1)
        const ref = String(added[0].params?.assetRef ?? "")
        expect(ref.startsWith("assets/")).toBe(true)
        expect(handle.readAsset(ref)!.byteLength).toBe(PNG_2X2.byteLength)
        const meta = handle.document.assets.find(a => ref.endsWith(a.id))
        expect(!!meta).toBe(true)
        expect(meta?.originalPath).toBe(undefined)
        handle.close()
    })
})
