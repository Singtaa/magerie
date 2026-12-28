#pragma once

// Record Mode's recorder (docs/design/record-mode.md, phase 1): capture and
// the graph diff. A take is one .mgr file: the board's .mage tables as they
// were at Record, plus take_* tables of rows the recorder makes while the
// take runs: raw input with the cursor the app sets, every graph change with
// its node data, the undo journal's records, the notes JS adds (commands,
// tool, view, checkpoints), graph keyframes, and the bytes of what was
// pasted. Rows are typed (TakeFormat.h); the file and its finish (the
// readable layer, take_meta, the move beside the board) are TakeWriter's.
//
// Main thread only: each tap makes one row and hands it to the writer's
// queue. A tap while no take runs is one bool test.
//
// Times are take time: ms since Start, at 0.1 ms steps.

#include "input/ExternalDrag.h"
#include "input/KeyboardEvent.h"
#include "input/PointerEvent.h"
#include "record/BoardHash.h"
#include "record/TakeFormat.h"

#include <cstdint>
#include <functional>
#include <map>
#include <optional>
#include <set>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>


namespace magerie {

class GraphCore;
struct NodeData;
class TakeWriter;
class GraphRegistry;
class ActionLog;
struct GraphChangeEvent;
struct ActionLogEvent;

// What App knows at the press, written as the take's first input record so a
// replay starts from the same pointer, modifiers and cursor.
struct TakeInputState {
    float pointerX = 0;
    float pointerY = 0;
    uint32_t buttons = 0;
    uint32_t modifiers = 0;
    std::string cursorStyle;     // the applied style, "" = arrow
    std::string cursorOverride;  // "" = none
    bool customCursor = false;
    std::string focusedTestId;
    int windowWidth = 0;
    int windowHeight = 0;
    float backingScale = 1;
    bool windowFocused = true;
};

struct TakeStartOptions {
    // The .mgr written while the take runs (the app's support folder). Its
    // folder is created. Must not hold a take already.
    std::string path;
    // A .mage to clone as the take's board (APFS: a clone, no copy). "" when
    // the caller wrote the board to `path` itself (the backup bake).
    std::string cloneFrom;
    // A JSON object from JS (board, app, Record node id, ...), written into
    // take_meta one row a member, at Start.
    std::string metaJson = "{}";
    // Where the finish moves the file: "<saveBeside> N.mgr", N the first
    // free number from 1. "" keeps it at `path`.
    std::string saveBeside;
    // JS is still writing the board to `path` (an unsaved board's bake, off
    // the main thread): the take records from now, and its rows wait for
    // BoardReady.
    bool boardPending = false;
    // A talk's recording (Voice Notes): no board is in the file, so it does
    // not replay. Of anything from outside only the name, size and hash are
    // kept, of a terminal only that something was typed into it, and when.
    bool light = false;
    // A punch-in (TakeFold.h): the take this recording goes into at
    // the finish, the recording it was punched into and where in that one's
    // own time. "" for a take of its own.
    std::string punchInto;
    int64_t punchParent = 1;
    double punchAtMs = 0;
};

// The take is finished: its file complete (or as complete as the disk let
// it be) and moved. One JSON object (path, endMs, stoppedBy, counts,
// complete, error, moveError), on the main thread.
using TakeEnded = std::function<void(const std::string& resultJson)>;

// What ended the take. A press or a key that stops it is not in the take:
// the take ends at the last pointer press or key press before the stop. A
// failure is a write the disk refused: the take ends at once.
enum class TakeStopVia { Call, Press, Key, Failure };

enum class TakeTextKind { Insert, Mark, Unmark };

// The door a key came through: App::OnKeyboardEvent, or the Mac's key
// equivalents (the menu bar first, then the keybindings).
enum class TakeKeyDoor { Key, Equivalent };

enum class TakeNoteStream { Timeline, Checkpoint, Ui };

class TakeRecorder {
public:
    TakeRecorder();
    ~TakeRecorder();
    TakeRecorder(const TakeRecorder&) = delete;
    TakeRecorder& operator=(const TakeRecorder&) = delete;

