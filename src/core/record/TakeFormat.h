#pragma once

// The .mgr take format (docs/design/record-mode.md section 2): its schema,
// its version and one typed row per row kind, each with one encoder and one
// decoder. The recorder writes rows through it, the player, the bindings and
// recovery read them through it (TakeFile.h's TakeReader); nothing else
// spells a row's fields.
//
// Rows are JSON text in SQLite tables, so any SQLite client reads a take.
// Field names are short: a take holds tens of thousands of input rows.
//
// Params (a node's, or the values a change set) are stored once, by hash, in
// take_params: a keyframe or a delta names the hash. Encode with a resolver
// inlines them instead (the bindings hand JS whole rows).

#include <cstdint>
#include <functional>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace magerie::take {

// Bumped when a reader of the old format could not read the new one. A
// take of a format outside kOldestFormat..kFormat is refused (TakeFile.h
// TakeRefusal), never guessed.
constexpr int kFormat = 3;
// Format 2 has no recordings (take_segments, seg): it reads as one,
// recording 1, every row its own.
constexpr int kOldestFormat = 2;

// The tables of JSON rows, (seq, t, kind, json) each.
enum class Table : int { Input = 0, Deltas, Checkpoints, Ui, Keyframes };
constexpr int kTableCount = 5;
const char* TableName(Table table);
// The table a name names (take_input or input), when it is one of those.
std::optional<Table> TableNamed(std::string_view name);

// Every take table, beside the board's own (manifest, blobs, assets).
extern const char* const kSchema;

// Recordings (format 3, docs/design/record-mode.md section 9 "Punch-in"):
// a take holds one per press of Record, each row in one (its seg column),
// each recording's t its own, 0 at its press. A punch-in's recording starts
// at a point of the one it was punched into.
struct Recording {
    int64_t id = 1;
    int64_t parent = 0;   // the recording it was punched into; 0 for the first
    double atMs = 0;      // where in the parent's own time it starts
    double endMs = 0;     // its own length
    std::string started;  // the wall clock at its press
    std::string board;    // its start board's hash in take_chunks; "" for the first (the file's own board)
};

// A stretch of the played path: the rows of `recording` with
// fromMs <= t <= toMs play at t + shiftMs (toMs infinite: to its end).
struct PathSpan {
    int64_t recording = 1;
    double fromMs = 0, toMs = 0;
    double shiftMs = 0;
};

// The played path: recording 1, and in each recording played, the first
// child in use (by atMs; at one point, the newer) takes over where it
// starts; with none, the recording plays to its end. `off` names the
// recordings an edit took out of use. Empty when there is no recording 1.
std::vector<PathSpan> PlayedPath(const std::vector<Recording>& recordings, const std::vector<int64_t>& off);

// The recordings take_edits takes out of use: {"recording": n, "use": false},
// the last row for a recording winning.
std::vector<int64_t> RecordingsOff(const std::vector<std::string>& editRows);

// A full params object by its hash, for Encode to inline; null leaves the
// hash.
using ParamsResolver = std::function<std::optional<std::string>(const std::string& hash)>;

// The hash a params object is stored under (take_params).
std::string ParamsHash(std::string_view paramsJson);

// Input (take_input): what the App's doors heard, in order.

