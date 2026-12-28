// Where inside an element a `testId` target points.
//
// Split out of the recorder so it is testable without a take: the recorder
// only registers under MAGERIE_RECORD and renders for minutes, so anything
// pinnable belongs on this side of the line.
//
// WHY a point inside the rect rather than the centre. A `drag` step needs two
// DISTINCT positions, and three of the Handbook clips drag WITHIN one control:
// a slider track (press where the handle already is, pull it across), and the
// tone-curve canvas (press on the curve, pull it into an S). With centre-only
// targets both of those are zero-length drags, which press and release in the
// same spot and change nothing.
//
// Normalized, not pixels: a control's screen size depends on the camera's zoom
// at t, which the shot does not know and must not hardcode.

export interface ScreenRect { x: number; y: number; width: number; height: number }

/** Fractional position inside a rect. `u`/`v` default to the centre, so every
 *  step written before they existed resolves exactly where it used to. */
export function testIdPoint(rect: ScreenRect, t: { u?: number; v?: number }): { x: number; y: number } {
    return {
        x: rect.x + rect.width * (t.u ?? 0.5),
        y: rect.y + rect.height * (t.v ?? 0.5),
    }
}
