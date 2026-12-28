#include "mesh/MeshBake.h"

#include "MeshView.h"
#include "mesh/MeshDraw.h"
#include "mesh/MeshPack.h"

#include <algorithm>
#include <cmath>

namespace magerie::mesh {

namespace {

struct Box {
    float lo[3] = {1e30f, 1e30f, 1e30f};
    float hi[3] = {-1e30f, -1e30f, -1e30f};
    void Add(const float* p) {
        for (int k = 0; k < 3; ++k) {
            lo[k] = std::min(lo[k], p[k]);
            hi[k] = std::max(hi[k], p[k]);
        }
    }
};

// A tree over boxes: median splits on the longest axis of the centroids'
// box, four to a leaf. `order` is the boxes' numbers leaf by leaf.
struct Tree {
    struct Node {
        Box box;
        int32_t left = -1, right = -1;   // children, or
        int32_t first = 0, count = 0;    // a leaf's run in `order`
    };
    std::vector<Node> nodes;
    std::vector<int32_t> order;

    void Build(const std::vector<Box>& boxes, const std::vector<int32_t>& members) {
        order = members;
        nodes.clear();
        nodes.reserve(members.size() + 1);
        if (!order.empty()) Split(boxes, 0, static_cast<int32_t>(order.size()));
    }

