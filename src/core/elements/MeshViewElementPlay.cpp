// Clip playback in the 3D editor: the view's mesh shown playing one of its
// clips (src/core/mesh/anim/Animate.h's clock, blend and skinning). A pose shown,
// never kept, as Show Joints' bend is: the mesh is untouched, no op runs and
// no step is made. The posed copy is made once per content revision and
// its vertices and joints rewritten in place each frame, so playing costs
// one skinning pass a frame and no allocation. An edit of the mesh while it
// plays shows at once (the copy is made again). The clock is ticked in
// Prepare with the frame's elapsed time, and frames keep coming while it
// plays; a scrub or a step is exact.
//
// With no clip playing, a body that wears a Skeleton node shows that
// node's live pose (mesh/anim/LivePose.h) the same way: skinned into the
// same copy, again only when the pose or the mesh changes.

#include "elements/MeshViewElement.h"

#include "json/Json.h"
#include "mesh/MeshEngine.h"
#include "mesh/MeshRig.h"
#include "mesh/anim/LivePose.h"
#include "mesh/anim/Pose.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

namespace magerie {

void MeshViewElement::SetPlayback(const Playback* p) {
    if (!p || p->clip.empty()) {
        StopPlayback();
        return;
    }
    const mesh::MeshEngine* e = Engine();
    const mesh::Clip* clip = e ? e->PlaybackClip(p->clip) : nullptr;
    if (!clip) {
        StopPlayback();
        return;
    }
    if (p->clip != _playClip) {
        // A new clip starts at its start; a bend gives way to it.
        ClearBend();
        _clock = mesh::anim::PlaybackClock{};
        _playClip = p->clip;
        _played.reset();
        _liveVersion = 0;
    }
    _clock.length = clip->Length();
    _clock.fps = clip->fps > 0 ? clip->fps : 30;
    _clock.speed = std::isfinite(p->speed) ? std::clamp(p->speed, -16.0, 16.0) : 1;
    _clock.loop = p->loop;
    _clock.rangeStart = std::clamp(p->rangeStart, 0.0, _clock.length);
    _clock.rangeEnd = p->rangeEnd < 0 ? -1 : std::clamp(p->rangeEnd, _clock.rangeStart, _clock.length);
    if (p->setTime) _clock.Scrub(p->time);
    if (p->playing && !_clock.playing) {
        // Played from a range's end (or past it), it starts again at the range's start.
        const double end = _clock.RangeEnd();
        if (_clock.speed >= 0 ? _clock.time >= end : _clock.time <= std::min(_clock.rangeStart, _clock.length)) {
            _clock.time = _clock.speed >= 0 ? std::min(_clock.rangeStart, _clock.length) : end;
        }
        _lastPlay = std::chrono::steady_clock::now();
    }
    _clock.playing = p->playing;
    PosePlayed();
    EmitPlayback();
}

void MeshViewElement::StepPlayback(int frames) {
    if (_playClip.empty()) return;
    _clock.Step(frames);
    PosePlayed();
    EmitPlayback();
}

void MeshViewElement::StopPlayback() {
    const bool was = !_playClip.empty();
    _playClip.clear();
    _clock = mesh::anim::PlaybackClock{};
    _posedAt = -1;
    if (_played) {
        _played.reset();
        _playedRig.reset();
        Repaint();
    }
    if (was) EmitPlayback();
}

void MeshViewElement::PlayTick() {
    if (_playClip.empty()) {
        LiveTick();
        return;
    }
    const mesh::MeshEngine* e = Engine();
    const mesh::Clip* clip = e ? e->PlaybackClip(_playClip) : nullptr;
    if (!clip) {
        // The clip went (renamed, removed, undone): back to rest.
        StopPlayback();
        return;
    }
    const auto now = std::chrono::steady_clock::now();
    if (_clock.playing) {
        // A long stall (a breakpoint, a hidden window) is not a jump.
        const double dt = std::clamp(std::chrono::duration<double>(now - _lastPlay).count(), 0.0, 0.25);
        _clock.length = clip->Length();
        _clock.Advance(dt);
    }
    _lastPlay = now;
    if (_played && e->ContentRevision() == _playedContent && e->PlaybackRevision() == _playedClipRevision &&
        _clock.time == _posedAt && !_clock.playing) return;
    const double was = _posedAt;
    PosePlayed();
    if (_clock.playing || _clock.time != was) EmitPlayback();
}

void MeshViewElement::PosePlayed() {
    const mesh::MeshEngine* e = Engine();
    const mesh::MeshData* base = e ? &e->Data() : nullptr;
    const mesh::Rig* rig = base ? base->GetRig() : nullptr;
    const mesh::Clip* clip = rig ? e->PlaybackClip(_playClip) : nullptr;
    if (!clip) return;
    if (clip->loop && clip->frames > 0 && _clock.time >= clip->Length()) {
        _playWorld = mesh::PoseFrame(*rig, clip, clip->frames - 1);
    } else {
        const mesh::anim::ClipLayer layer{clip, _clock.time, 1};
        mesh::anim::PoseLayers(*rig, &layer, 1, _playWorld);
    }
    SkinPlayed(_playWorld);
    _playedClipRevision = e->PlaybackRevision();
    _posedAt = _clock.time;
}

void MeshViewElement::LiveTick() {
    const mesh::MeshEngine* e = Engine();
    const mesh::MeshData* base = e ? &e->Data() : nullptr;
    // The live pose set for the Rig the body wears now (one set before a
    // rig edit waits for the next Set), else the rig's kept pose
    // (anim/Pose.h). Component Mode edits the rest: the live pose only.
    const mesh::anim::LivePose* pose = base && base->GetRig() ? mesh::anim::ShowPose(base->WornFrom(), base->SharedRig()) : nullptr;
    if (pose && !pose->rig && _mode != mesh::EditMode::Object) pose = nullptr;
    if (!pose) {
        if (_liveVersion != 0) {
            _liveVersion = 0;
            _played.reset();
            _playedRig.reset();
            ++_poseRevision;
            Repaint();
        }
        return;
    }
    if (_played && _liveVersion == pose->version && e->ContentRevision() == _playedContent) return;
    SkinPlayed(pose->world);
    _liveVersion = pose->version;
}

void MeshViewElement::SkinPlayed(const std::vector<double>& world) {
    const mesh::MeshEngine* e = Engine();
    const mesh::MeshData* base = e ? &e->Data() : nullptr;
    const mesh::Rig* rig = base ? base->GetRig() : nullptr;
    if (!rig) return;
    if (!_played || e->ContentRevision() != _playedContent) {
        _played = std::make_shared<mesh::MeshData>(*base);
        _playedRig = std::make_shared<mesh::Rig>(*rig);
        _played->SetRig(_playedRig);
        _playedContent = e->ContentRevision();
    }
    mesh::anim::SkinInto(*base, world, _playPositions);
    _played->SetPosedPositions(_playPositions, base);
    // The joints where the pose puts them, for Show Joints over it.
    for (size_t j = 0; j < _playedRig->joints.size() && j * 16 + 14 < world.size(); ++j)
        for (size_t k = 0; k < 3; ++k) _playedRig->joints[j].at[k] = static_cast<float>(world[j * 16 + 12 + k]);
    ++_poseRevision;
    Repaint();
}

void MeshViewElement::EmitPlayback() {
    if (_playClip.empty()) {
        Emit("{\"type\":\"playback\",\"clip\":null,\"time\":0,\"frame\":0,\"frames\":0,\"length\":0,\"playing\":false}");
        return;
    }
    const mesh::MeshEngine* e = Engine();
    const mesh::Clip* clip = e ? e->PlaybackClip(_playClip) : nullptr;
    char tail[192];
    std::snprintf(tail, sizeof tail, ",\"time\":%.9g,\"frame\":%u,\"frames\":%u,\"length\":%.9g,\"playing\":%s}", _clock.time, _clock.Frame(),
                  clip ? clip->frames : 0u, _clock.length, _clock.playing ? "true" : "false");
    Emit("{\"type\":\"playback\",\"clip\":" + json::Quote(_playClip) + tail);
}

} // namespace magerie