struct StateRow {  // the input state at Record
    float x = 0, y = 0;
    uint32_t bs = 0, m = 0;
    std::string cursor, cursorOverride, focus;
    bool custom = false;
    int w = 0, h = 0;
    float scale = 1;       // the display's backing scale
    bool focused = true;   // the window had key focus
};
struct PointerRow {
    std::string e;  // down, move, up, cancel, enter, leave
    float x = 0, y = 0;
    uint32_t b = 0, bs = 0, m = 0;
    std::string dev = "mouse";  // mouse, pen, touch
    float p = 1, tx = 0, ty = 0, tw = 0;
    bool eraser = false;
    uint32_t id = 0;
    double ts = 0;
    bool injected = false;
    bool ui = false;  // over the Recorder panel
};
struct KeyRow {
    std::string e;  // down, up
    std::string key, code;
    uint32_t m = 0;
    bool repeat = false, composing = false;
    bool hidden = false;  // typed into a password prompt: no key, no code
    // How the press came in: "" through App::OnKeyboardEvent; "equivalent"
    // as a Mac key equivalent (performKeyEquivalent:, the menu bar first).
    std::string door;
};
struct ModsRow {
    uint32_t m = 0;
};
struct ScrollRow {
    float dx = 0, dy = 0, x = 0, y = 0;
    bool wheel = false;
};
struct PinchRow {
    float mag = 0, x = 0, y = 0;
};
struct DropFile {
    std::string path;
    uint64_t size = 0;
    int64_t mtime = 0;
};
struct DropRow {
    float x = 0, y = 0;
    std::vector<DropFile> files;
};
struct TextRow {
    std::string e;  // insert, mark, unmark
    std::string text, focus;
    bool hidden = false;  // typed into a password prompt: no text
};
struct CursorRow {
    // A named style (override: set by the app over the hover's), a custom
    // image by its take_cursors hash, or the custom image cleared.
    std::string style;
    bool styleOverride = false;
    bool customCleared = false;
    std::string custom;
    int w = 0, h = 0, hx = 0, hy = 0;
};
// A drag from another app (input/ExternalDrag.h): enter carries the
// operation, the count and the items' images (take_cursors, by hash, with
// their rects in points from the pointer); move the pointer and operation;
// exit ends it. A drop ends it too (its own drop row).
struct DragImageRef {
    std::string hash;
    int w = 0, h = 0;                 // pixels
    float x = 0, y = 0, pw = 0, ph = 0;  // points from the pointer
};
struct DragRow {
    std::string ph;  // enter, move, exit
    float x = 0, y = 0;
    std::string op;
    int n = 0;
    std::vector<DragImageRef> items;
};
struct WindowRow {
    int w = 0, h = 0;
};
struct FocusRow {  // the window gained (in) or lost key focus
    bool in = false;
};
struct LostRow {};  // the OS took the pointer capture (a drag cut short)
struct ScaleRow {   // the display's backing scale changed
    float scale = 1;
};
// A dialog's answer, at the time it was answered (magerie.dialog, the
// bindings): an alert's button (index and label), what an open panel picked
// (each a file's bytes as a dialogFile payload), where a save panel said to
// save, the colour an eyedropper sampled. None picked, or "" for a save or an
// eyedropper: cancelled. A replay plays no dialog:
// the app's ask gets this answer when the take's clock reaches it, every
// path in the replay's work folder (TakePlayer::AskDialog).
struct DialogFile {
    std::string path;
    uint64_t size = 0;
    int64_t mtime = 0;
    bool dir = false;
};
struct DialogRow {
    std::string kind;  // alert, open, save, eyedropper
    int button = -1;
    std::string label;
    std::vector<DialogFile> files;
    std::string path;
    std::string color;  // "#rrggbb"
};
using InputBody = std::variant<StateRow, PointerRow, KeyRow, ModsRow, ScrollRow, PinchRow, DropRow, TextRow, CursorRow, WindowRow,
                               FocusRow, LostRow, ScaleRow, DragRow, DialogRow>;
struct InputRow {
    double t = 0;
    InputBody body;
};

// Deltas (take_deltas): the graph's changes, per graph.

