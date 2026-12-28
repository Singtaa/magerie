// The 3D viewport's typed numbers (docs/design/3d-mesh.md 12 row 1, Maya's
// numeric input in the drag itself): while a gizmo drag on an axis or a
// live op runs, the digits, the point, minus and Backspace build a number
// that drives it exactly, and the readout says it. The snaps held in a drag too.

#include "elements/MeshViewElement.h"
#include "mesh/MeshEngine.h"

#include <cstdio>
#include <cstdlib>
#include <utility>

namespace magerie {

using mesh::GizmoTool;

bool MeshViewElement::TakesNumber() const {
    if (_live) return mesh::LiveOpTakesNumber(*_live);
    // A scene's Move takes no typed number yet.
    return _drag == Drag::Gizmo && !_sceneMoving && mesh::GizmoTakesNumber(_gizmo);
}

// One key into the number; false when it is no number key (IsNumberCode).
bool MeshViewElement::TypeKey(const std::string& code) {
    if (code.size() == 6 && code.compare(0, 5, "Digit") == 0 && code[5] >= '0' && code[5] <= '9') _typed += code[5];
    else if (code.size() == 7 && code.compare(0, 6, "Numpad") == 0 && code[6] >= '0' && code[6] <= '9') _typed += code[6];
    else if (code == "Period" || code == "NumpadDecimal") { if (_typed.find('.') == std::string::npos) _typed += '.'; }
    else if (code == "Minus" || code == "NumpadSubtract") _typed = !_typed.empty() && _typed[0] == '-' ? _typed.substr(1) : "-" + _typed;
    else if (code == "Backspace") { if (!_typed.empty()) _typed.pop_back(); }
    else return false;
    return true;
}

bool MeshViewElement::HoldSnap(const KeyboardEvent& event, bool down) {
    if (event.CmdKey()) return false;
    // V is two things while a gizmo is up: held over a drag it snaps to
    // vertices, tapped it is the board's pointer key. Only the release tells
    // them apart.
    if (event.code == "KeyV") {
        if (down && !_snapV) _tapV = _drag == Drag::None && !event.ShiftKey() && !event.AltKey();
        else if (!down && std::exchange(_tapV, false)) Emit("{\"type\":\"pointerTool\"}");
    }
    (event.code == "KeyX" ? _snapX : event.code == "KeyV" ? _snapV : _snapC) = down;
    if (_drag == Drag::Gizmo && _pointerX >= 0 && _typed.empty()) UpdateGizmo(_pointerX, _pointerY);
    return true;
}

void MeshViewElement::ApplyTyped() {
    // Nothing typed yet but a sign or a point reads as nothing moved.
    const bool scale = !_live && _gizmo.tool == GizmoTool::Scale;
    char* end = nullptr;
    double value = std::strtod(_typed.c_str(), &end);
    if (end == _typed.c_str()) value = scale ? 1.0 : 0.0;
    if (_live) {
        if (const mesh::MeshEngine* e = Engine()) mesh::SetLiveOpAmount(*_live, e->Data(), value);
    } else if (_drag == Drag::Gizmo) {
        mesh::GizmoTypedMatrix(_gizmo, View(), value, _matrix);
        ApplyMatrix();
    }
    Repaint();
}

void MeshViewElement::ClearTyped() {
    if (_typed.empty()) return;
    _typed.clear();
    EmitTyped();
}

void MeshViewElement::EmitTyped() {
    // Extrude, Inset and Bevel say their amount while the pointer drives it,
    // and that a number can be typed; sent only when
    // the words change, so a drag is not a message per move.
    const bool amount = _live && mesh::LiveOpTakesNumber(*_live);
    const char* opWord = !amount ? "" : mesh::LiveOpWord(*_live);
    // Slide Vertex's number is a share of the edge, the others metres.
    const char* liveUnit = _live && _live->name == "vertexSlide" ? "" : " m";
    std::string payload;
    if (_typed.empty() && amount) {
        char num[32];
        std::snprintf(num, sizeof(num), "%.2f", _live->amount);
        payload = std::string("{\"type\":\"typed\",\"text\":\"") + opWord + "  " + num + liveUnit + "\",\"hint\":\"Type a number\"}";
    } else if (_typed.empty()) {
        payload = "{\"type\":\"typed\",\"text\":null}";
    }
    if (!payload.empty()) {
        if (payload != _readout) Emit(payload);
        _readout = payload;
        return;
    }
    std::string text;
    if (_live) {
        text = std::string(opWord[0] ? opWord : "Bevel") + "  " + _typed + liveUnit;
    } else {
        const char* tool = _gizmo.tool == GizmoTool::Move ? "Move" : _gizmo.tool == GizmoTool::Rotate ? "Rotate" : "Scale";
        const std::string axis = mesh::GizmoAxisWord(_gizmo);
        const char* unit = _gizmo.tool == GizmoTool::Move ? " m" : _gizmo.tool == GizmoTool::Rotate ? "\u00b0" : "";
        text = tool + (axis.empty() ? std::string() : " " + axis) + "  " + _typed + unit;
    }
    _readout = "{\"type\":\"typed\",\"text\":\"" + text + "\"}";
    Emit(_readout);
}

} // namespace magerie
