// The image planes half of MeshViewElement (Set A 1, docs/design/
// 3d-character-workflow.md): the board's pictures standing behind the mesh
// in the orthographic views along them, and the framing of a plane as it
// first shows. Drawn, never picked.

#include "elements/MeshViewElement.h"
#include "mesh/MeshEditorDraw.h"
#include "mesh/MeshNav.h"
#include "renderer/IRenderer.h"
#include "renderer/TextureRegistry.h"
#include <algorithm>

namespace magerie {

void MeshViewElement::SetPlanes(std::vector<PlaneSlot> planes) {
    _planes = std::move(planes);
    MarkRenderDirty();
}

int MeshViewElement::PlanesShown() const {
    int n = 0;
    for (const auto& p : _planes) {
        if (_bare || !mesh::PlaneFacesCamera(p.plane, _camera) || !s_textures) continue;
        int tw = 0, th = 0;
        if (s_textures->GetTexture(p.texture) && s_textures->GetTextureInfo(p.texture, tw, th) && tw > 0 && th > 0) ++n;
    }
    return n;
}

// Each plane facing the camera lands on screen as an upright rectangle (an
// orthographic view along its axis): its three corners give the rectangle,
// and which way they run gives a mirror when it is seen from behind.
void MeshViewElement::DrawPlanes(IRenderer& renderer, const Rect& r) {
    if (_bare || _planes.empty() || !s_textures) return;
    const mesh::PickView v = View();
    bool clipped = false;
    for (const auto& p : _planes) {
        if (!mesh::PlaneFacesCamera(p.plane, _camera)) continue;
        void* tex = s_textures->GetTexture(p.texture);
        int tw = 0, th = 0;
        if (!tex || !s_textures->GetTextureInfo(p.texture, tw, th) || tw <= 0 || th <= 0) continue;
        double bl[3], br[3], tl[3];
        mesh::PlaneCorners(p.plane, static_cast<double>(tw) / th, bl, br, tl);
        double x0, y0, x1, y1, x2, y2, d;
        if (!mesh::Project(_camera, v.Aspect(), v.width, v.height, bl, x0, y0, d) ||
            !mesh::Project(_camera, v.Aspect(), v.width, v.height, br, x1, y1, d) ||
            !mesh::Project(_camera, v.Aspect(), v.width, v.height, tl, x2, y2, d)) continue;
        // Orthographic and square on: bottom left to bottom right runs along
        // screen x, bottom left to top left along screen y.
        const float left = static_cast<float>(std::min(x0, x1)), right = static_cast<float>(std::max(x0, x1));
        const float top = static_cast<float>(std::min(y0, y2)), bottom = static_cast<float>(std::max(y0, y2));
        if (right - left < 0.5f || bottom - top < 0.5f) continue;
        const Rect dest(r.x + left, r.y + top, right - left, bottom - top);
        if (!clipped) {
            renderer.PushClip(r);
            clipped = true;
        }
        Transform2D flip;
        flip.scaleX = x1 < x0 ? -1.0f : 1.0f;
        flip.scaleY = y2 > y0 ? -1.0f : 1.0f;
        const bool flipped = !flip.IsIdentity();
        if (flipped) renderer.PushTransform(flip, dest);
        renderer.PushOpacity(static_cast<float>(std::clamp(p.plane.opacity, 0.0, 1.0)));
        renderer.DrawTexturedQuad(dest, tex);
        renderer.PopOpacity();
        if (flipped) renderer.PopTransform();
    }
    if (clipped) renderer.PopClip();
}

void MeshViewElement::FramePendingPlane() {
    if (!s_textures) return;
    for (const auto& p : _planes) {
        if (static_cast<int>(p.plane.view) != _framePlane) continue;
        int tw = 0, th = 0;
        if (!mesh::PlaneFacesCamera(p.plane, _camera) || !s_textures->GetTexture(p.texture) ||
            !s_textures->GetTextureInfo(p.texture, tw, th) || tw <= 0 || th <= 0) return;
        double mn[3] = {1e300, 1e300, 1e300}, mx[3] = {-1e300, -1e300, -1e300};
        const mesh::MeshData* m = Mesh();
        if (m && !m->Vertices().empty()) m->Bounds(mn, mx);
        double bl[3], br[3], tl[3];
        mesh::PlaneCorners(p.plane, static_cast<double>(tw) / th, bl, br, tl);
        for (int k = 0; k < 3; ++k) {
            const double tr = br[k] + tl[k] - bl[k];
            for (double c : {bl[k], br[k], tl[k], tr}) {
                mn[k] = std::min(mn[k], c);
                mx[k] = std::max(mx[k], c);
            }
        }
        _framePlane = -1;
        mesh::FrameBounds(_camera, mn, mx, View().Aspect());
        _cameraSet = true;
        Repaint();
        EndCameraMove();
        return;
    }
}

} // namespace magerie
