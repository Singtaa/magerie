/** Lengths are points unless noted. */

import type { Color, Element } from '../magerie'
import type { APP_LAYERS } from './appLayers'

export type FlexDirection = 'row' | 'row-reverse' | 'column' | 'column-reverse'

export type JustifyContent =
    | 'flex-start'
    | 'flex-end'
    | 'center'
    | 'space-between'
    | 'space-around'
    | 'space-evenly'

export type AlignItems =
    | 'flex-start'
    | 'flex-end'
    | 'center'
    | 'stretch'
    | 'baseline'

export type AlignSelf =
    | 'auto'
    | 'flex-start'
    | 'flex-end'
    | 'center'
    | 'stretch'
    | 'baseline'

export type FlexWrap = 'nowrap' | 'wrap' | 'wrap-reverse'

export type FontWeight =
    | 'thin'
    | 'extralight'
    | 'light'
    | 'normal'
    | 'medium'
    | 'semibold'
    | 'bold'
    | 'extrabold'
    | 'black'
    | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900

/** Hex or rgba() string, or a native Color. */
export type ColorValue = string | Color

export interface BoxShadowObject {
    offsetX?: number
    offsetY?: number
    blurRadius?: number
    /** Negative shrinks. */
    spreadRadius?: number
    color?: ColorValue
    inset?: boolean
}

/** CSS string ("0 4px 8px rgba(0,0,0,0.3)") or object. One shadow only. */
export type BoxShadow = string | BoxShadowObject

export interface Glow {
    radius?: number
    color?: ColorValue
}

export interface LinearGradientObject {
    type: 'linear'
    /** Degrees. 0 = left to right, 90 = top to bottom. */
    angle?: number
    colors: [ColorValue, ColorValue]
}

export interface RadialGradientObject {
    type: 'radial'
    /** 0-1, default 0.5. */
    centerX?: number
    /** 0-1, default 0.5. */
    centerY?: number
    /** Centre, then edge. */
    colors: [ColorValue, ColorValue]
}

export type BackgroundGradientObject = LinearGradientObject | RadialGradientObject

/** CSS string ("linear-gradient(135deg, #667eea, #764ba2)",
 *  "radial-gradient(circle, white, black)") or object. */
export type BackgroundGradient = string | BackgroundGradientObject

/** Applied in array order. */
export type TransformOperation =
    | { translateX: number }
    | { translateY: number }
    | { scale: number }
    | { scaleX: number }
    | { scaleY: number }
    /** With unit: "45deg" or "0.5rad". */
    | { rotate: string }
    | { rotateZ: string }
    /** With unit: "10deg". */
    | { skewX: string }
    | { skewY: string }

/** CSS string ("50% 50%") or [x, y] in 0-1. */
export type TransformOrigin = string | [number, number]

/**
 * SharedValue ids (`useSharedValue().id`) bound to the transform natively, so
 * pan/zoom updates skip React.
 */
export interface SharedTransform {
    translateX?: number
    translateY?: number
    scale?: number
}

/** `fixed` ignores parent transforms and scroll. */
export type PositionType = 'relative' | 'absolute' | 'fixed'

export type CursorStyle =
    | "default"
    | "pointer"
    | "text"
    | "move"
    | "grab"
    | "grabbing"
    | "crosshair"
    | "not-allowed"
    | "col-resize"
    | "row-resize"
    | "ns-resize"
    | "ew-resize"
    | "wait"
    | "help"
    | "none"

export type DimensionValue = number | `${number}%`

/** Props every element takes. Path and Image take only these plus their own:
 *  they cannot be flex containers. */
export interface ElementStyle {
    position?: PositionType
    left?: DimensionValue
    top?: DimensionValue
    right?: DimensionValue
    bottom?: DimensionValue

    width?: DimensionValue
    height?: DimensionValue

    opacity?: number

    transform?: TransformOperation[]
    transformOrigin?: TransformOrigin
}

/** View-only: flex container and item props, padding, margin, min/max. */
export interface LayoutStyle {
    minWidth?: number
    minHeight?: number
    maxWidth?: number
    maxHeight?: number

    padding?: number
    paddingTop?: number
    paddingRight?: number
    paddingBottom?: number
    paddingLeft?: number
    paddingHorizontal?: number
    paddingVertical?: number

    margin?: number
    marginTop?: number
    marginRight?: number
    marginBottom?: number
    marginLeft?: number
    marginHorizontal?: number
    marginVertical?: number

    flexDirection?: FlexDirection
    justifyContent?: JustifyContent
    alignItems?: AlignItems
    flexWrap?: FlexWrap
    gap?: number

    alignSelf?: AlignSelf
    flex?: number
    flexGrow?: number
    flexShrink?: number
    flexBasis?: number
}

/**
 * @deprecated Use ViewStyle. PathStyle and ImageStyle extend ElementStyle so a
 * View-only prop is a type error there rather than silently dropped.
 */
export interface BaseStyle extends ElementStyle, LayoutStyle {}

