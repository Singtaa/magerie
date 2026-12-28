// Renderer 2D live playback at the field's size: a frame fits its slot (#452).
//
// Field report (2026-07-10): a prebaked-sprite Warp Starfield recipe made the
// live board "much better but still not buttery". Measured 2026-10-12 on a
// recipe of the same shape (190 solid blits, 14 fillText): at 640x360 a frame
// costs 8 ms and playback holds 30 fps; at the field's 1920x1080 it costs 44
// ms (max 54) against a 33 ms slot, so playback falls to about 22 fps and a
// 60 Hz screen alternates 2- and 3-refresh holds. The timers were not the
// cause (fix/452-renderer2d-playback, kept unmerged for the record).
//
// This plays that board at 1920x1080 and breaks every frame down: each
// native GPU call by name (count, time, and how many allocate a texture the
// size of the whole canvas) and the drawing calls the recipe makes. The
// [R2D-COST] line goes to the file MAGERIE_R2D_COST_LOG names, since test.sh
// keeps the binary's console out of its output, and rides a failure message.
// The claim: a frame's execute fits the 33 ms slot, a board inside a clip
// too since #1077 and #1078 (#794).
//
// A second, diagnostic suite (it runs only when MAGERIE_R2D_COST_LOG is set)
// separates what one native call costs: the binding alone, a blit that
// returns before it touches Metal (its rect lies off the destination), and
// the same blit on the destination, which builds and commits a command
// buffer. The last two differ only by the submission. The same gate adds
// both recipes on the other paint path (the recorder: one CoreGraphics pass
// plus a whole-canvas upload, the Windows default), for its cost at this size.

import React, { useEffect, useRef } from "react"
import { test, expect, mountTestHarness, flushAll, advanceFrames, describe, skip, missing, diagnostic, runState } from "./framework"
import { usePipeline, toExecutableNodes, type UsePipelineResult } from "../src/pipeline"
import { createGraphNode } from "../src/node-graph"
import { CanvasRenderingContext2D } from "../src/canvas2d"
import { setCanvas2DRecorderEnabled, isCanvas2DRecorderEnabled } from "../src/nodes/generators/renderer2d"
import type { GraphNode } from "../src/node-graph/types"
import type { Connection } from "../src/graph-model"
import { requestRunsInGraph } from "./test-helpers"

const PLAY_MS = 1500
const SLOT_MS = 1000 / 30
const W = 1920, H = 1080

/** Shapes of the same scene: 190 solid fillRects, or 190 prebaked sprites
 *  blitted at their exact device size (the field recipe's pattern, docs.ts
 *  "prebake shapes, blit in the frame loop"); "rects-notext" drops the 14
 *  fillText, whose every call made and blended whole-canvas textures before
 *  #452; "framed" draws the rects scene inside a clip, the front text in a
 *  gradient, which composited every draw over the whole canvas before #794. */
type Kind = "rects" | "sprites" | "rects-notext" | "framed"
const recipe = (kind: Kind) => [
    `//@output renderer2d out ${W}x${H}`,
    "const COLORS = ['#ffffff', '#9fc4ff', '#ffd9a0', '#c8b6ff']",
    // 6x6 user px is 12x12 device px at the 2x backing: size-matched.
    "const SPRITES = COLORS.map(c => magerie.generators.solidColor(c, { width: 12, height: 12 }))",
    "const WORD = 'MAGERIE'",
    "out.draw((ctx, time) => {",
    "    ctx.fillStyle = '#05070d'",
    `    ctx.fillRect(0, 0, ${W}, ${H})`,
    kind === "framed" ? `    ctx.save(); ctx.beginPath(); ctx.rect(48, 48, ${W - 96}, ${H - 96}); ctx.clip()` : "",
    "    for (let i = 0; i < 190; i++) {",
    "        const a = i * 2.399 + time * 0.6",
    "        const r = (i * 21) % 900 + 60",
    `        const x = ${W / 2} + Math.cos(a) * r, y = ${H / 2} + Math.sin(a) * r * 0.5`,
    kind !== "sprites"
        ? "        ctx.fillStyle = COLORS[i % 4]; ctx.fillRect(x, y, 6, 6)"
        : "        ctx.drawImage(SPRITES[i % 4], x, y, 6, 6)",
    "    }",
    kind === "rects-notext" ? "    return" : "",
    "    ctx.font = 'bold 144px sans-serif'",
    kind === "framed"
        ? "    const front = ctx.createLinearGradient(360, 470, 1536, 600); front.addColorStop(0, '#ffffff'); front.addColorStop(1, '#ffb040')"
        : "    const front = '#ffffff'",
    "    for (let g = 0; g < 7; g++) {",
    "        ctx.fillStyle = 'rgba(120, 160, 255, 0.35)'",
    "        ctx.fillText(WORD[g], 360 + g * 168, 600)",
    "        ctx.fillStyle = front",
    "        ctx.fillText(WORD[g], 360 + g * 168, 594)",
    "    }",
    kind === "framed" ? "    ctx.restore()" : "",
    "})",
].join("\n")

