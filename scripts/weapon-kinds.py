"""The Weapon part's kinds (src/core/mesh/parts/WeaponKinds.inc): a greatsword,
a ladle, a wand, a spellbook, a shield, a sword, a dagger, a staff and a
bow, each built here in its held frame and written as a table the native
build reads.

The held frame (a game's held-prop contract): metres, the origin the centre of the fist that holds it, +Y along the
handle to the working end, +Z the striking side (a blade's edge, a ladle's
open bowl, a book's front cover, a shield's face, a bow's back). The painted look: big
readable shapes, few faces; bevels, trim and grain are painted, not modelled.

Per point the table holds its place, the centre Width scales it about (and
how much: 0 not at all), what Length moves it by, and its grip share (how
much Grip thickens it across, about the Y axis: the handle in the fist, set
by place from the kind's grip span, so pieces meeting at a ring move alike): a point with `l` 1
moves by (ly - pivot) * (Length - 1) along Y, so a stretching point (ly its
own y) scales from the kind's pivot and a rigid piece (every point's ly its
foot's y) rides the end of what stretches under it. Per face its corners (3
or 4) and a UV a corner into the kind's own picture; the picture's rects are
in art/weapons/layout.json, which art/weapons/scripts/paint.py paints into.

    python scripts/weapon-kinds.py            # checks, prints each kind's size
    python scripts/weapon-kinds.py --write    # writes WeaponKinds.inc and layout.json
"""
import json
import math
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INC = os.path.join(ROOT, "src", "core", "mesh", "parts", "WeaponKinds.inc")
LAYOUT = os.path.join(ROOT, "art", "weapons", "layout.json")


def sub(a, b):
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]


def cross(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


class Kind:
    """One kind: points (place, Width centre and share, Length's ly and
    flag), faces (corners, a UV each), its picture's size and rects."""

    def __init__(self, name, pivot, size):
        self.name, self.pivot, self.size = name, pivot, size
        self.points, self.faces, self.rects = [], [], {}

    def rect(self, key, x0, y0, x1, y1):
        """A rect of the picture in pixels, top left first (y down)."""
        self.rects[key] = [x0, y0, x1, y1]

    def uv(self, key, s, t):
        """(s, t) in 0..1 of rect `key` (s across, t up) as the mesh's UV
        (v 1 the picture's top)."""
        x0, y0, x1, y1 = self.rects[key]
        w, h = self.size
        return [(x0 + s * (x1 - x0)) / w, 1 - (y1 - t * (y1 - y0)) / h]

    def point(self, p, centre=None, w=0.0, ly=None, l=0):
        centre = centre if centre is not None else [0.0, p[1], 0.0]
        self.points.append([p[0], p[1], p[2], centre[0], centre[1], centre[2], w, p[1] if ly is None else ly, l, 0.0])
        return len(self.points) - 1

    def grip(self, y0, y1, band, rmax):
        """Each point's grip share by its place: 1 on the handle from y0 to
        y1, falling to 0 over `band` beyond each end (0: a hard end, where
        a pommel or guard starts), and only within `rmax` of the Y axis (a
        guard's arms, a pommel's wheel and a blade stay as they are)."""
        for p in self.points:
            if math.hypot(p[0], p[2]) > rmax + 1e-9:
                continue
            out = max(y0 - p[1], p[1] - y1, 0.0)
            p[9] = 1.0 if out <= 1e-9 else (max(0.0, 1.0 - out / band) if band > 0 else 0.0)

    def face(self, corners, uvs, inside):
        """A face wound to face away from `inside` (a point, or a function
        of the face's centre giving one); flipped when it does not."""
        ps = [self.points[c][:3] for c in corners]
        n = [0.0, 0.0, 0.0]
        for i in range(len(ps)):
            a, b = ps[i], ps[(i + 1) % len(ps)]
            n[0] += (a[1] - b[1]) * (a[2] + b[2])
            n[1] += (a[2] - b[2]) * (a[0] + b[0])
            n[2] += (a[0] - b[0]) * (a[1] + b[1])
        c = [sum(p[k] for p in ps) / len(ps) for k in range(3)]
        r = inside(c) if callable(inside) else inside
        if dot(n, sub(c, r)) < 0:
            corners, uvs = corners[::-1], uvs[::-1]
        self.faces.append((list(corners), [list(u) for u in uvs]))

    def tris(self):
        return sum(len(c) - 2 for c, _ in self.faces)


def ring(cx, y, cz, rx, rz, n, start=0.0):
    """n points round a ring square to Y at height y, from +Z toward +X."""
    return [[cx + rx * math.sin(start + 2 * math.pi * j / n), y, cz + rz * math.cos(start + 2 * math.pi * j / n)] for j in range(n)]


def tube(k, rings, key, inside, centre=None, w=0.0, ly=None, l=0, cap_lo=None, cap_hi=None, cap_key=None):
    """Quads between rings of equal count, closed round; u round each ring
    (its own seam column), t along by height. `cap_lo` / `cap_hi`: a point
    to fan the first / last ring to (None leaves it open)."""
    n = len(rings[0])
    ys = [r[0][1] for r in rings]
    y0, y1 = min(ys + ([cap_lo[1]] if cap_lo else []) + ([cap_hi[1]] if cap_hi else [])), max(ys + ([cap_lo[1]] if cap_lo else []) + ([cap_hi[1]] if cap_hi else []))
    span = (y1 - y0) or 1.0
    ids = []
    for r in rings:
        row = []
        for p in r:
            row.append(k.point(p, centre(p) if callable(centre) else centre, w, ly(p) if callable(ly) else ly, l(p) if callable(l) else l))
        ids.append(row)
    for i in range(len(rings) - 1):
        for j in range(n):
            a, b = j, (j + 1) % n
            sa, sb = j / n, (j + 1) / n
            ta, tb = (rings[i][0][1] - y0) / span, (rings[i + 1][0][1] - y0) / span
            k.face([ids[i][a], ids[i][b], ids[i + 1][b], ids[i + 1][a]],
                   [k.uv(key, sa, ta), k.uv(key, sb, ta), k.uv(key, sb, tb), k.uv(key, sa, tb)], inside)
    for cap, row, at in ((cap_lo, ids[0], rings[0]), (cap_hi, ids[-1], rings[-1])):
        if cap is None:
            continue
        tip = k.point(cap, centre(cap) if callable(centre) else centre, w, ly(cap) if callable(ly) else ly, l(cap) if callable(l) else l)
        t_ring, t_tip = (at[0][1] - y0) / span, (cap[1] - y0) / span
        for j in range(n):
            a, b = j, (j + 1) % n
            ck = cap_key or key
            k.face([row[a], row[b], tip], [k.uv(ck, j / n, t_ring), k.uv(ck, (j + 1) / n, t_ring), k.uv(ck, (j + 0.5) / n, t_tip)], inside)
    return ids


def box(k, lo, hi, key, centre=None, w=0.0, ly=None, l=0):
    """An axis box, each face projected flat into rect `key` by its two
    widest axes."""
    x0, y0, z0 = lo
    x1, y1, z1 = hi
    c = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2]
    v = {}
    for i, x in enumerate((x0, x1)):
        for j, y in enumerate((y0, y1)):
            for m, z in enumerate((z0, z1)):
                v[(i, j, m)] = k.point([x, y, z], centre, w, ly, l)
    quads = [
        [(0, 0, 0), (0, 1, 0), (0, 1, 1), (0, 0, 1)], [(1, 0, 0), (1, 0, 1), (1, 1, 1), (1, 1, 0)],
        [(0, 0, 0), (0, 0, 1), (1, 0, 1), (1, 0, 0)], [(0, 1, 0), (1, 1, 0), (1, 1, 1), (0, 1, 1)],
        [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)], [(0, 0, 1), (0, 1, 1), (1, 1, 1), (1, 0, 1)],
    ]
    ext = [x1 - x0, y1 - y0, z1 - z0]
    for q in quads:
        ps = [k.points[v[t]][:3] for t in q]
        fixed = [a for a in range(3) if all(abs(p[a] - ps[0][a]) < 1e-9 for p in ps)][0]
        a, b = [x for x in range(3) if x != fixed]
        if ext[a] < ext[b]:
            a, b = b, a
        uvs = [k.uv(key, (p[a] - lo[a]) / (ext[a] or 1), (p[b] - lo[b]) / (ext[b] or 1)) for p in ps]
        k.face([v[t] for t in q], uvs, c)