    int32_t Split(const std::vector<Box>& boxes, int32_t first, int32_t count) {
        const int32_t at = static_cast<int32_t>(nodes.size());
        nodes.push_back({});
        Box all, mids;
        for (int32_t i = first; i < first + count; ++i) {
            const Box& b = boxes[static_cast<size_t>(order[static_cast<size_t>(i)])];
            all.Add(b.lo);
            all.Add(b.hi);
            const float mid[3] = {0.5f * (b.lo[0] + b.hi[0]), 0.5f * (b.lo[1] + b.hi[1]), 0.5f * (b.lo[2] + b.hi[2])};
            mids.Add(mid);
        }
        nodes[static_cast<size_t>(at)].box = all;
        int axis = 0;
        if (mids.hi[1] - mids.lo[1] > mids.hi[axis] - mids.lo[axis]) axis = 1;
        if (mids.hi[2] - mids.lo[2] > mids.hi[axis] - mids.lo[axis]) axis = 2;
        if (count <= 4 || !(mids.hi[axis] - mids.lo[axis] > 0)) {
            nodes[static_cast<size_t>(at)].first = first;
            nodes[static_cast<size_t>(at)].count = count;
            return at;
        }
        auto key = [&](int32_t t) {
            const Box& b = boxes[static_cast<size_t>(t)];
            return b.lo[axis] + b.hi[axis];
        };
        std::sort(order.begin() + first, order.begin() + first + count, [&](int32_t p, int32_t q) {
            const float kp = key(p), kq = key(q);
            return kp < kq || (kp == kq && p < q);
        });
        const int32_t half = count / 2;
        const int32_t l = Split(boxes, first, half);
        const int32_t r = Split(boxes, first + half, count - half);
        nodes[static_cast<size_t>(at)].left = l;
        nodes[static_cast<size_t>(at)].right = r;
        return at;
    }
};

void Put(std::vector<float>& texels, size_t texel, float x, float y, float z, float w) {
    float* t = &texels[texel * 4];
    t[0] = x;
    t[1] = y;
    t[2] = z;
    t[3] = w;
}

// The High's surface, its ray tree and each surface corner's vertex.
struct High {
    MeshDrawList list;
    Tree tree;
    std::vector<int32_t> cornerVertex;
    std::vector<float> curvature;
    Box box;
    size_t triangles = 0;
};

bool ReadHigh(const MeshData& mesh, High& high, std::string& error) {
    if (mesh.Faces().empty()) {
        error = "the High mesh has no faces";
        return false;
    }
    BuildSurface(mesh, nullptr, high.list, true, false);
    const size_t corners = high.list.surface.size() / 8;
    for (size_t f = 0; f < mesh.Faces().size(); ++f) {
        const std::vector<int32_t> vs = mesh.FaceVertices(static_cast<int32_t>(f));
        high.cornerVertex.insert(high.cornerVertex.end(), vs.begin(), vs.end());
    }
    high.triangles = high.list.triangles.size() / 3;
    if (high.cornerVertex.size() != corners || high.triangles == 0) {
        error = "the High mesh's surface could not be read";
        return false;
    }
    std::vector<Box> boxes(high.triangles);
    std::vector<int32_t> all(high.triangles);
    for (size_t t = 0; t < high.triangles; ++t) {
        for (int k = 0; k < 3; ++k) {
            const float* s = &high.list.surface[static_cast<size_t>(high.list.triangles[t * 3 + static_cast<size_t>(k)]) * 8];
            boxes[t].Add(s);
            high.box.Add(s);
        }
        all[t] = static_cast<int32_t>(t);
    }
    high.tree.Build(boxes, all);
    high.curvature = VertexCurvature(mesh);
    return true;
}

} // namespace

std::vector<float> VertexCurvature(const MeshData& mesh, int passes) {
    const size_t nv = mesh.Vertices().size();
    std::vector<double> normal(nv * 3, 0.0), sum(nv, 0.0), count(nv, 0.0);
    std::vector<std::pair<int32_t, int32_t>> edges;
    for (size_t f = 0; f < mesh.Faces().size(); ++f) {
        const std::vector<int32_t> vs = mesh.FaceVertices(static_cast<int32_t>(f));
        // Newell: the face's normal at twice its area, on every corner.
        double n[3] = {0, 0, 0};
        for (size_t i = 0; i < vs.size(); ++i) {
            const float* a = mesh.Vertices()[static_cast<size_t>(vs[i])].co;
            const float* b = mesh.Vertices()[static_cast<size_t>(vs[(i + 1) % vs.size()])].co;
            n[0] += (static_cast<double>(a[1]) - b[1]) * (static_cast<double>(a[2]) + b[2]);
            n[1] += (static_cast<double>(a[2]) - b[2]) * (static_cast<double>(a[0]) + b[0]);
            n[2] += (static_cast<double>(a[0]) - b[0]) * (static_cast<double>(a[1]) + b[1]);
            edges.push_back({vs[i], vs[(i + 1) % vs.size()]});
        }
        for (int32_t v : vs) {
            for (int k = 0; k < 3; ++k) normal[static_cast<size_t>(v) * 3 + static_cast<size_t>(k)] += n[k];
        }
    }
    for (size_t v = 0; v < nv; ++v) {
        double* n = &normal[v * 3];
        const double len = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
        if (len > 1e-30) {
            n[0] /= len;
            n[1] /= len;
            n[2] /= len;
        }
    }
    // Along an edge e from a, the circle through b that touches a's tangent
    // plane bends at 2 (n . e) / |e|^2, toward the normal: the negative
    // of that is convex positive. A vertex's curvature is the mean of its edges'.
    for (const auto& [a, b] : edges) {
        const float* pa = mesh.Vertices()[static_cast<size_t>(a)].co;
        const float* pb = mesh.Vertices()[static_cast<size_t>(b)].co;
        const double e[3] = {static_cast<double>(pb[0]) - pa[0], static_cast<double>(pb[1]) - pa[1], static_cast<double>(pb[2]) - pa[2]};
        const double len2 = e[0] * e[0] + e[1] * e[1] + e[2] * e[2];
        if (!(len2 > 1e-24)) continue;
        const double* na = &normal[static_cast<size_t>(a) * 3];
        const double* nb = &normal[static_cast<size_t>(b) * 3];
        sum[static_cast<size_t>(a)] += -2.0 * (na[0] * e[0] + na[1] * e[1] + na[2] * e[2]) / len2;
        sum[static_cast<size_t>(b)] += 2.0 * (nb[0] * e[0] + nb[1] * e[1] + nb[2] * e[2]) / len2;
        count[static_cast<size_t>(a)] += 1;
        count[static_cast<size_t>(b)] += 1;
    }
    std::vector<double> k(nv, 0.0);
    for (size_t v = 0; v < nv; ++v) k[v] = count[v] > 0 ? sum[v] / count[v] : 0.0;
    for (int pass = 0; pass < passes; ++pass) {
        std::fill(sum.begin(), sum.end(), 0.0);
        std::fill(count.begin(), count.end(), 0.0);
        for (const auto& [a, b] : edges) {
            sum[static_cast<size_t>(a)] += k[static_cast<size_t>(b)];
            sum[static_cast<size_t>(b)] += k[static_cast<size_t>(a)];
            count[static_cast<size_t>(a)] += 1;
            count[static_cast<size_t>(b)] += 1;
        }
        for (size_t v = 0; v < nv; ++v) {
            if (count[v] > 0) k[v] = 0.5 * k[v] + 0.5 * sum[v] / count[v];
        }
    }
    return std::vector<float>(k.begin(), k.end());
}

bool BuildBakeData(const MeshData& mesh, BakeData& out, std::string& error, const std::vector<int32_t>* uvParts, const MeshData* highMesh) {
    out = BakeData{};
    if (mesh.Faces().empty()) {
        error = "the mesh has no faces to bake";
        return false;
    }
    if (!mesh.HasUVs()) {
        error = "the mesh has no UVs to bake into: {op:\"uv\", projection:\"box\"} lays them out";
        return false;
    }
    // The whole mesh, hidden faces too: hiding is the editor's, not the mesh's.
    MeshDrawList list;
    BuildSurface(mesh, nullptr, list, true, true);
    const size_t cornerCount = list.surface.size() / 8;
    // Each surface corner's face: the surface holds the faces' corners in face order.
    std::vector<int32_t> cornerFace;
    cornerFace.reserve(cornerCount);
    for (size_t f = 0; f < mesh.Faces().size(); ++f) {
        cornerFace.insert(cornerFace.end(), mesh.FaceVertices(static_cast<int32_t>(f)).size(), static_cast<int32_t>(f));
    }
    const size_t triCount = list.triangles.size() / 3;
    if (cornerFace.size() != cornerCount || list.uvs.size() != cornerCount * 2 || triCount == 0) {
        error = "the mesh's surface could not be read";
        return false;
    }

    int32_t islandCount = 0;
    const std::vector<int32_t> islandOf = UVIslands(mesh, nullptr, islandCount);
    std::vector<float> islandBox(static_cast<size_t>(islandCount) * 4);
    for (int32_t i = 0; i < islandCount; ++i) {
        islandBox[static_cast<size_t>(i) * 4] = islandBox[static_cast<size_t>(i) * 4 + 1] = 1e30f;
        islandBox[static_cast<size_t>(i) * 4 + 2] = islandBox[static_cast<size_t>(i) * 4 + 3] = -1e30f;
    }
    for (size_t c = 0; c < cornerCount; ++c) {
        float* b = &islandBox[static_cast<size_t>(islandOf[static_cast<size_t>(cornerFace[c])]) * 4];
        b[0] = std::min(b[0], list.uvs[c * 2]);
        b[1] = std::min(b[1], list.uvs[c * 2 + 1]);
        b[2] = std::max(b[2], list.uvs[c * 2]);
        b[3] = std::max(b[3], list.uvs[c * 2 + 1]);
    }

    // Each triangle's box in the layout (z flat) and in space.
    std::vector<Box> uvBoxes(triCount), rayBoxes(triCount);
    std::vector<int32_t> mappedTris, allTris;
    mappedTris.reserve(triCount);
    allTris.reserve(triCount);
    Box whole;
    for (size_t t = 0; t < triCount; ++t) {
        float uv[3][2];
        for (int k = 0; k < 3; ++k) {
            const size_t c = list.triangles[t * 3 + static_cast<size_t>(k)];
            const float* s = &list.surface[c * 8];
            rayBoxes[t].Add(s);
            whole.Add(s);
            uv[k][0] = list.uvs[c * 2];
            uv[k][1] = list.uvs[c * 2 + 1];
            const float flat[3] = {uv[k][0], uv[k][1], 0.0f};
            uvBoxes[t].Add(flat);
        }
        allTris.push_back(static_cast<int32_t>(t));
        if (uvParts) {
            const int32_t part = mesh.Faces()[static_cast<size_t>(cornerFace[list.triangles[t * 3]])].material;
            if (std::find(uvParts->begin(), uvParts->end(), part) == uvParts->end()) continue;
        }
        const double area = static_cast<double>(uv[1][0] - uv[0][0]) * (uv[2][1] - uv[0][1]) -
                            static_cast<double>(uv[1][1] - uv[0][1]) * (uv[2][0] - uv[0][0]);
        if (std::isfinite(area) && std::fabs(area) > 1e-12) mappedTris.push_back(static_cast<int32_t>(t));
    }
    if (mappedTris.empty()) {
        error = uvParts ? "no face of this material has area in the UV layout" : "no face has area in the UV layout: {op:\"uv\", projection:\"box\"} lays them out";
        return false;
    }

    Tree uvTree, rayTree;
    uvTree.Build(uvBoxes, mappedTris);
    rayTree.Build(rayBoxes, allTris);
    High high;
    if (highMesh && !ReadHigh(*highMesh, high, error)) return false;

    // The triangle records sit in the UV tree's leaf order, so a leaf names a run of them.
    const size_t mapped = uvTree.order.size();
    const size_t uvNodes = mapped * 9;
    const size_t rayNodes = uvNodes + uvTree.nodes.size() * 2;
    const size_t rayTriangles = rayNodes + rayTree.nodes.size() * 2;
    const size_t highNodes = rayTriangles + triCount * 3;
    const size_t highTris = highNodes + high.tree.nodes.size() * 2;
    const size_t highShading = highTris + high.triangles * 3;
    const size_t total = highShading + high.triangles * 3;
    const size_t width = static_cast<size_t>(kBakeDataWidth);
    const size_t height = (total + width - 1) / width;
    if (height > 16384) {
        error = "the mesh has too many triangles to bake (" + std::to_string(triCount + high.triangles) + ")";
        return false;
    }
    out.texels.assign(width * height * 4, 0.0f);

    for (size_t i = 0; i < mapped; ++i) {
        const size_t t = static_cast<size_t>(uvTree.order[i]);
        const float* corner[3];
        for (int k = 0; k < 3; ++k) {
            const size_t c = list.triangles[t * 3 + static_cast<size_t>(k)];
            const float* s = &list.surface[c * 8];
            corner[k] = s;
            Put(out.texels, i * 9 + static_cast<size_t>(k), s[0], s[1], s[2], list.uvs[c * 2]);
            Put(out.texels, i * 9 + 3 + static_cast<size_t>(k), s[3], s[4], s[5], list.uvs[c * 2 + 1]);
        }
        const double e1[3] = {static_cast<double>(corner[1][0]) - corner[0][0], static_cast<double>(corner[1][1]) - corner[0][1],
                              static_cast<double>(corner[1][2]) - corner[0][2]};
        const double e2[3] = {static_cast<double>(corner[2][0]) - corner[0][0], static_cast<double>(corner[2][1]) - corner[0][1],
                              static_cast<double>(corner[2][2]) - corner[0][2]};
        double n[3] = {e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]};
        const double len = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
        if (len > 1e-30) {
            n[0] /= len;
            n[1] /= len;
            n[2] /= len;
        } else {
            n[0] = corner[0][3];
            n[1] = corner[0][4];
            n[2] = corner[0][5];
        }
        const int32_t island = islandOf[static_cast<size_t>(cornerFace[list.triangles[t * 3]])];
        Put(out.texels, i * 9 + 6, static_cast<float>(n[0]), static_cast<float>(n[1]), static_cast<float>(n[2]), static_cast<float>(island));
        const float* b = &islandBox[static_cast<size_t>(island) * 4];
        Put(out.texels, i * 9 + 7, b[0], b[1], b[2], b[3]);
        const uint16_t part = mesh.Faces()[static_cast<size_t>(cornerFace[list.triangles[t * 3]])].material;
        Put(out.texels, i * 9 + 8, static_cast<float>(part), 0, 0, 0);
    }
    for (size_t i = 0; i < uvTree.nodes.size(); ++i) {
        const Tree::Node& n = uvTree.nodes[i];
        Put(out.texels, uvNodes + i * 2, n.box.lo[0], n.box.lo[1], n.box.hi[0], n.box.hi[1]);
        if (n.left >= 0) Put(out.texels, uvNodes + i * 2 + 1, static_cast<float>(n.left), static_cast<float>(n.right), 0, 0);
        else Put(out.texels, uvNodes + i * 2 + 1, static_cast<float>(-n.first - 1), static_cast<float>(n.count), 0, 0);
    }
    for (size_t i = 0; i < rayTree.nodes.size(); ++i) {
        const Tree::Node& n = rayTree.nodes[i];
        const float a = n.left >= 0 ? static_cast<float>(n.left) : static_cast<float>(-n.first - 1);
        const float b = n.left >= 0 ? static_cast<float>(n.right) : static_cast<float>(n.count);
        Put(out.texels, rayNodes + i * 2, n.box.lo[0], n.box.lo[1], n.box.lo[2], a);
        Put(out.texels, rayNodes + i * 2 + 1, n.box.hi[0], n.box.hi[1], n.box.hi[2], b);
    }
    for (size_t i = 0; i < triCount; ++i) {
        const size_t t = static_cast<size_t>(rayTree.order[i]);
        const float* p[3];
        for (int k = 0; k < 3; ++k) p[k] = &list.surface[static_cast<size_t>(list.triangles[t * 3 + static_cast<size_t>(k)]) * 8];
        Put(out.texels, rayTriangles + i * 3, p[0][0], p[0][1], p[0][2], 0);
        Put(out.texels, rayTriangles + i * 3 + 1, p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2], 0);
        Put(out.texels, rayTriangles + i * 3 + 2, p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2], 0);
    }

    for (size_t i = 0; i < high.tree.nodes.size(); ++i) {
        const Tree::Node& n = high.tree.nodes[i];
        const float a = n.left >= 0 ? static_cast<float>(n.left) : static_cast<float>(-n.first - 1);
        const float b = n.left >= 0 ? static_cast<float>(n.right) : static_cast<float>(n.count);
        Put(out.texels, highNodes + i * 2, n.box.lo[0], n.box.lo[1], n.box.lo[2], a);
        Put(out.texels, highNodes + i * 2 + 1, n.box.hi[0], n.box.hi[1], n.box.hi[2], b);
    }
    for (size_t i = 0; i < high.triangles; ++i) {
        const size_t t = static_cast<size_t>(high.tree.order[i]);
        const float* p[3];
        float k[3];
        for (int c = 0; c < 3; ++c) {
            const size_t corner = high.list.triangles[t * 3 + static_cast<size_t>(c)];
            p[c] = &high.list.surface[corner * 8];
            k[c] = high.curvature[static_cast<size_t>(high.cornerVertex[corner])];
        }
        Put(out.texels, highTris + i * 3, p[0][0], p[0][1], p[0][2], 0);
        Put(out.texels, highTris + i * 3 + 1, p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2], 0);
        Put(out.texels, highTris + i * 3 + 2, p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2], 0);
        for (int c = 0; c < 3; ++c) Put(out.texels, highShading + i * 3 + static_cast<size_t>(c), p[c][3], p[c][4], p[c][5], k[c]);
    }
    if (highMesh) {
        out.highTriangles = static_cast<int>(high.triangles);
        out.highNodes = static_cast<int>(highNodes);
        out.highTris = static_cast<int>(highTris);
        out.highShading = static_cast<int>(highShading);
        for (int k = 0; k < 3; ++k) {
            out.highLo[k] = high.box.lo[k];
            out.highHi[k] = high.box.hi[k];
        }
    }
    out.height = static_cast<int>(height);
    out.triangles = static_cast<int>(triCount);
    out.mapped = static_cast<int>(mapped);
    out.islands = islandCount;
    out.uvNodes = static_cast<int>(uvNodes);
    out.rayNodes = static_cast<int>(rayNodes);
    out.rayTriangles = static_cast<int>(rayTriangles);
    for (int k = 0; k < 3; ++k) {
        out.lo[k] = whole.lo[k];
        out.hi[k] = whole.hi[k];
    }
    return true;
}

} // namespace magerie::mesh