function Harness({ kind, tag, onReady }: { kind: Kind; tag: string; onReady: (pipe: UsePipelineResult) => void }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const ready = useRef(false)
    useEffect(() => {
        if (ready.current) return
        ready.current = true
        const nodes: GraphNode[] = [
            // Armed, as a Run press does; a never-run script emits nothing.
            createGraphNode({ type: "javascript", id: `js-${tag}`, x: 0, y: 0, params: { code: recipe(kind), outputManifest: [{ name: "out", type: "renderer2d" }], _runNonce: 1 } }),
            createGraphNode({ type: "renderer2d", id: `r2d-${tag}`, x: 200, y: 0 }),
        ]
        const conns: Connection[] = [
            { id: `c-${tag}`, fromNodeId: `js-${tag}`, fromPortId: `js-${tag}-out-out`, toNodeId: `r2d-${tag}`, toPortId: `r2d-${tag}-in-renderer2d` },
        ]
        requestRunsInGraph(nodes)
        pipe.setGraph(toExecutableNodes(nodes), conns)
        onReady(pipe)
    }, [])
    return null
}

interface Bucket { n: number; ms: number; full: number }

/** Time every call to obj[name] into buckets[label]; returns the undo. */
function timeCalls(obj: Record<string, unknown>, names: string[], buckets: Map<string, Bucket>, prefix: string, isFull?: (name: string, args: unknown[]) => boolean): () => void {
    const saved = new Map<string, unknown>()
    for (const name of names) {
        const orig = obj[name]
        if (typeof orig !== "function") continue
        saved.set(name, orig)
        obj[name] = function (this: unknown, ...args: unknown[]) {
            const t0 = Date.now()
            try { return (orig as (...a: unknown[]) => unknown).apply(this, args) } finally {
                // A whole-canvas allocation gets its own bucket: it and a 1x1
                // one are different costs under one name.
                const full = isFull?.(name, args) === true
                const key = prefix + name + (full ? "[canvas]" : "")
                const b = buckets.get(key) ?? { n: 0, ms: 0, full: 0 }
                b.n++; b.ms += Date.now() - t0
                if (full) b.full++
                buckets.set(key, b)
            }
        }
    }
    return () => { for (const [name, orig] of saved) obj[name] = orig }
}

