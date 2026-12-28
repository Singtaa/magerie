// Polygon sides, star points and star depth for the shape tools. A context,
// so the host's left-rail setting reaches the pen overlay without a NodeGraph
// prop (NodeGraph is at its line cap). Unprovided: the defaults.

import React from "react"
import { DEFAULT_SHAPE_OPTIONS, type ShapeOptions } from "../../vector"

export const ShapeOptionsContext = React.createContext<ShapeOptions>(DEFAULT_SHAPE_OPTIONS)
