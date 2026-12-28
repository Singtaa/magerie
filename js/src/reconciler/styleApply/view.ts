// ViewStyle onto a BoxElement.

import type { BoxElement } from "../../magerie"
import type { ViewStyle, RadialGradientObject } from "./shared"
import { resolveColor, viewBlendModeCode } from "../../styles"
import {
    resolveFlexDirection,
    resolveJustifyContent,
    resolveAlignItems,
    resolveFlexWrap,
    resolveOverflow,
} from "../enumResolvers"
import {
    parseTransition,
    animateColorOrSet,
    animateTransformOrSet,
    animateOrSet,
} from "../transitions"
import {
    parseDimension,
    parseBoxShadowString,
    parseGradientString,
    previousStyles,
    applyEdgeProperty,
    applyPositioning,
    applyFlexItemProps,
    resetTransform,
} from "./shared"

// View Style

// BoxElement strokes a rounded rect with no dash pattern: dashed / dotted plus
// a radius draws SOLID. Dev builds warn once per element.
const warnedDashedRounded = new WeakSet<BoxElement>()

function warnIfDashedRounded(element: BoxElement, style: ViewStyle): void {
    if (typeof magerie === "undefined" || !magerie.isDevBuild || warnedDashedRounded.has(element)) return
    const radii = [style.borderRadius, style.borderTopLeftRadius, style.borderTopRightRadius,
        style.borderBottomRightRadius, style.borderBottomLeftRadius]
    if (!radii.some(r => typeof r === "number" && r > 0)) return
    warnedDashedRounded.add(element)
    const id = element.getTestId()
    console.warn(
        `Magerie style: borderStyle "${style.borderStyle}" with a borderRadius draws a SOLID border` +
        `${id ? ` (testID "${id}")` : ""}; dashed and dotted borders need borderRadius 0.`
    )
}

