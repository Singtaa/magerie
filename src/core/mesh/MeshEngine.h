#pragma once

// One editable mesh with its history (docs/design/3d-mesh.md, 4.3): runs ops,
// keeps one undo step per edit (the op's inverse record), and shares the mesh
// copy-on-write, so a snapshot (the Mesh port's value, a saved revision) costs
// nothing until the next edit.
//
// Undo and redo are only ever called from the ActionLog action that the edit
// appended (js/src/mesh, the Sheet's bridge): history and the log move
// together.
//
// Selection steps (docs/design/3d-selection-undo.md): a
// changed selection, or a changed component mode, is a step too, in order
// with the edits, as in Blender and Maya. It stores only the ids it
// toggled (a diff both ways) and the mode before and after, never the mesh;
// it is not in the board's history, so it never marks the document
// changed. The 3D editor walks it with UndoSelection / RedoSelection; an
// edit's Undo / Redo (the board's) passes through the selection steps above
// it, so the edit comes back with the selection it had. The joint
// selection (the Skeleton editor's, and Show Joints' on a rigged mesh) is a
// fourth kind in the same steps: the engine whose rig it is holds it.

#include "mesh/MeshData.h"
#include "mesh/MeshFormat.h"
#include "mesh/MeshOps.h"

#include <cstdint>
#include <deque>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace magerie::mesh {

struct Clip;

class MeshEngine {
public:
    MeshEngine();

    const MeshData& Data() const { return *_mesh; }
    // The current mesh, shared: it never changes under the holder.
    std::shared_ptr<const MeshData> Share() const { return _mesh; }

    // Runs one op (MeshOps.h). On success `result` is the op's JSON outcome
    // and `edit` says whether it made an undo step.
    bool Apply(const std::string& opJson, std::string& result, bool& edit, std::string& error);
    bool ApplyRetargetedClip(std::shared_ptr<const Clip> clip, const json::Value& request, const std::string& report, std::string& result, std::string& error);
    // Editor-only clip preview. Does not affect serialization or history.
    void PreviewRetargetedClip(std::shared_ptr<const Clip> clip);
    const Clip* PlaybackClip(const std::string& name) const;
    uint64_t PlaybackRevision() const { return _playbackRevision; }
    // Wears `rig` as Skeleton node `from`'s, or cuts the wire when `rig` is
    // null (MeshWear.h): an edit step, unless `settle` and the mesh has no
    // history at all (a wear on load, which no one should undo).
    bool Wear(std::shared_ptr<const Rig> rig, const std::string& from, bool settle, std::string& result, bool& edit, std::string& error);
    // A Skeleton node takes a body's rig as its own (RunAdoptRig): a step,
    // unless `settle` and the mesh has no history (as Wear).
    bool AdoptRig(std::shared_ptr<const Rig> rig, bool settle, std::string& result, bool& edit, std::string& error);
    // The rig's joints fitted to a body built from dials (RunFitRig): never
    // a step, as the dials that moved the body are the undo. `moved`: the
    // joints that moved.
    bool FitRig(const Rig& body, size_t& moved, std::string& error);
    // The newest edit undone or redone, with every selection step above it
    // on the way. False, and nothing changed, when there is no edit.
    bool Undo();
    bool Redo();
    // Edit steps only, then selection steps only.
    size_t UndoDepth() const { return _undoEdits; }
    size_t RedoDepth() const { return _redo.size() - _redoSelections; }
    size_t SelectionUndoDepth() const { return _undo.size() - _undoEdits; }
    size_t SelectionRedoDepth() const { return _redoSelections; }
    // The label of the edit Undo would revert ("" when none).
    std::string UndoLabel() const;
    void SetHistoryCap(size_t cap);
    // Forgets every undo and redo step (a seeded new mesh starts with none).
    void ClearHistory();

    // The component mode the person works in ("vertex", "edge", "face",
    // "object"; "" when no editor said): the view sets it, a step records it.
    const std::string& Mode() const { return _mode; }
    void SetMode(const std::string& mode) { _mode = mode; }
    // The mode as it is, with no step (an editor opening on the mesh).
    void SyncMode(const std::string& mode) { _mode = _baseMode = mode; }
    // The mode is the last step's (no switch waiting for its step).
    bool ModeSettled() const { return _mode == _baseMode; }
    // Ends a selection gesture: a step when the selection or the mode
    // differs from the last step's; `merge` folds it into the step on top
    // when that is a selection step (a double-click's loop). True if a step
    // was made or grown.
    bool CommitSelection(bool merge = false);
    // The selection step on top undone or redone; false when the top is an
    // edit or there is none.
    bool UndoSelection();
    bool RedoSelection();

