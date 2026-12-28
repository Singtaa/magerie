import { nodeRegistry } from "../registry"
import { noiseNode } from "./noise"
export {
    NOISE_TYPE_MAP, VORONOI_MODE_MAP, FRACTAL_MAP, DEFAULT_LACUNARITY,
    runNoiseGPU, resolveNoisePreset, noiseScaleY,
} from "./noise"
import { gradientNode } from "./gradient"
import { solidColorNode } from "./solidColor"
import { textImageNode } from "./textImage"
import { sdfShapeNode } from "./sdfShape"
import { timeNode } from "./time"
import { curveNode } from "./curve"
import { mathNode } from "./math"
import { remapNode } from "./remap"
import { smoothNode } from "./smooth"
import { audioLevelNode } from "./audioLevel"
import { gateNode } from "./gate"
import { sampleSignalNode } from "./sampleSignal"
import { renderer2dNode } from "./renderer2d"
import { javaScriptNode } from "./javascript"
import { slNode } from "./sl"
import { plotNode } from "./plot"
import { patternNode } from "./pattern"
import { scatterNode } from "./scatter"
import { tileGridNode } from "./tileGrid"
import { particlesNode } from "./particles"
export {
    computeParticles, flattenParticles, particleCoverage, particleExtent,
    PARTICLE_FLOATS, PARTICLE_SHAPE_INDEX, PARTICLE_BLEND_INDEX,
} from "./particles"
export type { Particle, ParticlePlacementParams, ParticleShape } from "./particles"
export {
    computeScatterPlacements, flattenScatterInstances, instanceColor,
    SCATTER_INSTANCE_FLOATS, SCATTER_MAX_COUNT, scatterKeepRand,
} from "./scatter"
export type { ScatterPlacement, ScatterPlacementParams } from "./scatter"
export { tileGridPixel } from "./tileGrid"
export type { TileGridOutput } from "./tileGrid"
import { splatterCircularNode } from "./splatterCircular"
import { switchNode } from "./switch"
import { chartNode } from "./chart"
export { chartColorsShown, chartRowsShown } from "./chart"

nodeRegistry.register(noiseNode)
nodeRegistry.register(gradientNode)
nodeRegistry.register(solidColorNode)
nodeRegistry.register(textImageNode)
nodeRegistry.register(sdfShapeNode)
nodeRegistry.register(timeNode)
nodeRegistry.register(curveNode)
nodeRegistry.register(mathNode)
nodeRegistry.register(remapNode)
nodeRegistry.register(smoothNode)
nodeRegistry.register(audioLevelNode)
nodeRegistry.register(gateNode)
nodeRegistry.register(sampleSignalNode)
nodeRegistry.register(renderer2dNode)
nodeRegistry.register(javaScriptNode)
nodeRegistry.register(slNode)
nodeRegistry.register(plotNode)
nodeRegistry.register(chartNode)
nodeRegistry.register(patternNode)
nodeRegistry.register(scatterNode)
nodeRegistry.register(tileGridNode)
nodeRegistry.register(particlesNode)
nodeRegistry.register(splatterCircularNode)
nodeRegistry.register(switchNode)

export {
    noiseNode,
    gradientNode,
    solidColorNode,
    textImageNode,
    sdfShapeNode,
    timeNode,
    mathNode,
    remapNode,
    smoothNode,
    audioLevelNode,
    gateNode,
    sampleSignalNode,
    renderer2dNode,
    javaScriptNode,
    slNode,
    plotNode,
    chartNode,
    patternNode,
    scatterNode,
    tileGridNode,
    particlesNode,
    splatterCircularNode,
    switchNode,
}

export { parseDirectives } from "../sourceDirectives"

export { renderRenderableToTexture } from "./renderer2d"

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
    armJavaScriptNodesForPlay,
    resetJavaScriptArmingForStop,
} from "./javascript"
export { DEFAULT_PLOT_CODE, parsePlotForSync } from "./plot"

export { GENERATE_STATE_KEY, CANCEL_GENERATE_STATE_KEY, setGenerationStatusSink, notifyGenerationStatus, getGenerationStatus } from "../generationStatus"
export type { DirectiveInput, DirectiveInputType, DirectiveParseError, GenerationStatus } from "../types"