    // App's view of the pointer, cursor and window, read at Start.
    void SetInputStateProbe(std::function<TakeInputState()> probe) { _probe = std::move(probe); }
    // True while what is typed is a secret (a terminal's password prompt,
    // or one that cannot tell): its key and text rows keep their timing
    // but not their keys or text.
    void SetSecretInputProbe(std::function<bool()> probe) { _secretProbe = std::move(probe); }
    // The graphs whose changes the take diffs (a setGraph replaces a whole
    // graph in one event). Borrowed; null clears.
    void SetGraphRegistry(GraphRegistry* graphs) { _graphs = graphs; }

    // False with `error` set when a take runs already or the file cannot be
    // made. `ended` is called once the take is finished, however it ends.
    bool Start(const TakeStartOptions& options, TakeEnded ended, std::string* error);
    // A replay window records only punch-ins: Start without punchInto fails
    // with `why` once set.
    void RefuseStarts(std::string why) { _refusal = std::move(why); }
    // Ends the take at once; its writer finishes the file on its own thread
    // and `ended` follows. Returns a JSON object (endMs, stoppedBy,
    // startWallClock), "" when no take runs.
    std::string Stop(TakeStopVia via, const std::string& error = "");
    // Blocks until every take ending is finished, and calls each `ended`
    // (quit, tests). The last result, "" for none.
    std::string FinishEnding();
    // The takes in `folder` a crash left unfinished, finished on a thread of
    // their own (a long take's timeline and move never stall a launch);
    // `done` gets their results, a JSON array, on the main thread, while
    // this recorder lives. FinishEnding waits for it.
    void RecoverInBackground(const std::string& folder, std::function<void(const std::string& resultsJson)> done);
    // take_edits rows into the take at `take` (AddTakeEdits, TakeFold.h)
    // on the same thread: `done` gets "" or why, on the main thread, while
    // this recorder lives. FinishEnding waits for it.
    void EditTakeInBackground(const std::string& take, const std::string& identity, std::vector<std::string> rows,
                              std::function<void(const std::string& error)> done);
    // Tests: the take stops as a crash stops it: the rows queued reach the
    // file, nothing is finished, `ended` never comes.
    void AbandonForTests();
    bool IsRecording() const { return _recording; }
    // The running take is a light one (TakeStartOptions::light).
    bool IsLight() const { return _recording && _light; }
    // The file being written.
    const std::string& Path() const { return _path; }
    // Take time now, to the microsecond; 0 when no take runs.
    double NowMs() const;
    // The take's clock as the app reads it: while the app handles an input
    // the take has a row for, that row's time (TakeInputHold), so what the
    // handler reads is what a replay's handler reads (TakePlayer::NowMs);
    // else NowMs.
    double ClockMs() const { return _inputMs >= 0 ? _inputMs : NowMs(); }
    // Tests: the take's clock jumps `ms` on (a take past a keyframe's 10 s
    // without waiting for it).
    void AdvanceClockForTests(double ms) { _startSteadyNs -= static_cast<int64_t>(ms * 1e6); }
    // A JSON object: recording, dir, elapsedMs, counts.
    std::string StatusJson() const;

    // Raw input, from the App::On* doors.
    void OnPointer(const PointerEvent& event);
    void OnKey(const KeyboardEvent& event, TakeKeyDoor door = TakeKeyDoor::Key);
    void OnModifiers(uint32_t modifiers);
    void OnScroll(float dx, float dy, float x, float y, bool wheel);
    void OnMagnify(float magnification, float x, float y);
    // A drop keeps each file's path, size and mtime, and its bytes as a
    // dropFile payload, so the take replays where the file is gone.
    void OnFileDrop(const std::vector<std::string>& files, float x, float y);
    // A dialog's answer (magerie.dialog, as the app got it): an open's files
    // keep their bytes as dialogFile payloads, as a drop's do, so a replay
    // opens them where they are gone.
    void OnDialog(take::DialogRow row);
    // A drag from another app over the window: its enter (with the items'
    // images, stored once each in take_cursors), each move that changes the
    // pointer or the operation, its exit.
    void OnExternalDrag(const ExternalDrag& drag);
    void OnText(TakeTextKind kind, const std::string& text, const std::string& focusedTestId);
    void OnCursorStyle(const std::string& style, bool isOverride);
    // rgba null: the custom cursor was cleared.
    void OnCustomCursor(const uint8_t* rgba, int width, int height, int hotspotX, int hotspotY);
    void OnWindowSize(int width, int height);
    // The window gained or lost key focus; the OS took the pointer capture
    // (only when something held it); the display's backing scale changed.
    void OnWindowFocus(bool focused);
    // The board a take started with `boardPending` is at its path (ok), or
    // could not be written: the take then fails and says why. For the take
    // still waiting, running or finishing; false when none waits.
    bool BoardReady(bool ok, const std::string& error);
    void OnCaptureLost();
    void OnBackingScale(float scale);

