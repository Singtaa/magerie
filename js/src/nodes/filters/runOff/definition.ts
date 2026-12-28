// Run-off (#1400, docs/design/run-off.md): stains where water runs, from a
// height. Sources at every lip (placed where water gathers along it), the
// strongest faded source above each texel (doubling passes), and the grime
// pooled under each lip. GPU only: no readback, no JS loop over texels.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { RunOffParams } from "../../../node-types"
import type { GPUOpInput } from "../../types"
import { createGPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles } from "../../_edges"
import { RUNOFF_SOURCES_KERNEL, RUNOFF_RUN_KERNEL, RUNOFF_FINISH_KERNEL } from "./kernels"
import type { RunOffMaps } from "./types"
import { waitingFor } from "../../_waiting"

const OUTPUTS = ["out-stains", "out-pools"] as const

export const RUN_OFF_DEFAULTS: RunOffParams = {
    length: 0.25, spread: 0.3, strength: 1, seed: 1,
    threshold: 0.02, gather: 0.8, poolSize: 0.03, angle: 0,
    edges: EDGES_DEFAULT,
}

/** The GPU path: `start` is a texture id or "" for none. */
export function runRunOffGPU(gpu: GPUContext, height: GPUOpInput, start: string, given: Partial<RunOffParams>): RunOffMaps {
    const p = { ...RUN_OFF_DEFAULTS, ...given }
    const { width: W, height: H } = height
    const wrap = resolveEdges(p.edges, height)
    const turn = (p.angle * Math.PI) / 180
    const down = [Math.sin(turn), Math.cos(turn)]
    // How far "down" spans the picture, so a share of it is a length in texels.
    const span = Math.abs(down[0]) * W + Math.abs(down[1]) * H
    const lengthPx = Math.max(1, p.length * span)
    const poolPx = Math.max(1, p.poolSize * span)
    const across = Math.min(W, H)
    // A fall counts as one lip over 0.4% of the picture: 2 px at 512, the
    // same ledge at any size.
    const lipPx = Math.max(1, 0.004 * span)
    const gatherPx = Math.max(2, 0.03 * across)
    const streakPx = Math.max(2, 0.015 * across)
    const fail = (why: string, ...release: string[]): RunOffMaps => {
        for (const id of release) if (id) gpu.releaseTexture(id)
        return { error: `Run-off: ${why}` }
    }

    const sources = gpu.compileAndRunShader(
        RUNOFF_SOURCES_KERNEL.forPlatform(wrap), height.textureId, W, H,
        lipPx, p.threshold, p.gather, 0,
        [start], [down[0], down[1], p.seed, gatherPx, streakPx, 0, 0, 0],
        ShaderOutputFormat.RGBA16F,
    )
    if (!sources?.textureId) return fail(sources?.error || "the sources pass failed")

    // Doubling: after the pass with step n each texel has seen 2n texels up.
    const fadeStreak = Math.pow(0.05, 1 / lengthPx)
    // Pool Size 0: no pool at all.
    const fadePool = p.poolSize > 0 ? Math.pow(0.05, 1 / poolPx) : 0
    const reach = Math.min(Math.max(lengthPx, poolPx) * 1.5, 2 * Math.max(W, H))
    let run = sources.textureId
    for (let n = 1; n < reach; n *= 2) {
        const next = gpu.compileAndRunShader(
            RUNOFF_RUN_KERNEL.forPlatform(wrap), run, W, H,
            n, Math.pow(fadeStreak, n), Math.pow(fadePool, n), n * p.spread * 0.5,
            undefined, [down[0], down[1], 0, 0],
            ShaderOutputFormat.RGBA16F,
        )
        gpu.releaseTexture(run)
        if (!next?.textureId) return fail(next?.error || "a run pass failed")
        run = next.textureId
    }

    const finish = (which: number): string => gpu.compileAndRunShader(
        RUNOFF_FINISH_KERNEL.forPlatform(), run, W, H,
        p.strength, 0, 0, which,
        undefined, undefined,
        ShaderOutputFormat.RGBA8,
    )?.textureId ?? ""
    const [stains, pools] = [0, 1].map(finish)
    gpu.releaseTexture(run)
    if (!stains || !pools) return fail("the finish pass failed", stains, pools)
    return { stains, pools, tiles: wrap }
}

