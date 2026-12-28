// CPU signed distance functions, after Inigo Quilez's 2D SDF library
// (https://iquilezles.org/articles/distfunctions2d/).

// Points are centred in [-1, 1]; negative inside, positive outside.

export function sdCircle(px: number, py: number, r: number): number {
    return Math.sqrt(px * px + py * py) - r
}

export function sdBox(px: number, py: number, bx: number, by: number): number {
    const dx = Math.abs(px) - bx
    const dy = Math.abs(py) - by
    const outsideDist = Math.sqrt(Math.max(dx, 0) ** 2 + Math.max(dy, 0) ** 2)
    const insideDist = Math.min(Math.max(dx, dy), 0)
    return outsideDist + insideDist
}

export function sdRoundedBox(px: number, py: number, bx: number, by: number, r: number): number {
    const cr = Math.min(r, Math.min(bx, by))
    const dx = Math.abs(px) - bx + cr
    const dy = Math.abs(py) - by + cr
    const outsideDist = Math.sqrt(Math.max(dx, 0) ** 2 + Math.max(dy, 0) ** 2)
    const insideDist = Math.min(Math.max(dx, dy), 0)
    return outsideDist + insideDist - cr
}

export function sdEllipse(px: number, py: number, abx: number, aby: number): number {
    // Matches the GPU implementation. The near-circular case avoids a division
    // by zero.
    const ratio = Math.abs(abx - aby) / Math.max(abx, aby, 1e-10)
    if (ratio < 0.001) {
        const r = (abx + aby) / 2
        return Math.sqrt(px * px + py * py) - r
    }

    let pax = Math.abs(px), pay = Math.abs(py)
    let ax = abx, ay = aby
    if (pax > pay) {
        const t = pax; pax = pay; pay = t
        const ta = ax; ax = ay; ay = ta
    }
    const l = ay * ay - ax * ax
    const m = ax * pax / l
    const m2 = m * m
    const n = ay * pay / l
    const n2 = n * n
    const c = (m2 + n2 - 1) / 3
    const c3 = c * c * c
    const q = c3 + m2 * n2 * 2
    const d = c3 + m2 * n2
    const g = m + m * n2
    let co: number
    if (d < 0) {
        const h = Math.acos(q / c3) / 3
        const s = Math.cos(h)
        const t = Math.sin(h) * Math.sqrt(3)
        const rx = Math.sqrt(-c * (s + t + 2) + m2)
        const ry = Math.sqrt(-c * (s - t + 2) + m2)
        co = (ry + Math.sign(l) * rx + Math.abs(g) / (rx * ry) - m) / 2
    } else {
        const h = 2 * m * n * Math.sqrt(d)
        const s = Math.sign(q + h) * Math.pow(Math.abs(q + h), 1 / 3)
        const u = Math.sign(q - h) * Math.pow(Math.abs(q - h), 1 / 3)
        const rx = -s - u - c * 4 + 2 * m2
        const ry = (s - u) * Math.sqrt(3)
        const rm = Math.sqrt(rx * rx + ry * ry)
        co = (ry / Math.sqrt(rm - rx) + 2 * g / rm - m) / 2
    }
    co = Math.max(0, Math.min(1, co))
    const rx = ax * co
    const ry = ay * Math.sqrt(1 - co * co)
    return Math.sqrt((rx - pax) ** 2 + (ry - pay) ** 2) * Math.sign(pay - ry)
}

function sdCapsule(px: number, py: number, length: number, radius: number): number {
    // Horizontal, centred; length is between the end circle centres.
    const halfLen = length * 0.5
    const qx = Math.abs(px) - Math.max(0, halfLen)
    return Math.sqrt(Math.max(0, qx) ** 2 + py * py) - radius
}

export function sdRhombus(px: number, py: number, bx: number, by: number): number {
    const qx = Math.abs(px), qy = Math.abs(py)
    const h = Math.max(-1, Math.min(1, (-2 * (qx * bx + qy * by) + bx * bx + by * by) / (bx * bx + by * by)))
    const dx = qx - 0.5 * bx * (1 - h)
    const dy = qy - 0.5 * by * (1 + h)
    const d = Math.sqrt(dx * dx + dy * dy)
    return d * Math.sign(qx * by + qy * bx - bx * by)
}

