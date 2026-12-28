// sl - entry point. Re-exports only.
export { compileSL, slDiagnose, slErrorRange } from "./compile"
export { emitSLBody, slReadsTime, SL_RESULT_LOCAL } from "./body"
export { slFromGLSL } from "./glsl"
export { generateSLDocs, SL_DOCS_EXAMPLE } from "./docs"
export { slVocabulary, slDeclarations, SL_TYPES, SL_KEYWORDS } from "./vocabulary"
export type { SLBody, SLBodyResult, SLReads, SLCompileResult, SLDeclaration, SLDiagnostic, SLFix, SLProgram, SLSourceError, SLVocabulary } from "./types"
