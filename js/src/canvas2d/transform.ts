import type { Affine } from "./types"
// Canvas2D's affine (a, b, c, d, e, f), the 3x3 matrix
//
//   | a  c  e |
//   | b  d  f |
//   | 0  0  1 |
//
// on column vectors [x; y; 1], as DOMMatrix / SVGMatrix.

export function identity(): Affine {
    return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
}

export function clone(m: Affine): Affine {
    return { a: m.a, b: m.b, c: m.c, d: m.d, e: m.e, f: m.f }
}

export function isIdentity(m: Affine): boolean {
    return m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1 && m.e === 0 && m.f === 0
}

/** left × right. */
export function multiply(left: Affine, right: Affine): Affine {
    return {
        a: left.a * right.a + left.c * right.b,
        b: left.b * right.a + left.d * right.b,
        c: left.a * right.c + left.c * right.d,
        d: left.b * right.c + left.d * right.d,
        e: left.a * right.e + left.c * right.f + left.e,
        f: left.b * right.e + left.d * right.f + left.f,
    }
}

/** ctx.translate(tx, ty): post-multiplies, on the right. */
export function translate(m: Affine, tx: number, ty: number): Affine {
    return {
        a: m.a, b: m.b, c: m.c, d: m.d,
        e: m.a * tx + m.c * ty + m.e,
        f: m.b * tx + m.d * ty + m.f,
    }
}

/** ctx.scale(sx, sy). */
export function scale(m: Affine, sx: number, sy: number): Affine {
    return {
        a: m.a * sx,
        b: m.b * sx,
        c: m.c * sy,
        d: m.d * sy,
        e: m.e,
        f: m.f,
    }
}

/** ctx.rotate(angle): radians, clockwise with Y down. */
export function rotate(m: Affine, angle: number): Affine {
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    return {
        a: m.a * cos + m.c * sin,
        b: m.b * cos + m.d * sin,
        c: m.c * cos - m.a * sin,
        d: m.d * cos - m.b * sin,
        e: m.e,
        f: m.f,
    }
}

/** ctx.transform(a, b, c, d, e, f). */
export function transform(
    m: Affine,
    a: number, b: number, c: number, d: number, e: number, f: number,
): Affine {
    return multiply(m, { a, b, c, d, e, f })
}

/** ctx.setTransform(a, b, c, d, e, f): replaces the matrix. */
export function setTransform(
    a: number, b: number, c: number, d: number, e: number, f: number,
): Affine {
    return { a, b, c, d, e, f }
}

export function transformPoint(m: Affine, x: number, y: number): { x: number; y: number } {
    return {
        x: m.a * x + m.c * y + m.e,
        y: m.b * x + m.d * y + m.f,
    }
}

/** Null when singular. */
export function invert(m: Affine): Affine | null {
    const det = m.a * m.d - m.b * m.c
    if (det === 0) return null
    const inv = 1 / det
    return {
        a:  m.d * inv,
        b: -m.b * inv,
        c: -m.c * inv,
        d:  m.a * inv,
        e: (m.c * m.f - m.d * m.e) * inv,
        f: (m.b * m.e - m.a * m.f) * inv,
    }
}

/**
 * No rotation or skew: b and c are near zero (a scale may be negative). The
 * epsilon absorbs a rotate-then-rotate-back that should be the identity.
 */
export function isAxisAligned(m: Affine): boolean {
    const eps = 1e-9
    return Math.abs(m.b) < eps && Math.abs(m.c) < eps
}

/**
 * Per-axis scale and rotation for `blitTextureAffine`. Assumes
 * `translate · rotate · scale`, as ctx.translate / rotate / scale build it;
 * a skew does not decompose and gets the X axis's rotation.
 *
 *   scaleX   - |(a, b)|
 *   scaleY   - |(c, d)|, negative when the basis is flipped (det < 0)
 *   rotation - the X axis's angle from horizontal, in radians
 */
export function decomposeRotationScale(m: Affine): { scaleX: number; scaleY: number; rotation: number } {
    const sxMag = Math.hypot(m.a, m.b)
    const syMag = Math.hypot(m.c, m.d)
    const rotation = Math.atan2(m.b, m.a)
    const det = m.a * m.d - m.b * m.c
    const scaleY = det < 0 ? -syMag : syMag
    return { scaleX: sxMag, scaleY, rotation }
}
