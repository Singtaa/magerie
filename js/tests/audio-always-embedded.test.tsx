// Audio is ALWAYS embedded.
//
// The ruling: "Audio is always embedded." No reference fallback, no size
// refusal. The drop branch used to read:
//
//     let audioRef = item.path
//     if (docContext?.embedFile) {
//         const embeddedRef = docContext.embedFile(item.path)
//         if (embeddedRef) audioRef = embeddedRef
//     }
//
// so whenever embedding did not happen the node was created anyway, holding an
// external path in `assetRef`. That is not merely against the rule, it is a
// node that can never make a sound: the executor resolves `assetRef` through
// `ensureAssetExtracted`, which calls the document's `readAsset` - and a
// filesystem path is not an asset id, so it returns null and the executor
// emits empty. A silent, permanently dead node.
//
// DocumentContext's own doc comment says embedFile "returns null only in test
// harnesses without a DocumentProvider, or when the source file can't be read",
// and production keeps an always-live draft handle. So the fallback was
// unreachable in production and load-bearing only for tests that had not
// bothered with a document - which is exactly how it survived.

import React from "react"
import { describe, test, expect, skip, mountTestHarness, fileDrop, flushAll, advanceFrames, settle, wallSleep, repoPath, missing } from "./framework"
import { NodeGraphWithProviders, getNodeGraphDebugState } from "./node-graph-utils"
import { DocumentProvider } from "../src/context"
import { createDocument } from "../src/document"
import { audioSourceNode } from "../src/nodes"
import type { ExecutionContext } from "../src/pipeline"
import { createMockContext } from "./test-helpers"
import type { Graph, GraphNode } from "../src/graph-model"
import type { NodeGraphAction } from "../src/node-graph/types"

function makeDoc(tag: string) {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-audio-embed-test")
    magerie.fs.mkdir(dir, true)
    const created = createDocument(magerie.fs.join(dir, `${tag}-${Date.now()}.mage`), tag)
    if (!created.ok) throw new Error(`createDocument: ${created.error.message}`)
    return created.value
}

describe("audio drop: always embedded, never a reference", () => {
    test("WITH a document, a dropped audio file lands as an embedded assets/ ref", async () => {
        const fixture = repoPath("js/tests/fixtures/video/tiny-tone.m4a")
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const doc = makeDoc("with-doc")

        const dropped: GraphNode[] = []
        mountTestHarness(
            <DocumentProvider handle={doc}>
                <NodeGraphWithProviders
                    initialGraph={{ nodes: [], connections: [] }}
                    onAction={(a: NodeGraphAction) => { if (a.type === "addNodes") dropped.push(...a.nodes) }}
                />
            </DocumentProvider>
        )
        advanceFrames(3)
        expect(fileDrop("node-graph", [fixture])).toBe(true)
        await settle("dropped.length > 0", () => dropped.length > 0)

        const node = dropped.find(n => n.type === "audioSource")
        expect(!!node).toBe(true)
        const ref = (node!.params as { assetRef?: string }).assetRef ?? ""
        expect(ref.startsWith("assets/")).toBe(true)
        // Liveness: the bytes really are in the document, not just the string.
        expect(doc.readAsset(ref)!.byteLength).toBeGreaterThan(0)
        doc.close()
    })

    test("WITHOUT a document, the drop makes NO node rather than a referencing one", async () => {
        const fixture = repoPath("js/tests/fixtures/video/tiny-tone.m4a")
        if (!magerie.video.isAvailable()) return skip(missing("video"))

        const dropped: GraphNode[] = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={{ nodes: [], connections: [] }}
                onAction={(a: NodeGraphAction) => { if (a.type === "addNodes") dropped.push(...a.nodes) }}
            />
        )
        advanceFrames(3)
        // Liveness: the drop is ACCEPTED - it is the node creation that must
        // not happen, not the gesture. Without this the absence below passes
        // for free if the drop were rejected outright.
        expect(fileDrop("node-graph", [fixture])).toBe(true)
        // Give the async probe + commit the same window the positive case uses.
        await wallSleep(1500)
        flushAll()

        const audioNodes = dropped.filter(n => n.type === "audioSource")
        expect(audioNodes).toEqual([])
    })
})

describe("audio executor: an external path in assetRef is dead, which is why the fallback went", () => {
    /** The audio executor only reads `readAsset`. */
    const ctx = (readAsset: ExecutionContext["readAsset"]): ExecutionContext =>
        createMockContext({ readAsset })

    test("a filesystem path in assetRef yields empty: readAsset cannot resolve it", async () => {
        // Characterizes the harm the removed fallback caused. A document's
        // readAsset takes an asset id; handed a path it returns null, so the
        // node emitted empty forever while looking perfectly healthy.
        const out = await audioSourceNode.execute(
            { assetRef: "/Users/someone/Music/song.mp3", sourceGuid: "g", duration: 12, codec: "mp3" },
            ctx(() => null),
        )
        expect(out[0].output.type).toBe("empty")
    })

    test("THE CONTROL: an assets/ ref that resolves yields a real clip", async () => {
        const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer
        const out = await audioSourceNode.execute(
            { assetRef: "assets/audio-1", sourceGuid: "g", duration: 12, codec: "aac" },
            ctx((ref) => ref === "assets/audio-1" ? bytes : null),
        )
        expect(out[0].output.type).toBe("video")
    })
})
