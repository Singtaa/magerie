// Text as an RGBA image on transparent, composable with every image node and
// bakeable through Image to Video into a two-stream overlay. Rasterized
// natively (gpu.renderTextToTexture: CoreText, DirectWrite). GENERATORS, not
// INPUT, for the standard live preview and auto-built controls.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { TextImageNodeParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { hexToRgba } from "../../../utils"

// The system font list is static per launch.
let _fontOptions: Array<{ label: string; value: string }> | null = null

export const textImageNode: NodeDefinition<"textImage"> = {
    type: "textImage",
    displayName: "Text Image",
    searchAliases: ["type", "font", "title", "lettering"],
    description: "Renders text as an image with a transparent background",
    category: "GENERATORS",

    ports: {
        // A wired text overrides `content`.
        inputs: [{ id: "in-text", name: "Text", type: "text", alignWithParam: "content" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        fontFamily: {
            type: "select",
            label: "Font",
            description: "System font family",
            default: "",
            options: [{ label: "Default", value: "" }],
            // "" = the platform default face.
            resolveOptions: () => {
                if (!_fontOptions) {
                    let fonts: string[] = []
                    try { fonts = magerie.getAvailableSystemFonts?.() ?? [] } catch { fonts = [] }
                    _fontOptions = [{ label: "Default", value: "" }, ...fonts.map(f => ({ label: f, value: f }))]
                }
                return _fontOptions
            },
        },
        content: {
            type: "text",
            label: "Content",
            default: "Text",
            multiline: true,
            placeholder: "Type text...",
        },
        fontSize: {
            animatable: true,
            type: "slider",
            label: "Font Size",
            default: 48,
            min: 8,
            max: 200,
            step: 1,
            allowUnbounded: "above",
            entryMax: 1000,
        },
        color: {
            type: "color",
            label: "Color",
            default: "#ffffff",
        },
        bold: {
            type: "toggle",
            label: "Bold",
            default: false,
        },
        align: {
            type: "select",
            label: "Align",
            default: "left",
            options: [
                { label: "Left", value: "left" },
                { label: "Center", value: "center" },
                { label: "Right", value: "right" },
            ],
        },
        maxWidth: {
            type: "number",
            label: "Wrap Width",
            description: "Wrap width in pixels (0 = no wrap)",
            default: 0,
            min: 0,
            max: 4096,
        },
        padding: {
            type: "number",
            label: "Padding",
            default: 16,
            min: 0,
            max: 512,
        },
    },

    getDefaultParams(): TextImageNodeParams {
        return {
            content: "Text",
            fontSize: 48,
            color: "#ffffff",
            bold: false,
            align: "left",
            maxWidth: 0,
            padding: 16,
            fontFamily: "",
        }
    },

    async execute(
        params: TextImageNodeParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const empty: PortOutput[] = [{ portId: "out-image", output: { type: "empty" } }]
        if (context.isCancelled()) return empty
        const textInput = context.getInput("in-text")
        const content = textInput?.type === "text" ? textInput.value : (params.content ?? "")
        if (!content || content.trim().length === 0) return empty

        // Native only: without a GPU (unit tests) the output is empty.
        if (context.gpu) {
            const color = hexToRgba(params.color ?? "#ffffff")
            const result = context.gpu.renderTextToTexture(content, {
                fontSize: params.fontSize,
                fontFamily: params.fontFamily && params.fontFamily.length > 0 ? params.fontFamily : undefined,
                color,
                weight: params.bold ? 700 : 400,
                align: params.align,
                maxWidth: params.maxWidth > 0 ? params.maxWidth : undefined,
                padding: params.padding,
            })
            if (result && result.textureId) {
                const handle = createGPUImageHandle("text", result.textureId, result.width, result.height)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }
        return empty
    },
}
