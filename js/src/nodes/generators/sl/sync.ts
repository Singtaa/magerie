// Shader node - the code-source parse (NodeCapabilities.codeSource): a
// program's declarations become its ports (docs/archive/design/sl-node-design.md section 5).
//
//   uniform float x = 0.5;          number input, a slider while unwired
//   uniform float2/3/4 x = ...;     vector2/3/4 input, number fields
//   uniform float4 c = #ff8040;     color input, a colour swatch
//   uniform int n = 3;              number input, whole numbers (kind "int")
//   texture2D name;                 image input; unwired samples transparent
//
// A uniform's attributes ([Range], [Toggle], [Enum], [Header], [Label],
// [Hide]; onejs-sl 0.1.10) ride along as its `control`: how the pill shows
// it while unwired (node-graph/codeInputControls.ts). They change nothing the
// program computes, and the port is there whatever they say.
//
// The port is named for the declaration, so a rename drops the old port and
// its wire rather than silently re-wiring.

import { compileSL, slDiagnose } from "../../../sl"
import { slKernel } from "./kernel"
import type { SLProgram } from "../../../sl"
import type { CodeInputControl, CodeSourceParse } from "../../types"

type UniformDecl = SLProgram["uniforms"][number]
type InputType = CodeSourceParse["inputs"][number]["type"]

const WIDTH_TYPE: Record<number, InputType> = { 1: "float", 2: "vec2", 3: "vec3", 4: "vec4" }

function uniformInputType(u: UniformDecl): InputType {
    return u.colour ? "color" : WIDTH_TYPE[u.type]
}

/** A uniform's attributes, the fields that are set. */
function uniformControl(u: UniformDecl): CodeInputControl | undefined {
    const c: CodeInputControl = {
        ...(u.range ? { range: { min: u.range.min, max: u.range.max, ...(u.range.step !== undefined ? { step: u.range.step } : {}) } } : {}),
        ...(u.kind === "int" ? { whole: true as const } : {}),
        ...(u.toggle ? { toggle: true as const } : {}),
        ...(u.options ? { options: [...u.options] } : {}),
        ...(u.header !== undefined ? { header: u.header } : {}),
        ...(u.label !== undefined ? { label: u.label } : {}),
        ...(u.hide ? { hide: true as const } : {}),
    }
    return Object.keys(c).length > 0 ? c : undefined
}

/**
 * The ports a program declares, uniforms first then textures, each in
 * declaration order. A source that does not compile declares nothing
 * reliable, so it keeps the node's current ports (`keepPorts`) and reports
 * its FIRST error in source order (`slDiagnose`), the one the pill's chip
 * names and the editor underlines first; an error with no place in the text
 * (the compiler's own) is reported as it came. A program that compiles and
 * that the kernel cannot draw (`slKernel`, cached by hash, so the run
 * reuses it) keeps its ports and reports why, with no place.
 */
export function parseSLForSync(source: string): CodeSourceParse {
    const compiled = compileSL(source)
    if (!compiled.ok) {
        const first = slDiagnose(source)[0] ?? compiled.error
        return { inputs: [], errors: [{ line: first.line, message: first.message }], keepPorts: true }
    }
    const program = compiled.program
    const built = slKernel(program)
    return {
        inputs: [
            ...program.uniforms.map(u => {
                const control = uniformControl(u)
                return { name: u.name, type: uniformInputType(u), default: [...u.value], ...(control ? { control } : {}) }
            }),
            ...program.textures.map(t => ({ name: t.name, type: "image" as const })),
        ],
        errors: built.ok ? [] : [{ line: 0, message: built.error }],
    }
}
