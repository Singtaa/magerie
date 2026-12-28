// nodes/io/export: the module's public types (#926 A8).

import type { ExportFormat } from "../../../node-types"
import type { MATERIAL_CHANNELS } from "./channels"

export interface ExportFormatOption {
    value: ExportFormat
    label: string
}

export type MaterialChannel = typeof MATERIAL_CHANNELS[number]

export type ChannelNaming = "substance" | "unreal" | "plain"

/** Structural, so this module needs no graph-model import. */
export interface ChannelConnection {
    fromNodeId: string
    toNodeId: string
    toPortId: string
}

/** A texture to export, with its size. */
export interface ExportTextureRef {
    textureId: string
    width: number
    height: number
}

/** What exportImageWithAlpha needs of `magerie.gpu` (structural). */
export interface AlphaExportGpu {
    exportTexture(textureId: string, path: string, format: string, quality: number, straight?: boolean): boolean
    compileAndRunShader(
        source: string, inputTextureId: string, width: number, height: number,
        paramsX: number, paramsY: number, paramsZ: number, paramsW: number,
        additionalTextureIds?: string[], userUniforms?: number[], outputFormat?: number,
    ): { textureId: string; error: string } | undefined
    releaseTexture(textureId: string): void
}

/** `note`: the node's status line ("" with no Alpha input). `error`: why
 *  the pack failed, for the alert (the write's own failure has none). */
export interface AlphaExportResult {
    ok: boolean
    note: string
    error?: string
}
