import { nodeRegistry } from "../registry"
import { blurNode } from "./blur"
import { colorAdjustNode } from "./colorAdjust"
import { sharpenNode } from "./sharpen"
import { transformNode } from "./transform"
import { levelsNode } from "./levels"
import { invertNode } from "./invert"
import { thresholdNode } from "./threshold"
import { cropNode } from "./crop"
import { gradientMapNode } from "./gradientMap"
import { biomeMapNode } from "./biomeMap"
import { warpNode } from "./warp"
import { directionalWarpNode } from "./directionalWarp"
import { slopeBlurNode } from "./slopeBlur"
import { histogramScanNode } from "./histogramScan"
import { histogramRangeNode } from "./histogramRange"
import { floodFillNode } from "./floodFill"
import { floodFillToRandomGrayscaleNode } from "./floodFillToRandomGrayscale"
import { floodFillToPositionNode } from "./floodFillToPosition"
import { floodFillToBBoxSizeNode } from "./floodFillToBBoxSize"
import { floodFillToRandomColorNode } from "./floodFillToRandomColor"
import { floodFillToGradientNode } from "./floodFillToGradient"
import { distanceNode } from "./distance"
import { bevelNode } from "./bevel"
import { nonUniformBlurNode } from "./nonUniformBlur"
import { normalCombineNode } from "./normalCombine"
import { alphaMergeNode } from "./alphaMerge"
import { colorKeyNode } from "./colorKey"
import { autoLevelsNode } from "./autoLevels"
import { matchHistogramNode } from "./matchHistogram"
import { frequencySplitNode } from "./frequencySplit"
import { multiDirectionalWarpNode } from "./multiDirectionalWarp"
import { tileNode } from "./tile"
import { makeItTileNode } from "./makeItTile"
import { lightFromHeightNode } from "./lightFromHeight"
import { paintPlanesNode } from "./paintPlanes"
import { paintMottleNode } from "./paintMottle"
import { stampNode } from "./stamp"
import { pathNode } from "./path"
import { huePatchesNode } from "./huePatches"
import { channelSplitNode } from "./channelSplit"
import { channelMergeNode } from "./channelMerge"
import { channelShuffleNode } from "./channelShuffle"
import { colorSpaceDecomposeNode } from "./colorSpaceDecompose"
import { colorSpaceComposeNode } from "./colorSpaceCompose"
import { premultiplyAlphaNode } from "./premultiplyAlpha"
import { channelMixNode } from "./channelMix"
import { luminanceNode } from "./luminance"
import { channelClampNode } from "./channelClamp"
import { channelMathNode } from "./channelMath"
import { hslAdjustNode } from "./hslAdjust"
import { dropShadowNode } from "./dropShadow"
import { innerShadowNode } from "./innerShadow"
import { innerGlowNode } from "./innerGlow"
import { colorPaletteNode } from "./colorPalette"
// The Color Palette node's Image output kernels, for the parity tests.
export { renderPaletteImage, PALETTE_IMAGE_STYLES, type PaletteImageStyle } from "./colorPalette"
import { normalMapNode } from "./normalMap"
import { edgeDetectNode } from "./edgeDetect"
import { curvatureNode } from "./curvature"
import { ambientOcclusionNode } from "./ambientOcclusion"
import { runOffNode } from "./runOff"
import { fillHollowsNode } from "./fillHollows"
import { flowNode } from "./flow"
import { routeNode } from "./route"
import { curvesNode } from "./curves"
import { resizeNode } from "./resize"
import { colorBalanceNode } from "./colorBalance"
import { posterizeNode } from "./posterize"
import { pixelateNode } from "./pixelate"
import { tonemapNode } from "./tonemap"
import { frameGridNode } from "./frameGrid"
import { frameBakerNode } from "./frameBaker"