# The greatsword: a long straight blade, a wide guard, a grip for two fists
# (0.18 m below the fist under the guard) and a round pommel. 1.27 m.

def greatsword():
    k = Kind("greatsword", 0.095, (128, 256))
    k.rect("blade", 0, 0, 64, 256)
    k.rect("guard", 64, 0, 128, 48)
    k.rect("grip", 64, 48, 96, 208)
    k.rect("pommel", 96, 48, 128, 112)
    base, tip = 0.095, 1.035
    W = 0.065
    # The blade: a diamond section (the edges at +-Z, the ridge at +-X),
    # every face projected flat on (z, y): both flats share the picture.
    sec = [(0.095, 0.065, 0.012), (0.30, 0.063, 0.012), (0.82, 0.055, 0.010), (0.965, 0.036, 0.008)]
    rows = []
    for y, w, t in sec:
        rows.append([k.point(p, [0, y, 0], 1.0, y, 1) for p in ([0, y, w], [t, y, 0], [0, y, -w], [-t, y, 0])])
    top = k.point([0, tip, 0], [0, tip, 0], 1.0, tip, 1)

    def buv(i):
        p = k.points[i]
        return k.uv("blade", (p[2] + W) / (2 * W), (p[1] - base) / (tip - base))

    axis = lambda c: [0, c[1], 0]
    for i in range(len(rows) - 1):
        for j in range(4):
            a, b = j, (j + 1) % 4
            q = [rows[i][a], rows[i][b], rows[i + 1][b], rows[i + 1][a]]
            k.face(q, [buv(x) for x in q], axis)
    for j in range(4):
        t3 = [rows[-1][j], rows[-1][(j + 1) % 4], top]
        k.face(t3, [buv(x) for x in t3], axis)
    # The guard: a bar across the blade's root, its ends narrower.
    gr = []
    for z, hy, hx in ((-0.170, 0.016, 0.020), (-0.045, 0.023, 0.028), (0.045, 0.023, 0.028), (0.170, 0.016, 0.020)):
        cy = 0.0725
        gr.append([[hx, cy - hy, z], [hx, cy + hy, z], [-hx, cy + hy, z], [-hx, cy - hy, z]])
    ids = [[k.point(p) for p in r] for r in gr]

    def guv(x, broad):
        """Flat on (z, y) for the broad faces, (z, x) for the top and bottom."""
        p = k.points[x]
        return k.uv("guard", (p[2] + 0.17) / 0.34, (p[1] - 0.049) / 0.047 if broad else 0.5 + p[0] / 0.06)

    for i in range(3):
        for j in range(4):
            a, b = j, (j + 1) % 4
            q = [ids[i][a], ids[i][b], ids[i + 1][b], ids[i + 1][a]]
            k.face(q, [guv(x, j % 2 == 0) for x in q], [0, 0.0725, (gr[i][0][2] + gr[i + 1][0][2]) / 2])
    for r in (ids[0], ids[-1]):
        k.face(r, [guv(x, True) for x in r], [0, 0.0725, 0])
    # The grip: an oval tube under the guard, wider at its middle.
    tube(k, [ring(0, y, 0, rx, rz, 8) for y, rx, rz in ((0.050, 0.015, 0.017), (-0.06, 0.017, 0.019), (-0.18, 0.015, 0.017))],
         "grip", lambda c: [0, c[1], 0])
    # The pommel: a squashed ball under the grip.
    tube(k, [ring(0, y, 0, r, r, 8) for y, r in ((-0.180, 0.016), (-0.188, 0.030), (-0.222, 0.030), (-0.233, 0.015))],
         "pommel", [0, -0.206, 0], cap_lo=[0, -0.238, 0])
    k.grip(-0.18, 0.05, 0.0, 0.022)
    return k


