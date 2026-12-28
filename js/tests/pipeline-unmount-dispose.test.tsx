// usePipeline ends the engine it made (#1098). The hook created a
// NativePipelineEngine per mount and its unmount dropped only subscriptions
// and display retains: the native pipeline, its cached outputs' textures and
// any retry waits outlived the component. Every test harness that mounts the
// hook left one behind for the rest of the run, and m93's Windows showcase
// red was one such engine's retry waits (#897).
//
// The counts are native: magerie.pipeline.list() walks the registry, and
// gpu.getTextureCount() is the live texture count, so a path that makes an
// engine some other way is counted too.

import React, { useEffect } from "react"
import { describe, test, expect, mountTestHarness, releaseTestHarness, flushAll, skip, missing } from "./framework"
import { usePipeline } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { getNodeRegistry } from "../src/nodes"

function noiseNode(id: string): ExecutableNode {
    const def = getNodeRegistry().get("noise")!
    return {
        id, type: "noise", x: 0, y: 0, label: id,
        inputs: [],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: def.getDefaultParams(),
    }
}

describe("usePipeline: the engine goes with the component (#1098)", () => {
    test("unmount releases the native pipeline and every texture its cache held", async () => {
        const { gpu, pipeline } = magerie
        if (!gpu || !pipeline) return skip(missing("gpu", "pipeline"))
        releaseTestHarness()
        flushAll()
        const pipelinesBefore = pipeline.list().length
        const texturesBefore = gpu.getTextureCount()

        let pipe: UsePipelineResult | null = null
        function Harness() {
            pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            return null
        }
        mountTestHarness(<Harness />)
        pipe!.setGraph([noiseNode("n1"), noiseNode("n2")], [])
        await pipe!.execute()
        flushAll()

        // Liveness: the engine is native, and its outputs are textures.
        expect(pipeline.list().length).toBe(pipelinesBefore + 1)
        expect(pipe!.getNodeOutput("n1", "out-image")?.type).toBe("image")
        expect(gpu.getTextureCount()).toBeGreaterThan(texturesBefore)

        releaseTestHarness()
        flushAll()

        expect({ pipelines: pipeline.list().length, textures: gpu.getTextureCount() })
            .toEqual({ pipelines: pipelinesBefore, textures: texturesBefore })
    })

    test("a child's unmount write after its owner's dispose takes no paint retain", () => {
        const { gpu } = magerie
        if (!gpu) return skip(missing("gpu"))
        releaseTestHarness()
        flushAll()
        const paint = gpu.createBlankTexture(4, 4, 0, 0, 0, 1)

        // React unmounts a parent's effects before its children's, so the
        // child's cleanup writes to an engine its owner has just disposed.
        let wrote = false
        function Child({ pipe }: { pipe: UsePipelineResult }) {
            useEffect(() => () => {
                pipe.setNodeInstanceState("n1", "paintCanvasTextureId", paint)
                wrote = true
            }, [pipe])
            return null
        }
        function Owner() {
            const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            return <Child pipe={pipe} />
        }
        mountTestHarness(<Owner />)
        flushAll()
        releaseTestHarness()
        flushAll()
        expect(wrote).toBe(true)

        // The test's own reference is the last: nothing else holds the paint.
        gpu.releaseTexture(paint)
        expect(gpu.hasTexture(paint)).toBe(false)
    })
})
