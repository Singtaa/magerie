#include "record/Record.h"

#include "fs/FileSystem.h"
#include "fs/LongPath.h"
#include "json/Json.h"
#include "record/BoardHash.h"
#include "record/TakeFile.h"
#include "record/TakeFold.h"
#include "record/TakeFormat.h"
#include "record/TakeTimeline.h"
#include "record/TakeWriter.h"

#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <system_error>
#include <vector>

namespace magerie::record {

namespace {

std::string SpanJson(const take::PathSpan& span) {
    return "{\"recording\":" + std::to_string(span.recording) + ",\"fromMs\":" + take::Number(span.fromMs, 3) +
           ",\"toMs\":" + (std::isfinite(span.toMs) ? take::Number(span.toMs, 3) : std::string("null")) +
           ",\"shiftMs\":" + take::Number(span.shiftMs, 3) + "}";
}

std::string ResultsJson(const std::vector<TakeWriter::Finished>& finished) {
    std::string out = "[";
    for (const auto& f : finished) out += std::string(out.size() > 1 ? "," : "") + TakeWriter::ResultJson(f);
    return out + "]";
}

}  // namespace

ReplayOpened OpenReplay(TakePlayer* player, TakeRecorder* recorder, const std::string& mgrPath, const std::string& scratchPath,
                        const std::string& holdFolder) {
    ReplayOpened out;
    const std::string payloads = scratchPath + ".payloads";
    auto refuse = [&](const std::string& why) {
        if (player) player->Unload();
        std::error_code ec;
        if (!scratchPath.empty()) std::filesystem::remove_all(OsFsPath(payloads), ec);
        out.error = why;
        return out;
    };
    if (mgrPath.empty() || scratchPath.empty()) return refuse("openReplay needs two paths");
    // The take is checked and read whole before the board is cloned.
    if (std::string why = ReplayRefusal(mgrPath); !why.empty()) return refuse(why);
    // The player reads the take's input and pastes; pasted files land
    // beside the scratch board.
    if (player) {
        std::string loadError;
        if (!player->Load(mgrPath, payloads, &loadError)) return refuse(loadError);
    }
    std::string error;
    if (!CloneTakeBoard(mgrPath, scratchPath, &error)) return refuse(error);
    if (recorder) recorder->RefuseStarts("a replay window does not record");
    if (player) player->Hold(HoldTakeOpen(holdFolder, mgrPath));
    out.ok = true;
    out.metaJson = ReadTakeMetaJson(mgrPath);
    if (out.metaJson.empty()) out.metaJson = "{}";
    return out;
}

void CloseReplay(TakePlayer* player, TakeRecorder* recorder) {
    if (recorder) recorder->RefuseStarts("");
    if (!player) return;
    player->Unload();
    player->Hold(nullptr);
}

bool IsHeldOpen(const std::string& holdFolder, const std::string& path) { return TakeHeldOpen(holdFolder, path); }

bool CloneBoard(const std::string& mgrPath, const std::string& scratchPath, std::string* error) {
    if (mgrPath.empty() || scratchPath.empty()) {
        if (error) *error = "cloneBoard needs two paths";
        return false;
    }
    return CloneTakeBoard(mgrPath, scratchPath, error);
}

bool IsTake(const std::string& path) { return IsTakeFile(path); }

std::string Reserve(const std::string& path, std::string& error) { return TakeWriter::ReserveTakePath(path, error); }

bool Release(const std::string& path) { return TakeWriter::ReleaseReservation(path); }

std::string RecoverJson(const std::string& folder) { return ResultsJson(TakeWriter::RecoverIn(folder)); }

void SetVolatileParamKeysJson(const std::string& text) {
    json::Value v;
    if (!json::Parse(text, v) || !v.IsArray()) return;
    std::vector<VolatileKey> keys;
    for (const auto& e : v.AsArray()) {
        if (!e.IsObject() || e.StringOr("key", "").empty()) continue;
        keys.push_back({e.StringOr("key", ""), e.StringOr("inside", "")});
    }
    SetVolatileParamKeys(std::move(keys));
}

std::string BoardHashesJson(GraphRegistry* graphs, bool withEntries) {
    if (!graphs) return "";
    // The replay's own: its cache spares the nodes no row changed.
    static BoardHasher hasher;
    std::unordered_map<std::string, BoardEntry> entries;
    const uint64_t board = hasher.Hash(*graphs, entries);
    std::string out = "{\"board\":" + json::Quote(HashHex(board));
    if (withEntries) {
        std::string nodes, wires;
        for (const auto& [key, e] : entries) {
            if (e.wire) {
                wires += (wires.empty() ? "" : ",") + json::Quote(key.substr(2)) + ":" + json::Quote(HashHex(e.hash));
            } else {
                nodes += (nodes.empty() ? "" : ",") + json::Quote(key) + ":[" + json::Quote(HashHex(e.hash)) + "," + json::Quote(e.type) + "," +
                         json::Quote(e.label) + "]";
            }
        }
        out += ",\"nodes\":{" + nodes + "},\"wires\":{" + wires + "}";
    }
    return out + "}";
}

std::string RowsJson(const std::string& path, const std::string& tableName) {
    auto refuse = [](const std::string& why) { return "{\"ok\":false,\"error\":" + take::Quote(why) + "}"; };
    const auto table = take::TableNamed(tableName);
    if (!table) return refuse(tableName + " is not a take's row table");
    TakeReader reader;
    if (!reader.Open(path)) return refuse("cannot read " + path);
    std::string out = "{\"ok\":true,\"rows\":[";
    bool first = true;
    const bool has = reader.Each(*table, [&](const TakeReader::StoredRow& r) {
        if (auto row = reader.Recoded(*table, r.seq, r.json, r.shiftMs)) {
            if (!first) out += ",";
            first = false;
            out += *row;
        }
    });
    if (!has) return refuse(std::string(take::TableName(*table)) + " is missing");
    if (!reader.Damage().empty()) return refuse("the take is damaged (" + reader.Damage() + ")");
    return out + "]}";
}

std::string RecordingsJson(const std::string& path) {
    TakeReader reader;
    if (!reader.Open(path)) return "";
    const auto& recordings = reader.Recordings();
    const auto& spans = reader.Path();
    if (!reader.Damage().empty() || spans.empty()) return "";
    std::string out = "{\"identity\":" + take::Quote(TakeFileIdentity(path)) + ",\"endMs\":" + take::Number(reader.PathEndMs(), 3) + ",\"recordings\":[";
    for (size_t i = 0; i < recordings.size(); ++i) {
        const auto& r = recordings[i];
        out += std::string(i ? "," : "") + "{\"id\":" + std::to_string(r.id) + ",\"parent\":" + std::to_string(r.parent) +
               ",\"atMs\":" + take::Number(r.atMs, 3) + ",\"endMs\":" + take::Number(r.endMs, 3) + ",\"started\":" + take::Quote(r.started) + "}";
    }
    out += "],\"path\":[";
    for (size_t i = 0; i < spans.size(); ++i) out += std::string(i ? "," : "") + SpanJson(spans[i]);
    return out + "]}";
}

bool ReloadReplay(TakePlayer* player, const std::string& mgrPath, const std::string& payloadDir, std::string* error) {
    if (!player) {
        if (error) *error = "this window has no player";
        return false;
    }
    if (std::string why = TakeRefusal(mgrPath); !why.empty()) {
        if (error) *error = why;
        return false;
    }
    return player->Load(mgrPath, payloadDir, error);
}

std::optional<std::string> CellsJson(const std::string& path, const std::string& table) {
    TakeReader reader;
    if (!reader.Open(path)) return std::nullopt;
    return reader.CellsJson(table);
}

namespace testing {

std::string RecoverAsAnotherInstanceJson(const std::string& folder) {
    return ResultsJson(TakeWriter::RecoverAsAnotherInstanceForTests(folder));
}

std::optional<std::string> TimelineJson(const std::string& path) {
    TakeReader reader;
    if (!reader.Open(path)) return std::nullopt;
    const double endMs = reader.PathEndMs();
    const std::string title = std::filesystem::path(OsFsPath(path)).filename().string();
    const TakeTimeline timeline = BuildTakeTimeline(reader, endMs, title, reader.Meta("startWallClock").value_or(""));
    std::string out = "{\"markdown\":" + take::Quote(timeline.markdown) + ",\"lines\":[";
    for (size_t i = 0; i < timeline.lines.size(); ++i) {
        const auto& l = timeline.lines[i];
        out += std::string(i ? "," : "") + "{\"t\":" + take::Number(l.t, 3) + ",\"tEnd\":" + take::Number(l.tEnd, 3) +
               ",\"kind\":" + take::Quote(l.kind) + ",\"text\":" + take::Quote(l.text) + ",\"count\":" + std::to_string(l.count) + "}";
    }
    return out + "]}";
}

std::optional<std::string> RoundTrip(const std::string& tableName, const std::string& json) {
    const auto table = take::TableNamed(tableName);
    if (!table) return std::nullopt;
    return take::Recode(*table, json);
}

bool SetMeta(const std::string& path, const std::string& key, const std::string& value) {
    return TakeWriter::SetMetaForTests(path, key, value);
}

bool AppendRow(const std::string& path, const std::string& tableName, const std::string& kind, const std::string& json) {
    const auto table = take::TableNamed(tableName);
    return table && TakeWriter::AppendRowForTests(path, *table, kind, json);
}

std::string PlayedPathJson(const std::string& recordingsJson, const std::string& editsJson) {
    std::vector<take::Recording> recordings;
    json::Value list;
    if (json::Parse(recordingsJson, list) && list.IsArray()) {
        for (const auto& v : list.AsArray()) {
            if (!v.IsObject()) continue;
            take::Recording r;
            r.id = static_cast<int64_t>(v.NumberOr("id", 1));
            r.parent = static_cast<int64_t>(v.NumberOr("parent", 0));
            r.atMs = v.NumberOr("atMs", 0);
            r.endMs = v.NumberOr("endMs", 0);
            recordings.push_back(std::move(r));
        }
    }
    std::vector<std::string> edits;
    json::Value rows;
    if (json::Parse(editsJson, rows) && rows.IsArray()) {
        for (const auto& v : rows.AsArray()) {
            if (v.IsString()) edits.push_back(v.AsString());
        }
    }
    std::string out = "[";
    for (const auto& span : take::PlayedPath(recordings, take::RecordingsOff(edits))) {
        if (out.size() > 1) out += ",";
        out += SpanJson(span);
    }
    return out + "]";
}

void FailWrites(bool on) { TakeWriter::FailWritesForTests(on); }
void FailNextPayload() { TakeWriter::FailNextPayloadForTests(); }
void FailNextFold() { magerie::testing::FailNextFold(); }
void SetChunkBytes(size_t bytes) { TakeWriter::SetChunkBytesForTests(bytes); }
void SetQueueCap(size_t bytes) { TakeWriter::SetQueueCapForTests(bytes); }

}  // namespace testing

}  // namespace magerie::record
