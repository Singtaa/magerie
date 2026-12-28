// A dropped .sl, .glsl or .frag file becomes a Shader node (GLSL converted by
// sl/slFromGLSL, as Paste GLSL does). The node is synced before it joins the
// graph (syncCodeSourceNode: ports, error chip), so the drop is one addNodes
// action with no param churn.

import type { GraphNode } from "./types"
import { NODE_WIDTH, NODE_HEIGHT } from "./types"
import { createGraphNode, syncCodeSourceNode } from "./nodeFactory"
import { fileStem } from "./fileStem"
import { slFromGLSL } from "../sl"

export const SL_FILE_EXTENSIONS = [".sl"]
export const GLSL_FILE_EXTENSIONS = [".glsl", ".frag"]
export const SHADER_FILE_EXTENSIONS = [...SL_FILE_EXTENSIONS, ...GLSL_FILE_EXTENSIONS]

const SHADER_NODE_TYPE = "sl"

function refuse(path: string, message: string): null {
    console.warn(`[NodeGraph] Shader import failed for ${path}: ${message}`)
    if (magerie.progress) {
        const pid = magerie.progress.start(`Importing ${path.split(/[\\/]/).pop() ?? "shader"}`, 100)
        magerie.progress.fail(pid, message)
    }
    return null
}

/** Centred on (x, y). Null (with a toast) when the file can't be read; a
 *  compile error still makes the node. */
export function createShaderNodeFromFile(path: string, x: number, y: number): GraphNode | null {
    const text = magerie.fs.readFile(path)
    if (!text.ok) return refuse(path, "Could not read the file")
    // Notepad writes a BOM; the compiler reads it as a stray character.
    const source = text.value.charCodeAt(0) === 0xfeff ? text.value.slice(1) : text.value
    const ext = path.slice(path.lastIndexOf(".")).toLowerCase()
    const code = GLSL_FILE_EXTENSIONS.includes(ext) ? slFromGLSL(source) : source

    const created = createGraphNode({ type: SHADER_NODE_TYPE, x, y })
    const stem = fileStem(path)
    const node: GraphNode = {
        ...created,
        ...(stem ? { label: stem } : {}),
        params: { ...created.params, code },
    }
    const synced = syncCodeSourceNode([node], [], node.id).nodes[0]
    synced.x -= (synced.width ?? NODE_WIDTH) / 2
    synced.y -= (synced.height ?? NODE_HEIGHT) / 2
    return synced
}
