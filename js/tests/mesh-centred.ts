// The tests written before every primitive rested on the ground
// name a cube's corners about the origin, at +-0.5. They pin the ops,
// not where a new shape sits, so they move the shape back to centre first.
// Where a new shape sits is pinned in mesh-uv.test.tsx.

/** Moves the whole mesh so its bounds are centred on the origin. */
export function centreOnOrigin(meshId: string): void {
    const verts = magerie.mesh!.elements(meshId)!.verts
    const ys = verts.map(v => v.co[1])
    const mid = (Math.min(...ys) + Math.max(...ys)) / 2
    if (mid !== 0) magerie.mesh!.apply(meshId, { op: "transform", translate: [0, -mid, 0] })
}
