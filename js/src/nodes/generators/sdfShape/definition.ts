// Signed distance field shapes, output as a coloured image.

import type { NodeDefinition, WireConverterStep } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { SDFShapeParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle } from "../../imageHandles"
import {
    SHAPE_TYPES, SHAPE_TYPE_MAP,
    evaluateSDF, packShapeParams,
} from "./sdf"
import { hexToRgba } from "../../../utils"
import { BIT_DEPTH_PARAM, isFloat32 } from "../../_bitDepth"
import { drawSize } from "../../_drawSize"

const shapeOptions = SHAPE_TYPES.map(s => ({
    label: s.replace(/([A-Z])/g, " $1").replace(/^./, c => c.toUpperCase()).trim(),
    value: s,
}))

export const sdfShapeNode: NodeDefinition<"sdfShape"> = {
    type: "sdfShape",
    displayName: "Shape",
    description: "Draws a crisp shape (circle, box, star, heart...) at any size, plus a distance field",
    category: "GENERATORS",
    // Not bare "Shape": that collides with the vector-domain vocabulary.
    searchAliases: ["shape", "circle", "rectangle", "polygon", "star"],

    ports: {
        inputs: [
            { id: "in-param-rotation", formerIds: ["in-rotation"], name: "Rotation", type: "number", alignWithParam: "rotation" },
            { id: "in-param-size", formerIds: ["in-size"], name: "Size", type: "number", alignWithParam: "size" },
            { id: "in-param-offsetX", formerIds: ["in-offset-x"], name: "X", type: "number", alignWithParam: "offsetX" },
            { id: "in-param-offsetY", formerIds: ["in-offset-y"], name: "Y", type: "number", alignWithParam: "offsetY" },
        ],
        outputs: [
            { id: "out-image", name: "Image", type: "image" },
            // The exact analytic signed distance (16F, pixels, positive inside). Wired
            // into Bevel's in-distance it skips the raster JFA/AEDT.
            { id: "out-distance", name: "Distance", type: "image" },
        ],
    },

    parameters: {
        shape: {
            type: "select",
            label: "Shape",
            description: "Which shape to draw.",
            default: "circle",
            options: shapeOptions,
            hideLabel: true,
        },
        size: {
            type: "slider",
            label: "Size",
            description: "How big the shape is compared to the image. 1 fills about half the image; 2 fills it edge to edge.",
            default: 1.5,
            min: 0.01,
            max: 2.0,
            step: 0.01,
        },
        rotation: {
            type: "slider",
            label: "Rotation",
            description: "Turns the shape.",
            unit: "°",
            default: 0,
            min: 0,
            max: 360,
            step: 1,
        },
        offsetX: {
            type: "number",
            label: "X",
            description: "Slides the shape sideways. -1 is the left edge, 1 the right.",
            default: 0,
            min: -1,
            max: 1,
            step: 0.01,
        },
        offsetY: {
            type: "number",
            label: "Y",
            description: "Slides the shape up or down. -1 is the top edge, 1 the bottom.",
            default: 0,
            min: -1,
            max: 1,
            step: 0.01,
        },
        shapeWidth: {
            type: "slider",
            label: "Width",
            description: "Width for rectangular shapes",
            default: 0.5,
            min: 0.1,
            max: 1.0,
            step: 0.01,
            visibleWhen: { param: "shape", values: ["box", "roundedBox", "ellipse", "trapezoid", "parallelogram", "cross", "roundedX"] },
        },
        shapeHeight: {
            type: "slider",
            label: "Height",
            description: "Height for rectangular shapes",
            default: 0.5,
            min: 0.1,
            max: 1.0,
            step: 0.01,
            visibleWhen: { param: "shape", values: ["box", "roundedBox", "ellipse", "trapezoid", "parallelogram", "cross"] },
        },
        capsuleLength: {
            type: "slider",
            label: "Length",
            description: "Total length of the capsule",
            default: 0.6,
            min: 0.1,
            max: 1.5,
            step: 0.01,
            visibleWhen: { param: "shape", values: ["capsule"] },
        },
        capsuleThickness: {
            type: "slider",
            label: "Thickness",
            description: "Thickness (diameter) of the capsule",
            default: 0.3,
            min: 0.05,
            max: 1.0,
            step: 0.01,
            visibleWhen: { param: "shape", values: ["capsule"] },
        },
        cornerRadius: {
            type: "slider",
            label: "Corner Radius",
            description: "Corner radius for rounded shapes",
            default: 0.05,
            min: 0,
            max: 0.5,
            step: 0.01,
            visibleWhen: { param: "shape", values: ["roundedBox", "cross"] },
        },
        angle: {
            animatable: true,
            type: "slider",
            label: "Angle",
            description: "How much of the circle it covers, in degrees. 360 is the whole circle.",
            default: 270,
            min: 0,
            max: 360,
            step: 1,
            visibleWhen: { param: "shape", values: ["pie", "arc", "ring"] },
        },
        thickness: {
            type: "slider",
            label: "Thickness",
            description: "Thickness for arc/ring shapes",
            default: 0.05,
            min: 0.01,
            max: 0.5,
            step: 0.01,
            visibleWhen: { param: "shape", values: ["arc", "ring"] },
        },
        eggHeight: {
            type: "slider",
            label: "Height",
            description: "Height of the egg",
            default: 0.45,
            min: 0.1,
            max: 2.0,
            step: 0.01,
            visibleWhen: { param: "shape", values: ["egg"] },
        },
        eggBottomRadius: {
            type: "slider",
            label: "Bottom Radius",
            description: "Width at the bottom of the egg",
            default: 0.3,
            min: 0.05,
            max: 1.0,
            step: 0.01,
            visibleWhen: { param: "shape", values: ["egg"] },
        },
        eggTopRadius: {
            type: "slider",
            label: "Top Radius",
            description: "Width at the top of the egg (smaller = pointier)",
            default: 0.1,
            min: 0.01,
            max: 0.5,
            step: 0.01,
            visibleWhen: { param: "shape", values: ["egg"] },
        },
        eggBulge: {
            type: "slider",
            label: "Bulge",
            description: "Controls the curve smoothness",
            default: 0.75,
            min: 0.1,
            max: 2.0,
            step: 0.01,
            visibleWhen: { param: "shape", values: ["egg"] },
        },
        moonDistance: {
            type: "slider",
            label: "Distance",
            description: "Distance between the two circles",
            default: 0.2,
            min: 0.0,
            max: 2.0,
            step: 0.01,
            visibleWhen: { param: "shape", values: ["moon"] },
        },
        moonOuterRadius: {
            type: "slider",
            label: "Outer Radius",
            description: "Radius of the outer circle",
            default: 0.45,
            min: 0.1,
            max: 1.5,
            step: 0.01,
            visibleWhen: { param: "shape", values: ["moon"] },
        },
        moonInnerRadius: {
            type: "slider",
            label: "Inner Radius",
            description: "Radius of the inner (cut-out) circle",
            default: 0.32,
            min: 0.1,
            max: 1.5,
            step: 0.01,
            visibleWhen: { param: "shape", values: ["moon"] },
        },
        vesicaWidth: {
            type: "slider",
            label: "Width",
            description: "Width of the vesica",
            default: 0.5,
            min: 0.1,
            max: 2.0,
            step: 0.01,
            visibleWhen: { param: "shape", values: ["vesica"] },
        },
        vesicaHeight: {
            type: "slider",
            label: "Height",
            description: "Height of the vesica",
            default: 0.8,
            min: 0.1,
            max: 2.0,
            step: 0.01,
            visibleWhen: { param: "shape", values: ["vesica"] },
        },
        fillColor: {
            type: "color",
            label: "Fill",
            description: "Colour inside the shape. White on black is what brush shapes and masks want.",
            default: "#ffffff",
            labelWidth: 36,
            group: "Appearance",
        },
        edgeColor: {
            type: "color",
            label: "Edge",
            description: "Colour of the outline band. Only shows when Edge Band is above 0.",
            default: "#ff6b6b",
            labelWidth: 36,
            group: "Appearance",
        },
        edgeBand: {
            type: "slider",
            label: "Edge Band",
            description: "Width of the coloured outline just inside the edge. 0 = no outline.",
            default: 0,
            min: 0,
            max: 0.1,
            step: 0.001,
            group: "Appearance",
        },
        backgroundColor: {
            type: "color",
            label: "Background",
            description: "Colour outside the shape.",
            default: "#000000",
            labelWidth: 36,
            group: "Appearance",
        },
        transparentBackground: {
            type: "checkbox",
            label: "Transparent background",
            description: "Cuts the shape out with nothing around it, so it can be stamped or layered over anything.",
            default: false,
            group: "Appearance",
        },
        width: {
            type: "stepped",
            label: "W",
            description: "Output width in pixels (Auto uses document default)",
            default: null,
            steps: [null, 32, 64, 128, 256, 512, 1024, 2048, 4096],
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
            steps: [null, 32, 64, 128, 256, 512, 1024, 2048, 4096],
            min: 1,
            max: 8192,
            rowWith: "width",
            group: "Output",
        },
        // The Image output's precision; Distance is 16F always.
        bitDepth: { ...BIT_DEPTH_PARAM, group: "Output" },
        // #1213: set only by the v2 -> v3 migration, on a node saved when the
        // shape stretched with a canvas that is not square. No row, no script
        // sets it; it keeps an old board's pixels.
        stretch: {
            type: "checkbox",
            label: "Stretch with the canvas",
            description: "Keeps the stretched look of a board saved before shapes kept their proportions: on a canvas that is not square, the shape stretches with it.",
            default: false,
            hidden: true,
        },
    },

    // Geometry stays primary: aligned ports need live rows, and the per-shape
    // visibleWhen params must appear when the shape changes. Colours and output
    // size fold.
    parameterGroups: {
        Appearance: { collapsed: true },
        Output: { collapsed: true },
    },

    // v2: Angle is the sweep for Arc and Ring, as for Pie. v1 drew the
    // complement (the band OUTSIDE the wedge, centred on -y), which at v2 is the
    // sweep 360 - angle turned 180 degrees. A v1 Ring at 360 was special-cased to
    // the full annulus, which v2's 360 already is. A hidden angle on any other
    // shape keeps its value.
    // v3 (#1213): the shape lives in one isotropic space, the long side
    // spanning -1..1, so it keeps its proportions on any canvas; v2 laid each
    // axis -1..1 across its own side. Width and Height default to Auto (the
    // document's size, unknown here), so every older node keeps v2's space
    // through the hidden stretch flag. On a square canvas the two are the same.
    paramsVersion: 3,
    migrateParams(fromVersion: number, params: Record<string, unknown>): Record<string, unknown> {
        if (fromVersion < 3) params.stretch = true
        if (fromVersion < 2 && (params.shape === "arc" || params.shape === "ring")) {
            // Omitted keys held the v1 defaults (Angle 270, Rotation 0).
            const angle = typeof params.angle === "number" ? params.angle : 270
            const rotation = typeof params.rotation === "number" ? params.rotation : 0
            if (!(params.shape === "ring" && angle >= 360)) {
                params.angle = 360 - angle
                params.rotation = (rotation + 180) % 360
            }
        }
        return params
    },
    // A wire into Angle or Rotation ignores the saved value, so the same change
    // goes on the wire as Math nodes: Rotation + 180, Angle 360 - x (exact for
    // Arc, the kernel is periodic in it). Ring keeps its special case: v1 drew
    // the full annulus at 360 and over, so a wired Ring Angle is clamped to 360
    // and wrapped first (360 -> 0 -> 360). With Angle wired, a static Rotation
    // always takes its + 180: the full-ring exception only holds when the saved
    // angle is the one drawn.
    migrateWiredParams(fromVersion, oldParams, migratedParams, wired) {
        const shape = oldParams.shape
        if (fromVersion >= 2 || (shape !== "arc" && shape !== "ring")) return { params: migratedParams, convert: {} }
        const params = { ...migratedParams }
        const convert: Record<string, WireConverterStep[]> = {}
        const angle = typeof oldParams.angle === "number" ? oldParams.angle : 270
        const rotation = typeof oldParams.rotation === "number" ? oldParams.rotation : 0
        const angleWired = wired.has("angle")
        if (angleWired) {
            const sweep: WireConverterStep = { operation: "subtract", wireInto: "b", constant: 360, label: "Angle fix (old board): 360 - x" }
            convert.angle = shape === "ring"
                ? [
                    { operation: "min", wireInto: "a", constant: 360, label: "Angle fix (old board): at most 360" },
                    { operation: "mod", wireInto: "a", constant: 360, label: "Angle fix (old board): 360 wraps to 0" },
                    sweep,
                ]
                : [sweep]
            if (!wired.has("rotation") && shape === "ring" && angle >= 360) params.rotation = (rotation + 180) % 360
        }
        const fullRing = shape === "ring" && !angleWired && angle >= 360
        if (wired.has("rotation") && !fullRing) {
            convert.rotation = [{ operation: "add", wireInto: "a", constant: 180, label: "Rotation fix (old board): x + 180" }]
        }
        return { params, convert }
    },

    getDefaultParams(): SDFShapeParams {
        return {
            bitDepth: "8",
            shape: "circle",
            size: 1.5,
            edgeBand: 0,
            rotation: 0,
            offsetX: 0,
            offsetY: 0,
            shapeWidth: 0.5,
            shapeHeight: 0.5,
            capsuleLength: 0.6,
            capsuleThickness: 0.3,
            cornerRadius: 0.05,
            angle: 270,
            thickness: 0.05,
            eggHeight: 0.45,
            eggBottomRadius: 0.3,
            eggTopRadius: 0.1,
            eggBulge: 0.75,
            moonDistance: 0.2,
            moonOuterRadius: 0.45,
            moonInnerRadius: 0.32,
            vesicaWidth: 0.5,
            vesicaHeight: 0.8,
            fillColor: "#ffffff",
            edgeColor: "#ff6b6b",
            backgroundColor: "#000000",
            transparentBackground: false,
            width: null,
            height: null,
            stretch: false,
        }
    },

    async execute(
        params: SDFShapeParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            // Both ports on every path, so a wired out-distance consumer sees a
            // consistent shape.
            return [
                { portId: "out-image", output: { type: "empty" } },
                { portId: "out-distance", output: { type: "empty" } },
            ]
        }

        const { width, height } = drawSize(params, context)
        const shape = params.shape ?? "circle"

        // A wire into in-param-<key> is in the params already (the native merge).
        const size = params.size ?? 0.5
        const edgeBand = params.edgeBand ?? 0
        const rotationDeg = params.rotation ?? 0
        const rotationRad = rotationDeg * Math.PI / 180
        const cosR = Math.cos(rotationRad)
        const sinR = Math.sin(rotationRad)
        const offsetX = params.offsetX ?? 0
        const offsetY = params.offsetY ?? 0
        // #1213: shape space is isotropic, the long side spanning -1..1; an old
        // board's node keeps the per-axis -1..1 (see paramsVersion 3).
        const stretch = params.stretch === true
        const longSide = Math.max(width, height)
        const unitPx = (stretch ? Math.min(width, height) : longSide) / 2
        // 1.5px: crisp at any size.
        const aa = 1.5 / unitPx

        const shapeType = SHAPE_TYPE_MAP[shape] ?? 0
        // The RESOLVED size (`params.size` with its default), which
        // packShapeParams would otherwise read raw.
        const [paramA, paramB, paramC, paramD] = packShapeParams(shape, { ...params, size })

        // hexToRgba is 0-1 with alpha, so an
        // 8-digit hex alpha flows through (both paths premultiply by color.a). The
        // colour picker has no alpha control, so a checkbox forces a transparent
        // background.
        const fillCol = hexToRgba(params.fillColor ?? "#ffffff")
        const edgeCol = hexToRgba(params.edgeColor ?? "#ff6b6b")
        const bgColRaw = hexToRgba(params.backgroundColor ?? "#000000")
        const bgCol = params.transparentBackground ? { ...bgColRaw, a: 0 } : bgColRaw

        if (context.gpu?.createSDFShapeTexture) {
            const result = context.gpu.createSDFShapeTexture(
                width, height, shapeType, size, edgeBand, rotationRad,
                offsetX, offsetY,
                paramA, paramB, paramC, paramD,
                fillCol, edgeCol, bgCol,
                isFloat32(params.bitDepth),
                stretch,
            )

            if (result && result.imageTextureId) {
                const imageHandle = createGPUImageHandle("sdf", result.imageTextureId, width, height)
                const outputs: PortOutput[] = [
                    { portId: "out-image", output: { type: "image", handle: imageHandle } },
                ]
                // The binding returns the raw SDF channel with its own refcount, owned by
                // the out-distance handle.
                if (result.sdfTextureId && result.sdfTextureId !== result.imageTextureId) {
                    outputs.push({
                        portId: "out-distance",
                        output: { type: "image", handle: createGPUImageHandle("sdf-distance", result.sdfTextureId, width, height) },
                    })
                } else {
                    outputs.push({ portId: "out-distance", output: { type: "empty" } })
                }
                return outputs
            }
            // No image texture: release the orphan sdf channel.
            if (result && result.sdfTextureId && result.sdfTextureId !== result.imageTextureId) {
                context.gpu.releaseTexture(result.sdfTextureId)
            }
        }

        // CPU fallback
        const imageHandle = createCPUImageHandle("sdf", width, height)

        if (imageHandle.data) {
            for (let y = 0; y < height; y++) {
                if ((y & 63) === 0 && context.isCancelled()) {
                    return [
                        { portId: "out-image", output: { type: "empty" } },
                        { portId: "out-distance", output: { type: "empty" } },
                    ]
                }

                for (let x = 0; x < width; x++) {
                    const i = (y * width + x) * 4

                    // Centred [-1, 1], offset applied, then into shape space.
                    let uvx = (x / width - 0.5) * 2 - offsetX * 2
                    let uvy = (y / height - 0.5) * 2 - offsetY * 2
                    if (!stretch) {
                        uvx *= width / longSide
                        uvy *= height / longSide
                    }

                    if (rotationDeg !== 0) {
                        const rx = uvx * cosR + uvy * sinR
                        const ry = -uvx * sinR + uvy * cosR
                        uvx = rx
                        uvy = ry
                    }

                    const d = evaluateSDF(shapeType, uvx, uvy, paramA, paramB, paramC, paramD)

                    const inside = 1 - smoothstep(-aa, aa, d)
                    let edge = 0
                    if (edgeBand > 0) {
                        edge = smoothstep(-edgeBand - aa, -edgeBand, d) * (1 - smoothstep(edgeBand, edgeBand + aa, d))
                    }
                    const r = lerp(lerp(bgCol.r, fillCol.r, inside), edgeCol.r, edge)
                    const g = lerp(lerp(bgCol.g, fillCol.g, inside), edgeCol.g, edge)
                    const b = lerp(lerp(bgCol.b, fillCol.b, inside), edgeCol.b, edge)
                    imageHandle.data[i] = Math.round(r * 255)
                    imageHandle.data[i + 1] = Math.round(g * 255)
                    imageHandle.data[i + 2] = Math.round(b * 255)
                    const a = lerp(lerp(bgCol.a, fillCol.a, inside), edgeCol.a, edge)
                    imageHandle.data[i + 3] = Math.round(a * 255)
                }
            }
        }

        return [
            { portId: "out-image", output: { type: "image", handle: imageHandle } },
            // No analytic distance on the CPU path; empty, so wired consumers (Bevel,
            // Splatter) fail visibly.
            { portId: "out-distance", output: { type: "empty" } },
        ]
    },
}

function smoothstep(edge0: number, edge1: number, x: number): number {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
    return t * t * (3 - 2 * t)
}

function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t
}
