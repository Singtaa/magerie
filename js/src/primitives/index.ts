// primitives — the leaf UI elements every other UI module is allowed to use.
//
// These are the thinnest wrappers over the reconciler's native elements: they
// map style props and events, and depend on nothing but `styles` + `reconciler`.
//
// They live OUTSIDE `components/` so that app systems which need to render
// something (notably `tooltip/`) can do so WITHOUT importing `components/`.
// `components/` imports `tooltip/` — a Button wanting a tooltip is a perfectly
// ordinary thing to want — so if `tooltip/` also imported `components/` the two
// would form a module cycle, which `./test.sh`'s DAG gate rejects. Pulling the
// leaves down one level breaks the knot in the correct direction: both layers
// depend on `primitives/`, and neither depends on the other.
//
// `components/` re-exports all four, so `import { View } from "../components"`
// keeps working everywhere and nothing outside this folder had to change.
//
// Keep this module a LEAF. If something here ever needs a theme hook or a
// higher-level widget, it is not a primitive and belongs in `components/`.

export { View } from "./View"
export type { ViewProps } from "./View"
export { Text } from "./Text"
export type { TextProps } from "./Text"
export { BodyText } from "./BodyText"
export { AppLayer } from "./AppLayer"
export type { AppLayerProps } from "./AppLayer"
export type { TextSegment } from "./types"
