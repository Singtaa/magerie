// src/core/stroke/README.md. Each piece (coordinator, dab router, QuickShape
// replay) has its own bindings file and declares its members in its OWN `magerie-stroke-<piece>.d.ts` by augmenting MagerieStrokeNS:
//
//   declare module "./magerie-stroke" {
//       interface MagerieStrokeNS { replayQuickShape(...): ... }
//   }
//
// so the pieces never edit one file. Native side: each piece gets or creates
// the shared `magerie.stroke` object, never replaces it.

// The shapes a stroke crosses the line with (#926 A3): the brush settings
// going in, the dabs coming out, and QuickShape's recognized shapes. brush/
// re-exports them; native reads and builds exactly these.

/** `add` (linear dodge) and `colorDodge` brighten what they cross (Glow);
 *  native composites every layer blend mode at the stroke commit. */
export type BrushBlendMode = "normal" | "erase" | "smudge" | "clone" | "heal" | "multiply" | "screen" | "overlay" | "add" | "colorDodge"

/** What a brush's thumbnail and preview stroke onto: `plain` white (the
 *  picker shows it as a white-on-black mask), `paint` colour bands for a
 *  stroke that only moves paint, `dusk` a dark ground for one that adds
 *  light. */
export type BrushPreviewBackdrop = "plain" | "paint" | "dusk"

/**
 * How dabs composite within one stroke (`compositeStrokeLayer`, Metal and D2D
 * twins). Modes differ only below full per-stamp opacity.
 *
 * - Glaze: flat max-alpha, so a stroke never deepens where it crosses itself.
 *   Intensity boost 1 + index * 0.15.
 * - Blending: max-alpha at normal pressure, building toward Porter-Duff over
 *   under hard pressure (Uniform 0.40-0.85, Intense 0.30-0.80; no boost).
 *   "Pressure" is the resolved per-dab opacity.
 *
 * An approximation of Procreate's three flags, not a copy. Wet colour comes
 * from Wet Mix, not from these modes.
 */
export type BrushRenderingMode =
  | "lightGlaze"
  | "uniformGlaze"
  | "intenseGlaze"
  | "heavyGlaze"
  | "uniformBlending"
  | "intenseBlending"

export type RotationMode = "fixed" | "followStroke" | "random"

/** x = input (raw pressure), y = output, both in [0,1]. Evaluated by curve.ts. */
export interface CurvePoint {
  x: number
  y: number
}

/** Pressure to a multiplier. */
export interface DynamicsMapping {
  /** At pressure 0. */
  min: number
  /** At pressure 1. */
  max: number
  /** Exponent: 1 linear, < 1 responsive to a light touch, > 1 convex. */
  curve: number
}

/** Omitted mapping = no pressure effect. */
export interface BrushDynamics {
  size?: DynamicsMapping
  opacity?: DynamicsMapping
  flow?: DynamicsMapping
}

/** From the PointerEvent's `pointerType`. "pen" is the class with no
 *  device-specific reshaping. */
export type DeviceClass = "pen" | "mouse" | "touch"

