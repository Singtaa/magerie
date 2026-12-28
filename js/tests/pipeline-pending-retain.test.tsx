// Pipeline Pending-Retain Regression
//
// usePipeline holds a display-layer retain on output textures from the moment
// nodeComplete fires, not from the throttled 32ms flush. This protects the
// texture against cache.invalidateNode() fired by a rapid follow-up
// updateNodeParams — without the pending retain, the cache's release
// (via OutputCache.onEvict → gpuContext.releaseTexture) drops the refcount
// to zero and the native ImageElement re-validation renders blank.
//
// If a future refactor moves the retain back to flush-time, this test fails
// because the texture captured right after execute() would be freed by the
// subsequent updateNodeParams before the 32ms flush gets a chance to claim it.

import React from "react"
import { describe, test, expect, mountTestHarness } from "./framework"
import { usePipeline } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { getNodeRegistry } from "../src/nodes"

declare const magerie: {
    gpu: { hasTexture: (id: string) => boolean }
}

describe("usePipeline: pending retain race", () => {
    test("texture survives cache invalidation between nodeComplete and flush", async () => {
        let pipe: UsePipelineResult | null = null

        function Harness() {
            pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            return null
        }
        mountTestHarness(<Harness />)
        expect(pipe).toBeTruthy()

        // Single noise generator — its output texture is the one we track.
        const def = getNodeRegistry().get("noise")!
        const node: ExecutableNode = {
            id: "n1",
            type: "noise",
            x: 0, y: 0,
            label: "n1",
            inputs: [],
            outputs: [{ id: "out-image", name: "Image", type: "image" }],
            params: def.getDefaultParams(),
        }
        pipe!.setGraph([node], [])
        await pipe!.execute()

        const output = pipe!.getNodeOutput("n1", "out-image")
        expect(output).toBeTruthy()
        expect(output!.type).toBe("image")
        const textureId = (output as { type: "image"; handle: { textureId: string } }).handle.textureId
        expect(textureId).toBeTruthy()
        expect(magerie.gpu.hasTexture(textureId)).toBe(true)

        // Invalidates the cache synchronously (release-on-onEvict).  The 32ms
        // flush hasn't fired yet, so without a pending retain at nodeComplete
        // the texture's refcount would drop to 0 here.
        pipe!.updateNodeParams("n1", { seed: 42 })

        // Pending retain keeps the texture alive across the invalidation window.
        expect(magerie.gpu.hasTexture(textureId)).toBe(true)

        pipe!.dispose()
    })
})