# The ladle: a kitchen ladle used as a club. A flat handle, the bowl at its
# end opening toward +Z. 0.50 m.

def ladle():
    k = Kind("ladle", 0.0, (128, 256))
    k.rect("handle", 0, 0, 32, 256)
    k.rect("outside", 32, 0, 128, 96)
    k.rect("inside", 32, 96, 128, 192)
    k.rect("end", 32, 192, 64, 224)
    R, yc, foot = 0.062, 0.268, 0.206
    # The handle: flat (wide across X, thin in Z), a little wider at its butt.
    rows = [(-0.170, 0.016, 0.006), (-0.140, 0.013, 0.006), (0.0, 0.011, 0.006), (0.150, 0.010, 0.006), (foot, 0.011, 0.007)]
    rings = [ring(0, y, 0, rx, rz, 8) for y, rx, rz in rows]
    tube(k, rings, "handle", lambda c: [0, c[1], 0], ly=lambda p: max(p[1], 0.0), l=lambda p: 1 if p[1] > 0 else 0,
         cap_lo=[0, -0.176, 0], cap_key="end")
    # The bowl: a shell, outside and inside, round about (0, yc, 0), its rim
    # in z 0, deep toward -Z; rigid on the handle's end.
    n, depth = 12, 0.85
    centre = [0, yc, 0]

    def shell(r):
        rs = []
        for phi in (0, 35, 65):
            a = math.radians(phi)
            rs.append([[r * math.cos(a) * math.sin(2 * math.pi * j / n), yc + r * math.cos(a) * math.cos(2 * math.pi * j / n), -depth * r * math.sin(a)] for j in range(n)])
        return rs, [0, yc, -depth * r]

    def flat(key, p, r):
        return k.uv(key, 0.5 + p[0] / (2 * r), 0.5 + (p[1] - yc) / (2 * r))

    for r, key, out in ((R, "outside", True), (R - 0.006, "inside", False)):
        rs, pole = shell(r)
        ids = [[k.point(p, centre, 1.0, foot, 1) for p in row] for row in rs]
        pid = k.point(pole, centre, 1.0, foot, 1)
        # Outside faces away from the centre; inside toward the opening.
        ins = centre if out else (lambda c: [2 * c[0], 2 * c[1] - yc, 2 * c[2]])
        for i in range(len(rs) - 1):
            for j in range(n):
                a, b = j, (j + 1) % n
                q = [ids[i][a], ids[i][b], ids[i + 1][b], ids[i + 1][a]]
                k.face(q, [flat(key, k.points[x], R) for x in q], ins)
        for j in range(n):
            t3 = [ids[-1][j], ids[-1][(j + 1) % n], pid]
            k.face(t3, [flat(key, k.points[x], R) for x in t3], ins)
        if out:
            outer = ids[0]
        else:
            inner = ids[0]
    k.grip(-0.176, 0.206, 0.0, 0.02)
    # The rim between them, facing the opening.
    for j in range(n):
        a, b = j, (j + 1) % n
        q = [outer[a], outer[b], inner[b], inner[a]]
        k.face(q, [flat("outside", k.points[x], R) for x in q], [0, yc, -0.2])
    return k


