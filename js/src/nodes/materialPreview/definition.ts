// A Material lit in flat 2D: one directional light, no mesh or camera. The
// light is four params in degrees (Angle, Elevation, Strength, Ambient),
// aimed with shift+alt+drag on the body or the gear's light panel, and
// Angle and Elevation take a wire. Its image wires into the graph like any
// other: Material Light, the bake node, was folded into it (formerTypes).

import type { NodeDefinition } from "../types"
import type { PortOutput, ExecutionContext, NodeOutput } from "../../pipeline"
import type { MaterialPreviewParams } from "../../node-types"
import { createGPUImageHandle } from "../imageHandles"
import { markTiles, mixTiles, EDGES_PARAM } from "../_edges"
import {
    renderLitPreview,
    DEFAULT_LIGHT_ANGLE,
    DEFAULT_LIGHT_ELEVATION,
    LIGHT_STRENGTH,
    AMBIENT,
} from "../material/litPreview"
import { waitingFor } from "../_waiting"

// The shader lives in `nodes/material/litPreview.ts`, shared with the
// Material node's in-body preview, which works in radians.
const DEG2RAD = Math.PI / 180
const RAD2DEG = 180 / Math.PI
const DEFAULT_ANGLE_DEG = DEFAULT_LIGHT_ANGLE * RAD2DEG
const DEFAULT_ELEVATION_DEG = DEFAULT_LIGHT_ELEVATION * RAD2DEG

/** The keys the light panel's Reset and the resetLight button set back. */
const LIGHT_PARAM_KEYS = ["lightAngle", "lightElevation", "lightStrength", "ambient"] as const

/** Every map in the bundle with a size of its own tiles (mixTiles). The
 *  preview channel is a render, not an input; height does not light. */
function materialTiles(m: Extract<NodeOutput, { type: "material" }>): boolean {
    return mixTiles([m.albedo, m.normal, m.roughness, m.metallic, m.ao, m.emissive, m.opacity])
}

export const materialPreviewNode: NodeDefinition<"materialPreview"> = {
    type: "materialPreview",
    displayName: "Material Preview",
    description: "Lights a material and shows it, as an image you can wire on",
    category: "FILTERS",
    family: "material",
    icon: "cube",
    searchAliases: ["material light", "bake", "lit"],
    width: 360,
    height: 360,
    // The smallest a Material Light could be (minimal, 192x192), so a folded
    // one keeps its saved size.
    minWidth: 192,
    minHeight: 192,
    capabilities: {
        sizing: { kind: "resizable" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        userSized: true,
        suppressAutoHeader: true,
        hasOwnPreview: true,
    },

    // v2: the light in degrees, as Material Light had it (v1 stored radians
    // under the same names), and Edges, which v1 had at Clamp.
    paramsVersion: 2,
    migrateParams(fromVersion, params) {
        if (fromVersion >= 2) return params
        const out: Record<string, unknown> = { ...params, edges: "clamp" }
        for (const key of ["lightAngle", "lightElevation"]) {
            if (typeof out[key] === "number") out[key] = (out[key] as number) * RAD2DEG
        }
        return out
    },

    // Material Light was this with its light as sliders: the same params in
    // the same degrees, the same ports.
    formerTypes: {
        materialLight: {
            params: saved => {
                const out: Record<string, unknown> = {}
                for (const key of LIGHT_PARAM_KEYS) if (saved[key] !== undefined) out[key] = saved[key]
                return out
            },
        },
    },

    ports: {
        inputs: [
            { id: "in-material", name: "Material", type: "material" },
            { id: "in-param-lightAngle", formerIds: ["in-angle"], name: "Angle", type: "number", alignWithParam: "lightAngle" },
            { id: "in-param-lightElevation", formerIds: ["in-elevation"], name: "Elevation", type: "number", alignWithParam: "lightElevation" },
        ],
        outputs: [
            // Also how the preview reaches the body (`useNodeOutputTexture`).
            { id: "out-image", name: "Preview", type: "image" },
        ],
    },

    // The light panel (node-graph/MaterialLightPanel.tsx) draws them: no rows.
    parameters: {
        lightAngle: {
            type: "slider",
            label: "Light Angle",
            description: "Where the light comes from, in degrees round the image: 0 from the right, 90 from the top.",
            default: DEFAULT_ANGLE_DEG,
            min: 0,
            max: 360,
            step: 1,
            hidden: true,
        },
        lightElevation: {
            type: "slider",
            label: "Light Elevation",
            description: "How high the light stands, in degrees: 0 grazes the surface and shows every bump, 90 shines straight on.",
            default: DEFAULT_ELEVATION_DEG,
            min: 0,
            max: 90,
            step: 1,
            hidden: true,
        },
        lightStrength: {
            type: "slider",
            label: "Light Strength",
            description: "How bright the light is: 1 is neutral, 2 doubles it.",
            default: LIGHT_STRENGTH,
            min: 0,
            max: 2,
            step: 0.01,
            hidden: true,
        },
        ambient: {
            type: "slider",
            label: "Ambient",
            description: "Fill light on the shadow side, so it stays readable: 0 leaves it black.",
            default: AMBIENT,
            min: 0,
            max: 1,
            step: 0.01,
            hidden: true,
        },
        // Auto wraps a tiling material's edges, as Material Light did; a
        // Material Preview saved before v2 clamped them, and keeps Clamp.
        edges: { ...EDGES_PARAM, hidden: true },
        resetLight: {
            type: "button",
            label: "Reset",
            description: "Sets the light's angle, elevation, strength and ambient back to their defaults.",
            buttonLabel: "Reset to Defaults",
            hidden: true,
        },
    },

    getDefaultParams(): MaterialPreviewParams {
        return {
            lightAngle: DEFAULT_ANGLE_DEG,
            lightElevation: DEFAULT_ELEVATION_DEG,
            lightStrength: LIGHT_STRENGTH,
            ambient: AMBIENT,
            edges: "auto",
        }
    },

    async execute(
        params: MaterialPreviewParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        const materialInput = context.getInput("in-material")
        if (!materialInput || materialInput.type !== "material") {
            return waitingFor("in-material")
        }
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        // Degrees, converted to radians at the helper edge; a wire into
        // in-param-<key> is in the params already (the native merge).
        const angleDeg = params.lightAngle ?? DEFAULT_ANGLE_DEG
        const elevationDeg = params.lightElevation ?? DEFAULT_ELEVATION_DEG
        // A tiling material lights to a tiling image: every map it was built
        // from tiles (the albedo sets the size), and the lighting is per
        // pixel, with the normals' 3x3 read round the edge.
        const edges = params.edges ?? "auto"
        const tiles = edges === "wrap" || (edges === "auto" && materialTiles(materialInput))

        const result = renderLitPreview(
            context.gpu,
            materialInput.albedo,
            materialInput.normal,
            angleDeg * DEG2RAD,
            elevationDeg * DEG2RAD,
            materialInput.roughness,
            materialInput.metallic,
            params.lightStrength ?? LIGHT_STRENGTH,
            params.ambient ?? AMBIENT,
            // The image flows into compositing and export: dropping the
            // opacity channel would ship an opaque one.
            { ao: materialInput.ao, emissive: materialInput.emissive, opacity: materialInput.opacity, wrap: tiles },
        )

        if ("error" in result) {
            return [{ portId: "out-image", output: { type: "error", message: result.error } }]
        }

        const handle = markTiles(createGPUImageHandle("materialPreview", result.textureId, result.width, result.height), tiles)
        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
