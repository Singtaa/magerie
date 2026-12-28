// For brush tips (Paint, Airbrush, Spray): Scatter's bitmap stamps cannot blur
// per dot without mip artefacts.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { ParticlesParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle } from "../../imageHandles"
import { toByteColor } from "../../colorUtils"
import { hexToRgba } from "../../../utils"
import { instanceColor } from "../scatter"
import { computeParticles, particlesFlatAt, particleCoverage, particleExtent, isParticleMotionOn, PARTICLE_BLEND_INDEX, PARTICLE_SHAPE_INDEX } from "./core"
import type { ParticleShape } from "./types"
import { drawSize } from "../../_drawSize"

export const particlesNode: NodeDefinition<"particles"> = {
    type: "particles",
    displayName: "Particles",
    description: "Soft discs, rings or streaks, still or moving: rain, snow, sparks, dust, bubbles",
    category: "GENERATORS",

    // Reads the clock only while it moves: a Still spray (every brush
    // texture) never re-runs on a playback tick.
    capabilities: {
        timeDependent: (params) => isParticleMotionOn(params),
        // A Loop repeats the motion seamlessly, so one period is the clip.
        naturalDurationSec: (params) => ((params.loop as number) > 0 ? params.loop as number : null),
    },

    ports: {
        inputs: [],
        outputs: [
            { id: "out-image", name: "Image", type: "image" },
            { id: "out-id", name: "ID", type: "image" },
        ],
    },

    parameters: {
        shape: {
            type: "select",
            label: "Shape",
            hideLabel: true,
            description: "What each particle looks like. Disc: a round dot. Ring: a hollow dot (set its Thickness). Streak: a short dash (set its Length and Rotation Range).",
            default: "disc",
            options: [
                { label: "Disc", value: "disc" },
                { label: "Ring", value: "ring" },
                { label: "Streak", value: "streak" },
            ],
        },
        count: {
            animatable: true,
            type: "slider",
            label: "Count",
            description: "How many particles to spray. Thousands are fine; type a larger number for more than the slider allows.",
            default: 400,
            min: 1,
            max: 4000,
            step: 1,
            allowUnbounded: "above",
            entryMax: 20000,
        },
        motion: {
            type: "select",
            label: "Motion",
            description: "Still: a fixed spray (brush shapes, textures). Flow: the whole field drifts one way and wraps around the edges, for rain, snow, dust or bubbles. Burst: particles are born, fly out, fall and fade, for sparks, embers or a fountain. Press Play to see it move.",
            default: "still",
            options: [
                { label: "Still", value: "still" },
                { label: "Flow", value: "flow" },
                { label: "Burst", value: "burst" },
            ],
        },
        distribution: {
            type: "select",
            label: "Layout",
            description: "Radial: a round cloud, thinning toward the edges (place it with Origin, shape it with Spread and Falloff). Fill: spread evenly over the whole image. For Burst, this is where particles are born.",
            default: "radial",
            visibleWhen: [{ param: "motion", values: ["still", "burst"] }],
            options: [
                { label: "Radial", value: "radial" },
                { label: "Fill", value: "fill" },
            ],
        },
        spread: {
            type: "slider",
            label: "Spread",
            description: "How far the cloud reaches. 100% touches the image edges; smaller keeps a clear margin around it.",
            display: "percent",
            default: 0.9,
            min: 0.05,
            max: 1,
            step: 0.01,
            visibleWhen: [{ param: "distribution", values: ["radial"] }, { param: "motion", values: ["still", "burst"] }],
        },
        falloff: {
            type: "slider",
            label: "Falloff",
            description: "How much the particles crowd the centre. 0 spreads them evenly through the cloud; 100% packs the middle and leaves the rim sparse.",
            display: "percent",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
            visibleWhen: [{ param: "distribution", values: ["radial"] }, { param: "motion", values: ["still", "burst"] }],
        },
        originX: {
            type: "slider",
            label: "Origin X",
            description: "Where the cloud sits across the image: 50% is the middle, 0% the left edge. For Burst, this is the emitter.",
            display: "percent",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
            visibleWhen: [{ param: "distribution", values: ["radial"] }, { param: "motion", values: ["still", "burst"] }],
        },
        originY: {
            type: "slider",
            label: "Origin Y",
            description: "Where the cloud sits down the image: 50% is the middle, 0% the top, 100% the bottom (a fountain).",
            display: "percent",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
            visibleWhen: [{ param: "distribution", values: ["radial"] }, { param: "motion", values: ["still", "burst"] }],
        },
        seed: {
            type: "number",
            label: "Seed",
            description: "Changes which random spray you get. Same seed, same result; try a few to find one you like.",
            default: 7,
            min: 0,
            max: 99999,
            step: 1,
        },
        direction: {
            type: "slider",
            label: "Direction",
            description: "Which way the particles travel. 90° is straight down (rain), 270° straight up (bubbles, embers), 0° to the right. Around 100° gives rain a slight slant.",
            unit: "°",
            default: 90,
            min: 0,
            max: 360,
            step: 1,
            visibleWhen: [{ param: "motion", values: ["flow", "burst"] }],
            group: "Motion",
        },
        speedMin: {
            type: "slider",
            label: "Speed Min",
            description: "Slowest particle, as a share of the image per second: 100% crosses the image in about a second (rain), 10% drifts (snow, dust). A spread between the two reads as depth.",
            display: "percent",
            rangeWith: "speedMax",
            rangeLabel: "Speed",
            default: 0.4,
            min: 0,
            max: 5,
            step: 0.01,
            visibleWhen: [{ param: "motion", values: ["flow", "burst"] }],
            group: "Motion",
        },
        speedMax: {
            type: "slider",
            label: "Speed Max",
            description: "Fastest particle. Each particle gets a random speed between the two.",
            display: "percent",
            default: 0.8,
            min: 0,
            max: 5,
            step: 0.01,
            visibleWhen: [{ param: "motion", values: ["flow", "burst"] }],
            group: "Motion",
        },
        angleVariation: {
            type: "slider",
            label: "Angle Variation",
            description: "How far each particle strays from the Direction. A few degrees keeps rain parallel; 360° in Burst sprays every way, like an explosion.",
            unit: "°",
            default: 10,
            min: 0,
            max: 360,
            step: 1,
            visibleWhen: [{ param: "motion", values: ["flow", "burst"] }],
            group: "Motion",
        },
        gravity: {
            type: "slider",
            label: "Gravity",
            description: "Pulls particles down as they fly, so sparks arc and fall. Negative lifts them instead (embers, bubbles). 0 flies straight.",
            display: "percent",
            default: 0.5,
            min: -2,
            max: 2,
            step: 0.01,
            visibleWhen: [{ param: "motion", values: ["burst"] }],
            group: "Motion",
        },
        life: {
            type: "slider",
            label: "Life",
            description: "How long each particle lives before fading out and being born again. Short for sparks (under a second), longer for embers.",
            unit: "s",
            default: 1.5,
            min: 0.1,
            max: 10,
            step: 0.1,
            visibleWhen: [{ param: "motion", values: ["burst"] }],
            group: "Motion",
        },
        sway: {
            type: "slider",
            label: "Sway",
            description: "Side-to-side drift as they travel, each particle on its own rhythm. A few percent makes snow flutter and bubbles wobble; 0 moves in straight lines.",
            display: "percent",
            default: 0,
            min: 0,
            max: 0.2,
            step: 0.005,
            visibleWhen: [{ param: "motion", values: ["flow", "burst"] }],
            group: "Motion",
        },
        alignToMotion: {
            type: "toggle",
            label: "Point Along Motion",
            description: "Each streak points the way it travels, so rain slants with its Direction and sparks follow their arcs. Off keeps the Rotation Range spin.",
            default: true,
            visibleWhen: [{ param: "shape", values: ["streak"] }, { param: "motion", values: ["flow", "burst"] }],
            group: "Motion",
        },
        loop: {
            type: "slider",
            label: "Loop",
            description: "Makes the motion repeat seamlessly every this many seconds, for a video that loops. 0 is off. To loop, each particle's speed rounds to whole trips across the image per loop, so slow snow needs a longer Loop.",
            unit: "s",
            default: 0,
            min: 0,
            max: 30,
            step: 0.5,
            allowUnbounded: "above",
            entryMax: 120,
            visibleWhen: [{ param: "motion", values: ["flow", "burst"] }],
            group: "Motion",
        },
        sizeMin: {
            type: "slider",
            label: "Size Min",
            description: "Smallest particle's radius, as a share of the image's shorter side (1% of a 1024 px image is a 10 px radius).",
            display: "percent",
            rangeWith: "sizeMax",
            rangeLabel: "Size",
            default: 0.005,
            min: 0.001,
            max: 0.5,
            step: 0.001,
            group: "Variation",
        },
        sizeMax: {
            type: "slider",
            label: "Size Max",
            description: "Largest particle's radius. Each particle gets a random size between the two.",
            display: "percent",
            default: 0.03,
            min: 0.001,
            max: 0.5,
            step: 0.001,
            group: "Variation",
        },
        softnessMin: {
            type: "slider",
            label: "Softness Min",
            description: "Crispest edge any particle gets. 0 is a hard, clean edge.",
            display: "percent",
            rangeWith: "softnessMax",
            rangeLabel: "Softness",
            default: 0.1,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Variation",
        },
        softnessMax: {
            type: "slider",
            label: "Softness Max",
            description: "Softest edge any particle gets; 100% fades all the way from the centre. Each particle lands somewhere in between, so one spray mixes sharp and blurred dots.",
            display: "percent",
            default: 0.6,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Variation",
        },
        opacityMin: {
            type: "slider",
            label: "Opacity Min",
            description: "Faintest particle.",
            display: "percent",
            rangeWith: "opacityMax",
            rangeLabel: "Opacity",
            default: 0.7,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Variation",
        },
        opacityMax: {
            type: "slider",
            label: "Opacity Max",
            description: "Strongest particle. Each particle gets a random opacity between the two.",
            display: "percent",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
            group: "Variation",
        },
        rotationRange: {
            type: "slider",
            label: "Rotation Range",
            description: "Each streak gets a random spin up to this many degrees. 0 keeps them all horizontal; 360 is fully random. While moving, Point Along Motion replaces it.",
            unit: "°",
            default: 360,
            min: 0,
            max: 360,
            step: 1,
            visibleWhen: { param: "shape", values: ["streak"] },
            group: "Variation",
        },
        streakLength: {
            type: "slider",
            label: "Length",
            description: "How long a streak is compared to its width. 1 is a dot; 4 is a short dash; 16 is a hair.",
            unit: "×",
            default: 4,
            min: 1,
            max: 16,
            step: 0.1,
            visibleWhen: { param: "shape", values: ["streak"] },
            group: "Variation",
        },
        ringThickness: {
            type: "slider",
            label: "Thickness",
            description: "How thick the ring's band is compared to its size. Small values give a thin outline; 100% closes it back into a disc.",
            display: "percent",
            default: 0.3,
            min: 0.05,
            max: 1,
            step: 0.01,
            visibleWhen: { param: "shape", values: ["ring"] },
            group: "Variation",
        },
        blendMode: {
            type: "select",
            label: "Blend",
            description: "How overlapping particles combine. Over: they stack like paint, never brighter than the colour (use this for brush shapes). Max: the strongest one shows. Add: they pile up brighter where they overlap, for glow.",
            default: "over",
            options: [
                { label: "Over", value: "over" },
                { label: "Max", value: "max" },
                { label: "Add", value: "add" },
            ],
            group: "Output",
        },
        color: {
            type: "color",
            label: "Color",
            description: "Colour of every particle. Brush shapes want white on a black background.",
            default: "#ffffff",
            group: "Output",
        },
        bgColor: {
            type: "color",
            // "BG", as Circular Splatter: "Background" truncates beside a hex
            // in a 220 px node.
            label: "BG",
            description: "What fills the space between particles. Black by default; None for a transparent spray that layers over anything.",
            default: "#000000",
            allowNone: true,
            group: "Output",
        },
        width: {
            type: "stepped",
            label: "W",
            description: "Output width in pixels (Auto uses document default)",
            default: null,
            steps: [null, 256, 512, 1024, 2048, 4096],
            min: 1,
            max: 8192,
            rowWith: "height",
            group: "Output",
        },
        height: {
            type: "stepped",
            label: "H",
            description: "Output height in pixels (Auto uses document default)",
            default: null,
            steps: [null, 256, 512, 1024, 2048, 4096],
            min: 1,
            max: 8192,
            rowWith: "width",
            group: "Output",
        },
    },

    parameterGroups: {
        Motion: { collapsed: false },
        Variation: { collapsed: false },
        Output: { collapsed: true },
    },

    getDefaultParams(): ParticlesParams {
        return {
            shape: "disc",
            count: 400,
            motion: "still",
            distribution: "radial",
            spread: 0.9,
            falloff: 0.5,
            originX: 0.5,
            originY: 0.5,
            seed: 7,
            direction: 90,
            speedMin: 0.4,
            speedMax: 0.8,
            angleVariation: 10,
            gravity: 0.5,
            life: 1.5,
            sway: 0,
            alignToMotion: true,
            loop: 0,
            sizeMin: 0.005,
            sizeMax: 0.03,
            softnessMin: 0.1,
            softnessMax: 0.6,
            opacityMin: 0.7,
            opacityMax: 1,
            rotationRange: 360,
            streakLength: 4,
            ringThickness: 0.3,
            blendMode: "over",
            color: "#ffffff",
            bgColor: "#000000",
            width: null,
            height: null,
        }
    },

    // The default background is black, but a saved node without the key was
    // made transparent and must stay so.
    getMigrationDefaults(): Record<string, unknown> {
        return { ...particlesNode.getDefaultParams(), bgColor: "#00000000" }
    },

    async execute(params: ParticlesParams, context: ExecutionContext): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [
                { portId: "out-image", output: { type: "empty" } },
                { portId: "out-id", output: { type: "empty" } },
            ]
        }
        const { width: outW, height: outH } = drawSize(params, context)
        const shape: ParticleShape = params.shape ?? "disc"
        const seed = params.seed ?? 7
        const col = hexToRgba(params.color ?? "#ffffff")
        const bg = hexToRgba(params.bgColor ?? "#00000000")
        const bg8 = toByteColor(bg)
        const blendMode = PARTICLE_BLEND_INDEX[params.blendMode ?? "over"] ?? 0
        // The clock matters only while moving (capabilities.timeDependent);
        // like Animation Curve, no isPlaying gate, so a paused scrub shows
        // the frame under the playhead.
        const time = context.time ?? 0

        if (context.gpu) {
            // A playback tick changes only the time: the cached field moves
            // its particles, nothing else is rebuilt (#1055).
            const res = context.gpu.applyParticles(
                outW, outH, particlesFlatAt(params, outW, outH, time),
                PARTICLE_SHAPE_INDEX[shape] ?? 0,
                { r: col.r, g: col.g, b: col.b },
                { r: bg.r, g: bg.g, b: bg.b, a: bg.a },
                blendMode,
            )
            if (res) {
                return [
                    { portId: "out-image", output: { type: "image", handle: createGPUImageHandle("particles", res.imageId, outW, outH) } },
                    { portId: "out-id", output: { type: "image", handle: createGPUImageHandle("particles-id", res.idId, outW, outH) } },
                ]
            }
        }

        // Straight RGB + alpha like the GPU. Yields now and then so a big
        // count cannot starve timers.
        const particles = computeParticles(params, outW, outH, time)
        const outHandle = createCPUImageHandle("particles", outW, outH)
        const idHandle = createCPUImageHandle("particles-id", outW, outH)
        const out = outHandle.data!
        const idBuf = idHandle.data!
        for (let i = 0; i < out.length; i += 4) {
            out[i] = bg8.r; out[i + 1] = bg8.g; out[i + 2] = bg8.b; out[i + 3] = bg8.a
        }
        const colR = col.r, colG = col.g, colB = col.b
        for (let n = 0; n < particles.length; n++) {
            if ((n & 63) === 0 && n > 0) {
                await new Promise<void>(r => setTimeout(r, 0))
                if (context.isCancelled()) {
                    return [
                        { portId: "out-image", output: { type: "empty" } },
                        { portId: "out-id", output: { type: "empty" } },
                    ]
                }
            }
            const p = particles[n]
            const ext = particleExtent(p, shape)
            const x0 = Math.max(0, Math.floor(p.cx - ext)), x1 = Math.min(outW - 1, Math.ceil(p.cx + ext))
            const y0 = Math.max(0, Math.floor(p.cy - ext)), y1 = Math.min(outH - 1, Math.ceil(p.cy + ext))
            const [ir, ig, ib] = instanceColor(seed, p.idx)
            for (let y = y0; y <= y1; y++) {
                for (let x = x0; x <= x1; x++) {
                    const cov = particleCoverage(p, shape, x + 0.5, y + 0.5)
                    if (cov <= 0) continue
                    const srcA = cov * p.opacity
                    const o = (y * outW + x) * 4
                    let dr = out[o] / 255, dg = out[o + 1] / 255, db = out[o + 2] / 255, da = out[o + 3] / 255
                    if (blendMode === 1) {
                        dr = Math.max(dr, colR * srcA); dg = Math.max(dg, colG * srcA); db = Math.max(db, colB * srcA)
                        da = srcA + da * (1 - srcA)
                    } else if (blendMode === 2) {
                        dr = Math.min(1, dr + colR * srcA); dg = Math.min(1, dg + colG * srcA); db = Math.min(1, db + colB * srcA)
                        da = Math.min(1, da + srcA)
                    } else {
                        const newA = srcA + da * (1 - srcA)
                        if (newA > 0) {
                            const inv = 1 / newA
                            dr = (colR * srcA + dr * da * (1 - srcA)) * inv
                            dg = (colG * srcA + dg * da * (1 - srcA)) * inv
                            db = (colB * srcA + db * da * (1 - srcA)) * inv
                            da = newA
                        }
                    }
                    out[o] = Math.round(dr * 255); out[o + 1] = Math.round(dg * 255)
                    out[o + 2] = Math.round(db * 255); out[o + 3] = Math.round(da * 255)
                    if (cov >= 0.5) {
                        idBuf[o] = ir; idBuf[o + 1] = ig; idBuf[o + 2] = ib; idBuf[o + 3] = 255
                    }
                }
            }
        }
        return [
            { portId: "out-image", output: { type: "image", handle: outHandle } },
            { portId: "out-id", output: { type: "image", handle: idHandle } },
        ]
    },
}
