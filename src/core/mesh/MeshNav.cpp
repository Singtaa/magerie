#include "mesh/MeshNav.h"

#include "mesh/MeshPrimitives.h"

#include <algorithm>
#include <cmath>

namespace magerie::mesh {

namespace {

void Normalize(double v[3]) {
    const double len = std::sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    if (len > 1e-20) {
        v[0] /= len;
        v[1] /= len;
        v[2] /= len;
    }
}

double TanHalf(double fovYDegrees) {
    double s, c;
    DetSinCos(fovYDegrees * 0.5 / 360.0, s, c);
    return std::fabs(c) > 1e-12 ? s / c : 1e6;
}

// Pitch stays short of straight up and down, where the yaw would be lost.
double ClampPitch(double p) { return std::clamp(p, -89.5, 89.5); }

// Yaw wrapped to (-180, 180], so a long orbit keeps its precision.
double WrapYaw(double y) {
    y = std::fmod(y, 360.0);
    if (y > 180.0) y -= 360.0;
    if (y <= -180.0) y += 360.0;
    return y;
}

void EyeFrom(const OrbitCamera& c, double eye[3]) {
    double sy, cy, sp, cp;
    DetSinCos(c.yaw / 360.0, sy, cy);
    DetSinCos(c.pitch / 360.0, sp, cp);
    eye[0] = c.target[0] + c.distance * cp * sy;
    eye[1] = c.target[1] + c.distance * sp;
    eye[2] = c.target[2] + c.distance * cp * cy;
}

} // namespace

double TanHalfFov(double fovYDegrees) { return TanHalf(fovYDegrees); }

CameraBasis BasisOf(const OrbitCamera& c) {
    CameraBasis b{};
    EyeFrom(c, b.eye);
    for (int k = 0; k < 3; ++k) b.forward[k] = c.target[k] - b.eye[k];
    Normalize(b.forward);
    // As CameraMatrices: right = forward x world up, up = right x forward;
    // straight down or up (Top, Bottom), screen-up is the yaw's ground
    // direction away from the eye.
    double up[3] = {0, 1, 0};
    double sy, cy, sp, cp;
    DetSinCos(c.yaw / 360.0, sy, cy);
    DetSinCos(c.pitch / 360.0, sp, cp);
    if (std::fabs(cp) < 1e-9) {
        up[0] = -sy * (sp > 0 ? 1 : -1);
        up[1] = 0;
        up[2] = -cy * (sp > 0 ? 1 : -1);
    }
    b.right[0] = b.forward[1] * up[2] - b.forward[2] * up[1];
    b.right[1] = b.forward[2] * up[0] - b.forward[0] * up[2];
    b.right[2] = b.forward[0] * up[1] - b.forward[1] * up[0];
    Normalize(b.right);
    b.up[0] = b.right[1] * b.forward[2] - b.right[2] * b.forward[1];
    b.up[1] = b.right[2] * b.forward[0] - b.right[0] * b.forward[2];
    b.up[2] = b.right[0] * b.forward[1] - b.right[1] * b.forward[0];
    return b;
}

void Orbit(OrbitCamera& c, double dx, double dy) {
    // Raising the yaw moves the eye to the screen's right, so the object
    // turns left: a drag to the right lowers it.
    c.yaw = WrapYaw(c.yaw - dx * kOrbitDegreesPerPixel);
    c.pitch = ClampPitch(c.pitch + dy * kOrbitDegreesPerPixel);
}

void Pan(OrbitCamera& c, double dx, double dy, double viewportHeight) {
    const CameraBasis b = BasisOf(c);
    const double perPixel = 2.0 * c.distance * TanHalf(c.fovY) / std::max(1.0, viewportHeight);
    for (int k = 0; k < 3; ++k) c.target[k] += (-b.right[k] * dx + b.up[k] * dy) * perPixel;
}

void Dolly(OrbitCamera& c, double amount) {
    c.distance = std::max(kMinDistance, c.distance * std::exp(-amount));
}

void FlyLook(OrbitCamera& c, double dx, double dy) {
    double eye[3];
    EyeFrom(c, eye);
    // Looking right turns the view right: the eye's own yaw is the orbit's
    // turned half way round, so the signs match Orbit's.
    c.yaw = WrapYaw(c.yaw - dx * kOrbitDegreesPerPixel);
    c.pitch = ClampPitch(c.pitch + dy * kOrbitDegreesPerPixel);
    const CameraBasis b = BasisOf(c);
    for (int k = 0; k < 3; ++k) c.target[k] = eye[k] + b.forward[k] * c.distance;
}

void FlyMove(OrbitCamera& c, double forward, double right, double up) {
    const CameraBasis b = BasisOf(c);
    for (int k = 0; k < 3; ++k) c.target[k] += b.forward[k] * forward + b.right[k] * right;
    c.target[1] += up;
}

void FrameBounds(OrbitCamera& c, const double mn[3], const double mx[3], double aspect, double top, double bottom) {
    top = std::isfinite(top) ? std::clamp(top, 0.0, 0.4) : 0.0;
    bottom = std::isfinite(bottom) ? std::clamp(bottom, 0.0, 0.4) : 0.0;
    const double shown = 1.0 - top - bottom;
    double r2 = 0;
    for (int k = 0; k < 3; ++k) {
        c.target[k] = 0.5 * (mn[k] + mx[k]);
        const double d = mx[k] - mn[k];
        r2 += d * d;
    }
    // A single vertex frames as a small sphere around it.
    const double r = std::max(0.1, 0.5 * std::sqrt(r2));
    const double tanHalfY = TanHalf(c.fovY);
    const double tanHalf = std::min(tanHalfY * shown, tanHalfY * std::max(0.05, aspect));
    c.distance = std::max(kMinDistance, (r / tanHalf) * std::sqrt(1.0 + tanHalf * tanHalf) * 1.08);
    if (top == bottom) return;
    // The clear band's middle is bottom - top above the screen's in NDC: the
    // eye goes that far down the screen's up, so the bounds move into it.
    // While the view is not steep the target goes straight down instead, to
    // the same picture (the distance takes the move's part along the view),
    // so it stays on the bounds' centre line and a turn keeps the body centred.
    const CameraBasis b = BasisOf(c);
    const double drop = (bottom - top) * c.distance * tanHalfY;
    if (b.up[1] > 0.5) {
        const double dy = drop / b.up[1];
        c.target[1] -= dy;
        c.distance = std::max(kMinDistance, c.distance - dy * b.forward[1]);
    } else {
        for (int k = 0; k < 3; ++k) c.target[k] -= b.up[k] * drop;
    }
}

bool Project(const OrbitCamera& c, double aspect, double width, double height, const double p[3], double& sx, double& sy, double& depth) {
    const CameraBasis b = BasisOf(c);
    const double d[3] = {p[0] - b.eye[0], p[1] - b.eye[1], p[2] - b.eye[2]};
    depth = d[0] * b.forward[0] + d[1] * b.forward[1] + d[2] * b.forward[2];
    if (depth <= 1e-9) return false;
    const double x = d[0] * b.right[0] + d[1] * b.right[1] + d[2] * b.right[2];
    const double y = d[0] * b.up[0] + d[1] * b.up[1] + d[2] * b.up[2];
    const double t = TanHalf(c.fovY);
    const double a = aspect > 1e-6 ? aspect : 1.0;
    // Orthographic: every point as far as the target is.
    const double scale = c.ortho ? c.distance : depth;
    const double ndcX = x / (scale * t * a);
    const double ndcY = y / (scale * t);
    sx = (ndcX + 1.0) * 0.5 * width;
    sy = (1.0 - ndcY) * 0.5 * height;
    return true;
}

void RayAt(const OrbitCamera& c, double aspect, double width, double height, double sx, double sy, double origin[3], double dir[3]) {
    const CameraBasis b = BasisOf(c);
    const double t = TanHalf(c.fovY);
    const double a = aspect > 1e-6 ? aspect : 1.0;
    const double ndcX = (sx / std::max(1.0, width)) * 2.0 - 1.0;
    const double ndcY = 1.0 - (sy / std::max(1.0, height)) * 2.0;
    if (c.ortho) {
        // Parallel rays from the eye's plane.
        for (int k = 0; k < 3; ++k) {
            origin[k] = b.eye[k] + (b.right[k] * ndcX * t * a + b.up[k] * ndcY * t) * c.distance;
            dir[k] = b.forward[k];
        }
        return;
    }
    for (int k = 0; k < 3; ++k) {
        origin[k] = b.eye[k];
        dir[k] = b.forward[k] + b.right[k] * ndcX * t * a + b.up[k] * ndcY * t;
    }
    Normalize(dir);
}

} // namespace magerie::mesh
