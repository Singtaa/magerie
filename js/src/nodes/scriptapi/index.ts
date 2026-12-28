// The JavaScript node's magerie.ops / magerie.generators: the node library as
// synchronous, memoized, arena-owned functions.

export type { OpRunContext, OpSpec, ScriptAPI, ScriptAnim, ScriptEase, ScriptImage, ScriptImageLike, ScriptImageRecord, ScriptOpFn, ArenaCaps, BuildScriptAPIOptions, NormalizedParams, ScriptOpDoc, ScriptOpParamDoc, ScriptMaterial, EmitOJPlayOptions, EmitOJPlayResult, OJPlayGraphNode, OJPlayConnection, TexNodeSpec, TexNodeTable } from "./types"
export { scriptAnim } from "./anim"
export { scriptText } from "./text"
export { ScriptResourceArena } from "./arena"
export { buildScriptAPI, makeScopedMagerie } from "./api"
export { normalizeOpParams } from "./params"
export { SCRIPT_OP_SPECS, SDF_SHAPE_DISTANCE } from "./specs"
export { describeScriptAPI } from "./describe"
export { generateScriptAPIDocs, generateAgentScriptGuide } from "./docs"
export { emitOJPlay } from "./emitOJPlay"
export { TEX_NODE_TABLE } from "./texNodeTable"