# The wand: a tapered shaft, a knob at its butt, a collar and a gem at its
# tip. 0.43 m.

def wand():
    k = Kind("wand", 0.0, (64, 256))
    k.rect("shaft", 0, 0, 32, 256)
    k.rect("knob", 32, 0, 64, 48)
    k.rect("collar", 32, 48, 64, 96)
    k.rect("gem", 32, 96, 64, 192)
    top = 0.235
    stretch = dict(ly=lambda p: max(p[1], 0.0), l=lambda p: 1 if p[1] > 0 else 0)
    tube(k, [ring(0, y, 0, r, r, 6) for y, r in ((-0.080, 0.012), (0.0, 0.011), (0.12, 0.0095), (top, 0.008))],
         "shaft", lambda c: [0, c[1], 0], centre=lambda p: [0, p[1], 0], w=1.0, **stretch)
    tube(k, [ring(0, y, 0, r, r, 6) for y, r in ((-0.080, 0.012), (-0.086, 0.017), (-0.100, 0.016))],
         "knob", [0, -0.09, 0], centre=lambda p: [0, p[1], 0], w=1.0, cap_lo=[0, -0.110, 0])
    rigid = dict(ly=top, l=1)
    tube(k, [ring(0, y, 0, r, r, 6) for y, r in ((0.228, 0.010), (0.236, 0.015), (0.248, 0.015), (0.254, 0.010))],
         "collar", [0, 0.24, 0], centre=lambda p: [0, p[1], 0], w=1.0, **rigid)
    gem = [0, 0.283, 0]
    tube(k, [ring(0, 0.280, 0, 0.022, 0.022, 6, math.pi / 6)], "gem", gem, centre=gem, w=1.0,
         cap_lo=[0, 0.250, 0], cap_hi=[0, 0.320, 0], **rigid)
    # The fist's part of the shaft, tapering back to the shaft above it and
    # taking the knob with it.
    k.grip(-0.06, 0.06, 0.06, 0.02)
    return k


# The spellbook, closed: the fist on its spine's lower half, the pages out
# toward +X, the front cover facing +Z. 0.27 x 0.21 x 0.064 m.

def book():
    k = Kind("book", -0.085, (256, 256))
    k.rect("front", 0, 0, 104, 136)
    k.rect("back", 104, 0, 208, 136)
    k.rect("spine", 208, 0, 240, 136)
    k.rect("edge", 240, 0, 256, 136)
    k.rect("ends", 0, 136, 104, 168)
    y0, y1 = -0.085, 0.185
    # Its section in (x, z): a rounded spine, the covers, the pages' fore
    # edge set back between them.
    sec = [(-0.016, 0.0), (-0.011, 0.024), (-0.005, 0.032), (0.195, 0.032), (0.195, 0.026), (0.188, 0.026),
           (0.188, -0.026), (0.195, -0.026), (0.195, -0.032), (-0.005, -0.032), (-0.011, -0.024)]
    centre = lambda p: [-0.016, p[1], 0]
    lo = [k.point([x, y0, z], centre(([x, y0, z])), 1.0, y0, 1) for x, z in sec]
    hi = [k.point([x, y1, z], centre(([x, y1, z])), 1.0, y1, 1) for x, z in sec]
    n = len(sec)
    X0, X1, Z = -0.016, 0.195, 0.032

    def side(i):
        """Which rect a side of the section draws from."""
        (xa, za), (xb, zb) = sec[i], sec[(i + 1) % n]
        if abs(za - zb) < 1e-9 and abs(za) > 0.03:
            return "front" if za > 0 else "back"
        if xa > 0.18 and xb > 0.18:
            return "edge"
        return "spine"

    for i in range(n):
        a, b = i, (i + 1) % n
        q = [lo[a], lo[b], hi[b], hi[a]]
        key = side(i)
        uvs = []
        for x in q:
            p = k.points[x]
            t = (p[1] - y0) / (y1 - y0)
            if key in ("front", "back"):
                s = (p[0] - X0) / (X1 - X0)
                uvs.append(k.uv(key, s if key == "front" else 1 - s, t))
            else:
                uvs.append(k.uv(key, (p[2] + Z) / (2 * Z), t))
        k.face(q, uvs, lambda c: [0.09, c[1], 0])
    # The ends: a fan from the section's middle.
    for row, y in ((lo, y0), (hi, y1)):
        mid = k.point([0.09, y, 0], [-0.016, y, 0], 1.0, y, 1)
        for i in range(n):
            t3 = [row[i], row[(i + 1) % n], mid]
            k.face(t3, [k.uv("ends", (k.points[x][0] - X0) / (X1 - X0), (k.points[x][2] + Z) / (2 * Z)) for x in t3], [0.09, (y0 + y1) / 2, 0])
    return k


# The shield: round, 0.56 m across, a boss at its middle and a raised rim;
# the fist on a bar behind it, the face toward +Z.

