#!/usr/bin/env node
// Capture the bind vertices and every authored frame through the app's mesh resource.
import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"

const { positionals: [instance, node, clip, output], values } = parseArgs({
    allowPositionals: true,
    options: {
        magerie: { type: "string", default: "magerie" },
        label: { type: "string", default: "Magerie" },
        clock: { type: "string" },
    },
})
if (!instance || !node || !clip || !output) {
    console.error("Usage: sample-retarget-clip.mjs INSTANCE NODE CLIP PRIVATE_OUT [--magerie PATH] [--label LABEL] [--clock REFERENCE_MANIFEST]")
    process.exit(1)
}

const uri = `magerie://window/main/mesh/${encodeURIComponent(node)}`
function read(query = "") {
    const result = JSON.parse(execFileSync(values.magerie, ["-i", instance, "read", uri + query], {
        encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"],
    }))
    if (result.error) throw new Error(result.error)
    return result
}

const info = read()
const take = info.clips?.find(candidate => candidate.name === clip)
if (!take || !info.skeleton) throw new Error(`No rig or clip "${clip}" on "${node}".`)
const jointNames = info.skeleton.map(joint => joint.name)
const rest = read("?arrays")
const influences = rest.joints ? rest.ids.map((_, index) => {
    const weights = new Map()
    for (let slot = 0; slot < 4; slot++) {
        const i = index * 4 + slot
        const weight = rest.weights[i]
        const joint = jointNames[rest.joints[i]]
        if (weight > 0) weights.set(joint, (weights.get(joint) ?? 0) + weight)
    }
    return [...weights].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([name, weight]) => [name, Number(weight.toFixed(4))])
}) : undefined

const clock = values.clock
    ? JSON.parse(readFileSync(values.clock, "utf8")).frames.map(sample => sample.time)
    : Array.from({ length: take.frames }, (_, frame) => frame / take.fps)
if (!clock.length || clock.some(time => !Number.isFinite(time) || time < 0 || time > take.length + 1e-6)) {
    throw new Error("The reference clock has no samples or reaches outside the clip.")
}
mkdirSync(join(output, "frames"), { recursive: true, mode: 0o700 })
const store = (file, data) => writeFileSync(join(output, file), JSON.stringify(data) + "\n", { mode: 0o600 })
const frames = clock.map((time, frame) => {
    const file = `frames/${frame}.json`
    const exactFrame = Math.round(time * take.fps)
    const index = exactFrame < take.frames && Math.abs(exactFrame / take.fps - time) <= 1e-6 ? exactFrame : null
    const sample = read(`?posed&clip=${encodeURIComponent(clip)}&${index === null ? `time=${time}` : `frame=${index}`}`)
    store(file, sample)
    return { time, file }
})
store("rest.json", { positions: rest.positions, influences })
store("manifest.json", {
    label: values.label, jointNames, rest: "rest.json", frames,
    clip, fps: take.fps, duration: take.length, markers: take.markers ?? {},
})
console.log(`Captured ${frames.length} frames, ${jointNames.length} joints and ${rest.ids.length} vertices.`)
