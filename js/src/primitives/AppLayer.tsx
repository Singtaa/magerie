// AppLayer: one layer of the app's stacking order (#1044, styles/appLayers.ts).
//
// A full-size, click-through View at the zIndex APP_LAYERS gives its name: its
// children draw and take clicks above every lower layer and below every higher
// one, whatever their JSX order. Inside a layer, JSX order still decides.
// Native zIndex orders siblings only, so put an AppLayer at the app root (App's
// top level, or a provider around it). Renders nothing without children.

import React from "react"
import { APP_LAYERS } from "../styles"
import type { AppLayerName } from "../styles"
import { View } from "./View"

export interface AppLayerProps {
    name: AppLayerName
    children?: React.ReactNode
}

const FILL = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "box-none" } as const

export function AppLayer({ name, children }: AppLayerProps): React.ReactElement | null {
    if (React.Children.toArray(children).length === 0) return null
    return <View style={[FILL, { zIndex: APP_LAYERS[name] }]}>{children}</View>
}
