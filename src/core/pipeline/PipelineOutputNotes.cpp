#include "pipeline/PipelineOutputNotes.h"

#include "json/Json.h"

#include <algorithm>

namespace magerie {

void InheritTransient(const std::vector<NodePortOutput>& inputs, std::vector<NodePortOutput>& outputs) {
    const bool any = std::any_of(inputs.begin(), inputs.end(),
                                 [](const NodePortOutput& o) { return o.transient; });
    if (!any) return;
    for (auto& o : outputs) o.transient = true;
}

// The note an output carries under `key`: no texture, no handle, and a
// valueJson object that starts with it (cheap to reject before a parse).
static const json::Value* NoteOf(const NodePortOutput& o, const char* key, json::Value& parsed) {
    if (!o.textureId.empty() || !o.handleId.empty()) return nullptr;
    if (o.valueJson.rfind(std::string("{\"") + key + "\"", 0) != 0) return nullptr;
    if (!json::Parse(o.valueJson, parsed) || !parsed.IsObject()) return nullptr;
    return parsed.Find(key);
}

std::string ErrorOfOutputs(const std::vector<NodePortOutput>& outputs) {
    for (const auto& o : outputs) {
        if (o.transient) continue;
        json::Value v;
        const json::Value* m = NoteOf(o, "error", v);
        if (m && m->IsString()) return m->AsString().empty() ? std::string("failed") : m->AsString();
    }
    return {};
}

std::vector<std::string> WaitingOfOutputs(const std::vector<NodePortOutput>& outputs) {
    for (const auto& o : outputs) {
        json::Value v;
        const json::Value* w = NoteOf(o, "waiting", v);
        if (!w || !w->IsArray()) continue;
        std::vector<std::string> ports;
        for (const auto& p : w->AsArray()) if (p.IsString()) ports.push_back(p.AsString());
        if (!ports.empty()) return ports;
    }
    return {};
}

}  // namespace magerie