struct NodeState {
    std::string type, label;
    double x = 0, y = 0, w = -1, h = -1, rot = 0;
    std::string flags;   // h hidden, m minimal, e exported, @<managedBy>
    std::string params;  // its hash
};
struct NodeAdded {
    NodeState n;
};
struct NodeRemoved {};
struct NodeMoved {
    double x = 0, y = 0;
};
struct NodeResized {
    double w = -1, h = -1, rot = 0;
};
struct NodeRenamed {
    std::string label;
};
struct NodeFlagsSet {
    std::string flags;
};
struct ParamsSet {
    std::vector<std::string> keys;
    std::string values;  // hash of the object of the changed keys' new values
};
struct WireSet {
    bool added = true;
    std::string from, fromPort, to, toPort;
};
// An undo journal event (ActionLog): appended, undone, redone or merged.
struct ActionNote {
    std::string e;  // append, undo, redo, merge
    std::string log, kind, scope, label;
};
using DeltaBody = std::variant<NodeAdded, NodeRemoved, NodeMoved, NodeResized, NodeRenamed, NodeFlagsSet, ParamsSet, WireSet, ActionNote>;
struct DeltaRow {
    double t = 0;
    std::string g;     // the graph ("" for an ActionNote)
    std::string id;    // the node's, the wire's for WireSet, the action's for ActionNote
    DeltaBody body;
};

// Checkpoints (take_checkpoints): every second, what a player compares.

struct View {
    double x = 0, y = 0, scale = 1;
};
struct Rect {
    double x = 0, y = 0, w = -1, h = -1;
};
struct CheckpointRow {
    double t = 0;
    std::optional<View> view;
    std::vector<std::string> selection;
    std::string tool;
    std::string subgraphPath = "[]";  // JS's, as JSON
    // The node rects that changed since the take's last checkpoint, by node
    // (all of them in the first); removed nodes are not listed.
    std::map<std::string, Rect> rects;
    uint64_t wires = 0;
    // The board's content (BoardHash.h): its hash whole ("" in a take from
    // before them), then by node id and by "w:" + wire id the hashes that
    // changed since the take's last checkpoint (all in the first), and the
    // ones gone since.
    std::string board;
    std::map<std::string, std::string> hashes;
    std::vector<std::string> gone;
};

// Keyframes (take_keyframes): every graph whole, so a player can scrub.

struct KeyframeNode {
    std::string id;
    NodeState n;
};
struct KeyframeWire {
    std::string id, from, fromPort, to, toPort;
};
struct KeyframeGraph {
    std::string id;
    std::vector<KeyframeNode> nodes;
    std::vector<KeyframeWire> wires;
};
struct KeyframeRow {
    double t = 0;
    std::optional<View> view;
    std::vector<KeyframeGraph> graphs;
};

// Ui notes (take_ui): JS's own (selection, view, paste, web, terminal...),
// as JS wrote them; the format holds their time and kind.

struct UiRow {
    double t = 0;
    std::string kind;
    std::string json;  // the whole note, t and k included
};

std::string Kind(const InputBody& body);
std::string Kind(const DeltaBody& body);

std::string Encode(const InputRow& row);
std::string Encode(const DeltaRow& row, const ParamsResolver* resolve = nullptr);
std::string Encode(const CheckpointRow& row);
std::string Encode(const KeyframeRow& row, const ParamsResolver* resolve = nullptr);
std::string Encode(const UiRow& row);

std::optional<InputRow> DecodeInput(std::string_view json);
std::optional<DeltaRow> DecodeDelta(std::string_view json);
std::optional<CheckpointRow> DecodeCheckpoint(std::string_view json);
std::optional<KeyframeRow> DecodeKeyframe(std::string_view json);
std::optional<UiRow> DecodeUi(std::string_view json);

// A row of `table` decoded and encoded again (with params inlined by
// `resolve`, its time moved by `shiftMs` onto the played path): what the
// bindings hand JS, and the round trip's tests.
std::optional<std::string> Recode(Table table, std::string_view json, const ParamsResolver* resolve = nullptr, double shiftMs = 0);

// JSON text for a string, and a number with up to `prec` decimals (no
// trailing zeros).
std::string Quote(std::string_view s);
std::string Number(double v, int prec = 2);

}  // namespace magerie::take
