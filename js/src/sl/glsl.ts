// A pasted or dropped GLSL shader as a Shader node's SL code: the package's
// fromGLSL (onejs-sl 0.1.8) does the conversion. Its notes, what it changed
// or dropped that the author should know, go in as // comments at the top of
// the code, so they travel with the source and there is nothing to dismiss.
// What still does not compile is left to the node's error chip, like any
// other error.

import { fromGLSL } from "onejs-sl"

/** The first comment line. The notes name lines of the GLSL as pasted, which
 *  the comment block shifts, so it says so. */
const GLSL_NOTES_HEADER = "// Converted from GLSL; line numbers are the original's."

/** SL code for a GLSL fragment shader, the conversion's notes on top. */
export function slFromGLSL(glsl: string): string {
    const { source, notes } = fromGLSL(glsl)
    if (notes.length === 0) return source
    const lines = notes.map(n => `// ${n.replace(/\r?\n/g, " ")}`)
    return [GLSL_NOTES_HEADER, ...lines, "", source].join("\n")
}
