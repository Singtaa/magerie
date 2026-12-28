#include "scripting/bindings/RecordBindings.h"
#include "scripting/bindings/JSBytes.h"

#include "record/Record.h"
#include "scripting/HeldCallback.h"
#include "scripting/bindings/BindingServices.h"
#include "scripting/bindings/TestOnlyBindings.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <string>
#include <vector>

namespace magerie {

namespace {

TakeRecorder* Recorder(JSContext* c) {
    const BindingServices* svc = JSRuntime::Services(c);
    return svc ? svc->takes : nullptr;
}

TakePlayer* Player(JSContext* c) {
    const BindingServices* svc = JSRuntime::Services(c);
    return svc ? svc->player : nullptr;
}

std::string ToString(JSContext* c, ::JSValueConst v) {
    if (JS_IsUndefined(v) || JS_IsNull(v)) return {};
    const char* s = JS_ToCString(c, v);
    std::string out = s ? s : "";
    if (s) JS_FreeCString(c, s);
    return out;
}

std::string StringProp(JSContext* c, ::JSValueConst obj, const char* key) {
    ::JSValue v = JS_GetPropertyStr(c, obj, key);
    std::string out = ToString(c, v);
    JS_FreeValue(c, v);
    return out;
}

JSValue ParsedOr(JSContext* c, const std::string& json, ::JSValue fallback) {
    if (json.empty()) return JSValue(c, fallback);
    return JSValue(c, JS_ParseJSON(c, json.c_str(), json.size(), "<record>"));
}

}  // namespace

void RecordBindings::Register(JSRuntime& runtime, JSValue& magerie) {
    auto ns = runtime.NewObject();

    // start({ path, cloneFrom?, metaJson?, saveBeside?, light?, punchInto?, punchParent?, punchAtMs? }, ended?)
    // -> { ok: true } | { ok: false, error }.
    // ended(result) once the take is finished, however it ends (stop, a
    // write the disk refused, the window closing).
    ns.SetProperty("start", runtime.NewFunction("start",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            ::JSValue result = JS_NewObject(c);
            TakeRecorder* r = Recorder(c);
            std::string error;
            bool ok = false;
            if (!r) {
                error = "no recorder";
            } else if (argc < 1 || !JS_IsObject(argv[0])) {
                error = "start needs { path }";
            } else {
                TakeStartOptions o;
                o.path = StringProp(c, argv[0], "path");
                o.cloneFrom = StringProp(c, argv[0], "cloneFrom");
                o.saveBeside = StringProp(c, argv[0], "saveBeside");
                o.metaJson = StringProp(c, argv[0], "metaJson");
                if (o.metaJson.empty()) o.metaJson = "{}";
                o.punchInto = StringProp(c, argv[0], "punchInto");
                if (!o.punchInto.empty()) {
                    double v = 0;
                    ::JSValue parent = JS_GetPropertyStr(c, argv[0], "punchParent");
                    if (JS_IsNumber(parent) && JS_ToFloat64(c, &v, parent) == 0) o.punchParent = static_cast<int64_t>(v);
                    JS_FreeValue(c, parent);
                    ::JSValue at = JS_GetPropertyStr(c, argv[0], "punchAtMs");
                    if (JS_IsNumber(at) && JS_ToFloat64(c, &v, at) == 0) o.punchAtMs = v;
                    JS_FreeValue(c, at);
                }
                ::JSValue pending = JS_GetPropertyStr(c, argv[0], "boardPending");
                o.boardPending = JS_ToBool(c, pending) == 1;
                JS_FreeValue(c, pending);
                ::JSValue light = JS_GetPropertyStr(c, argv[0], "light");
                o.light = JS_ToBool(c, light) == 1;
                JS_FreeValue(c, light);
                std::shared_ptr<HeldCallback> held;
                if (argc > 1 && JS_IsFunction(c, argv[1])) held = HoldJSCallback(c, JS_DupValue(c, argv[1]), "record ended");
                TakeEnded ended = [held](const std::string& resultJson) {
                    if (!held) return;
                    JSContext* ctx = held->Context();
                    if (!ctx) return;
                    ::JSValue arg = JS_ParseJSON(ctx, resultJson.c_str(), resultJson.size(), "<record>");
                    ::JSValue out = held->Call(1, &arg);
                    JS_FreeValue(ctx, out);
                    JS_FreeValue(ctx, arg);
                    held->Release();
                };
                ok = r->Start(o, std::move(ended), &error);
            }
            JS_SetPropertyStr(c, result, "ok", JS_NewBool(c, ok));
            if (ok) JS_SetPropertyStr(c, result, "path", JS_NewString(c, r->Path().c_str()));
            if (!ok) JS_SetPropertyStr(c, result, "error", JS_NewString(c, error.c_str()));
            return JSValue(c, result);
        }));

    // boardReady(ok, error?): the board a take started with boardPending is
    // written (ok), or could not be (the take fails and says `error`).
    // False when no take waits for one.
    ns.SetProperty("boardReady", runtime.NewFunction("boardReady",
        [](JSContext* c, int argc, ::JSValue* argv) {
            TakeRecorder* r = Recorder(c);
            const bool ok = argc > 0 && JS_ToBool(c, argv[0]) == 1;
            const std::string error = argc > 1 && JS_IsString(argv[1]) ? ToString(c, argv[1]) : std::string();
            return JSValue(c, JS_NewBool(c, r && r->BoardReady(ok, error)));
        }));

