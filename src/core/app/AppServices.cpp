#include "app/App.h"
#include "effect/Effect.h"
#include "mesh/MeshRegistry.h"
#include "webvideo/WebVideoHost.h"

#include <type_traits>
#include <utility>

namespace magerie {

// Once, in Initialize, when every service exists: the bindings see them all
// from here. After this, only Set and Release change a field.
void App::FillBindingServices(IRenderer* renderer, ITextEngine* textEngine) {
    _services = {.textures = _textureRegistry.get(), .tasks = _taskQueue.get(), .renderer = renderer,
                 .textEngine = textEngine, .canvases = _canvasRegistry.get(), .lasso = _lassoState.get(),
                 .graphs = _graphRegistry.get(), .actionLogs = _actionLogRegistry.get(),
                 .sessions = _sessionManagerRegistry.get(), .pipelines = _pipelineRegistry.get(),
                 .executors = _executorRegistry.get(), .evalLane = _evalLane.get(),
                 .animation = _animationController.get(), .sharedValues = _sharedValueRegistry.get(),
                 .terminals = _terminalEngine.get(), .video = _videoEngine.get(),
                 // The platform sets its window before Initialize: a fill that
                 // left it out would null it (js/tests/binding-services).
                 .dialogParentWindow = _dialogParentWindow, .workingCopies = _workingCopies.get(),
                 .sheets = _sheetRegistry.get(), .meshes = _meshRegistry.get(), .sceneViews = _sceneViewRegistry.get(), .scenes = _sceneRegistry.get(), .effects = _effectRegistry.get(),
                 .webVideo = _webVideo.get(), .takes = _takeRecorder.get(), .player = _takePlayer.get(),
                 .takeExport = _takeExport.get(),
                 .renderDirty = [](void* app) { static_cast<App*>(app)->SetRenderDirty(); }, .renderDirtyContext = this};
}

// Each BindingServices field against what App holds (#926 A6). App::Set sets
// both in one call and App::Release clears both; this is the check that a
// set-point added later does not forget the field. The golden path's quit
// check covers the clears.
std::vector<std::string> App::StaleBindingServicesForTests() const {
    const BindingServices& s = _services;
    const std::pair<const char*, bool> fields[] = {
        {"textures", s.textures == _textureRegistry.get()},
        {"tasks", s.tasks == _taskQueue.get()},
        {"renderer", s.renderer == _renderer},
        {"textEngine", s.textEngine == _textEngine},
        {"canvases", s.canvases == _canvasRegistry.get()},
        {"lasso", s.lasso == _lassoState.get()},
        {"graphs", s.graphs == _graphRegistry.get()},
        {"actionLogs", s.actionLogs == _actionLogRegistry.get()},
        {"sessions", s.sessions == _sessionManagerRegistry.get()},
        {"pipelines", s.pipelines == _pipelineRegistry.get()},
        {"executors", s.executors == _executorRegistry.get()},
        {"evalLane", s.evalLane == _evalLane.get()},
        {"animation", s.animation == _animationController.get()},
        {"sharedValues", s.sharedValues == _sharedValueRegistry.get()},
        {"terminals", s.terminals == _terminalEngine.get()},
        {"video", s.video == _videoEngine.get()},
        {"renderDirty", s.renderDirty != nullptr},
        {"renderDirtyContext", s.renderDirtyContext == this},
        {"dialogParentWindow", s.dialogParentWindow == _dialogParentWindow},
        {"workingCopies", s.workingCopies == _workingCopies.get()},
        {"sheets", s.sheets == _sheetRegistry.get()},
        {"meshes", s.meshes == _meshRegistry.get()},
        {"sceneViews", s.sceneViews == _sceneViewRegistry.get()},
        {"scenes", s.scenes == _sceneRegistry.get()},
        {"effects", s.effects == _effectRegistry.get()},
        {"webVideo", s.webVideo == _webVideo.get()},
        {"takes", s.takes == _takeRecorder.get()},
        {"player", s.player == _takePlayer.get()},
        {"takeExport", s.takeExport == _takeExport.get()},
    };
    static_assert(std::extent_v<decltype(fields)> == std::tuple_size_v<decltype(BindingServices{}.Fields())>,
                  "a BindingServices field is missing from StaleBindingServicesForTests");
    std::vector<std::string> stale;
    for (const auto& [name, current] : fields) {
        if (!current) stale.push_back(name);
    }
    return stale;
}

} // namespace magerie