function sdTrapezoid(px: number, py: number, r1: number, r2: number, he: number): number {
    // r1 = half-width at bottom, r2 = half-width at top, he = half-height
    const k1x = r2, k1y = he
    const k2x = r2 - r1, k2y = 2 * he
    const qx = Math.abs(px)
    const qy = py
    const cax = qx - Math.min(qx, qy < 0 ? r1 : r2)
    const cay = Math.abs(qy) - he
    const k2Dot = k2x * k2x + k2y * k2y
    const sbx = qx - r1, sby = qy + he
    const t = Math.max(0, Math.min(1, (sbx * k2x + sby * k2y) / k2Dot))
    const cbx = sbx - k2x * t, cby = sby - k2y * t
    const s = (cbx < 0 && cay < 0) ? -1 : 1
    return s * Math.sqrt(Math.min(cax * cax + cay * cay, cbx * cbx + cby * cby))
}

function sdParallelogram(px: number, py: number, wi: number, he: number, sk: number): number {
    // wi = half-width, he = half-height, sk = skew
    const ex = sk, ey = he
    let qx = (py < 0) ? -px : px
    const qy = Math.abs(py)
    const wx = qx - wi, wy = qy - he
    const dx = Math.max(wx, wy)
    const d = (ex * ey - (qx - wi) * ey - (qy - he) * ex) / Math.sqrt(ex * ex + ey * ey)
    const dd = Math.max(dx, d)
    if (dd < 0) return dd
    if (wx > 0 || wy > 0) {
        return Math.sqrt(Math.max(0, wx) ** 2 + Math.max(0, wy) ** 2)
    }
    return dd
}

export function sdEquilateralTriangle(px: number, py: number, r: number): number {
    const k = Math.sqrt(3)
    let qx = Math.abs(px) - r
    let qy = py + r / k
    if (qx + k * qy > 0) {
        const nx = (qx - k * qy) / 2
        const ny = (-k * qx - qy) / 2
        qx = nx
        qy = ny
    }
    qx -= Math.max(-2 * r, Math.min(0, qx))
    return -Math.sqrt(qx * qx + qy * qy) * Math.sign(qy)
}

export function sdIsoscelesTriangle(px: number, py: number, w: number, h: number): number {
    const qx = Math.abs(px)
    const qy = py + h * 0.5
    const hw = w * 0.5
    const a0x = hw, a0y = 0
    const a1x = -hw, a1y = h
    const dot0 = (qx - a0x) * (-a1x + a0x) + (qy - a0y) * (-a1y + a0y)
    const len0 = (-a1x + a0x) ** 2 + (-a1y + a0y) ** 2
    const t0 = Math.max(0, Math.min(1, dot0 / len0))
    const cx = a0x + (-a1x + a0x) * t0 - qx
    const cy = a0y + (-a1y + a0y) * t0 - qy
    const bx = Math.max(-hw, Math.min(hw, qx)) - qx
    const by = -qy
    const d1 = cx * cx + cy * cy
    const d2 = bx * bx + by * by
    const s = Math.max(-(qy * hw - qx * h), qy) < 0 ? -1 : 1
    return s * Math.sqrt(Math.min(d1, d2))
}

export function sdPentagon(px: number, py: number, r: number): number {
    // k-vector folding
    const kx = 0.809016994, ky = 0.587785252, kz = 0.726542528
    let qx = Math.abs(px), qy = py
    const dot1 = Math.min((-kx) * qx + ky * qy, 0)
    qx -= 2 * dot1 * (-kx)
    qy -= 2 * dot1 * ky
    const dot2 = Math.min(kx * qx + ky * qy, 0)
    qx -= 2 * dot2 * kx
    qy -= 2 * dot2 * ky
    qx -= Math.max(-r * kz, Math.min(r * kz, qx))
    qy -= r
    return Math.sqrt(qx * qx + qy * qy) * Math.sign(qy)
}