/** No "scroll": scroll with `scrollEnabled` + `overflow: "hidden"`. */
export type Overflow = 'visible' | 'hidden'

export interface TransitionConfig {
    /** ms */
    duration?: number
    /** "linear", "easeIn", "easeOut", "easeInOut", ... */
    easing?: string
    /** ms */
    delay?: number
    /** Default "timing". */
    type?: 'spring' | 'timing'
    stiffness?: number
    damping?: number
}

/** Keep in sync with `ANIMATABLE_STYLE_PROPS` in
 *  `reconciler/transitions/transitions.ts`. */
export type AnimatableStyleProperty =
    | "opacity"
    | "backgroundColor"
    | "borderColor"
    | "borderRadius"
    | "borderWidth"
    | "blur"
    | "backdropBlur"
    | "width"
    | "height"

/** `transform` animates every sub-property together. */
export type AnimatableTransformProperty =
    | "transform"
    | "translateX"
    | "translateY"
    | "scale"
    | "scaleX"
    | "scaleY"
    | "rotate"
    | "rotateZ"
    | "skewX"
    | "skewY"

export type AnimatableProperty = AnimatableStyleProperty | AnimatableTransformProperty

/**
 * `"opacity 200ms ease-out"`, `"backgroundColor 100ms, opacity 100ms"`.
 *
 * No `"all"` on purpose: transitioning size and position fights zoom/pan and
 * stutters. Name the property.
 */
export type TransitionShorthand =
    | "none"
    | AnimatableProperty
    | `${AnimatableProperty} ${string}`

/**
 * A number is a duration in ms for every animatable property; `"spring"` springs
 * them all; an object configures per property, e.g.
 * `{ opacity: 200, transform: { duration: 300, easing: "easeOut" } }`.
 */
export type TransitionValue =
    | TransitionShorthand
    | number
    | 'spring'
    | { [property: string]: number | TransitionConfig | 'spring' }

export interface ViewStyle extends BaseStyle {
    /** Sibling order for paint AND hit-testing; ties keep document order;
     *  layout is unaffected. */
    zIndex?: number

    backgroundColor?: ColorValue

    borderColor?: ColorValue
    /** Paint-only: never insets children. */
    borderWidth?: number
    /** Dashed/dotted only without borderRadius; otherwise solid. */
    borderStyle?: "solid" | "dashed" | "dotted"
    /**
     * `borderWidth` is SCREEN px at any zoom, and the border paints just
     * OUTSIDE the box (no inset, no clip inset): the hairline outline of
     * world-space content that scales with the board, such as a Frame's
     * (#1014). Native reads the world transform each frame, so a pinch needs
     * no React render; never compute `1 / scale` in JS for a border.
     */
    borderScreenSpace?: boolean
    borderRadius?: number
    borderTopLeftRadius?: number
    borderTopRightRadius?: number
    borderBottomRightRadius?: number
    borderBottomLeftRadius?: number

    overflow?: Overflow

    /** "none": this element and its subtree, except a child that sets "auto".
     *  "box-none": only this element; children hit-test normally. */
    pointerEvents?: "auto" | "none" | "box-none"

    boxShadow?: BoxShadow
    glow?: Glow

    /** Blurs the element and its children. Triggers compositing. */
    blur?: number
    /** Frosted glass. Triggers compositing. */
    backdropBlur?: number
    /** Capture the blurred backdrop once and reuse it: for static overlays. */
    backdropBlurFreeze?: boolean

    /**
     * Composites this element and its subtree against the backdrop with the
     * kernel `gpu.blendTextures` runs. Triggers compositing like `blur`;
     * absent or `"normal"` costs nothing.
     *
     * NOT CSS `mix-blend-mode`'s stacking-context rules: the backdrop is
     * whatever has been painted underneath when this element draws.
     */
    blendMode?: ViewBlendMode

    /**
     * Layer mask: a texture id whose coverage scales the alpha of this element
     * and its subtree. Triggers compositing like `blur`.
     *
     * The texture must be PREMULTIPLIED COVERAGE (`rgb = a = coverage`) and
     * cover the element's on-screen bounds. Build it with `buildMaskCoverage`
     * (`js/src/vector`), the function the Frame raster masks with, so the two
     * cannot drift; it also resolves inversion. See
     * docs/archive/design/ui-layer-masks-design.md.
     */
    maskTexture?: string

    /** Wins over backgroundColor. */
    backgroundGradient?: BackgroundGradient

    transition?: TransitionValue

    hitSlop?: number

    cursor?: CursorStyle
}

export type TextOverflow = 'clip' | 'ellipsis'

export type FontStyleValue = 'normal' | 'italic'

export type TextDecorationLine = 'none' | 'underline' | 'line-through' | 'underline line-through'

export type TextTransform = 'none' | 'uppercase' | 'lowercase' | 'capitalize'

/** Text is a flex item, never a flex container. */
interface TextBoxStyle extends ElementStyle {
    padding?: number
    paddingTop?: number
    paddingRight?: number
    paddingBottom?: number
    paddingLeft?: number
    paddingHorizontal?: number
    paddingVertical?: number

