// The view cube's half of MeshViewElement (mesh/MeshViewCube.h): what is
// under the pointer, a press on a disc or the body, the turn by name, and
// its drawing over everything in the viewport's own pixels.

#include "elements/MeshViewElement.h"

#include "renderer/IRenderer.h"

#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

namespace magerie {

namespace {

std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.9g", std::isfinite(v) ? v : 0.0);
    return buf;
}

} // namespace

mesh::CubePart MeshViewElement::CubeHit(double lx, double ly) const {
    double cx, cy;
    mesh::CubeCentre(View().width, cx, cy);
    return mesh::HitViewCube(mesh::BasisOf(_camera), cx, cy, lx, ly);
}

void MeshViewElement::PressCube(mesh::CubePart part) {
    // The name shows under the cube: JS hears where its bottom is.
    double cx, cy;
    mesh::CubeCentre(View().width, cx, cy);
    const std::string under = ",\"x\":" + Num(cx) + ",\"y\":" + Num(cy + mesh::kCubeRadius) + "}";
    const char* name = nullptr;
    double yaw = 0, pitch = 0;
    if (mesh::CubeView(part, name, yaw, pitch)) {
        // That side, flat on, in the next frame: no turn and no blend, the view changes at once.
        _camera.yaw = yaw;
        _camera.pitch = pitch;
        _camera.ortho = true;
        _autoOrtho = true;
        _cameraSet = true;
        Emit(std::string("{\"type\":\"view\",\"name\":\"") + name + "\"" + under);
        EndCameraMove();
        Repaint();
    } else if (part == mesh::CubePart::Body) {
        _camera.ortho = !_camera.ortho;
        _autoOrtho = false;
        _cameraSet = true;
        Emit(std::string("{\"type\":\"view\",\"name\":\"") + (_camera.ortho ? "Orthographic" : "Perspective") + "\"" + under);
        EndCameraMove();
        Repaint();
    }
}

bool MeshViewElement::TurnTo(const std::string& word) {
    // The cube's centre: the flat (orthographic) view on or off.
    if (word == "cube") {
        PressCube(mesh::CubePart::Body);
        return true;
    }
    const mesh::CubePart parts[] = {mesh::CubePart::PosX, mesh::CubePart::NegX, mesh::CubePart::PosY,
                                    mesh::CubePart::NegY, mesh::CubePart::PosZ, mesh::CubePart::NegZ};
    for (mesh::CubePart p : parts) {
        if (word == mesh::CubePartWord(p)) {
            PressCube(p);
            return true;
        }
    }
    return false;
}

void MeshViewElement::Orbited() {
    _framePlane = -1;
    if (_autoOrtho) {
        _camera.ortho = false;
        _autoOrtho = false;
    }
}

void MeshViewElement::RenderCube(IRenderer& renderer, const Rect& r) {
    const float ox = r.x, oy = r.y;
    double cx, cy;
    mesh::CubeCentre(r.width, cx, cy);
    for (const mesh::CubeShape& s : mesh::ViewCubeShapes(mesh::BasisOf(_camera), cx, cy, _cubeHover)) {
        const Color colour(s.rgba[0], s.rgba[1], s.rgba[2], s.rgba[3]);
        if (s.kind == mesh::CubeShape::Kind::Polygon) {
            const size_t n = s.points.size() / 2;
            std::vector<uint32_t> idx;
            for (size_t i = 1; i + 1 < n; ++i) idx.insert(idx.end(), {0u, static_cast<uint32_t>(i), static_cast<uint32_t>(i + 1)});
            renderer.DrawTriangles(s.points.data(), n, idx.data(), idx.size(), colour, ox, oy);
        } else if (s.kind == mesh::CubeShape::Kind::Line) {
            const float x0 = s.points[0], y0 = s.points[1], x1 = s.points[2], y1 = s.points[3];
            const float dx = x1 - x0, dy = y1 - y0, len = std::sqrt(dx * dx + dy * dy);
            if (len < 1e-3f) continue;
            const float nx = -dy / len * s.width * 0.5f, ny = dx / len * s.width * 0.5f;
            const float v[8] = {x0 + nx, y0 + ny, x1 + nx, y1 + ny, x1 - nx, y1 - ny, x0 - nx, y0 - ny};
            const uint32_t idx[6] = {0, 1, 2, 0, 2, 3};
            renderer.DrawTriangles(v, 4, idx, 6, colour, ox, oy);
        } else {
            constexpr int kSides = 28;
            float v[(kSides + 1) * 2];
            uint32_t idx[kSides * 3];
            v[0] = s.x;
            v[1] = s.y;
            for (int i = 0; i < kSides; ++i) {
                const float a = 6.2831853f * static_cast<float>(i) / kSides;
                v[2 + i * 2] = s.x + s.radius * std::cos(a);
                v[3 + i * 2] = s.y + s.radius * std::sin(a);
                idx[i * 3] = 0;
                idx[i * 3 + 1] = 1 + static_cast<uint32_t>(i);
                idx[i * 3 + 2] = 1 + static_cast<uint32_t>((i + 1) % kSides);
            }
            renderer.DrawTriangles(v, kSides + 1, idx, kSides * 3, colour, ox, oy);
        }
    }
}

} // namespace magerie
