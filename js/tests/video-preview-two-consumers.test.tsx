// #419 V2p: the REAL "preview goes transparent" repro - TWO display consumers of
// ONE node's texture. Connecting an upstream node to Video Render makes
// VideoRenderNode's live INPUT preview a second NodePreview of the upstream node,
// alongside that node's own preview. Both used to register the SAME native-binding
// key (node-preview-<id>); registerNativeBinding is last-writer-wins, so the second
// orphaned the first - during playback (the imperative-only update path) the
// orphaned element kept its last texture id, which the 2-buffer pool then freed ->
// that preview rendered fully transparent. The fix decouples each preview's binding
// identity (instanceKey) from its data source (nodeId).

import React from "react"
import { skip, describe, test, expect, mountTestHarness, getElement, missing } from "./framework"
import { View } from "../src/components"
import { NodePreview } from "../src/node-graph"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import type { PlaybackSnapshot } from "../src/pipeline"

function snapshot(tex?: string): PlaybackSnapshot {
    return {
        ...createEmptyPlaybackSnapshot(),
        nodeOutputTextures: tex ? new Map([["sh1", tex]]) : new Map(),
        nodePortColors: new Map(),
        nodeVideoOutputs: new Map(),
    }
}

function solid(r: number, g: number, b: number): string | undefined {
    const d = new Uint8Array(8 * 8 * 4)
    for (let i = 0; i < 8 * 8; i++) { d[i * 4] = r; d[i * 4 + 1] = g; d[i * 4 + 2] = b; d[i * 4 + 3] = 255 }
    return magerie.gpu!.createTextureFromRGBA(d, 8, 8)
}

describe("NodePreview: two consumers of one node (#419 V2p)", () => {
    test("two previews of the SAME node register DISTINCT bindings and both survive a pool swap+free", () => {
        if (typeof magerie === "undefined" || !magerie.gpu) return skip(missing("gpu"))
        const texA = solid(220, 20, 20)   // red
        const texB = solid(20, 220, 20)   // green
        expect(texA).toBeTruthy(); expect(texB).toBeTruthy()
        if (!texA || !texB) return

        const store = new PlaybackStore()
        // Spy the binding keys: proves the last-writer-wins collision is gone.
        const keys = new Set<string>()
        const orig = store.registerNativeBinding.bind(store)
        ;(store as unknown as { registerNativeBinding: PlaybackStore["registerNativeBinding"] }).registerNativeBinding = (k, fn) => { keys.add(k); return orig(k, fn) }
        // Seed the texture BEFORE mount so useNodeOutputTexture renders the Image
        // (in production the pipeline has populated the store before playback).
        store.update(snapshot(texA))

        mountTestHarness(
            <View style={{ flexDirection: "row" }}>
                {/* the upstream node's OWN preview */}
                <NodePreview nodeId="sh1" playbackStore={store} size={40} />
                {/* Video Render's live INPUT preview of the SAME node */}
                <NodePreview nodeId="sh1" instanceKey="sh1-vrinput" playbackStore={store} size={40} />
            </View>
        )
        // (1) two DISTINCT binding keys - neither preview orphans the other.
        expect(keys.size).toBe(2)

        const centers = ["node-preview-image-sh1", "node-preview-image-sh1-vrinput"].map(id => {
            const r = getElement(id).getScreenRect()
            return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
        })
        // Both previews render red via the React prop (sanity).
        magerie.forceRender()
        for (const c of centers) { const p = magerie.readPixel(c.x, c.y); expect(!!p && p.r > 150 && p.g < 90).toBe(true) }

        store.setPlaying(true)

        // The pool cycles to a NEW texture, then the OLD one is FREED (the flush's
        // release of the previous committed texture). An orphaned binding would keep
        // pointing at the freed texA -> that preview goes transparent.
        store.update(snapshot(texB))   // both -> green
        magerie.gpu.releaseTexture(texA)
        magerie.forceRender()
        for (const c of centers) { const p = magerie.readPixel(c.x, c.y); expect(!!p && p.g > 150 && p.r < 90).toBe(true) }

        magerie.gpu.releaseTexture(texB)
    })
})
