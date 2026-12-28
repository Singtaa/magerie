export { javaScriptNode } from "./definition"
export {
    DEFAULT_JS_CODE,
    probeJSCompile,
    clearJavaScriptArm,
    requestJavaScriptRun,
    isJavaScriptArmed,
    clearAllJavaScriptArms,
    pruneJavaScriptArms,
    setJavaScriptRuntimeErrorSink,
    getJavaScriptRuntimeError,
    hasActiveOnFrame,
    getActiveOnFrameNodeIds,
    bumpJavaScriptPlayEpoch,
    setJavaScriptDocumentTrusted,
    isJavaScriptDocumentTrusted,
    setJavaScriptTrustBlockedHandler,
} from "./executor"
export {
    armJavaScriptNodesForPlay,
    resetJavaScriptArmingForStop,
} from "./playback"
