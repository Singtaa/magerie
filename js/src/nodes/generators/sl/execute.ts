// Shader node - the executor: compile (cached by source), fill the uniform
// blob from wires and controls, bind the image inputs, run the kernel.
//
// An edit that does not compile keeps the last good picture: the node
// re-runs the last source that did (kept in instance state, so no texture is
// retained across executes) with the current uniform values. The error
// itself shows on the node through the code sync (`_error`).
//
// A texture the program reads at a mip level (`tex2Dlod`) also gets its mip
// chain (mipChain.ts), bound after the plain inputs. The chain is kept in
// instance state and rebuilt only when the input's texture id or content
// revision changes. A texture with no revision (anything but a paint layer:
// a video frame is rewritten in place under one id) is rebuilt every run.
// A program with no `tex2Dlod` builds nothing.
//
// A stepped program (`previous`, `frame`, `deltaTime`; history.ts has the
// rules) gets its frame and step in params.z and params.w. One that reads
// `previous` runs raw into RGBA16F: that texture is kept as the next step's
// history and SL_ENCODE_KERNEL makes the picture from it. The node keeps two
// history textures at most (the step before this time's, and this time's),
// released with the node (pipeline/nativePipelineHelpers
// isHistoryTextureKey). A program that is not stepped keeps nothing.
//
// A Data output (params.dataOut, #1394) is the raw RGBA16F result itself; a
// stepped one hands on a copy, so picture and history never share an id.

import type { ExecutionContext, NodeOutput, PortOutput } from "../../../pipeline"
import type { SLNodeParams } from "../../../node-types"
import { compileSL } from "../../../sl"
import type { SLProgram } from "../../../sl"
import { createGPUImageHandle } from "../../imageHandles"
import { slKernel, SL_ENCODE_KERNEL } from "./kernel"
import { nextSLStep, slStepState } from "./history"
import type { SLStep, SLStepState } from "./history"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import { slMipChain } from "./mipChain"
import type { SizedTexture } from "./mipChain"
import { drawSize } from "../../_drawSize"

const OUTPUT_PORT = "out-image"
const LAST_GOOD_KEY = "slLastGoodSource"
/** Per slot: the chain's texture id (released with the node,
 *  pipeline/nativePipelineHelpers isMipChainTextureKey) and what it was
 *  built from. */
const MIP_CHAIN_KEY = "mipChainTextureId:"
const MIP_SOURCE_KEY = "mipChainSource:"
/** The slots holding a chain, so a program that stops reading one frees it. */
const MIP_SLOTS_KEY = "mipChainSlots"
/** A stepped program's history: the raw picture of the step before this
 *  time's (`prev`, what `previous` reads) and of this time's (`cur`). */
const HISTORY_PREV_KEY = "historyTextureId:prev"
const HISTORY_CUR_KEY = "historyTextureId:cur"
const STEP_KEY = "slStep"

/** A wired numeric input as floats, or undefined for anything else. */
function wiredValue(input: NodeOutput | null): number[] | undefined {
    if (!input) return undefined
    switch (input.type) {
        case "number": return [input.value]
        case "vector2": return [input.x, input.y]
        case "vector3": return [input.x, input.y, input.z]
        case "vector4": return [input.x, input.y, input.z, input.w]
        case "color": return [input.r, input.g, input.b, input.a]
        default: return undefined
    }
}

/**
 * The b1 blob: one float4 slot per uniform, in slot order. A wire wins, then
 * the node's control value, then the source's default. A colour uniform
 * takes sRGB as written (a colour port, a swatch and a hex default all are);
 * the program's reads convert it to linear.
 */
export function slUniformBlob(
    program: SLProgram,
    inputValues: Record<string, number[]> | undefined,
    getInput: (portId: string) => NodeOutput | null,
): number[] {
    const blob: number[] = []
    for (const u of program.uniforms) {
        const own = inputValues?.[u.name]
        const value = wiredValue(getInput(`in-${u.name}`))
            ?? (own && own.length === u.type ? own : undefined)
            ?? u.value
        for (let c = 0; c < 4; c++) blob.push(c < u.type ? (value[c] ?? 0) : 0)
    }
    return blob
}