    // reserve(path) -> { ok, path } | { ok: false, error }: a take's file of
    // its own, for a board JS bakes into it.
    ns.SetProperty("reserve", runtime.NewFunction("reserve",
        [](JSContext* c, int argc, ::JSValue* argv) {
            std::string error;
            const std::string path = argc > 0 ? record::Reserve(ToString(c, argv[0]), error) : std::string();
            if (argc < 1) error = "reserve needs a path";
            ::JSValue result = JS_NewObject(c);
            JS_SetPropertyStr(c, result, "ok", JS_NewBool(c, !path.empty()));
            if (!path.empty()) JS_SetPropertyStr(c, result, "path", JS_NewString(c, path.c_str()));
            else JS_SetPropertyStr(c, result, "error", JS_NewString(c, error.c_str()));
            return JSValue(c, result);
        }));

    // release(path) -> whether a reservation no take started on went (its
    // file and lock).
    ns.SetProperty("release", runtime.NewFunction("release",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return JSValue(c, JS_NewBool(c, argc > 0 && record::Release(ToString(c, argv[0]))));
        }));

    // stop(via) -> { path, endMs, stoppedBy, startWallClock }, null when no
    // take ran. The file is finished on the writer's thread; start's ended
    // follows.
    ns.SetProperty("stop", runtime.NewFunction("stop",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            TakeRecorder* r = Recorder(c);
            if (!r || !r->IsRecording()) return JSValue(c, JS_NULL);
            const std::string via = argc > 0 ? ToString(c, argv[0]) : "";
            const TakeStopVia how = via == "press" ? TakeStopVia::Press : via == "key" ? TakeStopVia::Key : TakeStopVia::Call;
            return ParsedOr(c, r->Stop(how), JS_NULL);
        }));

    // setUiStateProvider(fn | null): fn() returns JS's view, selection, tool
    // and subgraph level as one JSON string, read for each checkpoint (at
    // most once a second, after activity).
    ns.SetProperty("setUiStateProvider", runtime.NewFunction("setUiStateProvider",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            TakeRecorder* r = Recorder(c);
            if (!r) return JSValue(c, JS_UNDEFINED);
            if (argc < 1 || !JS_IsFunction(c, argv[0])) {
                r->SetUiStateProvider(nullptr);
                return JSValue(c, JS_UNDEFINED);
            }
            auto held = HoldJSCallback(c, JS_DupValue(c, argv[0]), "record ui state");
            r->SetUiStateProvider([held]() -> std::string {
                JSContext* ctx = held->Context();
                if (!ctx) return "{}";
                ::JSValue out = held->Call(0, nullptr);
                std::string json = JS_IsString(out) ? ToString(ctx, out) : "{}";
                JS_FreeValue(ctx, out);
                return json;
            });
            return JSValue(c, JS_UNDEFINED);
        }));

    // _finishEndingForTests() -> the last take's result once every take
    // ending is finished (their ended called), null for none. Test mode only.
    SetTestOnlyProperty(ns, "_finishEndingForTests", runtime.NewFunction("_finishEndingForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            TakeRecorder* r = Recorder(c);
            return ParsedOr(c, r ? r->FinishEnding() : "", JS_NULL);
        }));

    // _tickPlayerForTests() -> whether a row went out: one more player tick
    // with no layout or draw between, as a platform's second Update in one
    // frame gives (Windows ticks in the frame-latency wait too).
    SetTestOnlyProperty(ns, "_tickPlayerForTests", runtime.NewFunction("_tickPlayerForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            TakePlayer* p = Player(c);
            return JSValue(c, JS_NewBool(c, p && p->Tick()));
        }));

    // _abandonForTests(): the running take stops as a crash stops it.
    SetTestOnlyProperty(ns, "_abandonForTests", runtime.NewFunction("_abandonForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            if (TakeRecorder* r = Recorder(c)) r->AbandonForTests();
            return JSValue(c, JS_UNDEFINED);
        }));

    // _failWritesForTests(on): every take write fails as on a full disk.
    SetTestOnlyProperty(ns, "_failWritesForTests", runtime.NewFunction("_failWritesForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            record::testing::FailWrites(argc > 0 && JS_ToBool(c, argv[0]) > 0);
            return JSValue(c, JS_UNDEFINED);
        }));

    // _failNextFoldForTests(): the next punch-in's fold into its take fails
    // after its copy is made, as on a full disk.
    SetTestOnlyProperty(ns, "_failNextFoldForTests", runtime.NewFunction("_failNextFoldForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            record::testing::FailNextFold();
            return JSValue(c, JS_UNDEFINED);
        }));

    // _failNextPayloadForTests(): the next payload's write fails as on a
    // full disk.
    SetTestOnlyProperty(ns, "_failNextPayloadForTests", runtime.NewFunction("_failNextPayloadForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            record::testing::FailNextPayload();
            return JSValue(c, JS_UNDEFINED);
        }));

    // _setChunkBytesForTests(bytes): payloads go in chunks this size; 0
    // restores the default.
    SetTestOnlyProperty(ns, "_setChunkBytesForTests", runtime.NewFunction("_setChunkBytesForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            double bytes = 0;
            if (argc > 0) JS_ToFloat64(c, &bytes, argv[0]);
            record::testing::SetChunkBytes(bytes > 0 ? static_cast<size_t>(bytes) : 0);
            return JSValue(c, JS_UNDEFINED);
        }));

    // _setQueueCapForTests(bytes): the most that may wait for the disk; 0
    // restores the default.
    SetTestOnlyProperty(ns, "_setQueueCapForTests", runtime.NewFunction("_setQueueCapForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            double bytes = 0;
            if (argc > 0) JS_ToFloat64(c, &bytes, argv[0]);
            record::testing::SetQueueCap(bytes > 0 ? static_cast<size_t>(bytes) : 0);
            return JSValue(c, JS_UNDEFINED);
        }));

    // recover(folder) -> the takes in `folder` a crash left unfinished, each
    // finished from its rows and moved beside its board.
    ns.SetProperty("recover", runtime.NewFunction("recover",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return ParsedOr(c, record::RecoverJson(argc > 0 ? ToString(c, argv[0]) : ""), JS_NULL);
        }));

    // recoverInBackground(folder, done(results)): recover on a thread of its
    // own; done on the main thread with what recover returns.
    ns.SetProperty("recoverInBackground", runtime.NewFunction("recoverInBackground",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            TakeRecorder* r = Recorder(c);
            if (!r || argc < 2 || !JS_IsFunction(c, argv[1])) return JSValue(c, JS_FALSE);
            auto held = HoldJSCallback(c, JS_DupValue(c, argv[1]), "record recover");
            r->RecoverInBackground(ToString(c, argv[0]), [held](const std::string& json) {
                JSContext* ctx = held->Context();
                if (!ctx) return;
                ::JSValue arg = JS_ParseJSON(ctx, json.c_str(), json.size(), "<record>");
                ::JSValue out = held->Call(1, &arg);
                JS_FreeValue(ctx, out);
                JS_FreeValue(ctx, arg);
                held->Release();
            });
            return JSValue(c, JS_TRUE);
        }));

    // _recoverAsAnotherInstanceForTests(folder): recover as another instance
    // would, this process's takes judged by their locks alone.
    SetTestOnlyProperty(ns, "_recoverAsAnotherInstanceForTests", runtime.NewFunction("_recoverAsAnotherInstanceForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return ParsedOr(c, record::testing::RecoverAsAnotherInstanceJson(argc > 0 ? ToString(c, argv[0]) : ""), JS_NULL);
        }));

    // _advanceClockForTests(ms): the running take's clock jumps ms on.
    SetTestOnlyProperty(ns, "_advanceClockForTests", runtime.NewFunction("_advanceClockForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            double ms = 0;
            if (argc > 0) JS_ToFloat64(c, &ms, argv[0]);
            if (TakeRecorder* r = Recorder(c)) r->AdvanceClockForTests(ms);
            return JSValue(c, JS_UNDEFINED);
        }));

    ns.SetProperty("isRecording", runtime.NewFunction("isRecording",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            TakeRecorder* r = Recorder(c);
            return JSValue(c, JS_NewBool(c, r && r->IsRecording()));
        }));

    ns.SetProperty("status", runtime.NewFunction("status",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            TakeRecorder* r = Recorder(c);
            if (!r) return JSValue(c, JS_NULL);
            return ParsedOr(c, r->StatusJson(), JS_NULL);
        }));

    ns.SetProperty("nowMs", runtime.NewFunction("nowMs",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            TakeRecorder* r = Recorder(c);
            return JSValue(c, JS_NewFloat64(c, r ? r->ClockMs() : 0.0));
        }));

    // playNowMs() -> the playing take's time, to the microsecond: while a
    // row is handled, that row's (the board's clock in a replay).
    ns.SetProperty("playNowMs", runtime.NewFunction("playNowMs",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            TakePlayer* p = Player(c);
            return JSValue(c, JS_NewFloat64(c, p ? p->NowMs() : 0.0));
        }));

    // note(stream, json): stream "timeline" | "checkpoint" | "ui"; json one object.
    ns.SetProperty("note", runtime.NewFunction("note",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            TakeRecorder* r = Recorder(c);
            if (!r || !r->IsRecording() || argc < 2) return JSValue(c, JS_UNDEFINED);
            const std::string stream = ToString(c, argv[0]);
            const TakeNoteStream s = stream == "timeline" ? TakeNoteStream::Timeline
                : stream == "checkpoint" ? TakeNoteStream::Checkpoint : TakeNoteStream::Ui;
            r->Note(s, ToString(c, argv[1]));
            return JSValue(c, JS_UNDEFINED);
        }));

    // addPayload({ kind, name?, mime?, path?, text? }) -> seq (0 when no take
    // runs). A path's bytes are read and hashed on the writer thread.
    ns.SetProperty("addPayload", runtime.NewFunction("addPayload",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            TakeRecorder* r = Recorder(c);
            if (!r || !r->IsRecording() || argc < 1 || !JS_IsObject(argv[0])) return JSValue(c, JS_NewInt64(c, 0));
            // `data`, an ArrayBuffer: its bytes as they are; else `text`.
            std::string bytes = StringProp(c, argv[0], "text");
            {
                ::JSValue data = JS_GetPropertyStr(c, argv[0], "data");
                const JSBytes b = ReadJSBytes(c, data);
                if (b.ok) bytes.assign(reinterpret_cast<const char*>(b.data), b.size);
                JS_FreeValue(c, data);
            }
            const uint64_t seq = r->AddPayload(StringProp(c, argv[0], "kind"), StringProp(c, argv[0], "name"),
                                               StringProp(c, argv[0], "mime"), StringProp(c, argv[0], "path"),
                                               std::move(bytes));
            return JSValue(c, JS_NewInt64(c, static_cast<int64_t>(seq)));
        }));

    // setPanelRect(x, y, w, h) in window points; w or h <= 0 clears.
    ns.SetProperty("setPanelRect", runtime.NewFunction("setPanelRect",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            double v[4] = {0, 0, 0, 0};
            for (int i = 0; i < 4 && i < argc; ++i) JS_ToFloat64(c, &v[i], argv[i]);
            const float x = static_cast<float>(v[0]), y = static_cast<float>(v[1]), w = static_cast<float>(v[2]), h = static_cast<float>(v[3]);
            // The recorder drops presses on it; a replay's player lets a
            // person's input on it through while the take plays.
            if (TakeRecorder* r = Recorder(c)) r->SetPanelRect(x, y, w, h);
            if (TakePlayer* p = Player(c)) p->SetPanelRect(x, y, w, h);
            return JSValue(c, JS_UNDEFINED);
        }));

    // rows(path, table) -> { ok: true, rows } | { ok: false, error }: a row
    // table of a take, each row decoded by the format (record/TakeFormat.h)
    // and handed over whole, its params inlined. A take with a row that does
    // not decode, or params a row names and the take lacks, is refused whole.
    ns.SetProperty("rows", runtime.NewFunction("rows",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) return ParsedOr(c, "{\"ok\":false,\"error\":\"rows(path, table)\"}", JS_NULL);
            return ParsedOr(c, record::RowsJson(ToString(c, argv[0]), ToString(c, argv[1])), JS_NULL);
        }));

    // _timelineForTests(path) -> { lines, markdown }: the readable layer built
    // again from a take's stored rows (TakeTimeline.h), as Stop builds it.
    SetTestOnlyProperty(ns, "_timelineForTests", runtime.NewFunction("_timelineForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const auto out = argc > 0 ? record::testing::TimelineJson(ToString(c, argv[0])) : std::nullopt;
            return ParsedOr(c, out.value_or(""), JS_NULL);
        }));

    // _roundTripForTests(table, json) -> the row decoded and encoded again
    // (params left as their hashes), null when it does not decode.
    SetTestOnlyProperty(ns, "_roundTripForTests", runtime.NewFunction("_roundTripForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const auto out = argc > 1 ? record::testing::RoundTrip(ToString(c, argv[0]), ToString(c, argv[1])) : std::nullopt;
            if (!out) return JSValue(c, JS_NULL);
            return JSValue(c, JS_NewStringLen(c, out->data(), out->size()));
        }));

    // readTable(path, table) -> rows as objects, or null when the file or
    // table cannot be read. Only take_* tables. A blob reads as its byte
    // length. The cells as stored, as any SQLite client sees them: for
    // agents' tools and the format's own tests. The app reads rows().
    ns.SetProperty("readTable", runtime.NewFunction("readTable",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const auto out = argc > 1 ? record::CellsJson(ToString(c, argv[0]), ToString(c, argv[1])) : std::nullopt;
            return ParsedOr(c, out.value_or(""), JS_NULL);
        }));

    // openReplay(mgrPath, scratchPath, holdFolder?) -> { ok: true, meta } |
    // { ok: false, error }: this window becomes a replay of the take. Its
    // board is cloned to scratchPath for the window to load; the .mgr is only
    // read. From then on this window's recorder refuses Start, and
    // heldOpen(holdFolder, mgrPath) is true.
    ns.SetProperty("openReplay", runtime.NewFunction("openReplay",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const record::ReplayOpened opened = record::OpenReplay(Player(c), Recorder(c), argc > 0 ? ToString(c, argv[0]) : "",
                                                                   argc > 1 ? ToString(c, argv[1]) : "",
                                                                   argc > 2 && JS_IsString(argv[2]) ? ToString(c, argv[2]) : "");
            ::JSValue result = JS_NewObject(c);
            JS_SetPropertyStr(c, result, "ok", JS_NewBool(c, opened.ok));
            if (opened.ok) JS_SetPropertyStr(c, result, "meta", JS_ParseJSON(c, opened.metaJson.c_str(), opened.metaJson.size(), "<take_meta>"));
            else JS_SetPropertyStr(c, result, "error", JS_NewString(c, opened.error.c_str()));
            return JSValue(c, result);
        }));

    // heldOpen(holdFolder, path) -> boolean: a replay window shows the take,
    // in this instance or another.
    ns.SetProperty("heldOpen", runtime.NewFunction("heldOpen",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return JSValue(c, JS_NewBool(c, argc > 1 && record::IsHeldOpen(ToString(c, argv[0]), ToString(c, argv[1]))));
        }));

    // _setTakeMetaForTests(path, key, value) -> boolean: a take from another
    // build (a newer format, say), for the refusal tests. Test mode only.
    SetTestOnlyProperty(ns, "_setTakeMetaForTests", runtime.NewFunction("_setTakeMetaForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const bool ok = argc > 2 && record::testing::SetMeta(ToString(c, argv[0]), ToString(c, argv[1]), ToString(c, argv[2]));
            return JSValue(c, JS_NewBool(c, ok));
        }));

    // _appendTakeRowForTests(path, table, kind, json) -> boolean: a row as
    // another build (or a damaged write) left it, for the refusal tests.
    // Test mode only.
    SetTestOnlyProperty(ns, "_appendTakeRowForTests", runtime.NewFunction("_appendTakeRowForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const bool ok = argc > 3 && record::testing::AppendRow(ToString(c, argv[0]), ToString(c, argv[1]), ToString(c, argv[2]), ToString(c, argv[3]));
            return JSValue(c, JS_NewBool(c, ok));
        }));

    // _playedPathForTests(recordingsJson, editsJson) -> spans: the played
    // path of a take's recordings with its edits (TakeFormat.h PlayedPath).
    // Test mode only.
    SetTestOnlyProperty(ns, "_playedPathForTests", runtime.NewFunction("_playedPathForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) return JSValue(c, JS_NULL);
            return ParsedOr(c, record::testing::PlayedPathJson(ToString(c, argv[0]), ToString(c, argv[1])), JS_NULL);
        }));

    // recordings(path) -> { identity, endMs, recordings, path } | null: a
    // take's recordings and its played path (record::RecordingsJson).
    ns.SetProperty("recordings", runtime.NewFunction("recordings",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return ParsedOr(c, record::RecordingsJson(argc > 0 ? ToString(c, argv[0]) : ""), JS_NULL);
        }));

    // editTake(path, identity, rows, done(error)) -> boolean: take_edits
    // rows (each a JSON text) into the take by one atomic replace, off the
    // main thread; done("") when it is replaced, else why. False when this
    // window has no recorder or the arguments are wrong.
    ns.SetProperty("editTake", runtime.NewFunction("editTake",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            TakeRecorder* r = Recorder(c);
            if (!r || argc < 4 || !JS_IsArray(argv[2]) || !JS_IsFunction(c, argv[3])) return JSValue(c, JS_FALSE);
            std::vector<std::string> rows;
            ::JSValue len = JS_GetPropertyStr(c, argv[2], "length");
            uint32_t n = 0;
            JS_ToUint32(c, &n, len);
            JS_FreeValue(c, len);
            for (uint32_t i = 0; i < n; ++i) {
                ::JSValue v = JS_GetPropertyUint32(c, argv[2], i);
                rows.push_back(ToString(c, v));
                JS_FreeValue(c, v);
            }
            auto held = HoldJSCallback(c, JS_DupValue(c, argv[3]), "record editTake");
            r->EditTakeInBackground(ToString(c, argv[0]), ToString(c, argv[1]), std::move(rows), [held](const std::string& error) {
                JSContext* ctx = held->Context();
                if (!ctx) return;
                ::JSValue arg = JS_NewString(ctx, error.c_str());
                ::JSValue out = held->Call(1, &arg);
                JS_FreeValue(ctx, out);
                JS_FreeValue(ctx, arg);
                held->Release();
            });
            return JSValue(c, JS_TRUE);
        }));

    // reloadReplay(mgrPath, payloadDir) -> { ok: true } | { ok: false, error }:
    // the replay's player reads its take again (a punch-in or a switch
    // changed it); the window's board starts over.
    ns.SetProperty("reloadReplay", runtime.NewFunction("reloadReplay",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            std::string error;
            const bool ok = record::ReloadReplay(Player(c), argc > 0 ? ToString(c, argv[0]) : "", argc > 1 ? ToString(c, argv[1]) : "", &error);
            ::JSValue result = JS_NewObject(c);
            JS_SetPropertyStr(c, result, "ok", JS_NewBool(c, ok));
            if (!ok) JS_SetPropertyStr(c, result, "error", JS_NewString(c, error.c_str()));
            return JSValue(c, result);
        }));

    // closeReplay(): this window is a board again, and may record.
    ns.SetProperty("closeReplay", runtime.NewFunction("closeReplay",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            record::CloseReplay(Player(c), Recorder(c));
            return JSValue(c, JS_UNDEFINED);
        }));

    // play({ fromMs?, rate? }) -> boolean: the replay's take plays from
    // fromMs (0) at rate (1 = real time; 0 = every row as fast as frames go).
    ns.SetProperty("play", runtime.NewFunction("play",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            TakePlayer* p = Player(c);
            double from = 0, rate = 1;
            if (argc > 0 && JS_IsObject(argv[0])) {
                ::JSValue v = JS_GetPropertyStr(c, argv[0], "fromMs");
                if (JS_IsNumber(v)) JS_ToFloat64(c, &from, v);
                JS_FreeValue(c, v);
                v = JS_GetPropertyStr(c, argv[0], "rate");
                if (JS_IsNumber(v)) JS_ToFloat64(c, &rate, v);
                JS_FreeValue(c, v);
            }
            return JSValue(c, JS_NewBool(c, p && p->Play(from, rate)));
        }));

    // setGate(ms): the player does not pass take time ms (its clock waits
    // there) until the gate moves; < 0 lifts it.
    ns.SetProperty("setGate", runtime.NewFunction("setGate",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            double ms = -1;
            if (argc > 0) JS_ToFloat64(c, &ms, argv[0]);
            if (TakePlayer* p = Player(c)) p->SetGate(std::isfinite(ms) ? ms : -1);
            return JSValue(c, JS_UNDEFINED);
        }));

    // resume(rate?) -> boolean: go on from where pause() left the take, at
    // rate (the same when left out).
    ns.SetProperty("resume", runtime.NewFunction("resume",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            TakePlayer* p = Player(c);
            double rate = -1;
            if (argc > 0 && JS_IsNumber(argv[0])) JS_ToFloat64(c, &rate, argv[0]);
            return JSValue(c, JS_NewBool(c, p && p->Resume(rate)));
        }));

    // playUntil(ms): pause on reaching take time ms, once every row and
    // change before it is through (a scrub's catch-up); < 0 clears it.
    ns.SetProperty("playUntil", runtime.NewFunction("playUntil",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            double ms = -1;
            if (argc > 0) JS_ToFloat64(c, &ms, argv[0]);
            if (TakePlayer* p = Player(c)) p->SetUntil(std::isfinite(ms) ? ms : -1);
            return JSValue(c, JS_UNDEFINED);
        }));

    // cloneBoard(mgrPath, scratchPath) -> { ok } | { ok: false, error }: the
    // take's board at Record, cloned afresh (a scrub back starts there).
    ns.SetProperty("cloneBoard", runtime.NewFunction("cloneBoard",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            ::JSValue result = JS_NewObject(c);
            std::string error;
            const bool ok = record::CloneBoard(argc > 0 ? ToString(c, argv[0]) : "", argc > 1 ? ToString(c, argv[1]) : "", &error);
            JS_SetPropertyStr(c, result, "ok", JS_NewBool(c, ok));
            if (!ok) JS_SetPropertyStr(c, result, "error", JS_NewString(c, error.c_str()));
            return JSValue(c, result);
        }));

    ns.SetProperty("pause", runtime.NewFunction("pause",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            if (TakePlayer* p = Player(c)) p->Pause();
            return JSValue(c, JS_UNDEFINED);
        }));

    // playStatus() -> { loaded, playing, nowMs, endMs, dispatched, rows, pastes, next, ..., window }
    ns.SetProperty("playStatus", runtime.NewFunction("playStatus",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            TakePlayer* p = Player(c);
            if (!p) return JSValue(c, JS_NULL);
            return ParsedOr(c, p->StatusJson(), JS_NULL);
        }));

    // playKeys() -> [[t, key, code, modifiers], ...]: the loaded take's key
    // presses (TakePlayer::KeysJson), or null with no player.
    ns.SetProperty("playKeys", runtime.NewFunction("playKeys",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            TakePlayer* p = Player(c);
            if (!p) return JSValue(c, JS_NULL);
            return ParsedOr(c, p->KeysJson(), JS_NULL);
        }));

    // playDialogs() -> [[t, kind, name, more, label], ...]: the loaded take's
    // dialog answers (TakePlayer::DialogsJson), or null with no player.
    // playPosters() -> [{key, poster, path}]: the video posters the take's
    // board showed, each thumbnail in the work folder ("" for none).
    ns.SetProperty("playPosters", runtime.NewFunction("playPosters",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            TakePlayer* p = Player(c);
            if (!p) return JSValue(c, JS_NULL);
            return ParsedOr(c, p->PostersJson(), JS_NULL);
        }));

    ns.SetProperty("playDialogs", runtime.NewFunction("playDialogs",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            TakePlayer* p = Player(c);
            if (!p) return JSValue(c, JS_NULL);
            return ParsedOr(c, p->DialogsJson(), JS_NULL);
        }));

    // clockUs(): a steady clock in µs, for a replay's own cost (JS has only
    // Date.now's ms).
    ns.SetProperty("clockUs", runtime.NewFunction("clockUs",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const auto us = std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
            return JSValue(c, JS_NewFloat64(c, static_cast<double>(us)));
        }));

    // setVolatileParamKeys([{ key, inside? }]): the param keys a board's
    // hashes skip (determinism's VOLATILE_PARAM_KEYS).
    ns.SetProperty("setVolatileParamKeys", runtime.NewFunction("setVolatileParamKeys",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);
            ::JSValue text = JS_JSONStringify(c, argv[0], JS_UNDEFINED, JS_UNDEFINED);
            record::SetVolatileParamKeysJson(ToString(c, text));
            JS_FreeValue(c, text);
            return JSValue(c, JS_UNDEFINED);
        }));

    // boardHashes(withEntries) -> { board, nodes?, wires? } | null: the board
    // now as a take's checkpoint hashes it.
    ns.SetProperty("boardHashes", runtime.NewFunction("boardHashes",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            const bool withEntries = argc > 0 && JS_ToBool(c, argv[0]) == 1;
            return ParsedOr(c, record::BoardHashesJson(svc ? svc->graphs : nullptr, withEntries), JS_NULL);
        }));

    // isTake(path): the file holds a take (take_input and take_meta).
    ns.SetProperty("isTake", runtime.NewFunction("isTake",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            return JSValue(c, JS_NewBool(c, argc > 0 && record::IsTake(ToString(c, argv[0]))));
        }));

    // exportStart({ path, fullDetail?, fps?, audio?, cursor? }, onEvent) -> { ok } |
    // { ok: false, error }: capture this window for the replay's next play
    // (TakeExport.h). onEvent(event) hears {type: "started"} (play now),
    // then {type: "finished", ok, path, error, endedBy, seconds, takeMs,
    // frames, newFrames, dropped, width, height, audioFrames}.
    ns.SetProperty("exportStart", runtime.NewFunction("exportStart",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            TakeExport* ex = svc ? svc->takeExport : nullptr;
            ::JSValue result = JS_NewObject(c);
            std::string error;
            bool ok = false;
            if (!ex || !ex->Available()) {
                error = "Export is not available here yet";
            } else if (argc < 1 || !JS_IsObject(argv[0])) {
                error = "exportStart needs { path }";
            } else {
                WindowVideoSettings s;
                s.path = StringProp(c, argv[0], "path");
                ::JSValue v = JS_GetPropertyStr(c, argv[0], "fullDetail");
                if (JS_IsBool(v)) s.fullDetail = JS_ToBool(c, v) == 1;
                JS_FreeValue(c, v);
                v = JS_GetPropertyStr(c, argv[0], "audio");
                if (JS_IsBool(v)) s.audio = JS_ToBool(c, v) == 1;
                JS_FreeValue(c, v);
                v = JS_GetPropertyStr(c, argv[0], "cursor");
                if (JS_IsBool(v)) s.cursor = JS_ToBool(c, v) == 1;
                JS_FreeValue(c, v);
                v = JS_GetPropertyStr(c, argv[0], "keys");
                if (JS_IsBool(v)) s.keys = JS_ToBool(c, v) == 1;
                JS_FreeValue(c, v);
                v = JS_GetPropertyStr(c, argv[0], "fps");
                double fps = 60;
                if (JS_IsNumber(v)) JS_ToFloat64(c, &fps, v);
                JS_FreeValue(c, v);
                s.fps = std::isfinite(fps) ? std::max(1, std::min(120, static_cast<int>(std::lround(fps)))) : 60;
                std::shared_ptr<HeldCallback> held;
                if (argc > 1 && JS_IsFunction(c, argv[1])) held = HoldJSCallback(c, JS_DupValue(c, argv[1]), "record export");
                ok = ex->Start(s, svc->player, [held](const std::string& json) {
                    if (!held) return;
                    JSContext* ctx = held->Context();
                    if (!ctx) return;
                    ::JSValue arg = JS_ParseJSON(ctx, json.c_str(), json.size(), "<record export>");
                    ::JSValue out = held->Call(1, &arg);
                    JS_FreeValue(ctx, out);
                    JS_FreeValue(ctx, arg);
                    if (json.find("\"finished\"") != std::string::npos) held->Release();
                }, &error);
            }
            JS_SetPropertyStr(c, result, "ok", JS_NewBool(c, ok));
            if (!ok) JS_SetPropertyStr(c, result, "error", JS_NewString(c, error.c_str()));
            return JSValue(c, result);
        }));

    // exportStop(): end the export's video now (endedBy "stop").
    ns.SetProperty("exportStop", runtime.NewFunction("exportStop",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            if (TakeExport* ex = svc ? svc->takeExport : nullptr) ex->Stop();
            return JSValue(c, JS_UNDEFINED);
        }));

    // exportStatus() -> { available, running, phase, path }.
    ns.SetProperty("exportStatus", runtime.NewFunction("exportStatus",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            TakeExport* ex = svc ? svc->takeExport : nullptr;
            if (!ex) return ParsedOr(c, "{\"available\":false,\"running\":false,\"phase\":\"idle\",\"path\":\"\"}", JS_NULL);
            return ParsedOr(c, ex->StatusJson(), JS_NULL);
        }));

    // _fakeExportCaptureForTests(on): exports go to a capture with no window
    // or file, placing its frames by the take's clock as the platform's do
    // (TakeExport.h). Test mode only.
    SetTestOnlyProperty(ns, "_fakeExportCaptureForTests", runtime.NewFunction("_fakeExportCaptureForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            if (TakeExport* ex = svc ? svc->takeExport : nullptr) ex->UseFakeCaptureForTests(argc > 0 && JS_ToBool(c, argv[0]) == 1);
            return JSValue(c, JS_UNDEFINED);
        }));

    // _dialogWaitForTests(ms): how long a take's dialog answer waits for the
    // app's ask (TakePlayer::kDialogWaitMs); < 0 hands it back. Test mode
    // only.
    SetTestOnlyProperty(ns, "_dialogWaitForTests", runtime.NewFunction("_dialogWaitForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            double ms = -1;
            if (argc > 0) JS_ToFloat64(c, &ms, argv[0]);
            if (TakePlayer* p = Player(c)) p->SetDialogWaitForTests(ms);
            return JSValue(c, JS_UNDEFINED);
        }));

    // _screenRoomForTests(w, h): the screen's room for a replay's window, in
    // points, instead of the platform's (TakePlayer::Fit); 0, 0 hands it
    // back. Test mode only.
    SetTestOnlyProperty(ns, "_screenRoomForTests", runtime.NewFunction("_screenRoomForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            double w = 0, h = 0;
            if (argc > 0) JS_ToFloat64(c, &w, argv[0]);
            if (argc > 1) JS_ToFloat64(c, &h, argv[1]);
            if (TakePlayer* p = Player(c)) p->SetScreenRoomForTests(static_cast<int>(w), static_cast<int>(h));
            return JSValue(c, JS_UNDEFINED);
        }));

    // _backgroundExportEnvForTests({NAME: value}): set over a background
    // export's child's environment (its HOME, so a test sees what it writes
    // there); {} hands it back. Test mode only.
    SetTestOnlyProperty(ns, "_backgroundExportEnvForTests", runtime.NewFunction("_backgroundExportEnvForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            TakeExport* ex = svc ? svc->takeExport : nullptr;
            std::vector<std::pair<std::string, std::string>> env;
            if (ex && argc > 0 && JS_IsObject(argv[0])) {
                ::JSPropertyEnum* props = nullptr;
                uint32_t count = 0;
                if (JS_GetOwnPropertyNames(c, &props, &count, argv[0], JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
                    for (uint32_t i = 0; i < count; i++) {
                        const char* name = JS_AtomToCString(c, props[i].atom);
                        if (name) {
                            env.emplace_back(name, StringProp(c, argv[0], name));
                            JS_FreeCString(c, name);
                        }
                        JS_FreeAtom(c, props[i].atom);
                    }
                    js_free(c, props);
                }
            }
            if (ex) ex->SetBackgroundEnvForTests(std::move(env));
            return JSValue(c, JS_UNDEFINED);
        }));

    // _closeBackgroundExportInputForTests() -> false with none running: the
    // background export's child's stdin closes, as when this app quits or
    // crashes (it aborts: no file). Test mode only.
    SetTestOnlyProperty(ns, "_closeBackgroundExportInputForTests", runtime.NewFunction("_closeBackgroundExportInputForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            TakeExport* ex = svc ? svc->takeExport : nullptr;
            return JSValue(c, JS_NewBool(c, ex && ex->CloseBackgroundInputForTests()));
        }));

    // _hideBackgroundExportForTests(hide): as on a platform with no headless
    // export (a take too big for the screen does not export), or back.
    // Test mode only.
    SetTestOnlyProperty(ns, "_hideBackgroundExportForTests", runtime.NewFunction("_hideBackgroundExportForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            if (TakeExport* ex = svc ? svc->takeExport : nullptr) ex->HideBackgroundForTests(argc > 0 && JS_ToBool(c, argv[0]));
            return JSValue(c, JS_UNDEFINED);
        }));

    // _offscreenExportCaptureForTests(on, readBack): exports draw the app's
    // own frames, a step at a time, into a real .mp4 (OffscreenTakeVideo.h),
    // as a headless app's do; the test runs the steps (_stepExportForTests).
    // readBack: every step reads its frame back instead of the GPU copying
    // it into the encoder. Off brings the window's capture back. Test mode
    // only.
    SetTestOnlyProperty(ns, "_offscreenExportCaptureForTests", runtime.NewFunction("_offscreenExportCaptureForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            if (TakeExport* ex = svc ? svc->takeExport : nullptr) ex->UseOffscreenCaptureForTests(argc > 0 && JS_ToBool(c, argv[0]) == 1, argc > 1 && JS_ToBool(c, argv[1]) == 1);
            return JSValue(c, JS_UNDEFINED);
        }));

    // _stepExportForTests(n) -> the steps run: App::StepFrame up to n times
    // while the export drives frames (App::DrivesFrames), as the headless
    // host's pass runs it. Test mode only.
    SetTestOnlyProperty(ns, "_stepExportForTests", runtime.NewFunction("_stepExportForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            TakeExport* ex = svc ? svc->takeExport : nullptr;
            int32_t n = 1;
            if (argc > 0) JS_ToInt32(c, &n, argv[0]);
            return JSValue(c, JS_NewInt32(c, ex ? ex->RunStepsForTests(n) : 0));
        }));

    // _faultExportStepForTests(kind): the next export step throws ("throw"),
    // its readback fails ("readback") or its frame's GPU copy into the
    // encoder fails ("capture"), as a broken step would. Test mode only.
    SetTestOnlyProperty(ns, "_faultExportStepForTests", runtime.NewFunction("_faultExportStepForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            TakeExport* ex = svc ? svc->takeExport : nullptr;
            const char* kind = argc > 0 ? JS_ToCString(c, argv[0]) : nullptr;
            const std::string k = kind ? kind : "";
            if (kind) JS_FreeCString(c, kind);
            if (ex) ex->FaultNextStepForTests(k == "throw" ? TakeExport::StepFault::Throw : k == "readback" ? TakeExport::StepFault::Readback
                                         : k == "capture"  ? TakeExport::StepFault::Capture
                                                           : TakeExport::StepFault::None);
            return JSValue(c, JS_UNDEFINED);
        }));

    // _frameClockStepsForTests(script) -> the output frames a scripted
    // capture places (TakeFrameClock::StepsJsonForTests). Test mode only.
    SetTestOnlyProperty(ns, "_frameClockStepsForTests", runtime.NewFunction("_frameClockStepsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NULL);
            ::JSValue text = JS_JSONStringify(c, argv[0], JS_UNDEFINED, JS_UNDEFINED);
            const std::string script = ToString(c, text);
            JS_FreeValue(c, text);
            return ParsedOr(c, TakeFrameClock::StepsJsonForTests(script), JS_NULL);
        }));

    // _soundJoinForTests(script) -> a sine through the cuts a scripted
    // clock makes (TakeSoundJoin::SineJsonForTests). Test mode only.
    SetTestOnlyProperty(ns, "_soundJoinForTests", runtime.NewFunction("_soundJoinForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NULL);
            ::JSValue text = JS_JSONStringify(c, argv[0], JS_UNDEFINED, JS_UNDEFINED);
            const std::string script = ToString(c, text);
            JS_FreeValue(c, text);
            return ParsedOr(c, TakeSoundJoin::SineJsonForTests(script), JS_NULL);
        }));

    // _exportCursorForTests() -> what the export's last frame drew for the
    // cursor (ExportCursor::DrawnJson), or null with no export here. Test
    // mode only.
    SetTestOnlyProperty(ns, "_exportCursorForTests", runtime.NewFunction("_exportCursorForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            TakeExport* ex = svc ? svc->takeExport : nullptr;
            if (!ex) return JSValue(c, JS_NULL);
            return ParsedOr(c, ex->Cursor().DrawnJson(), JS_NULL);
        }));

    // _failExportCursorImagesForTests(n): the export's kept cursor images go,
    // and the platform's next n image calls answer as if it had none (#1166).
    // Test mode only.
    SetTestOnlyProperty(ns, "_failExportCursorImagesForTests", runtime.NewFunction("_failExportCursorImagesForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            TakeExport* ex = svc ? svc->takeExport : nullptr;
            int32_t n = 0;
            if (!ex || argc < 1 || JS_ToInt32(c, &n, argv[0]) != 0) return JSValue(c, JS_FALSE);
            ex->Cursor().FailSystemImagesForTests(n);
            return JSValue(c, JS_TRUE);
        }));

    magerie.SetProperty("record", std::move(ns));
}

}  // namespace magerie