    // The selected joints by id, in the order picked (the last is the one
    // Rotate turns). Set with no step; CommitSelection makes it one. Ids a
    // removeJoints took away stay, so undoing it brings them back selected;
    // a reader drops the ones its rig lacks.
    const std::vector<uint32_t>& JointSelection() const { return _joints; }
    void SetJointSelection(std::vector<uint32_t> ids);
    // The rig control picked in the Skeleton editor's Animate view (an IK
    // square, a pole), "" for none: in the selection steps like the mode.
    // Set with no step; CommitSelection makes it one. SyncControl takes it
    // as it is, with no step (Animate closing lets it go).
    const std::string& Control() const { return _control; }
    void SetControl(const std::string& name);
    void SyncControl(const std::string& name) { _control = _baseControl = name; }
    // The selection as it is now becomes what the next step compares with,
    // with no step of its own (the joint an edit placed and picked comes
    // and goes with that edit).
    void KeepSelection() { Rebase(); }

    // Replaces the mesh from .mmesh bytes with no history (a load), its fed
    // record the file's.
    bool LoadBytes(const uint8_t* bytes, size_t size, std::string* why);
    // Replaces the mesh with a copy of another's, sharing it (duplicate,
    // paste); no history, no fed record (SetFed gives it one).
    void LoadShared(std::shared_ptr<const MeshData> mesh);
    // The bytes, the fed record with them.
    std::vector<uint8_t> Bytes() const;

    // A wired Mesh node's input (#1449, docs/design/3d-mesh.md 8.4): the
    // mesh becomes `source` (a Mesh port's snapshot, shared) and remembers
    // it as what it was fed, unedited. With `step` it is one undo step
    // ("Take Input": undo brings back the mesh, its edits and the fed
    // record it had); without, there is no history (a follow: the mesh
    // shown was the last input's, unedited).
    void Feed(std::shared_ptr<const MeshData> source, bool step);
    // The content hash of the mesh last fed, "" when never fed.
    const std::string& FedHash() const { return _fedHash; }
    // Edited since the feed: an edit step not undone, or the file said so.
    // A wear is not an edit (the Skeleton node is the truth); an undo back
    // to the mesh as fed is unedited again.
    bool FedEdited() const { return _edits > 0; }
    // A duplicate's: the source's record.
    void SetFed(std::string hash, bool edited) {
        _fedHash = std::move(hash);
        _edits = edited ? 1 : 0;
    }

    // Bumps on every change, selection included (the bake and the preview
    // key off it). ContentRevision bumps on edits only.
    uint64_t Revision() const { return _revision; }
    uint64_t ContentRevision() const { return _contentRevision; }
    // The content hash (MeshFormat.h), cached per content revision.
    const std::string& Hash() const;

    // A drag's look of the mesh (the UV Editor's move, scale and turn), drawn
    // by every view of it in place of Data() until the drag lands as one op
    // or is dropped: never saved, no undo, no op reads it. Setting it, and
    // any edit (which drops it), bump Revision so each view redraws. The
    // dragging view owns it and may change it between frames, then set it
    // again.
    void SetDraft(std::shared_ptr<const MeshData> draft) {
        _draft = std::move(draft);
        Changed(false);
    }
    const MeshData* Draft() const { return _draft.get(); }

private:
    struct Step {
        InverseRecord inverse;
        std::string label;
        // A selection step: the ids it toggled, by kind (sorted).
        bool selection = false;
        std::vector<uint32_t> verts, edges, faces, joints;
        // The mode and the picked control before and after (the same for an edit).
        std::string modeBefore, modeAfter, controlBefore, controlAfter;
        // The fed record before and after (#1449): an edit counts one, a
        // feed sets a new hash and none.
        std::string fedBefore, fedAfter;
        size_t editsBefore = 0, editsAfter = 0;
        size_t Ids() const { return verts.size() + edges.size() + faces.size() + joints.size(); }
    };
    struct Selected {
        std::vector<uint32_t> verts, edges, faces, joints;  // each sorted
    };
    // The mesh, writable: copied first when anything else shares it.
    MeshData& Writable();
    void Changed(bool content);
    // An op's outcome installed: the mesh, the revisions, the step.
    // `counts`: an edit step counts as an edit since the feed (a wear's
    // does not).
    void Land(OpOutcome& outcome, std::string& result, bool& edit, bool counts = true);
    Selected ReadSelection() const;
    void Toggle(const Step& step);
    // The selection and mode the next step compares with: what is now.
    void Rebase();
    void Push(Step step);
    // Selection steps from the top of `from` to `to`, toggled, until an edit.
    void PassSelections(std::deque<Step>& from, std::deque<Step>& to, bool undo);

    std::shared_ptr<MeshData> _mesh;
    std::shared_ptr<const MeshData> _draft;
    std::shared_ptr<const Clip> _retargetDraft;
    uint64_t _playbackRevision = 0;
    std::deque<Step> _undo, _redo;
    size_t _cap = 256;
    size_t _undoEdits = 0, _redoSelections = 0, _selectionIds = 0, _selectionSteps = 0;
    Selected _base;
    std::vector<uint32_t> _joints;  // in pick order
    std::string _mode, _baseMode;
    std::string _control, _baseControl;
    uint64_t _revision = 1, _contentRevision = 1;
    std::string _fedHash;
    size_t _edits = 0;   // edit steps since the feed, as the history stands
    mutable uint64_t _hashRevision = 0;
    mutable std::string _hash;
};

} // namespace magerie::mesh