    // The document, from the graph and undo journal bindings.
    void OnGraphChange(const std::string& graphId, const GraphChangeEvent& event, const GraphCore& graph);
    void OnAction(const ActionLogEvent& event, const ActionLog& log);

    // The Recorder panel's rect in window points (w or h <= 0: none). Inside
    // a take, presses, scrolls and pinches on it are dropped and pointer
    // moves over it are marked "ui", so a replay never gives them to the board.
    void SetPanelRect(float x, float y, float w, float h);

    // From JS: one JSON object, written with "t" added. A timeline note also
    // becomes a readable line ({"text": ...} at least).
    void Note(TakeNoteStream stream, const std::string& json);
    // JS's view, selection, tool and subgraph level as one JSON object, read
    // for each checkpoint. Null clears.
    void SetUiStateProvider(std::function<std::string()> provider) { _uiState = std::move(provider); }
    // From App::Update, once a frame: a checkpoint (and a keyframe when one
    // is due), at most once a second and only after new rows (an idle take
    // writes nothing), then the frame's recorder cost closed.
    void Tick();
    // The main-thread budget a frame's recorder work is held to, in the
    // thread's CPU time (frames over it are counted in the cost's
    // framesOverBudget; the wall time beside it, preemption and any wait
    // included, is frameWallP99Us).
    static constexpr double kRecorderFrameBudgetUs = 100.0;
    // Something from outside the input (a pasted file, pasted text, a
    // terminal's output): `filePath`'s bytes, read and hashed on the writer
    // thread, or `bytes` as given. Returns the row's seq, 0 when no take runs.
    uint64_t AddPayload(const std::string& kind, const std::string& name, const std::string& mime,
                        const std::string& filePath, std::string bytes);

private:
    struct NodeMirror {
        std::string type;
        std::string label;
        float x = 0, y = 0;
        float w = -1, h = -1, rot = 0;
        std::string paramsJson;
        // paramsJson's hash (take::ParamsHash), "" until a keyframe or a
        // delta asks; cleared when paramsJson changes. Its params are in
        // this take's take_params once it is set.
        mutable std::string paramsHash;
        std::string flags;
        // GraphCore's content hash of the node when paramsJson was read (0:
        // not known): a push with the same hash has the same params.
        uint64_t content = 0;
        uint32_t seen = 0;  // the last sync that found the node in its graph
        // Moved or resized since the last checkpoint compared its rect (new
        // nodes are): a checkpoint looks up only these.
        mutable bool rectDirty = true;
    };
    struct WireMirror {
        std::string from, fromPort, to, toPort;
        uint32_t seen = 0;
    };
    struct GraphMirror {
        std::unordered_map<std::string, NodeMirror> nodes;
        std::unordered_map<std::string, WireMirror> wires;
        // GraphCore's creation order (SnapshotNodes, SnapshotConnections):
        // the rows that make nodes and wires, and a keyframe's lists, follow
        // it, so a replay hands out ids in the order the take made them.
        std::vector<std::string> nodeOrder, wireOrder;
        uint32_t pass = 0;  // syncs so far, for NodeMirror::seen
        // nodes' entries in nodeOrder's order, so a push in the same order
        // finds each without a lookup; stale (rebuilt at the next sync)
        // once a node is added or removed on its own.
        std::vector<NodeMirror*> ordered;
        bool orderedStale = true;
        // The same for wires (wireOrder's order).
        std::vector<WireMirror*> orderedWires;
        bool wiresStale = true;
    };
    // A row, encoded by take/TakeFormat.h, onto the writer.
    void Append(take::Table table, double t, std::string kind, std::string json);
    // A row counted: the take's counts, and the rows since the checkpoint.
    void Count(take::Table table);
    void AppendInput(take::InputRow row);
    void AppendDelta(take::DeltaRow row);
    void FlushHeldKey();
    void WriteKeyframe(double t, std::optional<take::View> view);
    void WriteCheckpoint(double t, const std::string& uiJson);
    // A node as the format stores it: its params by hash, written once.
    take::NodeState State(const NodeMirror& n);
    std::string PutParams(const std::string& json);
    static NodeMirror Mirror(const NodeData& n, uint64_t content);
    static std::string Flags(const NodeData& n);
    static bool SameFlags(const std::string& flags, const NodeData& n);
    void SnapshotGraph(const GraphCore& graph, GraphMirror& out) const;
    // The mirror to the graph as a push left it, writing a row for each
    // change: the graph is read in place, and a node's params are compared
    // only when its content hash moved.
    void SyncGraph(double t, const std::string& graphId, const GraphCore& graph, GraphMirror& mirror);
    void EmitNodeAdded(double t, const std::string& graphId, const std::string& id, const NodeMirror& n);
    void EmitNodeRemoved(double t, const std::string& graphId, const std::string& id, const NodeMirror& n);
    // A node's mirror to the node as it is now, with a row for each thing that changed.
    void UpdateNode(double t, const std::string& graphId, const std::string& id, NodeMirror& mirror,
                    const NodeData& n, uint64_t content);
    void EmitWire(double t, const std::string& graphId, const std::string& id, const WireMirror& w, bool added);

