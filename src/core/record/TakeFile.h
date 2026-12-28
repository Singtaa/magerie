#pragma once

// Reading a take (docs/design/record-mode.md section 2b): a .mgr opened
// read-only, never written. Phase 2's replay window starts here: the board
// tables are cloned to a scratch .mage the window loads, and the take's
// tables are read from the .mgr itself.

#include "record/TakeFormat.h"

#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

struct sqlite3;
struct sqlite3_stmt;

namespace magerie {

// A take's rows, read through the format (TakeFormat.h). Every reader of a
// take (the player, the bindings, the readable layer) goes through it. A
// read that stops on an error, a row that does not decode or a params hash
// that is missing sets Damage(): the caller refuses the take whole, never
// plays part of one.
//
// Rows come on the played path (TakeFormat.h PlayedPath): recording by
// recording, each row's time moved onto the path, so a reader sees one
// take whatever its recordings. A format 2 take is one recording.
class TakeReader {
public:
    struct StoredRow {
        int64_t seq;
        double t;  // on the played path
        std::string_view kind, json;
        double shiftMs = 0;     // added to the stored time (and the json's)
        int64_t recording = 1;  // the row's recording
    };
    // A take_payloads row: a result from outside (a paste's file or text, a
    // terminal's output, a render), its bytes in take_chunks by hash.
    struct PayloadRow {
        int64_t seq;
        double t;  // on the played path
        std::string kind, name, hash;
        int64_t size;  // -1: a pasted file the take lost (no bytes)
    };

    TakeReader() = default;
    ~TakeReader();
    TakeReader(const TakeReader&) = delete;
    TakeReader& operator=(const TakeReader&) = delete;

    // Read-only; false when the file cannot be opened as SQLite.
    bool Open(const std::string& path);
    // Reads through a connection someone else owns (the writer's, at
    // finish), and never closes it.
    void Attach(::sqlite3* db);
    bool Has(take::Table table) const;
    // A table's rows on the played path (seq order within a recording);
    // false when it is missing.
    bool Each(take::Table table, const std::function<void(const StoredRow&)>& row);
    bool EachInput(const std::function<void(const take::InputRow&)>& row);
    bool EachDelta(const std::function<void(const take::DeltaRow&)>& row);
    bool EachUi(const std::function<void(const take::UiRow&)>& row);
    bool EachKeyframe(const std::function<void(const take::KeyframeRow&)>& row);
    // A stored row decoded and encoded again with its params inlined and its
    // time moved by `shiftMs` (what JS reads); nullopt (and Damage) when it
    // does not decode.
    std::optional<std::string> Recoded(take::Table table, int64_t seq, std::string_view json, double shiftMs = 0);
    // The take's recordings (one for a format 2 take) and its played path.
    const std::vector<take::Recording>& Recordings();
    const std::vector<take::PathSpan>& Path();
    // The played path's length, ms.
    double PathEndMs();
    // Every row of the tables besides input decoded, and every params hash
    // they name found: Damage() says what failed. The player reads input and
    // ui itself; this is the rest a replay reads later (rows()).
    void Verify();
    std::optional<std::string> Meta(const std::string& key);
    // A params object by its hash, from take_params.
    std::optional<std::string> Params(const std::string& hash);
    // take_payloads on the played path; false when the take has none.
    bool EachPayload(const std::function<void(const PayloadRow&)>& row);
    // A payload's bytes by hash, a chunk at a time, in order (the same bytes
    // pasted twice are stored once).
    void EachChunk(const std::string& hash, const std::function<void(const char* data, size_t size)>& chunk);
    // An image in take_cursors (a custom cursor, a dragged item) by hash:
    // its PNG; nullopt when the take has none by that hash.
    std::optional<std::string> CursorPng(const std::string& hash);
    // A take_* table's cells as stored, one JSON object a row in rowid
    // order (a blob as its byte length): what any SQLite client sees, for
    // agents' tools and the format's tests. nullopt when it cannot be read.
    std::optional<std::string> CellsJson(const std::string& table);
    const std::string& Damage() const { return _damage; }

private:
    void Damaged(const std::string& why);
    void Unreadable(take::Table table, int64_t seq);
    void Reset();
    void LoadPath();
    // Every row of `table` (one of the row tables or take_payloads) on the
    // path: `columns` selected, then a statement step per row.
    bool EachOnPath(const char* table, const char* columns, const std::function<void(::sqlite3_stmt*, double shiftMs, int64_t recording)>& row);

    ::sqlite3* _db = nullptr;
    bool _owned = true;
    std::string _damage;
    std::unordered_map<std::string, std::string> _params;
    bool _pathLoaded = false;
    std::vector<take::Recording> _recordings;
    std::vector<take::PathSpan> _path;
};


// True when `path` holds a take: a SQLite file with take_input.
bool IsTakeFile(const std::string& path);

// Why the file at `path` cannot be replayed, in words for the person; ""
// when it can. Refuses a file that is not SQLite or not a take, a take from a
// newer Magerie, and a file cut short (shorter than its header says). A page
// damaged inside is found when its rows are read (TakePlayer::Load).
std::string TakeRefusal(const std::string& path);

// TakeRefusal, and a take with no board in its file (a talk's).
std::string ReplayRefusal(const std::string& path);

// take_meta as one JSON object (each value a string, as written); "" when
// the file cannot be read.
std::string ReadTakeMetaJson(const std::string& path);

// Clone the .mgr at `mgrPath` to `scratchPath` (APFS: a clone, no copy), the
// board a replay window loads. The .mgr is only read. False with `error`
// set when ReplayRefusal refuses it or the copy fails; `scratchPath` must not
// exist.
bool CloneTakeBoard(const std::string& mgrPath, const std::string& scratchPath, std::string* error);

} // namespace magerie
