// Copy as .sl / Save as .sl... / Paste GLSL on a Shader node's menu. The code
// on the node IS the .sl file, so it goes out exactly: no header, no BOM,
// line ends as written.

import type { ContextMenuItem, GraphNode } from "../node-graph"
import { slFromGLSL } from "../sl"

const SHADER_NODE_TYPE = "sl"

function shaderSource(node: GraphNode): string {
    return String((node.params as { code?: unknown } | undefined)?.code ?? "")
}

/** Characters a file name cannot hold become hyphens; "shader" only for a
 *  blank label. */
export function shaderFileName(node: GraphNode): string {
    const stem = (node.label ?? "").trim().replace(/[\\/:*?"<>|]/g, "-")
    return `${stem || "shader"}.sl`
}

function saveShaderSource(node: GraphNode): void {
    const code = shaderSource(node)
    magerie.dialog.showSaveDialog({
        title: "Save as .sl",
        defaultName: shaderFileName(node),
        filters: [{ name: "SL Shader", extensions: ["sl"] }],
    }, (path: string) => {
        if (!path) return
        const written = magerie.fs.writeFile(path, code)
        if (!written.ok) {
            magerie.dialog.showAlert({
                title: "Save Failed",
                message: `Could not save ${path}. ${written.error.message}`,
                buttons: ["OK"],
            }, () => {})
        }
    })
}

/** One undo step. */
export type ShaderCodeCommit = (nodeId: string, code: string) => void

/** Paste GLSL only with `commitCode`. */
export function shaderSourceMenuItems(node: GraphNode, commitCode?: ShaderCodeCommit): ContextMenuItem[] {
    if (node.type !== SHADER_NODE_TYPE) return []
    const nodeId = node.id
    const paste: ContextMenuItem[] = commitCode ? [{
        id: "paste-glsl",
        label: "Paste GLSL",
        disabled: magerie.getClipboardText().trim() === "",
        onSelect: () => {
            const glsl = magerie.getClipboardText()
            if (glsl.trim() === "") return
            commitCode(nodeId, slFromGLSL(glsl))
        },
    }] : []
    return [
        {
            id: "copy-sl",
            label: "Copy as .sl",
            onSelect: () => { magerie.copyToClipboard(shaderSource(node)) },
        },
        {
            id: "save-sl",
            label: "Save as .sl...",
            onSelect: () => saveShaderSource(node),
        },
        ...paste,
    ]
}