    margin?: number
    marginTop?: number
    marginRight?: number
    marginBottom?: number
    marginLeft?: number
    marginHorizontal?: number
    marginVertical?: number

    flex?: number
    flexGrow?: number
    flexShrink?: number
    flexBasis?: number
    alignSelf?: AlignSelf

    minWidth?: number
}

export interface TextStyle extends TextBoxStyle {
    color?: ColorValue
    /** A fill behind the glyphs, one rect per wrapped line: behind the whole
        string, or on a nested Text behind that run only. For inline highlights
        (pills, search matches, chips). NOT a block background: wrap the Text
        in a View for that. */
    backgroundColor?: ColorValue
    backgroundRadius?: number
    /** Inflates the fill around the glyph extent. */
    backgroundPaddingX?: number
    /** Inflates the fill around each line; can overlap neighbours under a
        tight line height. */
    backgroundPaddingY?: number
    /** "extent" (default) fills the line-height slot; "cap-alphabetic" fills
        cap line to baseline so the fill hugs the letter mass (CSS
        text-box-edge). A pill that must contain descenders needs BodyText. */
    backgroundEdge?: "extent" | "cap-alphabetic"
    fontSize?: number
    fontWeight?: FontWeight
    fontFamily?: string
    fontStyle?: FontStyleValue
    letterSpacing?: number
    /** 0 = from font metrics. */
    lineHeight?: number
    textDecorationLine?: TextDecorationLine
    /** Applied in JS before native. */
    textTransform?: TextTransform
    /** 0 = unlimited. */
    numberOfLines?: number
    textOverflow?: TextOverflow
    /** 'cap' (default) trims the box to cap height, for tight centring beside
        icons and in pills and rows. 'none' keeps ascent + descent: needed to
        line up with a TextInput, and for wrapping prose (use BodyText), whose
        last-line descender otherwise spills below the box. */
    textBoxTrim?: 'none' | 'cap'
    /** Visible only when the Text has width to spare (explicit or stretched);
        otherwise the box shrinks to its content. */
    textAlign?: 'left' | 'center' | 'right'

    textShadow?: {
        offsetX: number
        offsetY: number
        blurRadius?: number
        /** Default black. */
        color?: ColorValue
    }

    cursor?: CursorStyle
}

export type StrokeCap = 'butt' | 'round' | 'square'

export type StrokeJoin = 'miter' | 'round' | 'bevel'

export type FillRule = 'nonzero' | 'evenodd'

export interface PathStyle extends ElementStyle {
    stroke?: ColorValue
    strokeWidth?: number
    /** strokeWidth in screen px at any zoom: a world-space hairline. */
    strokeScreenSpace?: boolean
    strokeCap?: StrokeCap
    strokeJoin?: StrokeJoin
    strokeMiterLimit?: number
    /** Alternating on/off lengths, SVG-style. Empty or undefined = solid. */
    strokeDasharray?: number[]
    /** Animate for marching ants. */
    strokeDashoffset?: number

    /** "none" for unfilled. */
    fill?: ColorValue
    fillRule?: FillRule

    pointerEvents?: "auto" | "none" | "box-none"

    hitSlop?: number

    cursor?: CursorStyle
}

export type ImageResizeMode = 'cover' | 'contain' | 'stretch' | 'center'

export interface ImageStyle extends ElementStyle {
    margin?: number
    marginTop?: number
    marginRight?: number
    marginBottom?: number
    marginLeft?: number
    marginHorizontal?: number
    marginVertical?: number

    /** Multiplied with the image: icon recolouring. */
    tintColor?: ColorValue

    /** Red channel as alpha, for grayscale brush shapes (white = opaque). */
    luminanceAsAlpha?: boolean

    borderRadius?: number

    /** "pixelated" keeps texels crisp from 4 device px per texel up (nearest) and
     *  stays smooth when minified: CSS `image-rendering`, but
     *  magnification-aware rather than always nearest. */
    imageRendering?: "auto" | "pixelated"

    pointerEvents?: "auto" | "none" | "box-none"

    cursor?: CursorStyle
}

export type StyleProp<T> = T | undefined | null | false | ReadonlyArray<StyleProp<T>>

// What native builds for an element's event handlers: declared in the native
// contract (magerie.d.ts, #926), re-exported here for every styles import.
export type { PointerEvent, KeyboardEvent, ScrollEvent, MagnifyEvent } from '../magerie'

/** A layer of the app's stacking order (APP_LAYERS, #1044). */
export type AppLayerName = keyof typeof APP_LAYERS

/** On mount and on layout change; x/y relative to the parent. */
export interface LayoutEvent {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
}

/** `"normal"` is source-over. */
export type ViewBlendMode =
    | "normal"
    | "multiply" | "screen" | "overlay"
    | "darken" | "lighten"
    | "colorDodge" | "colorBurn"
    | "hardLight" | "softLight"
    | "difference" | "exclusion"
    | "hue" | "saturation" | "color" | "luminosity"
