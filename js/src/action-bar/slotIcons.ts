// What a command or a tool slot draws in the middle of its cell
// (docs/design/action-bar-2.md, "A cell"): the icon its own control uses
// where it has one, so a slot looks like the button it replays.

/** Icons by command name ("mesh.extrude", "image.flipH"). */
const COMMAND_ICONS: Record<string, string> = {
    "mesh.extrude": "ui-mesh-extrude",
    "mesh.loopCut": "ui-mesh-loop-cut",
    "mesh.bevel": "ui-mesh-bevel",
    "mesh.inset": "ui-mesh-extrude",
    "mesh.unwrap": "ui-mesh-uv",
    "mesh.pack": "ui-mesh-uv",
    "mesh.uvFlip": "ui-mesh-uv",
    "mesh.unstack": "ui-mesh-uv",
    "mesh.markSeam": "ui-mesh-uv",
    "mesh.clearSeam": "ui-mesh-uv",
    "mesh.splitAtLoops": "ui-layers",
    "mesh.symmetrize": "ui-mesh-symmetry",
    "mesh.snapSymmetry": "ui-mesh-symmetry",
    "mesh.mirror": "ui-mesh-symmetry",
    "mesh.shadeSmooth": "ui-mesh-soft",
    "mesh.markSoft": "ui-mesh-soft",
    "mesh.shadeFlat": "ui-mesh-cube",
    "mesh.markHard": "ui-mesh-cube",
    "mesh.subdivide": "ui-mesh-loop-cut",
    "mesh.delete": "ui-trash",
    "mesh.dissolve": "ui-trash",
    "mesh.duplicate": "ui-copy",
    "mesh.flip": "ui-flip-h",
    "board.align": "ui-align-left",
    "board.distribute": "ui-grid",
    "board.tidy": "ui-grid",
    "board.fitRatio": "ui-image",
    "board.realSize": "ui-image",
    "board.toSubgraph": "ui-workflow",
    "image.flipH": "ui-flip-h",
    "image.flipV": "ui-flip-v",
    "image.rotate90": "ui-rotate-cw",
    "image.fill": "ui-droplet",
    "image.resize": "ui-transform",
    "image.crop": "ui-transform",
    "layer.blendMode": "ui-layers",
    "layer.opacity": "ui-layers",
    "layer.duplicate": "ui-layers",
    "layer.mergeDown": "ui-layers",
}

/** Icons by tool id: a board ToolMode, or "paint" in the 3D editor. */
const TOOL_ICONS: Record<string, string> = {
    paint: "ui-paint",
    select: "ui-select",
    move: "ui-move",
    rotate: "ui-rotate-cw",
    scale: "ui-scale",
    joint: "ui-mesh-joint",
    brush: "ui-brush",
    eraser: "ui-eraser",
    smudge: "ui-smudge",
    clone: "ui-clone",
    heal: "ui-heal",
    spot: "ui-spot",
}

/** The icon a command slot draws; a replay glyph for a command with none. */
export function commandIcon(name: string): string {
    return COMMAND_ICONS[name] ?? "ui-repeat"
}

/** The icon a tool slot draws; the brush for a tool with none. */
export function toolIcon(tool: string): string {
    return TOOL_ICONS[tool] ?? "ui-brush"
}
