import React, { useMemo } from "react"
import type { ImageStyle, ImageResizeMode, StyleProp, LayoutEvent } from "../styles"
import type { GradientParams, NoiseParams, TransparencyChecker } from "./types"
import { CHECKER_LIGHT_RGBA, CHECKER_DARK_RGBA } from "./Checkerboard"

/** The transparency checker under an Image's texture (#1274). */
export interface ImageProps {
    /** File path. source, noise, gradient and textureId are exclusive. */
    source?: string
    noise?: NoiseParams
    gradient?: GradientParams
    /** Drawn under the texture, in the rect the texture is drawn in (so
     *  `contain` letterboxes both alike), light cell at its top-left. The
     *  renderer draws it: no texture is made, and a new texture under the
     *  same checker costs nothing. */
    transparencyChecker?: TransparencyChecker
    /** A TextureRegistry id, e.g. a pipeline output. */
    textureId?: string
    style?: StyleProp<ImageStyle>
    resizeMode?: ImageResizeMode
    onLayout?: (event: LayoutEvent) => void
    onPress?: () => void
    testID?: string
}

export function Image({
    source,
    noise,
    gradient,
    transparencyChecker,
    textureId,
    style,
    resizeMode = "cover",
    onLayout,
    onPress,
    testID,
}: ImageProps) {
    // Pass textureId/source only when set: an undefined prop is still "in"
    // props, and setTextureId("") would release a generated texture.
    const conditionalProps: Record<string, unknown> = {}
    if (textureId !== undefined) conditionalProps.textureId = textureId
    if (source !== undefined) conditionalProps.source = source
    const cellSize = transparencyChecker?.cellSize ?? 0
    const light = transparencyChecker?.lightColor ?? CHECKER_LIGHT_RGBA
    const dark = transparencyChecker?.darkColor ?? CHECKER_DARK_RGBA
    const checker = useMemo(() => cellSize > 0 ? { cellSize, lightColor: light, darkColor: dark } : undefined,
        [cellSize, light, dark])

    return (
        <magerie-image
            {...conditionalProps}
            noise={noise}
            gradient={gradient}
            transparencyChecker={checker}
            resizeMode={resizeMode}
            style={style}
            onLayout={onLayout}
            onPress={onPress}
            testID={testID}
        />
    )
}

export default Image
