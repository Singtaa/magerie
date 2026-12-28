// The 3D viewport's camera moves that are not input: F and A framing (the
// selection, the whole mesh, or the Skeleton editor's glass and joints), an
// orbit by a delta, and the camera's end of a move reported to JS.

#include "elements/MeshViewElement.h"

#include "mesh/MeshEngine.h"
#include "mesh/MeshNav.h"

#include <algorithm>
#include <cmath>

namespace magerie {

using mesh::EditMode;

void MeshViewElement::EndCameraMove() {
    _holdAboveGround = false;
    Emit("{\"type\":\"camera\"}");
}

void MeshViewElement::OrbitBy(double dx, double dy) {
    // An orbit begun from a flat side view (Front, Back, Left, Right) keeps
    // the eye at or above the horizon until the gesture ends, so a small
    // turn from the side stays over the ground.
    if (_autoOrtho && std::fabs(_camera.pitch) < 1e-6) _holdAboveGround = true;
    mesh::Orbit(_camera, dx, dy);
    if (_holdAboveGround && _camera.pitch < 0) _camera.pitch = 0;
    Orbited();
    _cameraSet = true;
}

void MeshViewElement::SetFrameInsets(double top, double bottom) {
    _frameInsetTop = std::isfinite(top) ? std::max(0.0, top) : 0.0;
    _frameInsetBottom = std::isfinite(bottom) ? std::max(0.0, bottom) : 0.0;
}

void MeshViewElement::Frame(bool all) {
    if (_uvView) {
        UVFrame(all);
        return;
    }
    if (!_sceneId.empty()) return SceneFrame(all);
    const mesh::MeshData* m = Mesh();
    const mesh::PickView view = View();
    // The shares of the height chrome covers.
    const double top = std::min(_frameInsetTop, view.height) / view.height;
    const double bottom = std::min(_frameInsetBottom, view.height) / view.height;
    if (!_skeletonId.empty()) {
        double mn[3], mx[3];
        if (!SkeletonFrameBounds(m, mn, mx)) return;
        mesh::FrameBounds(_camera, mn, mx, view.Aspect(), top, bottom);
        _cameraSet = true;
        Repaint();
        EndCameraMove();
        return;
    }
    if (!m || m->Vertices().empty()) return;
    std::vector<int32_t> vs;
    if (!all && _mode != EditMode::Object) vs = SelectedVertices();
    double mn[3] = {1e300, 1e300, 1e300}, mx[3] = {-1e300, -1e300, -1e300};
    if (vs.empty()) {
        m->Bounds(mn, mx);
    } else {
        for (int32_t v : vs)
            for (int k = 0; k < 3; ++k) {
                mn[k] = std::min(mn[k], static_cast<double>(m->Vertices()[static_cast<size_t>(v)].co[k]));
                mx[k] = std::max(mx[k], static_cast<double>(m->Vertices()[static_cast<size_t>(v)].co[k]));
            }
    }
    mesh::FrameBounds(_camera, mn, mx, view.Aspect(), top, bottom);
    _cameraSet = true;
    Repaint();
    EndCameraMove();
}

void MeshViewElement::SetCamera(const mesh::OrbitCamera& camera) {
    _camera = camera;
    _cameraSet = true;
    _autoOrtho = false;
    _overlayDirty = true;
    MarkRenderDirty();
}

bool MeshViewElement::IsNavigating() const {
    return _drag == Drag::PendingOrbit || _drag == Drag::Orbit || _drag == Drag::Pan || _drag == Drag::Dolly || _drag == Drag::Fly || _drag == Drag::PendingRight;
}

} // namespace magerie