/** The program to run: this source when it compiles, else the last good one. */
function programToRun(code: string, context: ExecutionContext): SLProgram | undefined {
    const compiled = compileSL(code)
    // Which slots are Data never makes a kernel fail: the colour one decides.
    if (compiled.ok && slKernel(compiled.program).ok) {
        context.setState(LAST_GOOD_KEY, code)
        return compiled.program
    }
    const lastGood = context.getState<string>(LAST_GOOD_KEY)
    if (lastGood === undefined || lastGood === code) return undefined
    const fallback = compileSL(lastGood)
    return fallback.ok ? fallback.program : undefined
}

/** The input's content revision, or -1 when it has none. */
function contentRevision(textureId: string): number {
    const rev = typeof magerie !== "undefined" ? magerie.canvas?.contentRevisionForTexture?.(textureId) : undefined
    return typeof rev === "number" ? rev : -1
}

/** The chain for each slot read at a mip level, reusing a kept one whose
 *  source is unchanged, and freeing kept chains no slot reads now. */
function mipChains(lodSlots: readonly number[], inputs: readonly (SizedTexture | undefined)[], raw: readonly boolean[], context: ExecutionContext): string[] {
    const gpu = context.gpu!
    const release = (slot: number) => {
        const old = context.getState<string>(MIP_CHAIN_KEY + slot)
        if (old) gpu.releaseTexture(old)
        context.setState(MIP_CHAIN_KEY + slot, undefined)
        context.setState(MIP_SOURCE_KEY + slot, undefined)
    }
    for (const slot of context.getState<number[]>(MIP_SLOTS_KEY) ?? []) {
        if (!lodSlots.includes(slot)) release(slot)
    }
    const chains = lodSlots.map(slot => {
        const input = inputs[slot]
        if (!input) {
            release(slot)
            return ""
        }
        const rev = contentRevision(input.textureId)
        const source = `${input.textureId}@${rev}${raw[slot] ? ":data" : ""}`
        const kept = context.getState<string>(MIP_CHAIN_KEY + slot)
        if (kept && rev >= 0 && context.getState<string>(MIP_SOURCE_KEY + slot) === source) return kept
        release(slot)
        const chain = slMipChain(gpu, input, [], raw[slot] === true)
        if (chain) {
            context.setState(MIP_CHAIN_KEY + slot, chain)
            context.setState(MIP_SOURCE_KEY + slot, source)
        }
        return chain
    })
    context.setState(MIP_SLOTS_KEY, lodSlots.length > 0 ? [...lodSlots] : undefined)
    return chains
}

function releaseHistoryTextures(context: ExecutionContext): void {
    for (const key of [HISTORY_PREV_KEY, HISTORY_CUR_KEY]) {
        const id = context.getState<string>(key)
        if (id) context.gpu!.releaseTexture(id)
        context.setState(key, undefined)
    }
}

function releaseHistory(context: ExecutionContext): void {
    releaseHistoryTextures(context)
    context.setState(STEP_KEY, undefined)
}

/** The history `previous` reads for `step`: none on a clear, this time's
 *  own previous on a redraw, the last step's picture on a step. */
function historyToRead(step: SLStep, context: ExecutionContext): string {
    if (step.kind === "clear") return ""
    return context.getState<string>(step.kind === "step" ? HISTORY_CUR_KEY : HISTORY_PREV_KEY) ?? ""
}

/** Keep `raw` as this time's picture, after drawing `step`. */
function keepHistory(step: SLStep, raw: string, context: ExecutionContext): void {
    const gpu = context.gpu!
    const prev = context.getState<string>(HISTORY_PREV_KEY)
    const cur = context.getState<string>(HISTORY_CUR_KEY)
    if (step.kind === "redraw") {
        if (cur) gpu.releaseTexture(cur)
    } else if (step.kind === "step") {
        if (prev) gpu.releaseTexture(prev)
        context.setState(HISTORY_PREV_KEY, cur)
    } else {
        if (prev) gpu.releaseTexture(prev)
        if (cur) gpu.releaseTexture(cur)
        context.setState(HISTORY_PREV_KEY, undefined)
    }
    context.setState(HISTORY_CUR_KEY, raw || undefined)
}