describe("Renderer 2D live playback at the field's size (#452)", () => {
    const variants: { kind: Kind; recorder: boolean | null }[] = [
        { kind: "rects", recorder: null },
        { kind: "sprites", recorder: null },
        { kind: "framed", recorder: null },
        { kind: "rects-notext", recorder: false },
        { kind: "rects", recorder: true },
        { kind: "sprites", recorder: true },
    ]
    // The budget is wall time, the frame the person sees. Metal shader
    // validation inflates it (test.sh --shader-validation: 88 ms against 33
    // here), and so does the shared Mac: a full beside other sessions' runs
    // measured the framed scene at 35.2 ms against 19.5 quiet (#1163). So on
    // the Mac the budget runs only in a lane timing-test job (test.sh
    // --timing, a quiet machine), and every other Mac run skips it. They
    // declare mustRun: the merge wants a green timing run of the same tree
    // that passed them (#934, #1163). Windows runs one suite at a time and
    // keeps asserting.
    const BUDGET = { mustRun: "#452's frame budget, wall time" }
    const sharedMac = magerie.platform === "macos" && magerie.getenv?.("MAGERIE_TIMING_RUN") !== "1"
    for (const { kind, recorder } of variants) test(recorder !== null
        ? `${W}x${H}, 190 ${kind}, recorder path (diagnostic)`
        : `${W}x${H}, 190 ${kind}: a frame's execute fits the ${SLOT_MS.toFixed(1)} ms slot`, recorder === null ? BUDGET : {}, async () => {
        if (recorder !== null && !magerie.getenv?.("MAGERIE_R2D_COST_LOG")) return skip(diagnostic("MAGERIE_R2D_COST_LOG"))
        if (recorder === null && magerie.getenv?.("MTL_SHADER_VALIDATION") === "1") return skip(runState("shader validation", "Metal shader validation slows the GPU"))
        if (recorder === null && sharedMac) return skip(runState("shared machine", "wall time: a lane timing-test job runs it, ./test.sh --timing (docs/merge-gate.md)"))
        const recorderBefore = isCanvas2DRecorderEnabled()
        if (recorder !== null) setCanvas2DRecorderEnabled(recorder)
        try {
            let pipe: UsePipelineResult | null = null
            mountTestHarness(<Harness kind={kind} tag={`${kind}-${recorder === null ? "default" : recorder ? "rec" : "low"}`} onReady={p => { pipe = p }} />)
            expect(pipe).toBeTruthy()
            const p = pipe!
            advanceFrames(5)
            await p.execute()
            flushAll()

            // The backing is 2x the declared size (Renderer 2D's retina ratio).
            const fullPx = W * 2 * H * 2
            const isFull = (name: string, args: unknown[]) =>
                name === "createBlankTexture" && (args[0] as number) * (args[1] as number) >= fullPx
            const buckets = new Map<string, Bucket>()
            const gpu = magerie.gpu as unknown as Record<string, unknown>
            const gpuNames = Object.keys(gpu).filter(k => typeof gpu[k] === "function")
            const undoGpu = timeCalls(gpu, gpuNames, buckets, "gpu.", isFull)
            const proto = CanvasRenderingContext2D.prototype as unknown as Record<string, unknown>
            const undoCtx = timeCalls(proto, ["fillRect", "fillText", "drawImage", "clearRect", "clip"], buckets, "ctx.")
            const engine = p.engine as unknown as { execute(): Promise<unknown> }
            const origExecute = engine.execute.bind(engine)
            const execs: number[] = []
            engine.execute = async () => {
                const t0 = Date.now()
                try { return await origExecute() } finally { execs.push(Date.now() - t0) }
            }
            try {
                p.play()
                const end = Date.now() + PLAY_MS
                while (Date.now() < end) {
                    await new Promise(r => setTimeout(r, 16))
                    flushAll()
                }
            } finally {
                p.pause()
                engine.execute = origExecute
                undoCtx()
                undoGpu()
                flushAll()
            }

            const frames = execs.length
            const mean = frames ? execs.reduce((a, b) => a + b, 0) / frames : 0
            const max = frames ? Math.max(...execs) : 0
            const per = (b: Bucket) => `${(b.n / Math.max(1, frames)).toFixed(1)}x ${(b.ms / Math.max(1, frames)).toFixed(1)}ms${b.full ? ` full=${(b.full / Math.max(1, frames)).toFixed(1)}` : ""}`
            const top = [...buckets.entries()].sort((a, b) => b[1].ms - a[1].ms).slice(0, 10)
                .map(([k, b]) => `${k}=${per(b)}`).join(" ")
            const path = isCanvas2DRecorderEnabled() ? "recorder" : "lowering"
            const line = `[R2D-COST] ${W}x${H} ${kind} ${path} frames=${frames} exec mean=${mean.toFixed(1)} max=${max} per-frame: ${top}`
            console.log(line)
            logCost(line)

            // Liveness: it played (1.5 s is ~45 slots; ~30 even at the cost
            // measured before the fix).
            expect(`frames ${frames >= 15 ? "15+" : frames}`).toBe("frames 15+")
            // ...and drew its own shape, not another variant's (the lowering
            // shows the drawing calls; the recorder replays them natively).
            if (path === "lowering") {
                const calls = (k: string) => buckets.get(k)?.n ?? 0
                const shape = `drawImage ${calls("ctx.drawImage") > 0} fillText ${calls("ctx.fillText") > 0} clip ${calls("ctx.clip") > 0}`
                expect(shape).toBe(`drawImage ${kind === "sprites"} fillText ${kind !== "rects-notext"} clip ${kind === "framed"}`)
            }
            // The budget is the shipped path's; forced recorder variants only report.
            if (recorder === null) {
                expect(`frame cost ${mean <= SLOT_MS ? "within the slot" : `${mean.toFixed(1)} ms (${line})`}`).toBe("frame cost within the slot")
            }
        } finally {
            setCanvas2DRecorderEnabled(recorderBefore)
        }
    })
})