export const runOffNode: NodeDefinition<"runOff"> = {
    type: "runOff",
    displayName: "Run-off",
    description: "Rain stains from a height map: streaks down from each ledge, grime pooled under it.",
    category: "FILTERS",
    family: "heightNormal",
    capabilities: { followsInput: true },
    icon: "droplet",

    ports: {
        inputs: [
            { id: "in-image", name: "Height", type: "image" },
            { id: "in-start", name: "Start", type: "image" },
        ],
        outputs: [
            { id: "out-stains", name: "Stains", type: "image" },
            { id: "out-pools", name: "Pools", type: "image" },
        ],
    },

    parameters: {
        length: {
            type: "slider", label: "Length", display: "percent",
            description: "How far a streak runs before it is gone, as a share of the picture's height. 25% reads as rain stains on a wall; 5% as short drips.",
            default: RUN_OFF_DEFAULTS.length, min: 0.02, max: 1, step: 0.01,
        },
        spread: {
            type: "slider", label: "Spread",
            description: "How much a streak widens as it runs: 0 a thin line straight down, 1 a soft fan.",
            default: RUN_OFF_DEFAULTS.spread, min: 0, max: 1, step: 0.01,
        },
        strength: {
            type: "slider", label: "Strength",
            description: "How strong the stains are at their darkest. 1 is full white right under a lip.",
            default: RUN_OFF_DEFAULTS.strength, min: 0, max: 2, step: 0.01,
        },
        seed: {
            type: "number", label: "Seed",
            description: "Changes where water leaves a level ledge. Same seed, same stains.",
            default: RUN_OFF_DEFAULTS.seed, min: 0, max: 9999, step: 1,
        },
        threshold: {
            type: "slider", label: "Threshold", group: "More",
            description: "How big a step in the height starts water. Raise it when every small bump drips; lower it when a real ledge stays clean.",
            default: RUN_OFF_DEFAULTS.threshold, min: 0.002, max: 0.2, step: 0.001,
        },
        gather: {
            type: "slider", label: "Gather", group: "More",
            description: "How much the water gathers into separate streaks: at a ledge's low points, so a worn notch sends one, and at Seed's places along a level ledge. 0 is an even sheet off the whole ledge.",
            default: RUN_OFF_DEFAULTS.gather, min: 0, max: 1, step: 0.01,
        },
        poolSize: {
            type: "slider", label: "Pool Size", group: "More", display: "percent",
            description: "How far down the grime band sheltered under a ledge reaches, as a share of the picture's height. A deeper ledge shelters darker grime. 0 leaves no band.",
            default: RUN_OFF_DEFAULTS.poolSize, min: 0, max: 0.2, step: 0.005,
        },
        angle: {
            type: "slider", label: "Angle", group: "More", unit: "°",
            description: "Which way is down: 0 runs down the picture, 90 to the right.",
            default: RUN_OFF_DEFAULTS.angle, min: -180, max: 180, step: 1,
        },
        edges: { ...EDGES_PARAM, group: "More" },
    },

    parameterGroups: {
        More: { collapsed: true },
    },

    getDefaultParams(): RunOffParams {
        return { ...RUN_OFF_DEFAULTS }
    },

    async execute(params: RunOffParams, context: ExecutionContext): Promise<PortOutput[]> {
        const all = (output: PortOutput["output"]): PortOutput[] => OUTPUTS.map(portId => ({ portId, output }))
        const input = context.getInput("in-image")
        if (!input || input.type !== "image") return waitingFor("in-image", OUTPUTS)
        const gpu = context.gpu
        if (!gpu) return all({ type: "error", message: "Run-off needs the GPU" })
        if (context.isCancelled()) return all({ type: "empty" })

        const uploaded: string[] = []
        const onGPU = (handle: typeof input.handle): typeof input.handle => {
            if (handle.isGPU) return handle
            const up = uploadCPUHandleToGPU("runoff-in", handle, gpu)
            if (up.isGPU) uploaded.push(up.textureId)
            return up
        }
        const height = onGPU(input.handle)
        if (!height.isGPU) return all({ type: "error", message: "Run-off: the height could not reach the GPU" })
        const startInput = context.getInput("in-start")
        const start = startInput?.type === "image" ? onGPU(startInput.handle) : null
        const r = runRunOffGPU(gpu, { textureId: height.textureId, width: height.width, height: height.height, tiles: height.tiles }, start?.isGPU ? start.textureId : "", params)
        for (const id of uploaded) gpu.releaseTexture(id)
        if ("error" in r) return all({ type: "error", message: r.error })
        const out = (portId: string, id: string, label: string): PortOutput => ({
            portId, output: { type: "image", handle: markTiles(createGPUImageHandle(label, id, height.width, height.height), r.tiles) },
        })
        return [out("out-stains", r.stains, "runoff-stains"), out("out-pools", r.pools, "runoff-pools")]
    },
}
