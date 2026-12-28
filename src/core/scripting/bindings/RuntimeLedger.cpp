#include "scripting/bindings/RuntimeLedger.h"
#include "scripting/JSRuntime.h"
#include "scripting/bindings/BindingServices.h"
#include "actions/ActionLog.h"
#include "graph/GraphCore.h"
#include "mesh/MeshRegistry.h"
#include "effect/Effect.h"
#include "scene/Scene.h"
#include "scene/SceneView.h"
#include "pipeline/Pipeline.h"
#include "renderer/TextureRegistry.h"
#include <cstdio>

namespace magerie {

namespace {

RuntimeLedger* LedgerOf(JSContext* c) { return c ? JSRuntime::FindState<RuntimeLedger>(c) : nullptr; }

std::unordered_set<std::string>* SetOf(RuntimeLedger& l, LedgerKind kind) {
    switch (kind) {
        case LedgerKind::Graph:     return &l.graphs;
        case LedgerKind::Pipeline:  return &l.pipelines;
        case LedgerKind::ActionLog: return &l.actionLogs;
        case LedgerKind::Mesh:      return &l.meshes;
        case LedgerKind::SceneView: return &l.sceneViews;
        case LedgerKind::Scene:     return &l.scenes;
        case LedgerKind::Effect:    return &l.effects;
    }
    return nullptr;
}

} // namespace

RuntimeLedger::~RuntimeLedger() {
    const BindingServices* svc = _runtime ? JSRuntime::Services(_runtime->GetContext()) : nullptr;
    if (!svc) return;
    size_t cached = 0, refs = 0;
    // A pipeline's cache holds one reference per output for its owner, who
    // releases it when the entry is evicted (OutputEvicted). The owner is
    // going, so the cache is cleared and each eviction answered here as the
    // script would have answered it: a reference the ledger counts for that
    // texture is the one given back. Main thread, so events come at once.
    for (const std::string& id : pipelines) {
        Pipeline* p = svc->pipelines ? svc->pipelines->Get(id) : nullptr;
        if (!p) continue;
        p->SetOnChange([&](const PipelineEvent& e) {
            if (e.kind != PipelineEventKind::OutputEvicted) return;
            if (!e.textureId.empty()) {
                auto it = textures.find(e.textureId);
                if (it != textures.end() && --it->second == 0) textures.erase(it);
                if (svc->textures) svc->textures->ReleaseTexture(e.textureId);
                ++cached;
            }
            if (e.handleKind == "mesh" && !e.handleId.empty()) {
                auto it = meshSnapshots.find(e.handleId);
                if (it != meshSnapshots.end() && --it->second == 0) meshSnapshots.erase(it);
                if (svc->meshes) svc->meshes->ReleaseSnapshot(e.handleId);
                ++cached;
            }
        });
        p->ClearCache();
        p->SetOnChange({});
        svc->pipelines->Release(id);
    }
    for (const std::string& id : graphs) if (svc->graphs) svc->graphs->Release(id);
    for (const std::string& id : actionLogs) if (svc->actionLogs) svc->actionLogs->Release(id);
    size_t snapshotRefs = 0;
    for (const auto& [id, n] : meshSnapshots) {
        snapshotRefs += n;
        for (size_t i = 0; i < n && svc->meshes; ++i) svc->meshes->ReleaseSnapshot(id);
    }
    for (const std::string& id : scenes) if (svc->scenes) svc->scenes->Release(id);
    for (const std::string& id : effects) if (svc->effects) svc->effects->Release(id);
    for (const std::string& id : sceneViews) if (svc->sceneViews) svc->sceneViews->Release(id);
    for (const std::string& id : meshes) if (svc->meshes) svc->meshes->Release(id);
    for (const auto& [id, n] : textures) {
        refs += n;
        for (size_t i = 0; i < n && svc->textures; ++i) svc->textures->ReleaseTexture(id);
    }
    if (refs || cached || !pipelines.empty() || !graphs.empty() || !actionLogs.empty() || !meshes.empty() || !sceneViews.empty() || !scenes.empty() || snapshotRefs) {
        fprintf(stderr, "[js-teardown] released what the script still held: %zu texture refs, %zu cached outputs, "
                        "%zu pipelines, %zu graphs, %zu action logs, %zu meshes, %zu scene views, %zu scenes, %zu mesh snapshot refs\n",
                refs, cached, pipelines.size(), graphs.size(), actionLogs.size(), meshes.size(), sceneViews.size(), scenes.size(), snapshotRefs);
    }
}

::JSValue HandOutTexture(JSContext* c, const std::string& textureId) {
    if (!textureId.empty()) {
        if (RuntimeLedger* l = LedgerOf(c)) ++l->textures[textureId];
    }
    return JS_NewString(c, textureId.c_str());
}

void NoteTextureRetained(JSContext* c, const std::string& textureId) {
    if (textureId.empty()) return;
    if (RuntimeLedger* l = LedgerOf(c)) ++l->textures[textureId];
}

void NoteTextureReleased(JSContext* c, const std::string& textureId) {
    RuntimeLedger* l = LedgerOf(c);
    if (!l) return;
    auto it = l->textures.find(textureId);
    if (it != l->textures.end() && --it->second == 0) l->textures.erase(it);
}

void NoteCreated(JSContext* c, LedgerKind kind, const std::string& id) {
    RuntimeLedger* l = LedgerOf(c);
    if (l && !id.empty()) SetOf(*l, kind)->insert(id);
}

void NoteReleased(JSContext* c, LedgerKind kind, const std::string& id) {
    if (RuntimeLedger* l = LedgerOf(c)) SetOf(*l, kind)->erase(id);
}

void NoteSnapshotRetained(JSContext* c, const std::string& snapshotId) {
    if (snapshotId.empty()) return;
    if (RuntimeLedger* l = LedgerOf(c)) ++l->meshSnapshots[snapshotId];
}

void NoteSnapshotReleased(JSContext* c, const std::string& snapshotId) {
    RuntimeLedger* l = LedgerOf(c);
    if (!l) return;
    auto it = l->meshSnapshots.find(snapshotId);
    if (it != l->meshSnapshots.end() && --it->second == 0) l->meshSnapshots.erase(it);
}

void DropUnclaimedTexture(TextureRegistry* textures, const std::string& textureId) {
    if (textures && !textureId.empty()) textures->ReleaseTexture(textureId);
}

} // namespace magerie