export interface BrushSettings {
  /** Radius, px. */
  size: number
  color: { r: number; g: number; b: number }
  /** 0-1, applied at composite time. */
  opacity: number
  /** Fraction of the diameter. */
  spacing: number
  blendMode: BrushBlendMode
  /** Clone only: canvas px; the destination samples the pre-stroke
   *  snapshot at `pos - cloneOffset`. */
  cloneOffsetX?: number
  cloneOffsetY?: number
  /** Heal: Poisson seamless blend at commit. */
  healSeamless?: boolean
  dynamics?: BrushDynamics
  /** 0-1. */
  smoothing?: number
  /** See BrushDefinition. */
  pressureSmoothing?: number
  /** Undefined = procedural circle. */
  shapeTexturePath?: string
  /** Wins over shapeTexturePath. */
  shapeTextureId?: string
  /** Default "random". */
  rotationMode?: RotationMode
  /** Radians. */
  rotation?: number
  /** Default derived from rotationMode ("random" -> 1). */
  rotationScatter?: number
  /** Default derived from rotationMode. */
  rotationFollowStroke?: boolean
  rotationRandomized?: number
  count?: number
  countJitter?: number
  roundness?: number
  flipX?: boolean
  flipY?: boolean
  /** The Pixel brush's tip (docs/brush-pixel.md). Set, `size` is the
   *  DIAMETER in canvas pixels, not a radius in board units (the canvas dab
   *  radius is size / 2, so the toolbar's whole steps are whole pixels),
   *  and the stroke takes no catch-up, taper or lift re-fire. Undefined =
   *  antialiased. */
  pixelShape?: "round" | "square"
  /** Thumbnail and preview only; the stroke ignores it. */
  previewBackdrop?: BrushPreviewBackdrop
  /** 0-1, distinct from opacity. Default 1. */
  flow?: number
  /** Paint only where the layer already has alpha. */
  alphaLock?: boolean
  spacingJitter?: number
  jitterLateral?: number
  jitterLinear?: number
  fallOff?: number
  /** Flow's rise with the brush's diameter (BrushDefinition.flowSizeGain):
   *  1 below flowSizeFrom, 1 + flowSizeGain at flowSizeTo, straight between. */
  flowSizeFrom?: number
  flowSizeTo?: number
  flowSizeGain?: number
  /** Default "lightGlaze" (flat max-alpha). */
  renderingMode?: BrushRenderingMode
  /** Water in the brush, 0-1: thins the paint each dab lays; 1 lays none
   *  (a pure blender with Pull). */
  dilution?: number
  /** 0-1. 1 never runs dry; lower runs dry after ~4 / (1 - charge) brush
   *  widths, then keeps pulling. Resets on lift. See `chargeLoad`. */
  charge?: number
  /** Per-dab random offset on dilution and pull, 0-1. */
  wetnessJitter?: number
  /** 0-1: how strongly the stroke drags paint already on the layer, its
   *  own stroke included. > 0 takes the native wet path. */
  pull?: number
  /** 0-1: soften under the footprint, radius = blur x half the dab radius.
   *  > 0 takes the native wet path. */
  wetMixBlur?: number
  /** 0-1: per-stamp radius down to 1 - jitter of it. */
  wetMixBlurJitter?: number
  /** 0-1: grain contrast in the wet context. */
  grade?: number
  /** Resolved (and cached) by `resolveGrainTextureForNative` when
   *  grainTextureId is unset. */
  grainTexturePath?: string
  /** Wins over grainTexturePath; both undefined = no grain. */
  grainTextureId?: string
  /** "moving": a per-stroke offset, plus grainMovement. "texturized":
   *  pinned to the canvas (default). */
  grainMode?: "moving" | "texturized"
  /** 0-1. Default 0.5. */
  grainDepth?: number
  /** UV scale. Default 1. */
  grainScale?: number
  /** See {@link BrushDefinition.grainApply}. */
  grainApply?: "multiply" | "height"
  /** See {@link BrushDefinition.grainDetail}. */
  grainDetail?: number
  /** See {@link BrushDefinition.grainDepthMin}. */
  grainDepthMin?: number
  /** See {@link BrushDefinition.grainMovement}. */
  grainMovement?: number
  /** See {@link BrushDefinition.buildup}. */
  buildup?: number
  /** 0-1, at lift: moves alpha from the interior to the edge (the
   *  watercolour dark ring). */
  wetEdges?: number
  /** 0-1, at lift: darkens stroke-overlap boundaries. */
  burntEdges?: number
  burntEdgesBlendMode?: "multiply" | "colorBurn" | "linearBurn"
  /** 0-1, at lift: blurs the canvas under the stroke. */
  wetBlur?: number
  /** See {@link BrushDefinition}. */
  taperStartLength?: number
  taperEndLength?: number
  taperSize?: number
  taperOpacity?: number
  taperPressure?: number
  taperTip?: number
  /** See {@link BrushDefinition}. */
  pressureCurve?: CurvePoint[]
  tiltAngle?: number
  tiltSize?: number
  tiltOpacity?: number
  tiltGradation?: number
  tiltRoundness?: number
  rotationFollowTilt?: boolean
}