def shield():
    # Strapped on the forearm (the Hand's "strap" mount): the fist on a
    # handle across it at the origin (along X), the forearm up +Y behind the
    # face through a strap, the face's middle C up the forearm.
    k = Kind("shield", 0.12, (256, 256))
    k.rect("front", 0, 0, 192, 192)
    k.rect("back", 192, 0, 256, 64)
    k.rect("handle", 192, 64, 256, 128)
    n, R, C, D = 12, 0.28, 0.12, 0.04
    # Rings round Z, front to back: radius, z (D clears the forearm).
    front = [(0.055, 0.108), (0.072, 0.092), (0.235, 0.080), (0.252, 0.090), (0.280, 0.076)]
    back = [(0.280, 0.050), (0.240, 0.044)]
    # Width scales across (x), Length up (y): both about the face's middle.
    def pt(r, z, j):
        a = 2 * math.pi * j / n
        p = [r * math.sin(a), C + r * math.cos(a), z + D]
        return k.point(p, [0, p[1], p[2]], 1.0, p[1], 1)

    def fuv(key, i):
        p = k.points[i]
        return k.uv(key, 0.5 + p[0] / (2 * R), 0.5 + (p[1] - C) / (2 * R))

    rings = [[pt(r, z, j) for j in range(n)] for r, z in front + back]
    boss = k.point([0, C, 0.126 + D], [0, C, 0.126 + D], 1.0, C, 1)
    plate = k.point([0, C, 0.042 + D], [0, C, 0.042 + D], 1.0, C, 1)
    mid = [0, C, 0.065 + D]
    for i in range(len(rings) - 1):
        key = "front" if i < len(front) - 1 else "back"
        for j in range(n):
            a, b = j, (j + 1) % n
            q = [rings[i][a], rings[i][b], rings[i + 1][b], rings[i + 1][a]]
            # The face and the rim's slopes toward +Z; the rim's outside out; the back toward -Z.
            ins = [0, C, -1] if i < len(front) - 1 else mid if i == len(front) - 1 else [0, C, 0.2 + D]
            k.face(q, [fuv("front" if i < len(front) else key, x) for x in q], ins)
    for j in range(n):
        t3 = [rings[0][j], rings[0][(j + 1) % n], boss]
        k.face(t3, [fuv("front", x) for x in t3], [0, C, -1])
        t3 = [rings[-1][j], rings[-1][(j + 1) % n], plate]
        k.face(t3, [fuv("back", x) for x in t3], [0, C, 0.2 + D])
    back_z = 0.044 + D
    # The handle across the fist, and its two posts to the back.
    box(k, [-0.05, -0.014, -0.014], [0.05, 0.014, 0.014], "handle")
    box(k, [-0.074, -0.012, -0.014], [-0.05, 0.012, back_z], "handle")
    box(k, [0.05, -0.012, -0.014], [0.074, 0.012, back_z], "handle")
    # The strap round the forearm, further up: a ring about the forearm's
    # axis (+Y), which Grip scales across to fit the arm through it, and a
    # riser from its front to the back plate (sized with the ring at its
    # end there, fixed where it meets the plate).
    strap_ring(k, 0.048, 0.05, 0.012, 0.185, 0.215, 12, "handle")
    first = len(k.points)
    box(k, [-0.012, 0.188, 0.056], [0.012, 0.212, back_z], "handle")
    for p in k.points[first:]:
        if p[2] < back_z - 1e-9:
            p[9] = 1.0
    return k


def strap_ring(k, a, b, t, y0, y1, n, key):
    """A strap round the Y axis from y0 to y1: n corners on an ellipse a
    across (x) and b deep (z) inside, half a step off the axes so a flat
    lies on each side and on the band, t thick; all of it Grip's, so the
    dial scales it about the axis. Flat into rect `key`, round it by u."""
    ids = {}
    for j in range(n):
        ang = 2 * math.pi * (j + 0.5) / n
        for s, (ra, rb) in enumerate(((a, b), (a + t, b + t))):
            for m, y in enumerate((y0, y1)):
                i = k.point([ra * math.cos(ang), y, rb * math.sin(ang)])
                k.points[i][9] = 1.0
                ids[(j, s, m)] = i
    out = lambda c: [3 * c[0], c[1], 3 * c[2]]
    axis = lambda c: [0.0, c[1], 0.0]
    for j in range(n):
        jj = (j + 1) % n
        u0, u1 = j / n, (j + 1) / n
        # The inside faces the axis, the outside away; the two edges up and down Y.
        for s, ins in ((0, out), (1, axis)):
            q = [ids[(j, s, 0)], ids[(jj, s, 0)], ids[(jj, s, 1)], ids[(j, s, 1)]]
            k.face(q, [k.uv(key, u0, 0.5 * s), k.uv(key, u1, 0.5 * s), k.uv(key, u1, 0.5 * s + 0.5), k.uv(key, u0, 0.5 * s + 0.5)], ins)
        for m, ins in ((0, lambda c: [c[0], c[1] + 1, c[2]]), (1, lambda c: [c[0], c[1] - 1, c[2]])):
            q = [ids[(j, 0, m)], ids[(jj, 0, m)], ids[(jj, 1, m)], ids[(j, 1, m)]]
            k.face(q, [k.uv(key, u0, 0), k.uv(key, u1, 0), k.uv(key, u1, 0.2), k.uv(key, u0, 0.2)], ins)