/** Append a line to the file MAGERIE_R2D_COST_LOG names; false when unset. */
function logCost(line: string): boolean {
    const logPath = magerie.getenv?.("MAGERIE_R2D_COST_LOG")
    if (!logPath) return false
    const prev = magerie.fs.readFile(logPath)
    magerie.fs.writeFile(logPath, (prev.ok ? prev.value : "") + line + "\n")
    return true
}

describe("Renderer 2D: what one native GPU call costs (#452, diagnostic)", () => {
    test("binding alone vs a blit that skips Metal vs a blit that commits", () => {
        if (!magerie.getenv?.("MAGERIE_R2D_COST_LOG")) return skip(diagnostic("MAGERIE_R2D_COST_LOG"))
        const gpu = magerie.gpu
        if (!gpu) return skip(missing("gpu"))
        const dest = gpu.createBlankTexture(W * 2, H * 2, 0, 0, 0, 1)
        const src = gpu.createBlankTexture(12, 12, 1, 1, 1, 1)
        const N = 2000
        const perCall = (fn: (i: number) => void): number => {
            const t0 = Date.now()
            for (let i = 0; i < N; i++) fn(i)
            return ((Date.now() - t0) * 1000) / N
        }
        try {
            const binding = perCall(() => { gpu.hasTexture(dest) })
            const offDest = perCall(i => { gpu.blitTextureAffine(dest, src, -1000 - (i % 7), -1000, 12, 12, 1, 1, 0, 0, 1) })
            const onDest = perCall(i => { gpu.blitTextureAffine(dest, src, (i * 37) % 3800, (i * 53) % 2100, 12, 12, 1, 1, 0, 0, 1) })
            const created: string[] = []
            const create = perCall(() => { created.push(gpu.createBlankTexture(1, 1, 1, 0, 0, 1)) })
            for (const id of created) gpu.releaseTexture(id)
            const line = `[R2D-COST] per call (us, N=${N}): binding=${binding.toFixed(1)} blit-off-dest=${offDest.toFixed(1)} blit-on-dest=${onDest.toFixed(1)} create-1x1=${create.toFixed(1)}`
            console.log(line)
            logCost(line)
            // The two blit shapes do what their names say, on a small probe:
            // off the destination nothing is drawn, on it the white source is.
            const probe = gpu.createBlankTexture(16, 16, 0, 0, 0, 1)
            try {
                gpu.blitTextureAffine(probe, src, -1000, -1000, 12, 12, 1, 1, 0, 0, 1)
                expect(gpu.readbackTexture(probe)?.data[0]).toBe(0)
                gpu.blitTextureAffine(probe, src, 0, 0, 12, 12, 1, 1, 0, 0, 1)
                expect(gpu.readbackTexture(probe)?.data[0]).toBe(255)
            } finally {
                gpu.releaseTexture(probe)
            }
        } finally {
            gpu.releaseTexture(src)
            gpu.releaseTexture(dest)
        }
    })
})