    // The take's file while it runs (TakeWriter.h), and the takes whose
    // writers are finishing, by take id.
    std::unique_ptr<TakeWriter> _writer;
    TakeEnded _ended;
    uint64_t _takeId = 0;
    struct Ending {
        std::unique_ptr<TakeWriter> writer;
        TakeEnded ended;
    };
    std::map<uint64_t, Ending> _ending;
    void Ended(uint64_t id);
    // Posted work from the writer thread checks it still has a recorder.
    std::shared_ptr<int> _alive = std::make_shared<int>(0);
    // The recovery's thread (RecoverInBackground), joined before the next
    // one and in FinishEnding.
    struct Recovery;
    std::unique_ptr<Recovery> _recovery;
    std::function<TakeInputState()> _probe;
    std::function<bool()> _secretProbe;
    GraphRegistry* _graphs = nullptr;

    bool _recording = false;
    bool _light = false;
    // A light take's "typed" row: at most one a second.
    double _lastTypedMs = -1;
    void NoteTyped(double t);
    // What a light take keeps of a path: its name.
    std::string KeptPath(const std::string& path) const;
    std::string _refusal;
    std::string _path;
    double _lastKeyframeMs = 0;
    double _lastCheckpointMs = 0;
    uint64_t _rowsSinceCheckpoint = 0;
    std::function<std::string()> _uiState;
    uint64_t _payloads = 0;
    std::string _startWallClock;
    int64_t _startSteadyNs = 0;

    bool OnPanel(float x, float y) const {
        return _panelW > 0 && _panelH > 0 && x >= _panelX && y >= _panelY && x < _panelX + _panelW && y < _panelY + _panelH;
    }
    float _panelX = 0, _panelY = 0, _panelW = 0, _panelH = 0;
    bool _droppingPress = false;
    uint64_t _dropped = 0;

