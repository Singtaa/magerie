#pragma once
// What a script owns natively (#1092): every texture reference a binding
// handed it, and every graph, pipeline and action log it created. The
// registries outlive the runtime (a JS reload makes a new one, and the new
// script creates its own), so what the old script still held at its
// teardown stayed registered with nothing left to release it: m88's golden
// counted one more graph, pipeline and action log and ~5 more textures a
// reload, 7 MB. The ledger's destructor, run by the runtime's DestroyStates
// while the context is alive, releases them and logs how many there were, so
// a future leak shows as a number.
//
//   return JSValue(c, HandOutTexture(c, resultId));   // an OwnedTexture result
//
// Every binding declared to return an OwnedTexture hands it out through
// HandOutTexture (scripts/check-handle-ownership.mjs gates it). A handout
// the ledger misses only leaks. A reference the ledger counts that the
// script has given back would be released twice, so only the release
// bindings (gpu.releaseTexture, a pipeline's releaseTexture) take a count
// back, and no binding takes over a script's reference without retaining
// its own. Main thread only.
extern "C" {
#include "quickjs.h"
}
#include <cstddef>
#include <string>
#include <unordered_map>
#include <unordered_set>

namespace magerie {

class JSRuntime;
class TextureRegistry;

// One per runtime (JSRuntime::CreateState, bindings/BindingStates.cpp).
struct RuntimeLedger {
    static constexpr const char* kName = "RuntimeLedger";
    explicit RuntimeLedger(JSRuntime& runtime) : _runtime(&runtime) {}
    RuntimeLedger(const RuntimeLedger&) = delete;
    RuntimeLedger& operator=(const RuntimeLedger&) = delete;
    ~RuntimeLedger();

    std::unordered_map<std::string, size_t> textures;   // id -> references the script holds
    std::unordered_set<std::string> graphs, pipelines, actionLogs;
    std::unordered_set<std::string> meshes;                    // editable meshes (magerie.mesh.create)
    std::unordered_set<std::string> sceneViews;                // scene views (magerie.sceneView.create)
    std::unordered_set<std::string> scenes;                    // scenes (magerie.scene.create)
    std::unordered_set<std::string> effects;                   // effects (magerie.effect.create)
    std::unordered_map<std::string, size_t> meshSnapshots;    // snapshot id -> references held

private:
    JSRuntime* _runtime;
};

enum class LedgerKind { Graph, Pipeline, ActionLog, Mesh, SceneView, Scene, Effect };

// The texture id as a JS string, its reference now the script's. "" holds
// nothing. Every OwnedTexture a binding hands back goes through here.
::JSValue HandOutTexture(JSContext* c, const std::string& textureId);
// The script took one more reference (retainTexture) or gave one back
// (releaseTexture). The caller does the registry's retain or release.
void NoteTextureRetained(JSContext* c, const std::string& textureId);
void NoteTextureReleased(JSContext* c, const std::string& textureId);
// The script created a graph, pipeline or action log, or released one.
void NoteCreated(JSContext* c, LedgerKind kind, const std::string& id);
void NoteReleased(JSContext* c, LedgerKind kind, const std::string& id);
// The script took or gave back a reference to a mesh snapshot (the Mesh
// port's value); the caller does the registry's retain or release.
void NoteSnapshotRetained(JSContext* c, const std::string& snapshotId);
void NoteSnapshotReleased(JSContext* c, const std::string& snapshotId);
// A texture minted for a script whose runtime went before the result came
// back (an async decode finishing after a reload): nobody can own it.
void DropUnclaimedTexture(TextureRegistry* textures, const std::string& textureId);

} // namespace magerie
