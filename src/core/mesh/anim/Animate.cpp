#include "mesh/anim/Animate.h"

#include "mesh/anim/ClipEdit.h"

#include <algorithm>
#include <cmath>

namespace magerie::mesh::anim {

namespace {

void SampleLayer(const Rig& rig, const ClipLayer& layer, std::vector<double>& places, std::vector<double>& turns) {
    if (layer.edits && layer.clip) SampleEdited(rig, *layer.clip, layer.time, *layer.edits, places, turns, layer.endOfBlock);
    else SampleLocal(rig, layer.clip, layer.time, places, turns, layer.endOfBlock);
}

} // namespace

void PoseLayers(const Rig& rig, const ClipLayer* layers, size_t count, std::vector<double>& world) {
    const size_t n = rig.joints.size();
    std::vector<double> places, turns, layerPlaces, layerTurns;
    double total = 0;
    for (size_t i = 0; i < count; ++i) {
        const ClipLayer& layer = layers[i];
        if (!(layer.weight > 0) || !std::isfinite(layer.weight)) continue;
        if (total == 0) {
            SampleLayer(rig, layer, places, turns);
            total = layer.weight;
            continue;
        }
        SampleLayer(rig, layer, layerPlaces, layerTurns);
        // This layer's share of what is mixed so far: one at a time, so two
        // layers slerp exactly.
        const double t = layer.weight / (total + layer.weight);
        total += layer.weight;
        for (size_t k = 0; k < n * 3; ++k) places[k] += (layerPlaces[k] - places[k]) * t;
        for (size_t j = 0; j < n; ++j) {
            double* a = &turns[j * 4];
            const double* b0 = &layerTurns[j * 4];
            double dot = a[0] * b0[0] + a[1] * b0[1] + a[2] * b0[2] + a[3] * b0[3];
            // The short way: q and -q are one turn.
            const double sign = dot < 0 ? -1.0 : 1.0;
            dot *= sign;
            double wa = 1 - t, wb = t * sign;
            if (dot < 0.9995) {
                const double angle = std::acos(std::min(1.0, dot));
                const double s = std::sin(angle);
                wa = std::sin((1 - t) * angle) / s;
                wb = sign * std::sin(t * angle) / s;
            }
            double length = 0;
            for (int k = 0; k < 4; ++k) {
                a[k] = a[k] * wa + b0[k] * wb;
                length += a[k] * a[k];
            }
            length = std::sqrt(length);
            if (length > 1e-12) for (int k = 0; k < 4; ++k) a[k] /= length;
        }
    }
    if (total == 0) SampleLocal(rig, nullptr, 0, places, turns);
    ApplyHold(rig, places, turns);
    ApplyTwists(rig, turns);
    WorldFromLocal(rig, places, turns, world);
}

void SkinInto(const MeshData& mesh, const std::vector<double>& world, std::vector<float>& positions) {
    const auto& verts = mesh.Vertices();
    positions.resize(verts.size() * 3);
    const Rig* rig = mesh.GetRig();
    const bool skinned = rig && !rig->joints.empty() && mesh.HasWeights() && world.size() >= rig->joints.size() * 16;
    for (size_t i = 0; i < verts.size(); ++i) {
        const float* co = verts[i].co;
        float* out = &positions[i * 3];
        out[0] = co[0];
        out[1] = co[1];
        out[2] = co[2];
        if (!skinned) continue;
        const VertexWeights& w = mesh.Weights()[i];
        double sum[3] = {0, 0, 0}, total = 0;
        for (int k = 0; k < 4; ++k) {
            if (!(w.weight[k] > 0) || w.joint[k] >= rig->joints.size()) continue;
            // The joint's move from rest, as PosedPositions has it.
            const double* m = &world[static_cast<size_t>(w.joint[k]) * 16];
            const float* rest = rig->joints[w.joint[k]].at;
            const double x = co[0] - rest[0], y = co[1] - rest[1], z = co[2] - rest[2];
            sum[0] += w.weight[k] * (m[0] * x + m[4] * y + m[8] * z + m[12]);
            sum[1] += w.weight[k] * (m[1] * x + m[5] * y + m[9] * z + m[13]);
            sum[2] += w.weight[k] * (m[2] * x + m[6] * y + m[10] * z + m[14]);
            total += w.weight[k];
        }
        if (total > 0) for (int k = 0; k < 3; ++k) out[k] = static_cast<float>(sum[k] / total);
    }
}

bool JointWorld(const Rig& rig, const std::vector<double>& world, const std::string& joint, double out[16]) {
    const int32_t j = rig.JointIndex(joint);
    if (j < 0 || world.size() < (static_cast<size_t>(j) + 1) * 16) return false;
    std::copy_n(world.begin() + static_cast<ptrdiff_t>(j) * 16, 16, out);
    return true;
}

void MarkersBetween(const Clip& clip, double t0, double t1, std::vector<Mark>& out) {
    out.clear();
    if (!(t1 > t0) || clip.markers.empty()) return;
    const double length = clip.Length();
    std::vector<std::pair<double, const std::string*>> sorted;
    for (const auto& [name, at] : clip.markers) sorted.emplace_back(at, &name);
    std::sort(sorted.begin(), sorted.end());
    if (!clip.loop || !(length > 0)) {
        for (const auto& [at, name] : sorted) if (at >= t0 && at < t1) out.push_back({*name, at});
        return;
    }
    // Each lap the range touches, its marks at lap start + their time. A mark
    // at the length itself is the next lap's 0: wrapped, as the clip plays it.
    const double first = std::floor(t0 / length), last = std::floor(t1 / length);
    for (double lap = first; lap <= last && out.size() < 4096; ++lap) {
        for (const auto& [at, name] : sorted) {
            const double inLap = at >= length ? 0 : at;
            const double time = lap * length + inLap;
            if (time >= t0 && time < t1) out.push_back({*name, time});
        }
    }
    std::stable_sort(out.begin(), out.end(), [](const Mark& a, const Mark& b) { return a.time < b.time; });
}

double PlaybackClock::RangeEnd() const {
    const double end = rangeEnd < 0 ? length : std::min(rangeEnd, length);
    return std::max(end, std::min(rangeStart, length));
}

namespace {

// `t` into [start, end]: wrapped when looping, else held, and `stopped` set
// when it was held at an end.
double Fit(double t, double start, double end, bool loop, bool& stopped) {
    stopped = false;
    if (!(end > start)) return start;
    if (loop) {
        const double span = end - start;
        return start + (t - start - std::floor((t - start) / span) * span);
    }
    if (t >= end) {
        stopped = true;
        return end;
    }
    if (t <= start) {
        stopped = true;
        return start;
    }
    return t;
}

} // namespace

void PlaybackClock::Advance(double seconds) {
    if (!playing || !std::isfinite(seconds) || !std::isfinite(speed)) return;
    bool stopped = false;
    time = Fit(time + seconds * speed, std::min(rangeStart, length), RangeEnd(), loop, stopped);
    if (stopped) playing = false;
}

void PlaybackClock::Step(int frames) {
    playing = false;
    if (!(fps > 0)) return;
    bool stopped = false;
    const double frame = std::round(time * fps) + frames;
    time = Fit(frame / fps, std::min(rangeStart, length), RangeEnd(), loop, stopped);
}

void PlaybackClock::Scrub(double seconds) {
    if (!std::isfinite(seconds)) return;
    time = std::min(std::max(seconds, 0.0), std::max(length, 0.0));
}

uint32_t PlaybackClock::Frame() const {
    return fps > 0 && time > 0 ? static_cast<uint32_t>(std::lround(time * fps)) : 0;
}

} // namespace magerie::mesh::anim