nodeRegistry.register(blurNode)
nodeRegistry.register(colorAdjustNode)
nodeRegistry.register(sharpenNode)
nodeRegistry.register(transformNode)
nodeRegistry.register(levelsNode)
nodeRegistry.register(invertNode)
nodeRegistry.register(thresholdNode)
nodeRegistry.register(cropNode)
nodeRegistry.register(gradientMapNode)
nodeRegistry.register(biomeMapNode)
nodeRegistry.register(warpNode)
nodeRegistry.register(directionalWarpNode)
nodeRegistry.register(slopeBlurNode)
nodeRegistry.register(histogramScanNode)
nodeRegistry.register(histogramRangeNode)
nodeRegistry.register(floodFillNode)
nodeRegistry.register(floodFillToRandomGrayscaleNode)
nodeRegistry.register(floodFillToPositionNode)
nodeRegistry.register(floodFillToBBoxSizeNode)
nodeRegistry.register(floodFillToRandomColorNode)
nodeRegistry.register(floodFillToGradientNode)
nodeRegistry.register(distanceNode)
nodeRegistry.register(bevelNode)
nodeRegistry.register(nonUniformBlurNode)
nodeRegistry.register(normalCombineNode)
nodeRegistry.register(alphaMergeNode)
nodeRegistry.register(colorKeyNode)
nodeRegistry.register(autoLevelsNode)
nodeRegistry.register(matchHistogramNode)
nodeRegistry.register(frequencySplitNode)
nodeRegistry.register(multiDirectionalWarpNode)
nodeRegistry.register(tileNode)
nodeRegistry.register(makeItTileNode)
nodeRegistry.register(lightFromHeightNode)
nodeRegistry.register(paintPlanesNode)
nodeRegistry.register(paintMottleNode)
nodeRegistry.register(stampNode)
nodeRegistry.register(pathNode)
nodeRegistry.register(huePatchesNode)
nodeRegistry.register(channelSplitNode)
nodeRegistry.register(channelMergeNode)
nodeRegistry.register(channelShuffleNode)
nodeRegistry.register(colorSpaceDecomposeNode)
nodeRegistry.register(colorSpaceComposeNode)
nodeRegistry.register(premultiplyAlphaNode)
nodeRegistry.register(channelMixNode)
nodeRegistry.register(luminanceNode)
nodeRegistry.register(channelClampNode)
nodeRegistry.register(channelMathNode)
nodeRegistry.register(hslAdjustNode)
nodeRegistry.register(dropShadowNode)
nodeRegistry.register(innerShadowNode)
nodeRegistry.register(innerGlowNode)
nodeRegistry.register(colorPaletteNode)
nodeRegistry.register(normalMapNode)
nodeRegistry.register(edgeDetectNode)
nodeRegistry.register(curvatureNode)
nodeRegistry.register(ambientOcclusionNode)
nodeRegistry.register(runOffNode)
nodeRegistry.register(fillHollowsNode)
nodeRegistry.register(flowNode)
nodeRegistry.register(routeNode)
nodeRegistry.register(curvesNode)
nodeRegistry.register(resizeNode)
nodeRegistry.register(colorBalanceNode)
nodeRegistry.register(posterizeNode)
nodeRegistry.register(pixelateNode)
nodeRegistry.register(tonemapNode)
nodeRegistry.register(frameGridNode)
nodeRegistry.register(frameBakerNode)

export { blurNode, colorAdjustNode, sharpenNode, transformNode, levelsNode, invertNode, thresholdNode, cropNode, gradientMapNode, biomeMapNode, warpNode, directionalWarpNode, slopeBlurNode, histogramScanNode, histogramRangeNode, floodFillNode, floodFillToRandomGrayscaleNode, floodFillToPositionNode, floodFillToBBoxSizeNode, floodFillToRandomColorNode, floodFillToGradientNode, distanceNode, bevelNode, nonUniformBlurNode, normalCombineNode, alphaMergeNode, colorKeyNode, autoLevelsNode, matchHistogramNode, frequencySplitNode, multiDirectionalWarpNode, tileNode, makeItTileNode, lightFromHeightNode, paintPlanesNode, paintMottleNode, huePatchesNode, channelSplitNode, channelMergeNode, channelShuffleNode, colorSpaceDecomposeNode, colorSpaceComposeNode, premultiplyAlphaNode, channelMixNode, luminanceNode, channelClampNode, channelMathNode, hslAdjustNode, dropShadowNode, innerShadowNode, innerGlowNode, colorPaletteNode, normalMapNode, edgeDetectNode, curvatureNode, ambientOcclusionNode, runOffNode, fillHollowsNode, flowNode, routeNode, curvesNode, resizeNode, colorBalanceNode, posterizeNode, pixelateNode, tonemapNode, frameGridNode, frameBakerNode, stampNode, pathNode }

// Shared by the Curves executor and ToneCurveEditor, so the display and the
// applied LUT can never drift.
export { TONE_CURVE_DEFAULT_POINTS, sanitizeTonePoints, parseTonePoints, createToneCurveSampler, buildToneLUT } from "./curves"
