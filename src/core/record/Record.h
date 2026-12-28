#pragma once

// Record Mode's public face (README.md): what code outside record/ includes.
// App owns the recorder and the player (TakeRecorder.h, TakePlayer.h); a
// take's file is reached through the functions here, each one whole: a
// caller never sequences the module's steps.

#include "record/ExportCursor.h"
#include "record/TakeExport.h"
#include "record/TakeFrameClock.h"
#include "record/TakeSoundJoin.h"
#include "record/TakePlayer.h"
#include "record/TakeRecorder.h"
#include "record/WindowVideo.h"

#include <optional>
#include <string>

namespace magerie {
class GraphRegistry;
}

namespace magerie::record {

struct ReplayOpened {
    bool ok = false;
    std::string error;
    // take_meta as one JSON object (each value a string, as written).
    std::string metaJson;
};

// This window becomes a replay of the take at `mgrPath`, all or nothing:
// the take is checked and read whole, its board cloned to `scratchPath` for
// the window to load, its pasted files put beside it, and the recorder
// refuses Start. A refusal leaves no scratch, no pasted files and a window
// that records as before. The .mgr is only read. Either may be null (a
// window with no recorder or player). In `holdFolder` (the support folder; ""
// for none) the window says that it shows the take: IsHeldOpen.
ReplayOpened OpenReplay(TakePlayer* player, TakeRecorder* recorder, const std::string& mgrPath, const std::string& scratchPath,
                        const std::string& holdFolder);
// The window is a board again, and may record.
void CloseReplay(TakePlayer* player, TakeRecorder* recorder);
// The take's board at Record, cloned afresh to `scratchPath` (a scrub back
// starts there). False with `error` when it cannot be.
bool CloneBoard(const std::string& mgrPath, const std::string& scratchPath, std::string* error);

// True while a replay window, of this instance or another, shows the take at
// `path` (OpenReplay's `holdFolder`).
bool IsHeldOpen(const std::string& holdFolder, const std::string& path);

// True when `path` holds a take.
bool IsTake(const std::string& path);
// A take's file of its own beside `path` (the next free name), reserved
// for a board JS bakes into it; "" with `error` when it cannot be.
std::string Reserve(const std::string& path, std::string& error);
// A reservation no take started on goes (its file and lock).
bool Release(const std::string& path);
// The takes in `folder` a crash left unfinished, each finished from its
// rows and moved beside its board: a JSON array of their results.
std::string RecoverJson(const std::string& folder);

// A node type's content hasher (SetContentHasher, BoardHash.h) comes in
// through this header too: App registers the Mesh node's.

// The volatile param keys a board's hashes skip (BoardHash.h), as JS lists
// them: a JSON array of {key, inside?}. Text that is not one leaves them.
void SetVolatileParamKeysJson(const std::string& json);
// The board now as a checkpoint hashes it, over every graph in `graphs`:
// {"board":hex} and, with `withEntries`, "nodes" ({id: [hex, type, label]})
// and "wires" ({id: hex}). A replay checks its board against the take's
// with it; "" without a registry.
std::string BoardHashesJson(GraphRegistry* graphs, bool withEntries);

// A row table of a take, each row decoded by the format and its params
// inlined: {"ok":true,"rows":[...]}, or {"ok":false,"error":...} for a take
// with a row that does not decode or params it lacks (refused whole).
std::string RowsJson(const std::string& path, const std::string& table);
// A take's recordings and played path, for a replay's face:
// {"identity" (TakeFileIdentity, for a switch), "endMs" (the path's),
// "recordings": [{id, parent, atMs, endMs, started}], "path": [{recording,
// fromMs, toMs (null: to its end), shiftMs}]}. "" when it cannot be read.
std::string RecordingsJson(const std::string& path);
// The replay's player reads its take again (a punch-in or a switch changed
// it), pasted files into `payloadDir`. The board is the caller's: it starts
// over. False with `error` when the take cannot be read.
bool ReloadReplay(TakePlayer* player, const std::string& mgrPath, const std::string& payloadDir, std::string* error);

// A take_* table's cells as stored (TakeReader::CellsJson).
std::optional<std::string> CellsJson(const std::string& path, const std::string& table);

// Tests only.
namespace testing {
// RecoverJson as another instance sees the folder.
std::string RecoverAsAnotherInstanceJson(const std::string& folder);
// The readable layer built again from a take's rows, as Stop builds it:
// {"markdown","lines"}; nullopt when the file cannot be read.
std::optional<std::string> TimelineJson(const std::string& path);
// A row decoded and encoded again (params left as hashes).
std::optional<std::string> RoundTrip(const std::string& table, const std::string& json);
bool SetMeta(const std::string& path, const std::string& key, const std::string& value);
bool AppendRow(const std::string& path, const std::string& table, const std::string& kind, const std::string& json);
// The played path of `recordings` ([{id, parent, atMs, endMs}]) with the
// take_edits rows `edits` (an array of JSON row texts):
// [{recording, fromMs, toMs (null: to its end), shiftMs}].
std::string PlayedPathJson(const std::string& recordings, const std::string& edits);
void FailWrites(bool on);
void FailNextPayload();
// The next punch-in fold fails after its copy is made.
void FailNextFold();
void SetChunkBytes(size_t bytes);
void SetQueueCap(size_t bytes);
}  // namespace testing

}  // namespace magerie::record
