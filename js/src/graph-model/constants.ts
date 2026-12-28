// Graph element dimensions, in world space.

import type { PortType, PortFamily, PortVisual } from "./types"

// Node Dimensions (world space)

/** THE width for regular (schema-driven generator/filter/blend/value) nodes.
 *  A definition must not set a `width` that repeats it; only special bodies
 *  (Image, Text, Brush, video, code, subgraph, ...) declare their own. Stored
 *  docs keep their serialized node.width. */
export const NODE_WIDTH = 220

export const NODE_HEIGHT = 100

export const MIN_NODE_WIDTH = 140

export const MIN_NODE_HEIGHT = 80

/** Holds a 4K-class image at true texture pixels, since Shift+Alt+F snaps an
 *  image node to its texture size. The cap stops a runaway drag, not
 *  deliberate sizing. */
export const MAX_NODE_WIDTH = 8192

/** See MAX_NODE_WIDTH. */
export const MAX_NODE_HEIGHT = 8192

/** Matches BoardGrid BASE_SPACING. */
export const GRID_SIZE = 20

/** Centre-to-centre distance of the phyllotaxis scatter (computeScatterOffsets)
 *  for files a drop puts into a Frame. Nodes a drop adds to the board land
 *  side by side instead (node-graph/dropLayout.ts). */
export const FILE_DROP_SPACING = 50

/** Per-slot jitter as a fraction of FILE_DROP_SPACING: 0.25 is ±12.5% per
 *  axis, visible without lifting a slot out of the cluster. */
export const FILE_DROP_JITTER_RATIO = 0.25

export function snapToGrid(value: number, gridSize: number = GRID_SIZE): number {
    return Math.round(value / gridSize) * gridSize
}

// Port Dimensions (world space)

export const PORT_SIZE = 14

/** Parameter-aligned ports. */
export const PARAM_PORT_SIZE = 10

export const PORT_SPACING = 24

/** Pad above the ports section: most nodes' title is a pill outside the body. */
export const HEADER_HEIGHT = 12

/** Code-editor nodes (text, shader) keep an in-body header bar for the title
 *  and editor metadata, since the editor fills the rest of the node. */
export const EDITOR_HEADER_HEIGHT = 28

export const PORT_ROW_HEIGHT = 24

export const PORT_SECTION_PADDING = 8

// Interaction

export const RESIZE_HANDLE_SIZE = 14

// Control Heights (for calculating node minimum size)

/** Height of each control type at scale=1, bottom margin included.
 *
 *  CAVEAT: `slider` (and a ranged `number`, the same NodeSliderRow shell),
 *  `gradient`, `curve` and a multiline `text` are font- or schema-dependent,
 *  and the entries here are stale for them. node-graph should call
 *  nodeFactory's `getControlRowHeight(schema)`; this module has no font
 *  metrics. */
export const CONTROL_HEIGHTS: Record<string, number> = {
    slider: 38,    // STALE — see caveat above; NodeSliderRow is ~44.5 on Mac
    select: 34,    // button(26) + marginBottom(8)
    checkbox: 34,  // row(26) + marginBottom(8)
    toggle: 34,    // row(26) + marginBottom(8)
    number: 32,    // bar(24) + marginBottom(8)
    color: 34,     // row(26) + marginBottom(8)
    text: 34,      // row(26) + marginBottom(8)
    stepped: 32,   // row(24) + marginBottom(8)
    button: 40,    // button(32) + marginBottom(8)
    gradient: 110, // STALE: see caveat above (no stop is selected at spawn)
    curve: 106,    // STALE: see caveat above (a hidden label takes no row)
    toneCurve: 176,  // label(18) + canvas(150) + marginBottom(8) — ToneCurveEditor (#508)
}

/** paddingVertical 8, top and bottom. */
export const PARAM_CONTAINER_PADDING = 16

// Visual Styling

/**
 * Colour tells families apart; every type is a circle today. Image and video
 * share one (#1060): a filter fed a video keeps its colour, and a
 * preview that plays a video shows its length instead.
 */
export const PORT_TYPE_VISUALS: Record<PortType, PortVisual> = {
    number:     { family: "numeric",    shape: "circle" },
    vector2:    { family: "numeric",    shape: "circle" },
    vector3:    { family: "numeric",    shape: "circle" },
    vector4:    { family: "numeric",    shape: "circle" },
    color:      { family: "numeric",    shape: "circle" },
    image:      { family: "image",      shape: "circle" },
    imageArray: { family: "frames",     shape: "circle" },
    video:      { family: "image",      shape: "circle" },
    text:       { family: "text",       shape: "circle" },
    renderer2d: { family: "renderer2d", shape: "circle" },
    material:   { family: "material",   shape: "circle" },
    signal:     { family: "signal",     shape: "circle" },
    mesh:       { family: "mesh",       shape: "circle" },
    // 3D's colour. A circle like every type: a diamond means a param input
    // (port review B3); the label, Skeleton, tells it from a mesh.
    skeleton:   { family: "mesh",       shape: "circle" },
    // An Effect node's effect (docs/design/effect-node.md 2): 3D's colour, a
    // circle; its label, Effect, tells it from a mesh and a Skeleton.
    effect:     { family: "mesh",       shape: "circle" },
    // A line over a picture (a road, a river): 2D's colour, drawn geometry.
    path:       { family: "renderer2d", shape: "circle" },
    // A Spreadsheet's cells: the numbers' colour, a circle.
    table:      { family: "numeric",    shape: "circle" },
    any:        { family: "any",        shape: "circle" },
}

/**
 * Themes override these per family.
 */
export const PORT_FAMILY_COLORS: Record<PortFamily, string> = {
    numeric:    "#4aff7f",   // Green
    image:      "#4a9eff",   // Blue (image and video)
    frames:     "#9e4aff",   // Violet (the image array: a Flipbook's Frames)
    text:       "#ff9e4a",   // Orange
    renderer2d: "#22d3ee",   // Cyan (live render boundary)
    material:   "#f472b6",   // Pink (PBR material bundle)
    signal:     "#fde047",   // Yellow (sampled channel over time)
    mesh:       "#f87171",   // Coral (a 3D mesh, docs/design/3d-mesh.md)
    any:        "#888888",   // Gray
}

/**
 * @deprecated Use PORT_FAMILY_COLORS + PORT_TYPE_VISUALS for new code.
 */
export const PORT_COLORS: Record<PortType, string> = Object.fromEntries(
    (Object.keys(PORT_TYPE_VISUALS) as PortType[]).map(type => [
        type,
        PORT_FAMILY_COLORS[PORT_TYPE_VISUALS[type].family],
    ])
) as Record<PortType, string>
