import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { ExportParams } from "../../../node-types"
import { createGPUImageHandle, cloneHandle } from "../../imageHandles"
import { exportFormatOptionsFor, LOSSY_EXPORT_FORMATS } from "./formats"
import { isWindowsPlatform } from "../../../utils"
import { CHANNEL_NAMING_OPTIONS } from "./channels"
import { EXPORT_ALPHA_PORT, MATERIAL_ALPHA_REFUSAL } from "./alphaPack"
import { waitingFor } from "../../_waiting"

export const exportNode: NodeDefinition<"export"> = {
    type: "export",
    displayName: "Image Exporter",
    searchAliases: ["export", "save image", "png", "jpg"],
    description: "Saves the image to a file (PNG, JPG...)",
    category: "OUTPUT",

    // JPEG keeps no alpha, so the Alpha socket says so on hover.
    portNote: (params, portId) => portId === EXPORT_ALPHA_PORT && params.format === "jpeg"
        ? "JPEG has no alpha: this input is ignored."
        : null,

    ports: {
        // A material writes its whole channel SET, an image one file. With
        // both wired the material wins. Alpha (alphaPack.ts) becomes the
        // file's alpha for an Image, packed at export: the colour stays
        // exact at every alpha, 0 included. A Material refuses it.
        inputs: [
            { id: "in-image", name: "Image", type: "image" },
            { id: EXPORT_ALPHA_PORT, name: "Alpha", type: "image" },
            { id: "in-material", name: "Material", type: "material" },
        ],
        // A sink: not chainable, not in the "Export Image..." menu. The executor
        // still emits an owned copy on the internal "result" port, which feeds
        // the preview (translateSettledRecord's sink pass-through). The Export
        // button reads the wired inputs' own outputs (useImageExport).
        outputs: [],
    },

    parameters: {
        format: {
            type: "select",
            label: "Format",
            description: "File type to write. PNG keeps transparency and is lossless; JPEG is smallest but drops transparency; WebP is small and keeps it; TIFF and EXR are for pipelines that need them.",
            default: "png",
            // Only what this platform can write: no EXR on Windows (#888).
            options: exportFormatOptionsFor({ windows: isWindowsPlatform() }).map(o => ({ label: o.label, value: o.value })),
        },
        code: {
            type: "select",
            label: "Code",
            description: "Picture writes the image. Picture + OJPlay code also writes the nodes behind it as OJPlay code, a .ts file of the same name beside the picture, so a game can build the texture itself.",
            default: "picture",
            options: [
                { label: "Picture", value: "picture" },
                { label: "Picture + OJPlay code", value: "pictureCode" },
            ],
        },
        quality: {
            type: "slider",
            label: "Quality",
            description: "Compression quality. 100 is the largest, cleanest file; around 80 is a good size trade-off.",
            default: 100,
            min: 1,
            max: 100,
            step: 1,
            visibleWhen: { param: "format", values: [...LOSSY_EXPORT_FORMATS] },
        },
        filePath: {
            type: "text",
            label: "File",
            hideLabel: true,
            description: "Destination file path, set by the first export. Later clicks write there, asking before replacing a file. A path that came with a document you received asks first. Click the row to copy, or × to clear.",
            default: "",
            // Set by the export flow; hidden until something is stored.
            readOnly: true,
            clearable: true,
            hideWhenEmpty: true,
            copyOnClick: true,
            valueTooltip: true,
        },
        exportButton: {
            type: "button",
            label: "Export",
            description: "Writes the file. The first click asks where to save; later clicks write there, asking before replacing a file. A path that came with a document you received asks first.",
            buttonLabel: "Export Image",
        },
        // Prose, as Publish's status: the note of the last export with the
        // Alpha input wired (resampled, or ignored by JPEG).
        status: {
            type: "text",
            label: "Status",
            hideLabel: true,
            description: "What the last export did with the Alpha input.",
            default: "",
            readOnly: true,
            plainMessage: true,
            hideWhenEmpty: true,
        },
        channelNaming: {
            type: "select",
            label: "Channel Names",
            description: "Only for a Material input, which writes one file per channel. Picks the filename suffixes: Substance (_basecolor, _normal, _roughness), Unreal (_BC, _N, _R) or Plain (_albedo, _normal, _roughness).",
            group: "Material",
            default: "substance",
            options: CHANNEL_NAMING_OPTIONS.map(o => ({ label: o.label, value: o.value })),
        },
    },

    // Material exports only.
    parameterGroups: {
        Material: { collapsed: true },
    },

    getDefaultParams(): ExportParams {
        return {
            format: "png",
            code: "picture",
            quality: 100,
            channelNaming: "substance",
            filePath: "",
            status: "",
        }
    },

    async execute(
        params: ExportParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        // The Export button does the per-channel write (from the wired
        // Material's output); the executor only returns ONE owned preview
        // texture.
        const materialInput = context.getInput("in-material")
        if (materialInput && materialInput.type === "material") {
            // A Material writes one file per channel; which of them would
            // take the alpha is no one's guess, so it refuses.
            if (context.getInput(EXPORT_ALPHA_PORT)?.type === "image") {
                return [{ portId: "result", output: { type: "error", message: MATERIAL_ALPHA_REFUSAL } }]
            }
            const source = materialInput.preview ?? materialInput.albedo
            if (context.gpu && source.isGPU) {
                const textureId = context.gpu.blendTextures(source.textureId, source.textureId, 0, 0)
                if (textureId && textureId.length > 0) {
                    const handle = createGPUImageHandle("export", textureId, source.width, source.height)
                    return [{ portId: "result", output: { type: "image", handle } }]
                }
            }
            if (!source.isGPU) {
                return [{ portId: "result", output: { type: "image", handle: cloneHandle("export", source) } }]
            }
            return [{ portId: "result", output: { type: "error", message: "Failed to create owned copy of material preview" } }]
        }

        const input = context.getInput("in-image")

        if (!input || input.type !== "image") {
            return waitingFor("in-image", "result")
        }

        if (context.isCancelled()) {
            return [{ portId: "result", output: { type: "empty" } }]
        }

        // An owned copy, for cache safety.
        const inHandle = input.handle
        if (context.gpu && inHandle.isGPU) {
            const textureId = context.gpu.blendTextures(
                inHandle.textureId, inHandle.textureId, 0, 0
            )
            if (textureId && textureId.length > 0) {
                const handle = createGPUImageHandle("export", textureId, inHandle.width, inHandle.height)
                return [{ portId: "result", output: { type: "image", handle } }]
            }
        }
        if (!inHandle.isGPU) {
            const handle = cloneHandle("export", inHandle)
            return [{ portId: "result", output: { type: "image", handle } }]
        }
        return [{ portId: "result", output: { type: "error", message: "Failed to create owned copy of input image" } }]
    },
}