export function executeSL(params: SLNodeParams, context: ExecutionContext): PortOutput[] {
    const empty: PortOutput[] = [{ portId: OUTPUT_PORT, output: { type: "empty" } }]
    const gpu = context.gpu
    if (!gpu) return empty
    const program = programToRun(params.code ?? "", context)
    if (!program) return empty
    // A texture whose Data toggle is on (inputValues[name] [1]) is read as stored.
    const raw = program.textures.map(t => (params.inputValues?.[t.name]?.[0] ?? 0) !== 0)
    const dataOut = params.dataOut === true
    const built = slKernel(program, raw, dataOut)
    if (!built.ok) return empty

    const { width, height } = drawSize(params, context)
    const inputs = program.textures.map((t): SizedTexture | undefined => {
        const input = context.getInput(`in-${t.name}`)
        if (!input || input.type !== "image" || !input.handle.isGPU) return undefined
        return { textureId: input.handle.textureId, width: input.handle.width, height: input.handle.height }
    })
    // Empty id: the native side binds a 1x1 transparent texture.
    const textures = [...inputs.map(i => i?.textureId ?? ""), ...mipChains(built.lodSlots, inputs, raw, context)]
    const time = context.time ?? 0

    const { reads } = built
    const stepped = reads.previous || reads.frame || reads.deltaTime
    // A filter interior has no ordered stream of frames: it clears every time
    // and keeps nothing (history.ts).
    const keeps = stepped && context.isFilterInterior !== true
    if (!keeps) releaseHistory(context)
    // Counting frames needs no pictures: an edit that stops reading
    // `previous` frees them.
    else if (!built.writesRaw) releaseHistoryTextures(context)
    const now = { time, width, height, hash: program.hash, isPlaying: context.isPlaying === true, fixedStepDt: context.fixedStepDt }
    const step: SLStep = keeps
        ? nextSLStep(context.getState<SLStepState>(STEP_KEY), now)
        : { kind: "clear", frame: 0, deltaTime: 0 }
    if (built.writesRaw) textures.push(keeps ? historyToRead(step, context) : "")

    // shader-twin: ok slKernel builds one single-source kernel per program; forPlatform picks MSL or HLSL
    const result = gpu.compileAndRunShader(
        built.kernel.forPlatform(), "", width, height,
        time, 0, step.frame, step.deltaTime,
        textures,
        slUniformBlob(program, params.inputValues, id => context.getInput(id)),
        built.writesData ? ShaderOutputFormat.RGBA16F : undefined,
    )
    if (!result || !result.textureId) return empty

    let picture = result.textureId
    if (built.writesRaw) {
        // The picture: the raw result's copy (a Data output) or its encoding.
        // shader-twin: ok SL_ENCODE_KERNEL is a single-source defineFilterKernel; forPlatform picks MSL or HLSL
        const made = dataOut ? (keeps ? gpu.copyTexture(result.textureId) : result.textureId) : gpu.compileAndRunShader(
            SL_ENCODE_KERNEL.forPlatform(), result.textureId, width, height,
            0, 0, 0, 0, [], [], ShaderOutputFormat.RGBA8,
        )?.textureId
        if (!made) {
            gpu.releaseTexture(result.textureId)
            return empty
        }
        picture = made
        if (keeps) keepHistory(step, result.textureId, context)
        else if (!dataOut) gpu.releaseTexture(result.textureId)
    }
    if (keeps) context.setState(STEP_KEY, slStepState(now, step))
    const handle = createGPUImageHandle("sl", picture, width, height)
    return [{ portId: OUTPUT_PORT, output: { type: "image", handle } }]
}
