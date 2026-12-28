#pragma once

// The App services bindings use (#926 A6), read per call through
// JSRuntime::Services(ctx) instead of App.h. App owns the struct and keeps it
// current: a field is null before App::Initialize and from the moment
// Shutdown releases that service (App::Release clears the owner and its field
// together; App::Set sets them together), so a binding that runs during shutdown, such as the PreShutdown
// backup, sees null exactly as it saw App's getters return null. Main thread
// only. Not an interface: no behaviour, only the services' addresses.

#include <cstddef>
#include <tuple>

namespace magerie {

class TextureRegistry;
class TaskQueue;
class IRenderer;
class ITextEngine;
class CanvasRegistry;
class LassoState;
class GraphRegistry;
class ActionLogRegistry;
class SessionManagerRegistry;
class PipelineRegistry;
class ExecutorRegistry;
class AnimationController;
class AnimatedValueRegistry;
class TerminalEngine;
class IVideoEngine;
class WorkingCopies;
class SheetRegistry;
namespace mesh { class MeshRegistry; }
namespace scene { class SceneViewRegistry; class SceneRegistry; }
namespace effect { class Registry; }
class WebVideoHost;
class TakeRecorder;
class TakePlayer;
class TakeExport;

struct BindingServices {
    TextureRegistry* textures = nullptr;
    TaskQueue* tasks = nullptr;
    IRenderer* renderer = nullptr;       // borrowed from the platform
    ITextEngine* textEngine = nullptr;   // borrowed from the platform
    CanvasRegistry* canvases = nullptr;
    LassoState* lasso = nullptr;
    GraphRegistry* graphs = nullptr;
    ActionLogRegistry* actionLogs = nullptr;
    SessionManagerRegistry* sessions = nullptr;
    PipelineRegistry* pipelines = nullptr;
    ExecutorRegistry* executors = nullptr;   // App's until ~App; cleared when JS is gone
    TaskQueue* evalLane = nullptr;           // the pipeline's single-worker lane
    AnimationController* animation = nullptr;
    AnimatedValueRegistry* sharedValues = nullptr;
    TerminalEngine* terminals = nullptr;     // App's until ~App; cleared when JS is gone
    IVideoEngine* video = nullptr;           // follows App::RecreateVideoEngineForTests
    void* dialogParentWindow = nullptr;      // the platform's window (NSWindow* / HWND), set before Initialize
    WorkingCopies* workingCopies = nullptr;  // made on first use (App::GetWorkingCopies)
    SheetRegistry* sheets = nullptr;         // spreadsheet workbooks (#1088)
    mesh::MeshRegistry* meshes = nullptr;    // Mesh nodes' meshes and snapshots (core/mesh)
    scene::SceneViewRegistry* sceneViews = nullptr;   // scene views: sources at many placements (core/scene)
    scene::SceneRegistry* scenes = nullptr;           // Scene nodes' scenes (core/scene)
    effect::Registry* effects = nullptr;              // Effect nodes' effects (core/effect)
    WebVideoHost* webVideo = nullptr;        // the window's live video players (core/webvideo)
    TakeRecorder* takes = nullptr;           // Record Mode's take recorder (core/record)
    TakePlayer* player = nullptr;            // Record Mode's take player (core/record)
    TakeExport* takeExport = nullptr;        // Record Mode's video export (core/record)
    // Marks the App's next frame dirty (App::SetRenderDirty), for bindings
    // whose change no element setter sees. Per App, unlike the process-wide
    // Element::MarkRenderDirty hook.
    void (*renderDirty)(void* context) = nullptr;
    void* renderDirtyContext = nullptr;

    // Every field, for Empty(). A field added above and not here fails the
    // static_assert below, so Shutdown's check cannot miss it.
    auto Fields() const {
        return std::tie(textures, tasks, renderer, textEngine, canvases, lasso, graphs, actionLogs, sessions,
                        pipelines, executors, evalLane, animation, sharedValues, terminals, video,
                        dialogParentWindow, workingCopies, sheets, meshes, sceneViews, scenes, effects, webVideo, takes, player, takeExport, renderDirty, renderDirtyContext);
    }
    void MarkRenderDirty() const {
        if (renderDirty) renderDirty(renderDirtyContext);
    }
    // True once Shutdown has released every service.
    bool Empty() const {
        return std::apply([](auto*... f) { return ((f == nullptr) && ...); }, Fields());
    }
};

static_assert(sizeof(BindingServices) == std::tuple_size_v<decltype(BindingServices{}.Fields())> * sizeof(void*),
              "a BindingServices field is missing from Fields()");

} // namespace magerie