export function sdHexagon(px: number, py: number, r: number): number {
    // k-vector folding
    const kx = -0.866025404, ky = 0.5, kz = 0.577350269
    let qx = Math.abs(px), qy = Math.abs(py)
    const dot = Math.min(kx * qx + ky * qy, 0)
    qx -= 2 * dot * kx
    qy -= 2 * dot * ky
    qx -= Math.max(-kz * r, Math.min(kz * r, qx))
    qy -= r
    return Math.sqrt(qx * qx + qy * qy) * Math.sign(qy)
}

export function sdOctagon(px: number, py: number, r: number): number {
    // k-vector folding
    const kx = -0.9238795325, ky = 0.3826834323, kz = 0.4142135623
    let qx = Math.abs(px), qy = Math.abs(py)
    const dot1 = Math.min(kx * qx + ky * qy, 0)
    qx -= 2 * dot1 * kx
    qy -= 2 * dot1 * ky
    const dot2 = Math.min((-kx) * qx + ky * qy, 0)
    qx -= 2 * dot2 * (-kx)
    qy -= 2 * dot2 * ky
    qx -= Math.max(-kz * r, Math.min(kz * r, qx))
    qy -= r
    return Math.sqrt(qx * qx + qy * qy) * Math.sign(qy)
}

export function sdPie(px: number, py: number, angle: number, r: number): number {
    if (angle <= 0.001) {
        // ~0: nothing visible.
        return Math.sqrt(px * px + py * py) + r
    }
    if (angle >= Math.PI * 2 - 0.001) {
        // ~360: full circle.
        return Math.sqrt(px * px + py * py) - r
    }
    const halfAngle = angle * 0.5
    const sinA = Math.sin(halfAngle)
    const cosA = Math.cos(halfAngle)
    const dist = Math.sqrt(px * px + py * py)
    const qx = Math.abs(px)
    const qy = py
    const l = dist - r
    const dot = qx * sinA + qy * cosA
    const m = Math.max(0, Math.min(r, dot))
    const cx = qx - sinA * m
    const cy = qy - cosA * m
    const edgeDist = Math.sqrt(cx * cx + cy * cy)
    return Math.max(l, edgeDist * Math.sign(cosA * qx - sinA * qy))
}

// Pie, Arc and Ring sweep `angle` radians centred on +y, here and in the
// Metal / HLSL twins (sdArc_f, sdRing_f).

export function sdArc(px: number, py: number, angle: number, r: number, thickness: number): number {
    // The band inside the wedge, round caps at both ends.
    const halfAngle = angle * 0.5
    const sinA = Math.sin(halfAngle)
    const cosA = Math.cos(halfAngle)
    const qx = Math.abs(px)
    const qy = py
    if (cosA * qx > sinA * qy) {
        return Math.sqrt((qx - sinA * r) ** 2 + (qy - cosA * r) ** 2) - thickness * 0.5
    }
    return Math.abs(Math.sqrt(qx * qx + qy * qy) - r) - thickness * 0.5
}

export function sdRing(px: number, py: number, angle: number, r: number, thickness: number): number {
    // The annulus cut flat to the wedge (no caps).
    const dist = Math.sqrt(px * px + py * py)
    const ringDist = Math.abs(dist - r) - thickness * 0.5
    if (angle >= Math.PI * 2) return ringDist
    if (angle <= 0.001) return dist + r
    const halfAngle = angle * 0.5
    const sinA = Math.sin(halfAngle)
    const cosA = Math.cos(halfAngle)
    const qx = Math.abs(px)
    const qy = py
    return Math.max(ringDist, cosA * qx - sinA * qy)
}

export function sdHeart(px: number, py: number, r: number): number {
    // Scaled by r.
    const qx = Math.abs(px / r)
    const qy = -py / r + 0.5  // centre the heart

    if (qy + qx > 1.0) {
        const dx = qx - 0.25
        const dy = qy - 0.75
        return (Math.sqrt(dx * dx + dy * dy) - Math.SQRT2 / 4) * r
    }
    const d1x = qx
    const d1y = qy - 1.0
    const dot1 = d1x * d1x + d1y * d1y
    const m = Math.max(qx + qy, 0) * 0.5
    const d2x = qx - m
    const d2y = qy - m
    const dot2 = d2x * d2x + d2y * d2y
    return Math.sqrt(Math.min(dot1, dot2)) * Math.sign(qx - qy) * r
}

