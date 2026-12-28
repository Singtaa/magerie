#include "mesh/MeshSelect.h"

#include <algorithm>
#include <numeric>

namespace magerie::mesh {

namespace {

size_t CountOf(const MeshData& m, SelectKind kind) {
    switch (kind) {
        case SelectKind::Vert: return m.Vertices().size();
        case SelectKind::Edge: return m.Edges().size();
        default: return m.Faces().size();
    }
}

// The vertices of element `i` of a kind.
void VertsOf(const MeshData& m, SelectKind kind, int32_t i, std::vector<int32_t>& out) {
    out.clear();
    if (kind == SelectKind::Vert) out.push_back(i);
    else if (kind == SelectKind::Edge) out.assign(std::begin(m.Edges()[static_cast<size_t>(i)].v), std::end(m.Edges()[static_cast<size_t>(i)].v));
    else out = m.FaceVertices(i);
}

bool ShareFace(const MeshData& m, int32_t a, int32_t b) {
    const std::vector<int32_t> fa = m.EdgeFaces(a), fb = m.EdgeFaces(b);
    for (int32_t f : fa)
        if (std::find(fb.begin(), fb.end(), f) != fb.end()) return true;
    return false;
}

int32_t OtherEnd(const Edge& e, int32_t v) { return e.v[0] == v ? e.v[1] : e.v[0]; }

// The loop's next edge after `edge` across vertex `v`, or kNone.
int32_t LoopStep(const MeshData& m, int32_t edge, int32_t v) {
    const std::vector<int32_t> around = m.VertexEdges(v);
    const size_t faces = m.EdgeFaces(edge).size();
    int32_t next = kNone;
    if (faces == 1) {
        // Along an open border: the one other border edge at v.
        for (int32_t e : around) {
            if (e == edge || m.EdgeFaces(e).size() != 1) continue;
            if (next != kNone) return kNone;
            next = e;
        }
        return next;
    }
    if (faces != 2 || around.size() != 4) return kNone;
    for (int32_t e : around) {
        if (e == edge || ShareFace(m, edge, e)) continue;
        if (next != kNone) return kNone;
        next = e;
    }
    return next;
}

// The edge across quad `face` from `edge`, or kNone when the face is no quad.
int32_t Opposite(const MeshData& m, int32_t face, int32_t edge) {
    const Face& f = m.Faces()[static_cast<size_t>(face)];
    if (f.corners != 4) return kNone;
    for (int32_t l : m.FaceLoops(face)) {
        if (m.Loops()[static_cast<size_t>(l)].e != edge) continue;
        const int32_t across = m.Loops()[static_cast<size_t>(m.Loops()[static_cast<size_t>(l)].next)].next;
        return m.Loops()[static_cast<size_t>(across)].e;
    }
    return kNone;
}

std::vector<int32_t> Sorted(std::vector<uint8_t>& mark) {
    std::vector<int32_t> out;
    for (size_t i = 0; i < mark.size(); ++i)
        if (mark[i]) out.push_back(static_cast<int32_t>(i));
    return out;
}

} // namespace

std::vector<int32_t> EdgeLoop(const MeshData& m, int32_t edge) {
    const int32_t n = static_cast<int32_t>(m.Edges().size());
    if (edge < 0 || edge >= n) return {};
    std::vector<uint8_t> in(static_cast<size_t>(n), 0);
    in[static_cast<size_t>(edge)] = 1;
    // Both ways from the edge's two ends; a closed loop meets itself.
    for (int end = 0; end < 2; ++end) {
        int32_t at = edge;
        int32_t v = m.Edges()[static_cast<size_t>(edge)].v[end];
        for (int32_t guard = 0; guard < n; ++guard) {
            const int32_t next = LoopStep(m, at, v);
            if (next == kNone || in[static_cast<size_t>(next)]) break;
            in[static_cast<size_t>(next)] = 1;
            v = OtherEnd(m.Edges()[static_cast<size_t>(next)], v);
            at = next;
        }
    }
    return Sorted(in);
}

std::vector<int32_t> EdgeRing(const MeshData& m, int32_t edge) {
    const int32_t n = static_cast<int32_t>(m.Edges().size());
    if (edge < 0 || edge >= n) return {};
    std::vector<uint8_t> in(static_cast<size_t>(n), 0);
    in[static_cast<size_t>(edge)] = 1;
    for (int32_t first : m.EdgeFaces(edge)) {
        int32_t at = edge, face = first;
        for (int32_t guard = 0; guard < n; ++guard) {
            const int32_t across = Opposite(m, face, at);
            if (across == kNone || in[static_cast<size_t>(across)]) break;
            in[static_cast<size_t>(across)] = 1;
            const std::vector<int32_t> faces = m.EdgeFaces(across);
            if (faces.size() != 2) break;
            face = faces[0] == face ? faces[1] : faces[0];
            at = across;
        }
    }
    return Sorted(in);
}

std::vector<uint8_t> SelectedMark(const MeshData& m, SelectKind kind) {
    std::vector<uint8_t> out(CountOf(m, kind), 0);
    for (size_t i = 0; i < out.size(); ++i) {
        const uint8_t flags = kind == SelectKind::Vert ? m.Vertices()[i].flags : kind == SelectKind::Edge ? m.Edges()[i].flags : m.Faces()[i].flags;
        out[i] = (flags & kSelected) ? 1 : 0;
    }
    return out;
}

std::vector<uint8_t> GrowSelection(const MeshData& m, SelectKind kind, const std::vector<uint8_t>& sel) {
    std::vector<uint8_t> out = sel;
    out.resize(CountOf(m, kind), 0);
    if (kind == SelectKind::Vert) {
        for (const Edge& e : m.Edges()) {
            if (sel[static_cast<size_t>(e.v[0])] || sel[static_cast<size_t>(e.v[1])]) out[static_cast<size_t>(e.v[0])] = out[static_cast<size_t>(e.v[1])] = 1;
        }
        return out;
    }
    std::vector<uint8_t> touched(m.Vertices().size(), 0);
    std::vector<int32_t> vs;
    for (size_t i = 0; i < sel.size(); ++i) {
        if (!sel[i]) continue;
        VertsOf(m, kind, static_cast<int32_t>(i), vs);
        for (int32_t v : vs) touched[static_cast<size_t>(v)] = 1;
    }
    for (size_t i = 0; i < out.size(); ++i) {
        if (out[i]) continue;
        VertsOf(m, kind, static_cast<int32_t>(i), vs);
        for (int32_t v : vs) if (touched[static_cast<size_t>(v)]) { out[i] = 1; break; }
    }
    return out;
}

std::vector<uint8_t> ShrinkSelection(const MeshData& m, SelectKind kind, const std::vector<uint8_t>& sel) {
    std::vector<uint8_t> out = sel;
    out.resize(CountOf(m, kind), 0);
    if (kind == SelectKind::Vert) {
        for (const Edge& e : m.Edges()) {
            const bool a = sel[static_cast<size_t>(e.v[0])], b = sel[static_cast<size_t>(e.v[1])];
            if (a && !b) out[static_cast<size_t>(e.v[0])] = 0;
            if (b && !a) out[static_cast<size_t>(e.v[1])] = 0;
        }
        return out;
    }
    // A vertex on the selection's edge touches an element left out.
    std::vector<uint8_t> outside(m.Vertices().size(), 0);
    std::vector<int32_t> vs;
    for (size_t i = 0; i < out.size(); ++i) {
        if (sel[i]) continue;
        VertsOf(m, kind, static_cast<int32_t>(i), vs);
        for (int32_t v : vs) outside[static_cast<size_t>(v)] = 1;
    }
    for (size_t i = 0; i < out.size(); ++i) {
        if (!out[i]) continue;
        VertsOf(m, kind, static_cast<int32_t>(i), vs);
        for (int32_t v : vs) if (outside[static_cast<size_t>(v)]) { out[i] = 0; break; }
    }
    return out;
}

std::vector<uint8_t> LinkedSelection(const MeshData& m, SelectKind kind, const std::vector<uint8_t>& sel) {
    // Union-find over vertices, joined by edges.
    std::vector<int32_t> root(m.Vertices().size());
    std::iota(root.begin(), root.end(), 0);
    auto find = [&](int32_t v) {
        while (root[static_cast<size_t>(v)] != v) {
            root[static_cast<size_t>(v)] = root[static_cast<size_t>(root[static_cast<size_t>(v)])];
            v = root[static_cast<size_t>(v)];
        }
        return v;
    };
    for (const Edge& e : m.Edges()) {
        const int32_t a = find(e.v[0]), b = find(e.v[1]);
        if (a != b) root[static_cast<size_t>(std::max(a, b))] = std::min(a, b);
    }
    std::vector<uint8_t> part(m.Vertices().size(), 0);
    std::vector<int32_t> vs;
    for (size_t i = 0; i < sel.size(); ++i) {
        if (!sel[i]) continue;
        VertsOf(m, kind, static_cast<int32_t>(i), vs);
        for (int32_t v : vs) part[static_cast<size_t>(find(v))] = 1;
    }
    std::vector<uint8_t> out(CountOf(m, kind), 0);
    for (size_t i = 0; i < out.size(); ++i) {
        VertsOf(m, kind, static_cast<int32_t>(i), vs);
        if (!vs.empty() && part[static_cast<size_t>(find(vs[0]))]) out[i] = 1;
    }
    return out;
}

} // namespace magerie::mesh