/** Apply ViewStyle to a BoxElement */
export function applyViewStyle(element: BoxElement, style: ViewStyle): void {
    const prevStyle = previousStyles.get(element)
    const transitions = parseTransition(style.transition, element)

    // Dimensions (animatable: `Width` / `Height` in src/core/animation/
    // Animation.h). A number transition interpolates natively, SetWidth /
    // SetHeight per frame with a Yoga relayout on the next App::Update.
    // Percent and undefined take the direct setter: they can't interpolate.
    // A dropped size goes back to its default, auto or no limit: NaN, which
    // Yoga reads as undefined. 0 would pin it at 0 px.
    if (style.width !== prevStyle?.width) {
        if (style.width !== undefined) {
            const { value, isPercent } = parseDimension(style.width)
            if (isPercent) {
                element.setWidthPercent(value)
            } else if (typeof style.width === "number" && typeof prevStyle?.width === "number") {
                animateOrSet(element, "width", style.width, prevStyle.width, transitions.get("width"))
            } else {
                element.setWidth(value)
            }
        } else {
            element.setWidth(NaN)
        }
    }
    if (style.height !== prevStyle?.height) {
        if (style.height !== undefined) {
            const { value, isPercent } = parseDimension(style.height)
            if (isPercent) {
                element.setHeightPercent(value)
            } else if (typeof style.height === "number" && typeof prevStyle?.height === "number") {
                animateOrSet(element, "height", style.height, prevStyle.height, transitions.get("height"))
            } else {
                element.setHeight(value)
            }
        } else {
            element.setHeight(NaN)
        }
    }
    if (style.minWidth !== prevStyle?.minWidth) element.setMinWidth(style.minWidth ?? 0)
    if (style.minHeight !== prevStyle?.minHeight) element.setMinHeight(style.minHeight ?? 0)
    if (style.maxWidth !== prevStyle?.maxWidth) element.setMaxWidth(style.maxWidth ?? NaN)
    if (style.maxHeight !== prevStyle?.maxHeight) {
        if (style.maxHeight !== undefined) {
            const v = typeof style.maxHeight === "number" ? style.maxHeight : parseFloat(style.maxHeight as string)
            if (!isNaN(v)) element.setMaxHeight(v)
        } else {
            element.setMaxHeight(NaN)
        }
    }

    // Padding (not animatable)
    applyEdgeProperty(element, style, prevStyle, "padding", element.setPadding)

    // Margin (not animatable)
    applyEdgeProperty(element, style, prevStyle, "margin", element.setMargin)

    // Position (absolute positioning, not animatable, supports percentages)
    applyPositioning(element, style, prevStyle)

    // Flex container (not animatable)
    if (style.flexDirection !== prevStyle?.flexDirection) {
        const flexDir = resolveFlexDirection(style.flexDirection)
        element.setFlexDirection(flexDir ?? magerie.FlexDirection.Column)
    }
    if (style.justifyContent !== prevStyle?.justifyContent) {
        const justify = resolveJustifyContent(style.justifyContent)
        element.setJustifyContent(justify ?? magerie.Justify.FlexStart)
    }
    if (style.alignItems !== prevStyle?.alignItems) {
        const align = resolveAlignItems(style.alignItems)
        element.setAlignItems(align ?? magerie.Align.Stretch)
    }
    if (style.flexWrap !== prevStyle?.flexWrap) {
        const flexWrap = resolveFlexWrap(style.flexWrap)
        element.setFlexWrap(flexWrap ?? magerie.FlexWrap.NoWrap)
    }
    if (style.gap !== prevStyle?.gap) element.setGap(style.gap ?? 0)

    // Flex item (not animatable)
    applyFlexItemProps(element, style, prevStyle)

    // Opacity (animatable)
    if (style.opacity !== prevStyle?.opacity) {
        const opacityTransition = transitions.get("opacity")
        if (opacityTransition && prevStyle?.opacity !== undefined && style.opacity !== undefined) {
            if (opacityTransition.type === "spring") {
                magerie.animateSpring(element, "opacity", style.opacity, {
                    stiffness: opacityTransition.stiffness,
                    damping: opacityTransition.damping
                })
            } else {
                magerie.animateTiming(element, "opacity", style.opacity, {
                    duration: opacityTransition.duration,
                    delay: opacityTransition.delay,
                    easing: opacityTransition.easing
                })
            }
        } else {
            element.setOpacity(style.opacity ?? 1)
        }
    }

    // z-index — paint + hit-test stacking among siblings (not animatable;
    // discrete integer order)
    if (style.zIndex !== prevStyle?.zIndex) {
        element.setZIndex(style.zIndex ?? 0)
    }

    // Background color (animatable)
    if (style.backgroundColor !== prevStyle?.backgroundColor) {
        const bgColor = resolveColor(style.backgroundColor)
        const prevBgColor = prevStyle?.backgroundColor ? resolveColor(prevStyle.backgroundColor) : undefined
        const bgTransition = transitions.get("backgroundColor")
        animateColorOrSet(element, "backgroundColor", bgColor, prevBgColor, bgTransition)
    }

    // Border color (animatable)
    if (style.borderColor !== prevStyle?.borderColor) {
        const borderColor = resolveColor(style.borderColor)
        const prevBorderColor = prevStyle?.borderColor ? resolveColor(prevStyle.borderColor) : undefined
        const borderColorTransition = transitions.get("borderColor")
        animateColorOrSet(element, "borderColor", borderColor, prevBorderColor, borderColorTransition)
    }

    // Border width (animatable)
    if (style.borderWidth !== prevStyle?.borderWidth) {
        const borderWidthTransition = transitions.get("borderWidth")
        if (borderWidthTransition && prevStyle?.borderWidth !== undefined && style.borderWidth !== undefined) {
            if (borderWidthTransition.type === "spring") {
                magerie.animateSpring(element, "borderWidth", style.borderWidth, {
                    stiffness: borderWidthTransition.stiffness,
                    damping: borderWidthTransition.damping
                })
            } else {
                magerie.animateTiming(element, "borderWidth", style.borderWidth, {
                    duration: borderWidthTransition.duration,
                    delay: borderWidthTransition.delay,
                    easing: borderWidthTransition.easing
                })
            }
        } else {
            element.setBorderWidth(style.borderWidth ?? 0)
        }
    }

    // Border radius (animatable for uniform, per-corner overrides).
    // Grouped: the per-corner branch reads all five fields, so any change runs the block.
    if (style.borderRadius !== prevStyle?.borderRadius ||
        style.borderTopLeftRadius !== prevStyle?.borderTopLeftRadius ||
        style.borderTopRightRadius !== prevStyle?.borderTopRightRadius ||
        style.borderBottomRightRadius !== prevStyle?.borderBottomRightRadius ||
        style.borderBottomLeftRadius !== prevStyle?.borderBottomLeftRadius) {
        const hasPerCorner = style.borderTopLeftRadius !== undefined ||
                             style.borderTopRightRadius !== undefined ||
                             style.borderBottomRightRadius !== undefined ||
                             style.borderBottomLeftRadius !== undefined
        if (hasPerCorner) {
            const base = style.borderRadius ?? 0
            element.setCornerRadii(
                style.borderTopLeftRadius ?? base,
                style.borderTopRightRadius ?? base,
                style.borderBottomRightRadius ?? base,
                style.borderBottomLeftRadius ?? base
            )
        } else if (style.borderRadius !== undefined) {
            const borderRadiusTransition = transitions.get("borderRadius")
            if (borderRadiusTransition && prevStyle?.borderRadius !== undefined) {
                if (borderRadiusTransition.type === "spring") {
                    magerie.animateSpring(element, "cornerRadius", style.borderRadius, {
                        stiffness: borderRadiusTransition.stiffness,
                        damping: borderRadiusTransition.damping
                    })
                } else {
                    magerie.animateTiming(element, "cornerRadius", style.borderRadius, {
                        duration: borderRadiusTransition.duration,
                        delay: borderRadiusTransition.delay,
                        easing: borderRadiusTransition.easing
                    })
                }
            } else {
                element.setCornerRadius(style.borderRadius)
            }
        } else {
            element.setCornerRadius(0)
        }
    }

    // Overflow (clipping, not animatable)
    if (style.overflow !== prevStyle?.overflow) {
        const overflow = resolveOverflow(style.overflow)
        element.setOverflow(overflow ?? magerie.Overflow.Visible)
    }

    // "none": the element and its subtree are transparent to hit testing
    // unless a child sets "auto"; "box-none": only the element is (#630).
    if (style.pointerEvents !== prevStyle?.pointerEvents) {
        element.setPointerEvents(style.pointerEvents ?? "auto")
    }

    // Box shadow (not animatable for now)
    // Supports CSS string: "0 4px 8px rgba(0,0,0,0.3)" or object format
    if (style.boxShadow !== prevStyle?.boxShadow) {
        if (style.boxShadow) {
            const shadow = typeof style.boxShadow === "string"
                ? parseBoxShadowString(style.boxShadow)
                : style.boxShadow
            if (shadow) {
                const shadowColor = resolveColor(shadow.color) ?? magerie.Color.fromRGBA(0, 0, 0, 77)
                element.setBoxShadow(
                    shadow.offsetX ?? 0,
                    shadow.offsetY ?? 0,
                    shadow.blurRadius ?? 0,
                    shadow.spreadRadius ?? 0,
                    shadowColor,
                    shadow.inset ?? false
                )
            }
        } else {
            element.clearBoxShadow()
        }
    }

    // Glow (not animatable for now)
    if (style.glow !== prevStyle?.glow) {
        if (style.glow) {
            const glow = style.glow
            const glowColor = resolveColor(glow.color) ?? magerie.Color.fromRGBA(255, 255, 255, 128)
            element.setGlow(glow.radius ?? 0, glowColor)
        } else {
            element.clearGlow()
        }
    }

    // Background gradient (not animatable for now)
    // Supports CSS string: "linear-gradient(135deg, #667eea, #764ba2)" or object format
    if (style.backgroundGradient !== prevStyle?.backgroundGradient) {
        if (style.backgroundGradient) {
            const gradient = typeof style.backgroundGradient === "string"
                ? parseGradientString(style.backgroundGradient)
                : style.backgroundGradient
            if (gradient) {
                if (gradient.type === "linear") {
                    const startColor = resolveColor(gradient.colors[0]) ?? magerie.Color.black()
                    const endColor = resolveColor(gradient.colors[1]) ?? magerie.Color.white()
                    element.setLinearGradient(gradient.angle ?? 0, startColor, endColor)
                } else if (gradient.type === "radial") {
                    const centerColor = resolveColor(gradient.colors[0]) ?? magerie.Color.white()
                    const edgeColor = resolveColor(gradient.colors[1]) ?? magerie.Color.black()
                    element.setRadialGradient(
                        (gradient as RadialGradientObject).centerX ?? 0.5,
                        (gradient as RadialGradientObject).centerY ?? 0.5,
                        centerColor,
                        edgeColor
                    )
                }
            }
        } else {
            element.clearGradient()
        }
    }

    // Transform (animatable). animateTransformOrSet has its own value-diff,
    // but the outer guard skips resolving the origin too when nothing changed.
    if (style.transform !== prevStyle?.transform || style.transformOrigin !== prevStyle?.transformOrigin) {
        if (style.transform !== undefined) {
            const transformTransition = transitions.get("transform")
            animateTransformOrSet(element, style.transform, prevStyle?.transform, style.transformOrigin, transformTransition)
        } else if (prevStyle?.transform !== undefined) {
            resetTransform(element)
        }
    }

    // Blur (animatable)
    if (style.blur !== prevStyle?.blur) {
        if (style.blur !== undefined) {
            animateOrSet(element, "blurRadius", style.blur, prevStyle?.blur, transitions.get("blur"))
        } else {
            element.setBlurRadius(0)
        }
    }

    // Backdrop blur (animatable)
    if (style.backdropBlur !== prevStyle?.backdropBlur) {
        if (style.backdropBlur !== undefined) {
            animateOrSet(element, "backdropBlurRadius", style.backdropBlur, prevStyle?.backdropBlur, transitions.get("backdropBlur"))
        } else {
            element.setBackdropBlurRadius(0)
        }
    }

    // Backdrop blur freeze (not animatable)
    if (style.backdropBlurFreeze !== prevStyle?.backdropBlurFreeze) {
        element.setBackdropBlurFrozen(style.backdropBlurFreeze ?? false)
    }

    // Layer mask (#638, not animatable: the COVERAGE animates, not the binding)
    if (style.maskTexture !== prevStyle?.maskTexture) {
        element.setMaskTextureId(style.maskTexture ?? null)
    }

    // Blend mode (#642, not animatable: a mode is a discrete choice, and
    // tweening between two blend kernels means nothing). The element takes the
    // renderer CODE - see styles/blendMode.ts for why the map lives there.
    if (style.blendMode !== prevStyle?.blendMode) {
        element.setBlendMode(viewBlendModeCode(style.blendMode))
    }

    // Hit slop (not animatable)
    if (style.hitSlop !== prevStyle?.hitSlop) element.setHitSlop(style.hitSlop ?? 0)

    // Border style (not animatable)
    if (style.borderStyle !== prevStyle?.borderStyle) {
        const borderStyleMap: Record<string, number> = {
            "solid": 0, "dashed": 1, "dotted": 2,
        }
        element.setBorderStyle(style.borderStyle !== undefined ? (borderStyleMap[style.borderStyle] ?? 0) : 0)
    }
    if (style.borderStyle === "dashed" || style.borderStyle === "dotted") warnIfDashedRounded(element, style)

    // Screen-space border (#1014, not animatable)
    if (style.borderScreenSpace !== prevStyle?.borderScreenSpace) {
        element.setBorderScreenSpace(style.borderScreenSpace ?? false)
    }

    // Cursor style (not animatable)
    if (style.cursor !== prevStyle?.cursor) {
        element.setCursor(style.cursor ?? "")
    }

    // Store current style for next update's change detection
    previousStyles.set(element, { ...style })
}