export function sdCross(px: number, py: number, b: number, h: number, r: number): number {
    // b = arm width, h = arm length, r = corner radius
    let qx = Math.abs(px), qy = Math.abs(py)
    if (qy > qx) { const t = qx; qx = qy; qy = t }
    const dx = qx - h, dy = qy - b
    const k = Math.max(dy, dx)
    let wx: number, wy: number
    if (k > 0) {
        wx = Math.max(dx, 0)
        wy = Math.max(dy, 0)
    } else {
        wx = b - qx
        wy = -k
    }
    const d = Math.sign(k) * Math.sqrt(wx * wx + wy * wy)
    return d - r
}

export function sdMoon(px: number, py: number, d: number, ra: number, rb: number): number {
    // d = distance between circles, ra = outer radius, rb = inner radius
    const qx = px
    const qy = Math.abs(py)
    const a = (ra * ra - rb * rb + d * d) / (2 * d)
    const b = Math.sqrt(Math.max(ra * ra - a * a, 0))
    if (d * (qx * b - qy * a) > d * d * Math.max(b - qy, 0)) {
        return Math.sqrt((qx - a) ** 2 + (qy - b) ** 2)
    }
    return Math.max(
        Math.sqrt(qx * qx + qy * qy) - ra,
        -(Math.sqrt((qx - d) ** 2 + qy * qy) - rb)
    )
}

export function sdEgg(px: number, py: number, he: number, ra: number, rb: number, bu: number): number {
    // he = height, ra = bottom radius, rb = top radius, bu = bulge
    const r = 0.5 * (he + ra + rb) / bu
    const da = r - ra
    const db = r - rb
    const y = (db * db - da * da - he * he) / (2 * he)
    const x = Math.sqrt(Math.max(0, da * da - y * y))

    // Negate py so the pointy end is at the top.
    const qx = Math.abs(px)
    const qy = -py
    const k = qy * x - qx * y
    if (k > 0 && k < he * (qx + x)) {
        const dx = qx + x
        const dy = qy + y
        return Math.sqrt(dx * dx + dy * dy) - r
    }
    const d1 = Math.sqrt(qx * qx + qy * qy) - ra
    const d2 = Math.sqrt(qx * qx + (qy - he) * (qy - he)) - rb
    return Math.min(d1, d2)
}

export function sdVesica(px: number, py: number, w: number, h: number): number {
    // IQ's vesica: its tips on x at w, h its half-thickness. Its arcs pass a
    // half-circle when h > w, which drew two round lobes with a gap between
    // them, so a taller one is the same lens stood on end.
    if (h > w) [px, py, w, h] = [py, px, h, w]
    const d = 0.5 * (w * w - h * h) / h
    const qx = Math.abs(px)
    const qy = Math.abs(py)
    if (w * qy < d * (qx - w)) {
        // c.yx = (w, 0), c.z = 0
        return Math.sqrt((qx - w) ** 2 + qy ** 2)
    }
    // c.yx = (0, -d), c.z = d+h
    return Math.sqrt(qx ** 2 + (qy + d) ** 2) - (d + h)
}

export const SHAPE_TYPES = [
    "circle", "box", "roundedBox", "ellipse", "capsule",
    "trapezoid", "parallelogram", "equilateralTriangle",
    "pentagon", "hexagon", "octagon",
    "pie", "arc", "ring", "heart",
    "cross", "moon", "egg", "vesica",
] as const

export type SDFShapeType = typeof SHAPE_TYPES[number]

export const SHAPE_TYPE_MAP: Record<string, number> = {}
SHAPE_TYPES.forEach((s, i) => { SHAPE_TYPE_MAP[s] = i })

/** px, py: centred [-1,1], already scaled by `size`. paramA-D: per shape
 *  (packShapeParams). */