/** One dab, in world space. */
export interface Dab {
  x: number
  y: number
  /** Raw, 0-1. */
  pressure: number
  /** Radius after dynamics. */
  size: number
  /** 0-1. */
  dabOpacity: number
  /** Radians. */
  rotation: number
  /** 0-1, times the brush roundness: the tilt oval (tiltRoundness).
   *  Undefined = 1. */
  roundness?: number
  /** 0-1. */
  flow?: number
  /** false = a catch-up growth fire: the same dab fires again larger, so
   *  once-per-dab effects (the buildup deposit) wait. Undefined = final. */
  final?: boolean
  /** Smoothed speed, world units/sec. */
  velocity?: number
  /** Each ~[-1, 1]; 0,0 = upright. Informational: size and rotation already
   *  include the tilt. */
  tiltX?: number
  tiltY?: number
  /** Set only when the stroke pulls or blurs. */
  wet?: WetDabTerms
}

/** Per-dab terms for the native wet path. */
export interface WetDabTerms {
  /** 0-1. */
  pull: number
  /** 0-1 fraction of fresh paint: (1 - dilution) x charge load. */
  deposit: number
  /** Same units as the dab size; 0 = off. */
  blurRadius: number
}

/** Fired synchronously per dab. */
export type DabCallback = (dab: Dab) => void

export interface Vec2 {
  x: number
  y: number
}

export interface StrokePoint {
  x: number
  y: number
  /** 0-1. */
  pressure: number
  /** Date.now() ms; dwell detection only. */
  t: number
}

export interface RecognizedLine {
  type: "line"
  from: Vec2
  to: Vec2
  confidence: number
}

export interface RecognizedCircle {
  type: "circle"
  cx: number
  cy: number
  r: number
  confidence: number
}

/** theta: radians from +x to the rx (major) axis. */
export interface RecognizedEllipse {
  type: "ellipse"
  cx: number
  cy: number
  rx: number
  ry: number
  theta: number
  confidence: number
}

export interface RecognizedRect {
  type: "rect"
  cx: number
  cy: number
  w: number
  h: number
  theta: number
  cornerRadius: number
  confidence: number
}

export interface RecognizedQuad {
  type: "quad"
  /** Traversal order, CW or CCW. */
  corners: [Vec2, Vec2, Vec2, Vec2]
  confidence: number
}

export interface RecognizedArc {
  type: "arc"
  cx: number
  cy: number
  r: number
  /** Radians, CCW from +x. */
  startAngle: number
  /** Radians; sweep = end - start, signed. */
  endAngle: number
  confidence: number
}

export interface RecognizedTriangle {
  type: "triangle"
  corners: [Vec2, Vec2, Vec2]
  confidence: number
}

/** Closed; traversal order, first != last. */
export interface RecognizedPolygon {
  type: "polygon"
  vertices: Vec2[]
  confidence: number
}

export interface RecognizedPolyline {
  type: "polyline"
  vertices: Vec2[]
  confidence: number
}

export type RecognizedShape =
  | RecognizedLine
  | RecognizedCircle
  | RecognizedEllipse
  | RecognizedRect
  | RecognizedQuad
  | RecognizedArc
  | RecognizedTriangle
  | RecognizedPolygon
  | RecognizedPolyline

/** The `magerie.stroke` namespace; members come from the pieces' files. */
// eslint-disable-next-line @typescript-eslint/no-empty-interface
export interface MagerieStrokeNS {}

declare module "./magerie" {
  interface MagerieGlobal {
    /** Absent on a host built without it: null-check. */
    stroke?: MagerieStrokeNS;
  }
}