    double _lastPointerDownMs = -1;
    double _lastKeyDownMs = -1;
    // Keys pressed inside the take (by code): the release of a key pressed
    // before Record (the key that started it) is not the take's.
    std::set<std::string> _keysDown;
    // The newest key press, written with the next input row or at Stop.
    std::optional<take::InputRow> _heldKeyDown;
    // Params hashes this take has written, and each node's rect as the last
    // checkpoint had it.
    std::set<std::string> _paramsWritten;
    std::unordered_map<std::string, take::Rect> _lastRects;
    bool _rectsDirty = true;  // a NodeMirror's rectDirty set since the last checkpoint
    // The board's content hashes as the last checkpoint had them (its
    // Changes).
    record::BoardHasher _hasher;
    uint32_t _lastButtons = 0;
    std::map<std::string, bool> _customCursorsWritten;
    // An image in take_cursors once, by the hash it returns.
    std::string StoreImage(const uint8_t* rgba, int width, int height, int hotspotX, int hotspotY);
    // The drag's last row, so a move that changes nothing writes none.
    bool _dragging = false;
    float _dragX = 0, _dragY = 0;
    std::string _dragOp;
    std::unordered_map<std::string, GraphMirror> _mirrors;

    uint64_t _counts[take::kTableCount] = {};
    uint64_t _pointerEvents = 0;
    uint64_t _keyEvents = 0;
    uint64_t _graphChanges = 0;

    // What the take costs the main thread: each hook timed (the outermost
    // when one calls another), written to take_meta "cost" at Stop.
    struct HookCost {
        HookCost(TakeRecorder& recorder, const char* hook);
        ~HookCost();
        HookCost(const HookCost&) = delete;
        HookCost& operator=(const HookCost&) = delete;
        TakeRecorder& recorder;
        const char* hook;
        int64_t start = 0;     // wall clock
        int64_t cpuStart = 0;  // the thread's CPU time
    };
    int _hookDepth = 0;
    uint64_t _costCalls = 0;
    int64_t _costNs = 0;
    int64_t _costMaxNs = 0;
    const char* _costMaxHook = "";
    // The same cost a frame (an App::Update, closed by Tick): every frame
    // counted, the ones with recorder work kept for the percentiles (the
    // last kFrameRing of them, so a long take holds a fixed 16 KB).
    static constexpr size_t kFrameRing = 4096;
    // The cost by hook (its name, a literal), for the take's "byHook".
    struct HookTotal {
        const char* hook = nullptr;
        uint64_t calls = 0;
        int64_t ns = 0;
        int64_t maxNs = 0;
    };
    static constexpr size_t kHookKinds = 16;
    HookTotal _byHook[kHookKinds] = {};
    int64_t _frameNs = 0;      // the thread's CPU time: the percentiles, the budget
    int64_t _frameWallNs = 0;  // wall time, preemption and any wait included
    uint64_t _frames = 0;
    uint64_t _framesWithWork = 0;
    uint64_t _framesOverBudget = 0;
    int64_t _frameMaxNs = 0;
    std::vector<uint32_t> _frameRing, _frameWallRing;
    void CloseFrame();
    std::string CostJson() const;
    // The row time ClockMs holds while its input is handled; < 0 none. Set
    // by a tap only inside a TakeInputHold.
    double _inputMs = -1;
    int _inputHolds = 0;
    void HoldInput(double t) {
        if (_inputHolds > 0) _inputMs = t;
    }
    friend class TakeInputHold;
};

// App holds one around each input it hands to the board (pointer, key,
// modifiers, scroll, pinch, drop): the tap inside stamps its row and the
// take's clock reads that row's time until the hold goes, then what it read
// before (an input handled inside another).
class TakeInputHold {
public:
    explicit TakeInputHold(TakeRecorder* recorder) : _recorder(recorder), _before(recorder ? recorder->_inputMs : -1) {
        if (_recorder) ++_recorder->_inputHolds;
    }
    ~TakeInputHold() {
        if (!_recorder) return;
        --_recorder->_inputHolds;
        _recorder->_inputMs = _before;
    }
    TakeInputHold(const TakeInputHold&) = delete;
    TakeInputHold& operator=(const TakeInputHold&) = delete;

private:
    TakeRecorder* _recorder;
    double _before;
};

} // namespace magerie