def blade(k, key, sec, tip, W):
    """A straight blade from its root up +Y: a diamond section (the edges at
    +-Z, the ridge at +-X) a station (y, half width, half thickness), to a
    point at `tip`; flat on (z, y) into rect `key` (W the root's half width),
    both flats sharing the picture. Width scales it about its middle, Length
    stretches it from the kind's pivot."""
    base = sec[0][0]
    rows = []
    for y, w, t in sec:
        rows.append([k.point(p, [0, y, 0], 1.0, y, 1) for p in ([0, y, w], [t, y, 0], [0, y, -w], [-t, y, 0])])
    top = k.point([0, tip, 0], [0, tip, 0], 1.0, tip, 1)

    def buv(i):
        p = k.points[i]
        return k.uv(key, (p[2] + W) / (2 * W), (p[1] - base) / (tip - base))

    axis = lambda c: [0, c[1], 0]
    for i in range(len(rows) - 1):
        for j in range(4):
            a, b = j, (j + 1) % 4
            q = [rows[i][a], rows[i][b], rows[i + 1][b], rows[i + 1][a]]
            k.face(q, [buv(x) for x in q], axis)
    for j in range(4):
        t3 = [rows[-1][j], rows[-1][(j + 1) % 4], top]
        k.face(t3, [buv(x) for x in t3], axis)


def cross_guard(k, key, cy, bars, rigid):
    """A bar across a blade's root along Z, at height cy: stations (z, half
    height, half thickness), its broad faces flat on (z, y) into rect `key`,
    the top and bottom reading its middle; `rigid` rides Length (ly, l)."""
    z0, z1 = bars[0][0], bars[-1][0]
    hy_max = max(hy for _, hy, _ in bars)
    hx_max = max(hx for _, _, hx in bars)
    ids = [[k.point(p, None, 0.0, *rigid) for p in ([hx, cy - hy, z], [hx, cy + hy, z], [-hx, cy + hy, z], [-hx, cy - hy, z])] for z, hy, hx in bars]

    def guv(x, broad):
        p = k.points[x]
        return k.uv(key, (p[2] - z0) / (z1 - z0), 0.5 + (p[1] - cy) / (2 * hy_max) if broad else 0.5 + p[0] / (2 * hx_max))

    for i in range(len(bars) - 1):
        for j in range(4):
            a, b = j, (j + 1) % 4
            q = [ids[i][a], ids[i][b], ids[i + 1][b], ids[i + 1][a]]
            k.face(q, [guv(x, j % 2 == 0) for x in q], [0, cy, (bars[i][0] + bars[i + 1][0]) / 2])
    for r in (ids[0], ids[-1]):
        k.face(r, [guv(x, True) for x in r], [0, cy, 0])


# The sword: a one-hander. A straight blade with a fuller, an iron cross
# guard, a leather grip for one fist and a wheel pommel. 0.91 m.

def sword():
    k = Kind("sword", 0.07, (128, 256))
    k.rect("blade", 0, 0, 64, 256)
    k.rect("guard", 64, 0, 128, 40)
    k.rect("grip", 64, 40, 96, 200)
    k.rect("pommel", 96, 40, 128, 104)
    blade(k, "blade", [(0.07, 0.030, 0.0065), (0.25, 0.029, 0.0065), (0.60, 0.024, 0.0055), (0.72, 0.015, 0.004)], 0.78, 0.030)
    cross_guard(k, "guard", 0.0575, [(-0.105, 0.010, 0.012), (-0.030, 0.0125, 0.016), (0.030, 0.0125, 0.016), (0.105, 0.010, 0.012)], (None, 0))
    tube(k, [ring(0, y, 0, rx, rz, 8) for y, rx, rz in ((0.045, 0.013, 0.014), (-0.02, 0.0145, 0.0155), (-0.085, 0.013, 0.014))],
         "grip", lambda c: [0, c[1], 0])
    # The wheel: a disc standing in the blade's plane, its flats toward +-X.
    tube(k, [ring(0, y, 0, rx, rz, 8) for y, rx, rz in ((-0.085, 0.010, 0.012), (-0.091, 0.013, 0.027), (-0.124, 0.013, 0.027), (-0.130, 0.010, 0.012))],
         "pommel", [0, -0.107, 0], cap_lo=[0, -0.134, 0])
    k.grip(-0.085, 0.045, 0.0, 0.018)
    return k


# The dagger: worn as a pair, one a hand. A leaf blade, a short brass
# guard, a wound grip and a ball pommel. 0.42 m.

