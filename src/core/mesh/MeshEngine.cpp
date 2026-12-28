#include "mesh/MeshEngine.h"
#include "mesh/MeshRig.h"
#include "mesh/retarget/ClipRetarget.h"

#include "json/Json.h"
#include "mesh/MeshFormat.h"
#include "mesh/MeshWear.h"

#include <algorithm>
#include <iterator>

namespace magerie::mesh {

namespace {

// Selection steps keep at most this many toggled ids (4 bytes each), and
// this many steps, undo and redo together; past either the oldest steps go.
constexpr size_t kSelectionIdBudget = 4'000'000;
constexpr size_t kSelectionSteps = 2000;

std::vector<uint32_t> Toggled(const std::vector<uint32_t>& a, const std::vector<uint32_t>& b) {
    std::vector<uint32_t> out;
    std::set_symmetric_difference(a.begin(), a.end(), b.begin(), b.end(), std::back_inserter(out));
    return out;
}

template <typename T>
void CollectSelected(const std::vector<T>& items, std::vector<uint32_t>& out) {
    for (const T& item : items) if (item.flags & kSelected) out.push_back(item.id);
    std::sort(out.begin(), out.end());
}

} // namespace

MeshEngine::MeshEngine() : _mesh(std::make_shared<MeshData>()) {}

MeshData& MeshEngine::Writable() {
    if (_mesh.use_count() > 1) _mesh = std::make_shared<MeshData>(*_mesh);
    return *_mesh;
}

void MeshEngine::Changed(bool content) {
    ++_revision;
    if (content) {
        ++_contentRevision;
        _draft.reset();
        _retargetDraft.reset();
    }
}

bool MeshEngine::ApplyRetargetedClip(std::shared_ptr<const Clip> clip, const json::Value& request, const std::string& report, std::string& result, std::string& error) {
    OpOutcome outcome;
    bool edit = false;
    if (!AddRetargetedClip(*_mesh, std::move(clip), request, report, outcome, error)) return false;
    Land(outcome, result, edit);
    return true;
}

void MeshEngine::PreviewRetargetedClip(std::shared_ptr<const Clip> clip) {
    if (!clip && !_retargetDraft) return;
    _retargetDraft = std::move(clip);
    ++_playbackRevision;
}

const Clip* MeshEngine::PlaybackClip(const std::string& name) const {
    if (_retargetDraft && _retargetDraft->name == name) return _retargetDraft.get();
    const Rig* rig = _mesh->GetRig();
    return rig ? rig->FindClip(name) : nullptr;
}

bool MeshEngine::Apply(const std::string& opJson, std::string& result, bool& edit, std::string& error) {
    edit = false;
    json::Value op;
    if (!json::Parse(opJson, op)) {
        error = "the op is not JSON";
        return false;
    }
    OpOutcome outcome;
    // Whole-mesh ops read the mesh only; in-place ones write it, so they get
    // a private copy when it is shared.
    const std::string name = op.IsObject() ? op.StringOr("op", "") : std::string();
    const bool inPlace = name == "transform" || name == "select";
    MeshData& target = inPlace ? Writable() : *_mesh;
    if (!RunOp(op, target, outcome, error)) return false;
    Land(outcome, result, edit);
    return true;
}

bool MeshEngine::Wear(std::shared_ptr<const Rig> rig, const std::string& from, bool settle, std::string& result, bool& edit, std::string& error) {
    edit = false;
    OpOutcome outcome;
    if (!RunWear(*_mesh, std::move(rig), from, outcome, error)) return false;
    if (settle && outcome.edit && _undo.empty() && _redo.empty()) {
        // No step: what it replaces was never a state anyone saw.
        _mesh = outcome.replacement;
        result = OutcomeJson(outcome);
        Changed(true);
        return true;
    }
    Land(outcome, result, edit, false);
    return true;
}

bool MeshEngine::AdoptRig(std::shared_ptr<const Rig> rig, bool settle, std::string& result, bool& edit, std::string& error) {
    edit = false;
    OpOutcome outcome;
    if (!RunAdoptRig(*_mesh, std::move(rig), outcome, error)) return false;
    if (settle && _undo.empty() && _redo.empty()) {
        _mesh = outcome.replacement;
        result = OutcomeJson(outcome);
        Changed(true);
        return true;
    }
    Land(outcome, result, edit, false);
    return true;
}

bool MeshEngine::FitRig(const Rig& body, size_t& moved, std::string& error) {
    OpOutcome outcome;
    if (!RunFitRig(*_mesh, body, outcome, moved, error)) return false;
    if (outcome.replacement) {
        _mesh = outcome.replacement;
        Changed(true);
    }
    return true;
}

void MeshEngine::Land(OpOutcome& outcome, std::string& result, bool& edit, bool counts) {
    if (outcome.replacement) {
        outcome.inverse.before = _mesh;
        outcome.inverse.after = outcome.replacement;
        _mesh = outcome.replacement;
    }
    result = OutcomeJson(outcome);
    edit = outcome.edit;
    Changed(outcome.geometry);
    if (outcome.edit) {
        Step step;
        step.inverse = std::move(outcome.inverse);
        step.label = outcome.label;
        step.modeBefore = step.modeAfter = _mode;
        step.controlBefore = step.controlAfter = _control;
        step.fedBefore = step.fedAfter = _fedHash;
        step.editsBefore = _edits;
        if (counts) ++_edits;
        step.editsAfter = _edits;
        Push(std::move(step));
        Rebase();
    }
}

void MeshEngine::Feed(std::shared_ptr<const MeshData> source, bool step) {
    if (!source) return;
    if (!step) {
        LoadShared(std::move(source));
        _fedHash = Hash();
        _edits = 0;
        return;
    }
    Step s;
    s.inverse.kind = InverseRecord::Kind::WholeMesh;
    s.inverse.before = _mesh;
    // Shared, never written: Writable() copies it before the next edit.
    s.inverse.after = std::const_pointer_cast<MeshData>(source);
    s.label = "Take Input";
    s.modeBefore = s.modeAfter = _mode;
    s.controlBefore = s.controlAfter = _control;
    s.fedBefore = _fedHash;
    s.editsBefore = _edits;
    _mesh = s.inverse.after;
    Changed(true);
    _fedHash = Hash();
    _edits = 0;
    s.fedAfter = _fedHash;
    s.editsAfter = 0;
    Push(std::move(s));
    Rebase();
}

MeshEngine::Selected MeshEngine::ReadSelection() const {
    Selected s;
    CollectSelected(_mesh->Vertices(), s.verts);
    CollectSelected(_mesh->Edges(), s.edges);
    CollectSelected(_mesh->Faces(), s.faces);
    s.joints = _joints;
    std::sort(s.joints.begin(), s.joints.end());
    return s;
}

void MeshEngine::Rebase() {
    _base = ReadSelection();
    _baseMode = _mode;
    _baseControl = _control;
}

void MeshEngine::Toggle(const Step& step) {
    // A joint-only step leaves the mesh shared.
    if (!step.verts.empty() || !step.edges.empty() || !step.faces.empty()) {
        MeshData& m = Writable();
        for (uint32_t id : step.verts) if (int32_t i = m.IndexOfVertex(id); i >= 0) m.MutableVertices()[static_cast<size_t>(i)].flags ^= kSelected;
        for (uint32_t id : step.edges) if (int32_t i = m.IndexOfEdge(id); i >= 0) m.MutableEdges()[static_cast<size_t>(i)].flags ^= kSelected;
        for (uint32_t id : step.faces) if (int32_t i = m.IndexOfFace(id); i >= 0) m.MutableFaces()[static_cast<size_t>(i)].flags ^= kSelected;
    }
    // A joint the step took out goes; one it put in comes back last.
    for (uint32_t id : step.joints) {
        const auto at = std::find(_joints.begin(), _joints.end(), id);
        if (at != _joints.end()) _joints.erase(at);
        else _joints.push_back(id);
    }
    Changed(false);
}

void MeshEngine::SetJointSelection(std::vector<uint32_t> ids) {
    if (ids == _joints) return;
    _joints = std::move(ids);
    Changed(false);
}

void MeshEngine::SetControl(const std::string& name) {
    if (name == _control) return;
    _control = name;
    Changed(false);
}

void MeshEngine::Push(Step step) {
    // A new step ends the redo branch, as in every editor.
    for (const Step& r : _redo) {
        if (!r.selection) continue;
        _selectionIds -= r.Ids();
        --_selectionSteps;
    }
    _redo.clear();
    _redoSelections = 0;
    if (step.selection) {
        _selectionIds += step.Ids();
        ++_selectionSteps;
    } else {
        ++_undoEdits;
    }
    _undo.push_back(std::move(step));
    while (!_undo.empty() && (_undoEdits > _cap || _selectionIds > kSelectionIdBudget || _selectionSteps > kSelectionSteps)) {
        const Step& old = _undo.front();
        if (old.selection) {
            _selectionIds -= old.Ids();
            --_selectionSteps;
        } else {
            --_undoEdits;
        }
        _undo.pop_front();
    }
}

bool MeshEngine::CommitSelection(bool merge) {
    Selected now = ReadSelection();
    Step step;
    step.selection = true;
    step.verts = Toggled(_base.verts, now.verts);
    step.edges = Toggled(_base.edges, now.edges);
    step.faces = Toggled(_base.faces, now.faces);
    step.joints = Toggled(_base.joints, now.joints);
    if (step.Ids() == 0 && _mode == _baseMode && _control == _baseControl) return false;
    step.modeBefore = _baseMode;
    step.modeAfter = _mode;
    step.controlBefore = _baseControl;
    step.controlAfter = _control;
    _base = std::move(now);
    _baseMode = _mode;
    _baseControl = _control;
    if (merge && !_undo.empty() && _undo.back().selection && _redo.empty()) {
        Step& top = _undo.back();
        _selectionIds -= top.Ids();
        top.verts = Toggled(top.verts, step.verts);
        top.edges = Toggled(top.edges, step.edges);
        top.faces = Toggled(top.faces, step.faces);
        top.joints = Toggled(top.joints, step.joints);
        top.modeAfter = step.modeAfter;
        top.controlAfter = step.controlAfter;
        _selectionIds += top.Ids();
        return true;
    }
    Push(std::move(step));
    return true;
}

bool MeshEngine::UndoSelection() {
    if (_undo.empty() || !_undo.back().selection) return false;
    Step step = std::move(_undo.back());
    _undo.pop_back();
    Toggle(step);
    _mode = step.modeBefore;
    _control = step.controlBefore;
    ++_redoSelections;
    _redo.push_back(std::move(step));
    Rebase();
    return true;
}

bool MeshEngine::RedoSelection() {
    if (_redo.empty() || !_redo.back().selection) return false;
    Step step = std::move(_redo.back());
    _redo.pop_back();
    --_redoSelections;
    Toggle(step);
    _mode = step.modeAfter;
    _control = step.controlAfter;
    _undo.push_back(std::move(step));
    Rebase();
    return true;
}

void MeshEngine::PassSelections(std::deque<Step>& from, std::deque<Step>& to, bool undo) {
    while (!from.empty() && from.back().selection) {
        Step step = std::move(from.back());
        from.pop_back();
        Toggle(step);
        if (undo) ++_redoSelections;
        else --_redoSelections;
        to.push_back(std::move(step));
    }
}

std::string MeshEngine::UndoLabel() const {
    for (auto it = _undo.rbegin(); it != _undo.rend(); ++it) if (!it->selection) return it->label;
    return {};
}

void MeshEngine::ClearHistory() {
    _undo.clear();
    _redo.clear();
    _undoEdits = _redoSelections = _selectionIds = _selectionSteps = 0;
    Rebase();
}

bool MeshEngine::Undo() {
    if (_undoEdits == 0) return false;
    PassSelections(_undo, _redo, true);
    Step step = std::move(_undo.back());
    _undo.pop_back();
    --_undoEdits;
    const InverseRecord& inv = step.inverse;
    if (inv.kind == InverseRecord::Kind::WholeMesh) {
        _mesh = inv.before;
    } else if (inv.kind == InverseRecord::Kind::Moved) {
        auto& verts = Writable().MutableVertices();
        for (size_t i = 0; i < inv.indices.size(); ++i) {
            float* co = verts[static_cast<size_t>(inv.indices[i])].co;
            co[0] = inv.oldCo[i * 3];
            co[1] = inv.oldCo[i * 3 + 1];
            co[2] = inv.oldCo[i * 3 + 2];
        }
        Writable().SetOrigin(inv.oldOrigin);
    }
    Changed(true);
    _mode = step.modeBefore;
    _control = step.controlBefore;
    _fedHash = step.fedBefore;
    _edits = step.editsBefore;
    _redo.push_back(std::move(step));
    Rebase();
    return true;
}

bool MeshEngine::Redo() {
    if (RedoDepth() == 0) return false;
    PassSelections(_redo, _undo, false);
    Step step = std::move(_redo.back());
    _redo.pop_back();
    ++_undoEdits;
    const InverseRecord& inv = step.inverse;
    if (inv.kind == InverseRecord::Kind::WholeMesh) {
        _mesh = inv.after;
    } else if (inv.kind == InverseRecord::Kind::Moved) {
        auto& verts = Writable().MutableVertices();
        for (size_t i = 0; i < inv.indices.size(); ++i) {
            float* co = verts[static_cast<size_t>(inv.indices[i])].co;
            co[0] = inv.newCo[i * 3];
            co[1] = inv.newCo[i * 3 + 1];
            co[2] = inv.newCo[i * 3 + 2];
        }
        Writable().SetOrigin(inv.newOrigin);
    }
    Changed(true);
    _mode = step.modeAfter;
    _control = step.controlAfter;
    _fedHash = step.fedAfter;
    _edits = step.editsAfter;
    _undo.push_back(std::move(step));
    Rebase();
    return true;
}

void MeshEngine::SetHistoryCap(size_t cap) {
    _cap = cap < 1 ? 1 : cap;
    while (_undoEdits > _cap) {
        const Step& old = _undo.front();
        if (old.selection) {
            _selectionIds -= old.Ids();
            --_selectionSteps;
        } else {
            --_undoEdits;
        }
        _undo.pop_front();
    }
}

bool MeshEngine::LoadBytes(const uint8_t* bytes, size_t size, std::string* why) {
    auto loaded = std::make_shared<MeshData>();
    FedRecord fed;
    if (!Deserialize(bytes, size, *loaded, why, &fed)) return false;
    _mesh = std::move(loaded);
    SetFed(std::move(fed.hash), fed.edited);
    _joints.clear();
    Changed(true);
    ClearHistory();
    return true;
}

void MeshEngine::LoadShared(std::shared_ptr<const MeshData> mesh) {
    if (!mesh) return;
    // The engine's pointer is writable, the source's is not: share by copy
    // of the pointer target only when the first edit comes (Writable()).
    _mesh = std::const_pointer_cast<MeshData>(mesh);
    _joints.clear();
    SetFed({}, false);
    Changed(true);
    ClearHistory();
}

std::vector<uint8_t> MeshEngine::Bytes() const {
    return Serialize(*_mesh, FedRecord{_fedHash, FedEdited()});
}

const std::string& MeshEngine::Hash() const {
    if (_hashRevision != _contentRevision) {
        _hash = ContentHash(*_mesh);
        _hashRevision = _contentRevision;
    }
    return _hash;
}

} // namespace magerie::mesh
