import type { BundledBrushAsset } from "./types"
// Shapes and grains that ship in the app package; the Advanced-view pickers
// list these. Keep in sync with the CMakeLists.txt brush-asset copy blocks (mac + windows), the
// release-script payload allowlists ($DefaultShapes in release-windows.ps1 +
// release-steam.ps1 — they re-prune whatever the last test run left in
// build\Release), and the consumers that reference these paths
// (js/src/brush-library/defaults.ts, js/src/brush-simple/categories.ts).
// An asset listed here but missing from ANY of those silently loses its
// texture on installed builds. Where each picture comes from:
// assets/brush-pictures.json.

export const BUNDLED_BRUSH_SHAPES: ReadonlyArray<BundledBrushAsset> = [
    { label: "Brick", path: "assets/brush-shapes/brick-1.png" },
    { label: "Charcoal", path: "assets/brush-shapes/charcoal.jpg" },
    { label: "Acrylic", path: "assets/brush-shapes/acrylic-smear.jpg" },
    { label: "Ink", path: "assets/brush-shapes/ink.jpg" },
    { label: "Medium Hard", path: "assets/brush-shapes/medium-hard.png" },
    { label: "Hard", path: "assets/brush-shapes/hard.png" },
    { label: "Soft", path: "assets/brush-shapes/soft.png" },
    { label: "Ultra Soft", path: "assets/brush-shapes/ultra-soft.png" },
    { label: "Water Blotch", path: "assets/brush-shapes/water-blotch-1.jpg" },
    { label: "Spray", path: "assets/brush-shapes/spray-medium.jpg" },
    { label: "Spray Fine", path: "assets/brush-shapes/spray-fine.jpg" },
    // First-party (assets/mine/shapes, baked by the paint-brush-textures
    // fixture). The Paint category default.
    { label: "Paint Spray", path: "assets/brush-shapes/paint_spray.png" },
]

export const BUNDLED_BRUSH_GRAINS: ReadonlyArray<BundledBrushAsset> = [
    { label: "Paper", path: "assets/brush-grains/paper.png" },
    { label: "Graphite", path: "assets/brush-grains/graphite.jpg" },
    { label: "Chalk", path: "assets/brush-grains/charcoal.jpg" },
    // The Charcoal category default.
    { label: "Charcoal", path: "assets/brush-grains/charcoal_coarse.jpg" },
    // First-party (assets/mine/grains, baked by the paint-brush-textures
    // fixture). The Paint category default.
    { label: "Paint Cloud", path: "assets/brush-grains/paint_cloud.png" },
]

/** The file stem: "medium-hard". */
export function brushAssetStem(path: string | undefined): string | undefined {
    if (!path) return undefined
    return path.split("/").pop()?.replace(/\.[^.]+$/, "")
}