def dagger():
    k = Kind("dagger", 0.055, (64, 128))
    k.rect("blade", 0, 0, 32, 128)
    k.rect("guard", 32, 0, 64, 24)
    k.rect("grip", 32, 24, 48, 104)
    k.rect("pommel", 48, 24, 64, 56)
    blade(k, "blade", [(0.055, 0.019, 0.0055), (0.13, 0.023, 0.0055), (0.24, 0.016, 0.0045)], 0.32, 0.023)
    cross_guard(k, "guard", 0.0475, [(-0.048, 0.0065, 0.010), (-0.015, 0.009, 0.013), (0.015, 0.009, 0.013), (0.048, 0.0065, 0.010)], (None, 0))
    tube(k, [ring(0, y, 0, rx, rz, 6) for y, rx, rz in ((0.040, 0.0105, 0.0115), (-0.012, 0.012, 0.013), (-0.065, 0.0105, 0.0115))],
         "grip", lambda c: [0, c[1], 0])
    tube(k, [ring(0, y, 0, r, r, 6) for y, r in ((-0.065, 0.009), (-0.071, 0.017), (-0.089, 0.017), (-0.096, 0.009))],
         "pommel", [0, -0.08, 0], cap_lo=[0, -0.100, 0])
    k.grip(-0.065, 0.040, 0.0, 0.016)
    return k


# The staff: a gnarled wooden shaft, the fist a third of the way up from
# its iron foot (held at the foot it read as a pole held at its
# end; 0.48 m of shaft shows below the fist), a gold collar and three wooden
# prongs holding an orb at its head. 1.43 m. Built from its foot's place
# and set down by `low`, so the fist is the origin.

def staff():
    k = Kind("staff", 0.0, (64, 256))
    k.rect("shaft", 0, 0, 32, 256)
    k.rect("prong", 32, 0, 48, 96)
    k.rect("collar", 48, 0, 64, 32)
    k.rect("foot", 48, 32, 64, 96)
    k.rect("orb", 32, 96, 64, 160)
    low = 0.26
    top = 1.02 - low
    stretch = dict(ly=lambda p: max(p[1], 0.0), l=lambda p: 1 if p[1] > 0 else 0)
    # The shaft: six sides, a little crooked along its length; a ring at the fist.
    rows = ((-0.16, 0.0, 0.0, 0.0165), (-0.06, 0.002, -0.001, 0.016), (low, 0.001, 0.0014, 0.0149),
            (0.36, 0.003, 0.001, 0.0145), (0.60, -0.002, -0.003, 0.0150), (0.84, 0.002, 0.002, 0.0160), (1.02, 0.0, 0.0, 0.0175))
    tube(k, [ring(x, y - low, z, r, r, 6) for y, x, z, r in rows], "shaft", lambda c: [0, c[1], 0],
         centre=lambda p: [0, p[1], 0], w=1.0, **stretch)
    # The foot: an iron cap under the shaft.
    tube(k, [ring(0, y - low, 0, r, r, 6) for y, r in ((-0.16, 0.0175), (-0.205, 0.0165), (-0.215, 0.012))],
         "foot", [0, -0.19 - low, 0], centre=lambda p: [0, p[1], 0], w=1.0, cap_lo=[0, -0.222 - low, 0])
    rigid = dict(ly=top, l=1)
    # The collar, and the orb above it held by three prongs.
    tube(k, [ring(0, y - low, 0, r, r, 6) for y, r in ((1.012, 0.018), (1.022, 0.023), (1.046, 0.023), (1.056, 0.017))],
         "collar", [0, 1.034 - low, 0], centre=lambda p: [0, p[1], 0], w=1.0, **rigid)
    oc = 1.125 - low
    tube(k, [ring(0, y, 0, r, r, 8, math.pi / 8) for y, r in ((oc - 0.034, 0.030), (oc, 0.044), (oc + 0.034, 0.030))],
         "orb", [0, oc, 0], centre=[0, oc, 0], w=1.0, cap_lo=[0, oc - 0.046, 0], cap_hi=[0, oc + 0.046, 0], **rigid)
    path = ((1.05, 0.016, 0.0075), (1.085, 0.042, 0.0070), (1.125, 0.056, 0.0060), (1.165, 0.048, 0.0050), (1.200, 0.024, 0.0035))
    for j in range(3):
        a = 2 * math.pi * j / 3
        sa, ca = math.sin(a), math.cos(a)
        tube(k, [ring(d * sa, y - low, d * ca, r, r, 4, a + math.pi / 4) for y, d, r in path], "prong",
             lambda c: [0, c[1], 0], centre=lambda p: [0, p[1], 0], w=1.0, cap_hi=[0.016 * sa, 1.212 - low, 0.016 * ca], **rigid)
    k.grip(-0.10, 0.10, 0.06, 0.022)
    return k


# The bow: a braced longbow held at its middle, its limbs bending back
# toward the string, which lies 0.17 m behind the grip (-Z: the held
# frame's striking side is the bow's back, away from the archer). The
# game's stock bow's size and bend: 1.28 m tip to tip. Length stretches
# both limbs from the grip.

