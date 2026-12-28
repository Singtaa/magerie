#include "video/Descriptor.h"

#include "json/Json.h"

namespace magerie {

namespace {

void ReadFilters(const json::Value& filters, std::vector<DescriptorFilter>& out) {
    for (const json::Value& f : filters.AsArray()) {
        if (!f.IsObject()) continue;
        out.push_back({ f.StringOr("ref", ""), f.BoolOr("enabled", true) });
    }
}

void ReadClip(const json::Value& c, DescriptorClip& clip) {
    if (const json::Value* src = c.FindObject("sourceRef")) {
        clip.hasSourceRef = true;
        clip.sourceRef.path = src->StringOr("path", "");
        clip.sourceRef.proxyPath = src->StringOr("proxyPath", "");
        clip.sourceRef.mattePath = src->StringOr("mattePath", "");
    }
    clip.kind = c.StringOr("kind", "");
    clip.timelineStart = c.NumberOr("timelineStart", 0);
    clip.duration = c.NumberOr("duration", 0);
    clip.sourceIn = c.NumberOr("sourceIn", 0);
    clip.speed = c.NumberOr("speed", 1);
    clip.volume = c.NumberOr("volume", 1);
    clip.muted = c.BoolOr("muted", false);
    clip.audioEnabled = c.BoolOr("audioEnabled", true);
    clip.fit = c.StringOr("fit", "fit");
    if (clip.fit.empty()) clip.fit = "fit";
    if (const json::Value* x = c.FindObject("transform")) {
        clip.tx = x->NumberOr("x", 0);
        clip.ty = x->NumberOr("y", 0);
        clip.scale = x->NumberOr("scale", 1);
        clip.rotation = x->NumberOr("rotation", 0);
        clip.opacity = x->NumberOr("opacity", 1);
    }
    clip.fadeInSec = c.NumberOr("fadeInSec", 0);
    clip.fadeOutSec = c.NumberOr("fadeOutSec", 0);
    if (const json::Value* ramps = c.FindArray("volumeRamps")) {
        for (const json::Value& p : ramps->AsArray()) {
            if (!p.IsObject()) continue;
            clip.volumeRamps.push_back({ p.NumberOr("t", 0), p.NumberOr("v", 1) });
        }
    }
    if (const json::Value* keys = c.FindArray("transformKeys")) {
        for (const json::Value& k : keys->AsArray()) {
            if (!k.IsObject()) continue;
            clip.transformKeys.push_back({ k.NumberOr("t", 0), k.NumberOr("x", 0), k.NumberOr("y", 0),
                                           k.NumberOr("scale", 1), k.NumberOr("rotation", 0), k.NumberOr("opacity", 1) });
        }
    }
    clip.liveFilter = c.StringOr("liveFilter", "");
    if (const json::Value* filters = c.FindArray("filters")) {
        clip.hasFilters = true;
        ReadFilters(*filters, clip.filters);
    }
    if (const json::Value* t = c.FindObject("transitionOut")) {
        clip.transitionType = t->StringOr("type", "");
        clip.transitionDurationSec = t->NumberOr("durationSec", 0);
        clip.transitionGraphRef = t->StringOr("graphRef", "");
    }
}

}  // namespace

bool ReadDescriptor(std::string_view json, Descriptor& out, std::string& error) {
    json::Value root;
    json::ParseError pe;
    if (!json::Parse(json, root, &pe)) {
        error = "descriptor is not valid JSON at byte " + std::to_string(pe.offset) + ": " + pe.message;
        return false;
    }
    if (!root.IsObject()) {
        error = "descriptor is not a JSON object";
        return false;
    }
    out = Descriptor{};
    out.width = root.NumberOr("width", 0);
    out.height = root.NumberOr("height", 0);
    out.fps = root.NumberOr("fps", 30);
    out.duration = root.NumberOr("duration", 0);
    out.previewTransparent = root.BoolOr("__previewTransparent", false);
    out.forceCustomCompositor = root.BoolOr("__forceCustomCompositor", false);
    out.cpuCompositor = root.BoolOr("__cpuCompositor", false);
    if (const json::Value* filters = root.FindArray("filters")) ReadFilters(*filters, out.filters);
    if (const json::Value* tracks = root.FindArray("tracks")) {
        for (const json::Value& t : tracks->AsArray()) {
            DescriptorTrack track;
            if (t.IsObject()) {
                track.kind = t.StringOr("kind", "");
                if (const json::Value* clips = t.FindArray("clips")) {
                    for (const json::Value& c : clips->AsArray()) {
                        if (!c.IsObject()) continue;
                        DescriptorClip clip;
                        ReadClip(c, clip);
                        track.clips.push_back(std::move(clip));
                    }
                }
            }
            out.tracks.push_back(std::move(track));
        }
    }
    return true;
}

}  // namespace magerie