export function evaluateSDF(
    shapeType: number,
    px: number, py: number,
    paramA: number, paramB: number, paramC: number, paramD: number
): number {
    switch (shapeType) {
        case 0:  return sdCircle(px, py, paramA)
        case 1:  return sdBox(px, py, paramA, paramB)
        case 2:  return sdRoundedBox(px, py, paramA, paramB, paramC)
        case 3:  return sdEllipse(px, py, paramA, paramB)
        case 4:  return sdCapsule(px, py, paramA, paramB)
        case 5:  return sdTrapezoid(px, py, paramA, paramB, paramC)
        case 6:  return sdParallelogram(px, py, paramA, paramB, paramC)
        case 7:  return sdEquilateralTriangle(px, py, paramA)
        case 8:  return sdPentagon(px, py, paramA)
        case 9:  return sdHexagon(px, py, paramA)
        case 10: return sdOctagon(px, py, paramA)
        case 11: return sdPie(px, py, paramA, paramB)
        case 12: return sdArc(px, py, paramA, paramB, paramC)
        case 13: return sdRing(px, py, paramA, paramB, paramC)
        case 14: return sdHeart(px, py, paramA)
        case 15: return sdCross(px, py, paramA, paramB, paramC)
        case 16: return sdMoon(px, py, paramA, paramB, paramC)
        case 17: return sdEgg(px, py, paramA, paramB, paramC, paramD)
        case 18: return sdVesica(px, py, paramA, paramB)
        default: return sdCircle(px, py, paramA)
    }
}

export function packShapeParams(
    shape: string,
    params: { shapeWidth: number; shapeHeight: number; capsuleLength: number; capsuleThickness: number; cornerRadius: number; angle: number; thickness: number; eggHeight: number; eggBottomRadius: number; eggTopRadius: number; eggBulge: number; moonDistance: number; moonOuterRadius: number; moonInnerRadius: number; vesicaWidth: number; vesicaHeight: number; size: number }
): [number, number, number, number] {
    const s = params.size
    const w = params.shapeWidth * s
    const h = params.shapeHeight * s
    const cr = params.cornerRadius * s
    const r = s * 0.5
    const angleRad = params.angle * Math.PI / 180
    const t = params.thickness * s
    const capLen = params.capsuleLength * s
    const capThick = params.capsuleThickness * s

    switch (shape) {
        case "circle":              return [r, 0, 0, 0]
        case "box":                 return [w * 0.5, h * 0.5, 0, 0]
        case "roundedBox":          return [w * 0.5, h * 0.5, cr, 0]
        case "ellipse":             return [w * 0.5, h * 0.5, 0, 0]
        // A = length between centres, B = radius
        case "capsule":             return [Math.max(0, capLen - capThick), capThick * 0.5, 0, 0]
        // A = r1 (half-width bottom), B = r2 (half-width top), C = he (half-height)
        case "trapezoid":           return [w * 0.5, w * 0.3, h * 0.5, 0]
        // A = wi (half-width), B = he (half-height), C = sk (skew)
        case "parallelogram":       return [w * 0.5, h * 0.5, w * 0.2, 0]
        case "equilateralTriangle": return [r, 0, 0, 0]
        case "pentagon":            return [r, 0, 0, 0]
        case "hexagon":             return [r, 0, 0, 0]
        case "octagon":             return [r, 0, 0, 0]
        case "pie":                 return [angleRad, r, 0, 0]
        case "arc":                 return [angleRad, r, t, 0]
        case "ring":                return [angleRad, r, t, 0]
        case "heart":               return [r, 0, 0, 0]
        // A = b (arm width), B = h (arm length), C = r (corner radius)
        case "cross":               return [w * 0.15, h * 0.5, cr, 0]
        case "moon":                return [params.moonDistance * s, params.moonOuterRadius * s, params.moonInnerRadius * s, 0]
        case "egg":                 return [params.eggHeight * s, params.eggBottomRadius * s, params.eggTopRadius * s, params.eggBulge]
        case "vesica":              return [params.vesicaWidth * s, params.vesicaHeight * s, 0, 0]
        default:                    return [r, 0, 0, 0]
    }
}