def bow():
    k = Kind("bow", 0.0, (64, 256))
    k.rect("limb", 0, 0, 32, 256)
    k.rect("grip", 32, 0, 64, 64)
    k.rect("nock", 32, 64, 64, 96)
    k.rect("string", 32, 96, 40, 256)
    span, brace = 0.64, 0.17
    zc = lambda y: -brace * (min(abs(y), span) / span) ** 1.8
    mid = lambda p: [0, p[1], zc(p[1])]
    every = dict(centre=mid, w=1.0, ly=lambda p: p[1], l=1)
    # A limb's section: thick toward the string (z), wide across (x).
    limb = ((0.075, 0.015, 0.015), (0.30, 0.011, 0.016), (0.50, 0.009, 0.013), (span, 0.006, 0.008))
    for s in (-1, 1):
        rows = [(s * y, rz, rx) for y, rz, rx in limb]
        if s < 0:
            rows = rows[::-1]
        tube(k, [ring(0, y, zc(y), rx, rz, 6) for y, rz, rx in rows], "limb", lambda c: [0, c[1], zc(c[1])], **every)
        # The horn nock on the tip.
        tip = s * span
        tube(k, [ring(0, y, zc(tip), r, r, 6) for y, r in ((tip, 0.0075), (tip + s * 0.022, 0.0045))] [::s], "nock",
             [0, tip, zc(tip)], **every, **{"cap_lo" if s < 0 else "cap_hi": [0, tip + s * 0.032, zc(tip)]})
    # The grip: leather wound over the limbs' join, a little thicker.
    tube(k, [ring(0, y, 0, r, r, 6) for y, r in ((-0.08, 0.0175), (-0.05, 0.0195), (0.05, 0.0195), (0.08, 0.0175))], "grip",
         lambda c: [0, c[1], 0], **every)
    # The string, tip to tip, three sides.
    tube(k, [ring(0, y, -brace, 0.0025, 0.0025, 3) for y in (-span, 0.0, span)], "string", lambda c: [0, c[1], -brace],
         centre=lambda p: [0, p[1], -brace], w=1.0, ly=lambda p: p[1], l=1)
    k.grip(-0.08, 0.08, 0.0, 0.022)
    return k


KINDS = [greatsword, ladle, wand, book, shield, sword, dagger, staff, bow]


def emit(kinds):
    out = ["// Written by scripts/weapon-kinds.py; do not edit. The Weapon part's",
           "// kinds in their held frame (metres; the fist at the origin, +Y to the",
           "// working end, +Z the striking side). A point: x y z, Width's centre",
           "// x y z and share, Length's ly and flag, Grip's share. A face: 3 or 4 corners (-1 the",
           "// fourth of a triangle) and a UV a corner into the kind's own picture.",
           "",
           "constexpr int kWeaponKindCount = %d;" % len(kinds), ""]
    def f(x):
        t = ("%.5f" % x).rstrip("0")
        t = t + "0" if t.endswith(".") else t
        return "0.0f" if float(t) == 0 else t + "f"
    names = []
    for k in kinds:
        c = k.name.capitalize()
        names.append(c)
        out.append("static const float kWeapon%sPoint[][10] = {" % c)
        for p in k.points:
            out.append("    {" + ", ".join(f(x) for x in p) + "},")
        out.append("};")
        out.append("static const int kWeapon%sFace[][4] = {" % c)
        for cs, _ in k.faces:
            out.append("    {" + ", ".join(str(x) for x in cs + [-1] * (4 - len(cs))) + "},")
        out.append("};")
        out.append("static const float kWeapon%sUV[][4][2] = {" % c)
        for cs, uvs in k.faces:
            uvs = uvs + [[0, 0]] * (4 - len(uvs))
            out.append("    {" + ", ".join("{%s, %s}" % (f(u[0]), f(u[1])) for u in uvs) + "},")
        out.append("};")
        out.append("")
    out.append("static const WeaponKindTable kWeaponKinds[kWeaponKindCount] = {")
    for k, c in zip(kinds, names):
        out.append("    {\"%s\", %s, %d, kWeapon%sPoint, %d, kWeapon%sFace, kWeapon%sUV, %d, %d}," % (
            k.name, f(k.pivot), len(k.points), c, len(k.faces), c, c, k.size[0], k.size[1]))
    out.append("};")
    return "\n".join(out) + "\n"


def main():
    kinds = [make() for make in KINDS]
    for k in kinds:
        ys = [p[1] for p in k.points]
        xs = [p[0] for p in k.points]
        zs = [p[2] for p in k.points]
        print("%-10s %3d points %3d faces %3d tris  y %.3f..%.3f (%.3f m)  x %.3f  z %.3f" % (
            k.name, len(k.points), len(k.faces), k.tris(), min(ys), max(ys), max(ys) - min(ys), max(xs) - min(xs), max(zs) - min(zs)))
        for cs, uvs in k.faces:
            for u in uvs:
                assert -1e-6 <= u[0] <= 1 + 1e-6 and -1e-6 <= u[1] <= 1 + 1e-6, (k.name, u)
    if "--write" in sys.argv:
        open(INC, "w", newline="\n").write(emit(kinds))
        os.makedirs(os.path.dirname(LAYOUT), exist_ok=True)
        layout = {k.name: {"size": list(k.size), "rects": k.rects,
                           "faces": [[[u[0], u[1]] for u in uvs] for _, uvs in k.faces]} for k in kinds}
        json.dump(layout, open(LAYOUT, "w", newline="\n"), indent=None, separators=(",", ":"))
        print("wrote", INC, "and", LAYOUT)


if __name__ == "__main__":
    main()
