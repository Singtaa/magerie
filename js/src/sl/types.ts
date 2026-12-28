// sl - shape file. Magerie's view of the shader language (OneJS SL, the
// `onejs-sl` package). docs/archive/design/sl-node-design.md is the design.

import type { Program, SLFix } from "onejs-sl"
import type { SLReads } from "onejs-sl/core"

export type { Program as SLProgram, SLReads }
export type { SLFix }

/** A compile error, placed in the source when the parser knows where. */
export interface SLSourceError {
    /** The message alone, without the `file:line:col:` prefix. */
    message: string
    /** 1-based; 0 when the error has no place in the text (a whole-program rule). */
    line: number
    /** 1-based; 0 with `line`. */
    column: number
    /** UTF-16 offset into the source where the marked range starts; 0 with `line`. */
    offset: number
    /** Characters to underline; 0 with `line`. */
    length: number
    /** A replacement for the marked range, where the fix is certain (a GLSL
     *  rename, a "did you mean"): the package's own, offered as one click. */
    fix?: SLFix
}

/** An error placed in the source, for the editor (`slDiagnose`). */
export interface SLDiagnostic {
    /** UTF-16 offsets of the marked range; never empty. */
    start: number
    end: number
    /** 1-based. */
    line: number
    message: string
    fix?: SLFix
}

/** A program as a kernel body (`emitSLBody`). */
export interface SLBody {
    /** Statements that assign `SL_RESULT_LOCAL`, reading the SL_* macros. */
    text: string
    /** Library functions the body calls (`sl_fbm`, ...), sorted. */
    helpers: string[]
    /** Their text, file scope, in the shared subset; empty when none. */
    library: string
    /** Texture slots read at a mip level (`tex2Dlod`), ascending: each needs
     *  its input's mip chain bound. */
    lodSlots: number[]
    /** Which of the stepped inputs the program reads (onejs-sl `readsOf`):
     *  the executor keeps a history only for `previous`, and counts frames
     *  for any of the three. */
    reads: SLReads
}

/** `emitSLBody`: the body, or why Magerie's target cannot draw the program. */
export type SLBodyResult =
    | { ok: true; body: SLBody }
    | { ok: false; error: string }

/** A name the source declares (`slDeclarations`). */
export interface SLDeclaration {
    name: string
    kind: "uniform" | "texture" | "const" | "function" | "local"
    /** `float`..`float4` (a function's return type), or `texture2D`. */
    type: string
}

/** The language's words for the editor (`slVocabulary`). */
export interface SLVocabulary {
    types: string[]
    keywords: string[]
    inputs: Array<{ name: string; type: string; meaning: string }>
    /** Every built-in call, with its arity. `special` ones take a texture,
     *  constant shape parameters, or colour stops (tex2D, sdf, ramp). */
    builtins: Array<{ name: string; min: number; max: number; special: boolean; params: string[]; signature: string; doc: string }>
    /** The standard library written in SL, with full signatures. */
    prelude: Array<{ name: string; signature: string; doc: string }>
    /** `sdf.<shape>` names, how many constant parameters each takes, and
     *  their names. */
    sdfShapes: Array<{ name: string; params: number; paramNames: string[]; signature: string }>
    /** Names that exist and cannot be written yet, with why. */
    notYet: Record<string, string>
    /** GLSL spellings SL refuses, with the HLSL word to use. */
    glslHints: Record<string, string>
    /** The attributes a uniform can carry (`[Range(0, 2)]`, onejs-sl
     *  0.1.10), each with the package's one-line doc. */
    attributes: Array<{ name: string; doc: string }>
    /** The attributes a texture can carry (`[Wrap(Repeat)]`, `[Filter(Point)]`,
     *  onejs-sl 0.9.0), the same way. */
    textureAttributes: Array<{ name: string; doc: string }>
}

export type SLCompileResult =
    | { ok: true; program: Program }
    | { ok: false; error: SLSourceError }
