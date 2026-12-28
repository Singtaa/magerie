#include "app/App.h"
#include "canvas/Canvas.h"
#include "canvas/CanvasRegistry.h"
#include "app/AppSceneService.h"
#include "elements/KeyBandElement.h"
#include "elements/MeshViewElement.h"
#include "elements/SpreadsheetElement.h"
#include "elements/TerminalElement.h"
#include "mesh/MeshRegistry.h"
#include "sheet/SheetRegistry.h"
#include "terminal/TerminalEngine.h"

namespace magerie {

// The elements that draw a native service (a terminal, a sheet, a mesh)
// reach it, and App's pointer capture and redraw, through static pointers:
// the same multi-window model as TextElement::SetTextEngine. Initialize
// sets them once every service exists; Shutdown clears the ones that are
// still this App's, before the services die.

void App::WireHostedElements() {
    auto capture = [this](Element* e, bool on) {
        if (on) SetPointerCapture(e);
        else ReleasePointerCapture(e);
    };
    TerminalElement::SetTerminalEngine(_terminalEngine.get());
    TerminalElement::SetAppCallbacks(capture, [this]() { SetRenderDirty(); });
    KeyBandElement::SetAppCallbacks(capture, [this]() { SetRenderDirty(); });
    SpreadsheetElement::SetSheetRegistry(_sheetRegistry.get());
    MeshViewElement::SetMeshRegistry(_meshRegistry.get());
    MeshViewElement::SetTextureRegistry(_textureRegistry.get());
    MeshViewElement::SetLiveCanvasLookup([canvases = _canvasRegistry.get()](const std::string& id, uint64_t& revision, std::string* texture) {
        const Canvas* canvas = canvases ? canvases->Get(id) : nullptr;
        if (!canvas) return false;
        revision = canvas->LiveRevision();
        if (texture) *texture = canvas->OutputTextureId();
        return true;
    });
    if (!_sceneService && _sceneRegistry) _sceneService = MakeSceneService(*_sceneRegistry);
    MeshViewElement::SetScenes(_sceneService.get());
    MeshViewElement::SetAppCallbacks(capture, [this]() { SetRenderDirty(); }, [this]() { return _lastObservedModifiers; },
                                     [this]() { return Point(_mouseX, _mouseY); });
}

void App::UnwireHostedElements() {
    if (SpreadsheetElement::GetSheetRegistry() == _sheetRegistry.get()) {
        SpreadsheetElement::SetSheetRegistry(nullptr);
    }
    if (MeshViewElement::GetMeshRegistry() == _meshRegistry.get()) {
        MeshViewElement::SetMeshRegistry(nullptr);
        MeshViewElement::SetTextureRegistry(nullptr);
        MeshViewElement::SetLiveCanvasLookup(nullptr);
        MeshViewElement::SetScenes(nullptr);
        MeshViewElement::SetAppCallbacks(nullptr, nullptr, nullptr);
    }
    if (TerminalElement::GetTerminalEngine() == _terminalEngine.get()) {
        TerminalElement::SetTerminalEngine(nullptr);
        TerminalElement::SetAppCallbacks(nullptr, nullptr);
        KeyBandElement::SetAppCallbacks(nullptr, nullptr);
    }
}

} // namespace magerie
