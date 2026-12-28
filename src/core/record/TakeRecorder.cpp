#include "record/TakeRecorder.h"
#include "record/StoredPng.h"

#include "record/TakeFold.h"
#include "record/TakeFormat.h"
#include "record/TakeWriter.h"

#include "actions/ActionLog.h"
#include "async/MainThreadQueue.h"
#include "fs/FileSystem.h"
#include "fs/LongPath.h"
#include "graph/GraphCore.h"
#include "json/Json.h"
#include "os/Process.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <set>
#include <thread>
#include <variant>

namespace magerie {

namespace {

// A whole-graph keyframe this often, so a player can scrub.
constexpr double kKeyframeMs = 10000.0;
// A checkpoint at most this often, and only after something happened.
constexpr double kCheckpointMs = 1000.0;

int64_t SteadyNs() {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count();
}

// The main thread's own CPU time: the recorder's work in a frame, which the
// OS taking the core away does not inflate. Where the OS has no clock finer
// than its tick (Windows), wall time.
int64_t ThreadCpuNs() {
    const long long ns = os::ThreadCpuTimeNs();
    return ns >= 0 ? static_cast<int64_t>(ns) : SteadyNs();
}

// Fixed with `prec` decimals, trailing zeros dropped: 12.50 -> 12.5, 3.00 -> 3.
std::string Num(double v, int prec = 2) {
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%.*f", prec, v);
    std::string s(buf);
    if (s.find('.') != std::string::npos) {
        while (!s.empty() && s.back() == '0') s.pop_back();
        if (!s.empty() && s.back() == '.') s.pop_back();
    }
    if (s == "-0") s = "0";
    return s;
}

std::string Q(std::string_view s) { return json::Quote(s); }

// UTC, ISO 8601 with milliseconds (YYYY-MM-DDTHH:MM:SS.mmmZ).
std::string WallClockIso() {
    using namespace std::chrono;
    const auto now = floor<milliseconds>(system_clock::now());
    const auto day = floor<days>(now);
    const year_month_day ymd{day};
    const hh_mm_ss hms{now - day};
    char out[40];
    std::snprintf(out, sizeof(out), "%04d-%02u-%02uT%02d:%02d:%02d.%03dZ", static_cast<int>(ymd.year()),
                  static_cast<unsigned>(ymd.month()), static_cast<unsigned>(ymd.day()), static_cast<int>(hms.hours().count()),
                  static_cast<int>(hms.minutes().count()), static_cast<int>(hms.seconds().count()),
                  static_cast<int>(hms.subseconds().count()));
    return out;
}

const char* PointerTypeName(PointerEventType t) {
    switch (t) {
        case PointerEventType::Down: return "down";
        case PointerEventType::Move: return "move";
        case PointerEventType::Up: return "up";
        case PointerEventType::Cancel: return "cancel";
        case PointerEventType::Enter: return "enter";
        case PointerEventType::Leave: return "leave";
        case PointerEventType::LostCapture: return "lost";
    }
    return "?";
}

const char* DeviceName(PointerType t) {
    switch (t) {
        case PointerType::Mouse: return "mouse";
        case PointerType::Touch: return "touch";
        case PointerType::Pen: return "pen";
    }
    return "?";
}

uint64_t Fnv1a(const uint8_t* data, size_t n, uint64_t h = 1469598103934665603ull) {
    for (size_t i = 0; i < n; ++i) {
        h ^= data[i];
        h *= 1099511628211ull;
    }
    return h;
}


// The raw JSON of `keys` from an object, as {"k":v,...}. Every key when
// `keys` is empty.
std::string PickMembers(const std::string& objectJson, const std::vector<std::string>& keys) {
    if (keys.empty()) return objectJson.empty() ? "{}" : objectJson;
    std::vector<json::RawMember> members;
    if (!json::ParseObjectMembers(objectJson, members)) return objectJson;
    std::string out = "{";
    bool first = true;
    for (const auto& m : members) {
        if (std::find(keys.begin(), keys.end(), m.key) == keys.end()) continue;
        if (!first) out += ",";
        first = false;
        out += Q(m.key) + ":" + std::string(m.value);
    }
    return out + "}";
}

// The keys whose raw values differ between two params objects.
std::vector<std::string> ChangedMembers(const std::string& before, const std::string& after) {
    std::vector<json::RawMember> a, b;
    std::vector<std::string> keys;
    if (!json::ParseObjectMembers(before, a) || !json::ParseObjectMembers(after, b)) return keys;
    // The same keys in the same order, as one serializer writes them: a
    // compare a member, nothing built.
    if (a.size() == b.size()) {
        bool sameKeys = true;
        for (size_t i = 0; i < a.size() && sameKeys; ++i) sameKeys = a[i].key == b[i].key;
        if (sameKeys) {
            for (size_t i = 0; i < a.size(); ++i) {
                if (a[i].value != b[i].value) keys.push_back(b[i].key);
            }
            return keys;
        }
    }
    std::map<std::string, std::string_view> old;
    for (const auto& m : a) old[m.key] = m.value;
    std::set<std::string> seen;
    for (const auto& m : b) {
        seen.insert(m.key);
        auto it = old.find(m.key);
        if (it == old.end() || it->second != m.value) keys.push_back(m.key);
    }
    for (const auto& m : a) {
        if (!seen.count(m.key)) keys.push_back(m.key);
    }
    return keys;
}

// Drops `id` from a creation-order list.
void Forget(std::vector<std::string>& order, const std::string& id) {
    auto it = std::find(order.begin(), order.end(), id);
    if (it != order.end()) order.erase(it);
}

bool IsPhantomWire(const std::string& id) { return id.rfind("_phantom", 0) == 0; }

} // namespace

struct TakeRecorder::Recovery {
    std::thread thread;
    void Join() {
        if (thread.joinable()) thread.join();
    }
};

TakeRecorder::TakeRecorder() : _recovery(std::make_unique<Recovery>()) {}
TakeRecorder::~TakeRecorder() {
    if (_recording) Stop(TakeStopVia::Call);
    FinishEnding();
}

void TakeRecorder::Ended(uint64_t id) {
    auto it = _ending.find(id);
    if (it == _ending.end()) return;
    const std::string result = TakeWriter::ResultJson(it->second.writer->Wait());
    TakeEnded ended = std::move(it->second.ended);
    _ending.erase(it);
    if (ended) ended(result);
}

bool TakeRecorder::BoardReady(bool ok, const std::string& error) {
    if (_writer && _writer->BoardReady(ok, error)) return true;
    for (auto& [id, ending] : _ending) {
        if (ending.writer->BoardReady(ok, error)) return true;
    }
    return false;
}

void TakeRecorder::RecoverInBackground(const std::string& folder, std::function<void(const std::string& resultsJson)> done) {
    _recovery->Join();
    std::weak_ptr<int> alive = _alive;
    _recovery->thread = std::thread([folder, alive, done = std::move(done)] {
        std::string json = "[";
        for (const auto& f : TakeWriter::RecoverIn(folder)) json += std::string(json.size() > 1 ? "," : "") + TakeWriter::ResultJson(f);
        json += "]";
        MainThreadQueue::Post([alive, done, json] {
            if (!alive.expired() && done) done(json);
        });
    });
}

void TakeRecorder::EditTakeInBackground(const std::string& take, const std::string& identity, std::vector<std::string> rows,
                                        std::function<void(const std::string& error)> done) {
    _recovery->Join();
    std::weak_ptr<int> alive = _alive;
    _recovery->thread = std::thread([take, identity, rows = std::move(rows), alive, done = std::move(done)] {
        const std::string error = AddTakeEdits(take, identity, rows);
        MainThreadQueue::Post([alive, done, error] {
            if (!alive.expired() && done) done(error);
        });
    });
}

std::string TakeRecorder::FinishEnding() {
    _recovery->Join();
    // A board JS still writes cannot land while this blocks (the quit, a
    // test): its take fails and says so.
    for (auto& [id, ending] : _ending) ending.writer->BoardReady(false, "the take ended before its board was written");
    std::string last;
    while (!_ending.empty()) {
        const uint64_t id = _ending.begin()->first;
        last = TakeWriter::ResultJson(_ending.begin()->second.writer->Wait());
        Ended(id);
    }
    return last;
}

void TakeRecorder::AbandonForTests() {
    if (!_recording) return;
    _recording = false;
    _writer->Abandon();
    _writer.reset();
    _ended = nullptr;
    _mirrors.clear();
}

double TakeRecorder::NowMs() const {
    if (!_recording) return 0;
    const double ms = static_cast<double>(SteadyNs() - _startSteadyNs) / 1e6;
    // To the microsecond: the row's time as written (TakeFormat) and read back.
    return std::round(ms * 1000.0) / 1000.0;
}

bool TakeRecorder::Start(const TakeStartOptions& options, TakeEnded ended, std::string* error) {
    auto fail = [&](const std::string& why) {
        if (error) *error = why;
        return false;
    };
    if (_recording) return fail("a take is recording");
    // A replay window records only a punch-in into its take.
    if (!_refusal.empty() && options.punchInto.empty()) return fail(_refusal);
    _startWallClock = WallClockIso();
    const uint64_t id = ++_takeId;
    TakeWriter::OpenOptions open;
    open.path = options.path;
    open.cloneFrom = options.cloneFrom;
    open.startWallClock = _startWallClock;
    open.metaJson = options.metaJson;
    open.saveBeside = options.saveBeside;
    open.boardPending = options.boardPending;
    open.light = options.light;
    open.punch.take = options.punchInto;
    open.punch.parent = options.punchParent;
    open.punch.atMs = options.punchAtMs;
    // A write the disk refused ends the take at once, on the main thread.
    open.onFailed = [this, alive = std::weak_ptr<int>(_alive), id](const std::string& reason) {
        MainThreadQueue::Post([this, alive, id, reason] {
            if (alive.lock() && _recording && _takeId == id) Stop(TakeStopVia::Failure, reason);
        });
    };
    _writer = TakeWriter::Open(std::move(open), error);
    if (!_writer) return false;
    _ended = std::move(ended);
    _path = _writer->Path();
    _light = options.light;
    _lastTypedMs = -1;
    _lastPointerDownMs = -1;
    _lastKeyDownMs = -1;
    _keysDown.clear();
    _heldKeyDown.reset();
    _paramsWritten.clear();
    _lastRects.clear();
    _rectsDirty = true;
    _hasher.ResetChanges();
    _lastKeyframeMs = 0;
    _payloads = 0;
    _customCursorsWritten.clear();
    for (auto& c : _counts) c = 0;
    _pointerEvents = _keyEvents = _graphChanges = 0;
    _costCalls = 0;
    _costNs = _costMaxNs = 0;
    _costMaxHook = "";
    _frameNs = _frameWallNs = 0;
    _frames = _framesWithWork = _framesOverBudget = 0;
    _frameMaxNs = 0;
    _frameRing.clear();
    _frameWallRing.clear();
    for (auto& h : _byHook) h = HookTotal{};
    _dropped = 0;
    _droppingPress = false;

    // Every graph as it is now, so a setGraph in the take diffs against it.
    _mirrors.clear();
    if (_graphs) {
        _graphs->ForEach([this](GraphCore& g) { SnapshotGraph(g, _mirrors[g.Id()]); });
    }

    _startSteadyNs = SteadyNs();
    _recording = true;

    TakeInputState s;
    if (_probe) s = _probe();
    _lastButtons = s.buttons;
    take::StateRow state;
    state.x = s.pointerX;
    state.y = s.pointerY;
    state.bs = s.buttons;
    state.m = s.modifiers;
    state.cursor = s.cursorStyle;
    state.cursorOverride = s.cursorOverride;
    state.custom = s.customCursor;
    state.focus = s.focusedTestId;
    state.w = s.windowWidth;
    state.h = s.windowHeight;
    state.scale = s.backingScale;
    state.focused = s.windowFocused;
    AppendInput({0, state});
    WriteKeyframe(0, std::nullopt);
    _lastCheckpointMs = 0;
    WriteCheckpoint(0, _uiState ? _uiState() : "{}");
    return true;
}

std::string TakeRecorder::Stop(TakeStopVia via, const std::string& error) {
    if (!_recording) return "";
    double end = NowMs();
    if (via == TakeStopVia::Press && _lastPointerDownMs >= 0) end = _lastPointerDownMs;
    if (via == TakeStopVia::Key && _lastKeyDownMs >= 0) end = _lastKeyDownMs;
    // The key that stopped the take is not in it; any other held press is.
    if (via == TakeStopVia::Key && _heldKeyDown) {
        _heldKeyDown.reset();
        if (_keyEvents) --_keyEvents;
    }
    FlushHeldKey();
    // The state at the end, then the graphs whole.
    WriteCheckpoint(end, _uiState ? _uiState() : "{}");
    WriteKeyframe(end, std::nullopt);
    _recording = false;
    const char* stoppedBy = via == TakeStopVia::Press ? "press" : via == TakeStopVia::Key ? "key" : via == TakeStopVia::Failure ? "failure" : "call";
    TakeWriter::FinishOptions finish;
    finish.endMs = end;
    finish.stoppedBy = stoppedBy;
    finish.counts = {
        {"input", _counts[static_cast<int>(take::Table::Input)]},
        {"pointer", _pointerEvents},
        {"keys", _keyEvents},
        {"deltas", _counts[static_cast<int>(take::Table::Deltas)]},
        {"ui", _counts[static_cast<int>(take::Table::Ui)]},
        {"checkpoints", _counts[static_cast<int>(take::Table::Checkpoints)]},
        {"keyframes", _counts[static_cast<int>(take::Table::Keyframes)]},
        {"payloads", _payloads},
        {"onPanel", _dropped},
    };
    finish.costJson = CostJson();
    // The writer finishes the file on its thread (a large paste's bytes may
    // still be going in); `ended` follows on this one.
    const uint64_t id = _takeId;
    _writer->FinishAsync(std::move(finish), [this, alive = std::weak_ptr<int>(_alive), id](const TakeWriter::Finished&) {
        MainThreadQueue::Post([this, alive, id] {
            if (alive.lock()) Ended(id);
        });
    });
    _ending[id] = {std::move(_writer), std::move(_ended)};
    _ended = nullptr;
    _mirrors.clear();
    std::string out = "{\"path\":" + Q(_path) + ",\"endMs\":" + Num(end, 3) + ",\"stoppedBy\":" + Q(stoppedBy) +
                      ",\"startWallClock\":" + Q(_startWallClock);
    if (!error.empty()) out += ",\"error\":" + Q(error);
    return out + "}";
}

std::string TakeRecorder::StatusJson() const {
    std::string s = "{\"recording\":" + std::string(_recording ? "true" : "false") + ",\"path\":" + Q(_path) +
                    ",\"elapsedMs\":" + Num(NowMs(), 1) + ",\"events\":" + std::to_string(_counts[static_cast<int>(take::Table::Input)]) +
                    ",\"deltas\":" + std::to_string(_counts[static_cast<int>(take::Table::Deltas)]) + ",\"cost\":" + CostJson() +
                    ",\"writer\":" + (_writer ? _writer->StatsJson() : std::string("null")) + "}";
    return s;
}

TakeRecorder::HookCost::HookCost(TakeRecorder& r, const char* name) : recorder(r), hook(name) {
    if (recorder._hookDepth++ > 0) return;
    start = SteadyNs();
    cpuStart = ThreadCpuNs();
}

TakeRecorder::HookCost::~HookCost() {
    if (--recorder._hookDepth > 0) return;
    const int64_t cpu = ThreadCpuNs() - cpuStart;
    const int64_t ns = SteadyNs() - start;
    ++recorder._costCalls;
    recorder._costNs += ns;
    recorder._frameNs += cpu;
    recorder._frameWallNs += ns;
    for (auto& h : recorder._byHook) {
        if (h.hook && h.hook != hook) continue;
        h.hook = hook;
        ++h.calls;
        h.ns += cpu;
        if (cpu > h.maxNs) h.maxNs = cpu;
        break;
    }
    if (ns > recorder._costMaxNs) {
        recorder._costMaxNs = ns;
        recorder._costMaxHook = hook;
    }
}

void TakeRecorder::CloseFrame() {
    ++_frames;
    const int64_t ns = _frameNs;
    const int64_t wall = _frameWallNs;
    _frameNs = 0;
    _frameWallNs = 0;
    if (wall <= 0) return;
    ++_framesWithWork;
    {
        const uint32_t w = static_cast<uint32_t>(std::min<int64_t>(wall, UINT32_MAX));
        if (_frameWallRing.size() < kFrameRing) _frameWallRing.push_back(w);
        else _frameWallRing[(_framesWithWork - 1) % kFrameRing] = w;
    }
    if (ns > _frameMaxNs) _frameMaxNs = ns;
    if (ns / 1e3 > kRecorderFrameBudgetUs) ++_framesOverBudget;
    const uint32_t kept = static_cast<uint32_t>(std::min<int64_t>(ns, UINT32_MAX));
    if (_frameRing.size() < kFrameRing) _frameRing.push_back(kept);
    else _frameRing[(_framesWithWork - 1) % kFrameRing] = kept;
}

std::string TakeRecorder::CostJson() const {
    // Percentiles of the frames with recorder work (the ring's), in µs.
    auto pct = [](std::vector<uint32_t> ring, double p) -> double {
        if (ring.empty()) return 0;
        const size_t at = std::min(ring.size() - 1, static_cast<size_t>(p * static_cast<double>(ring.size())));
        std::nth_element(ring.begin(), ring.begin() + static_cast<std::ptrdiff_t>(at), ring.end());
        return ring[at] / 1e3;
    };
    const double p50 = pct(_frameRing, 0.5), p99 = pct(_frameRing, 0.99), wallP99 = pct(_frameWallRing, 0.99);
    return "{\"calls\":" + std::to_string(_costCalls) + ",\"mainMs\":" + Num(_costNs / 1e6, 3) + ",\"meanUs\":" +
           Num(_costCalls ? _costNs / 1e3 / static_cast<double>(_costCalls) : 0, 2) + ",\"maxUs\":" +
           Num(_costMaxNs / 1e3, 1) + ",\"maxIn\":" + Q(_costMaxHook) + ",\"frames\":" + std::to_string(_frames) +
           ",\"framesWithWork\":" + std::to_string(_framesWithWork) + ",\"frameP50Us\":" + Num(p50, 2) +
           ",\"frameP99Us\":" + Num(p99, 2) + ",\"frameWallP99Us\":" + Num(wallP99, 2) + ",\"frameMaxUs\":" + Num(_frameMaxNs / 1e3, 1) +
           ",\"framesOverBudget\":" + std::to_string(_framesOverBudget) + ",\"byHook\":{" + [this] {
               std::string o;
               for (const auto& h : _byHook) {
                   if (!h.hook) break;
                   o += (o.empty() ? "" : ",") + Q(h.hook) + ":{\"calls\":" + std::to_string(h.calls) + ",\"meanUs\":" +
                        Num(h.calls ? h.ns / 1e3 / static_cast<double>(h.calls) : 0, 2) + ",\"maxUs\":" + Num(h.maxNs / 1e3, 1) + "}";
               }
               return o;
           }() + "}}";
}

uint64_t TakeRecorder::AddPayload(const std::string& kind, const std::string& name, const std::string& mime,
                                  const std::string& filePath, std::string bytes) {
    if (!_recording || !_writer) return 0;
    const HookCost cost(*this, "payload");
    TakeWriter::Payload p;
    p.t = NowMs();
    p.kind = kind;
    p.name = name;
    p.mime = mime;
    p.filePath = filePath;
    p.bytes = std::move(bytes);
    p.hashOnly = _light;
    // Its size now, which the writer checks when it reads it later.
    if (!filePath.empty()) {
        std::error_code ec;
        const auto size = std::filesystem::file_size(OsFsPath(filePath), ec);
        p.fileSize = ec ? -2 : static_cast<int64_t>(size);
    }
    _writer->Push(std::move(p));
    return ++_payloads;
}

void TakeRecorder::WriteKeyframe(double t, std::optional<take::View> view) {
    take::KeyframeRow k;
    k.t = t;
    k.view = view;
    for (const auto& [graphId, m] : _mirrors) {
        take::KeyframeGraph g;
        g.id = graphId;
        for (const auto& id : m.nodeOrder) g.nodes.push_back({id, State(m.nodes.at(id))});
        for (const auto& id : m.wireOrder) {
            const WireMirror& w = m.wires.at(id);
            g.wires.push_back({id, w.from, w.fromPort, w.to, w.toPort});
        }
        k.graphs.push_back(std::move(g));
    }
    Count(take::Table::Keyframes);
    if (_writer) _writer->Push(std::move(k));
    _lastKeyframeMs = t;
}

take::NodeState TakeRecorder::State(const NodeMirror& n) {
    take::NodeState s;
    s.type = n.type;
    s.label = n.label;
    s.x = n.x;
    s.y = n.y;
    s.w = n.w;
    s.h = n.h;
    s.rot = n.rot;
    s.flags = n.flags;
    // The params' hash, kept with the mirror until they change: a keyframe
    // every 10 s hashes only the params that moved.
    if (n.paramsHash.empty()) n.paramsHash = PutParams(n.paramsJson.empty() ? "{}" : n.paramsJson);
    s.params = n.paramsHash;
    return s;
}

std::string TakeRecorder::PutParams(const std::string& json) {
    std::string hash = take::ParamsHash(json);
    if (_writer && _paramsWritten.insert(hash).second) _writer->PushParams(hash, json);
    return hash;
}

void TakeRecorder::FlushHeldKey() {
    if (!_heldKeyDown || !_writer) return;
    take::InputRow row = std::move(*_heldKeyDown);
    _heldKeyDown.reset();
    Count(take::Table::Input);
    _writer->Push(std::move(row));
}

// Rows go to the writer typed: it encodes them on its thread.
void TakeRecorder::AppendInput(take::InputRow row) {
    if (!_writer) return;
    FlushHeldKey();
    Count(take::Table::Input);
    _writer->Push(std::move(row));
}

void TakeRecorder::AppendDelta(take::DeltaRow row) {
    if (!_writer) return;
    Count(take::Table::Deltas);
    _writer->Push(std::move(row));
}

void TakeRecorder::Count(take::Table table) {
    ++_counts[static_cast<int>(table)];
    if (table != take::Table::Checkpoints && table != take::Table::Keyframes) ++_rowsSinceCheckpoint;
}

void TakeRecorder::Append(take::Table table, double t, std::string kind, std::string json) {
    if (!_writer) return;
    Count(table);
    _writer->Push(table, t, std::move(kind), std::move(json));
}

void TakeRecorder::SetPanelRect(float x, float y, float w, float h) {
    _panelX = x;
    _panelY = y;
    _panelW = w;
    _panelH = h;
}

void TakeRecorder::OnPointer(const PointerEvent& e) {
    if (!_recording) return;
    const HookCost cost(*this, "pointer");
    const double t = NowMs();
    // A press that starts on the panel is the panel's, through to its release.
    if (e.type == PointerEventType::Down && OnPanel(e.x, e.y)) _droppingPress = true;
    if (_droppingPress) {
        ++_dropped;
        if (e.type == PointerEventType::Down) _lastPointerDownMs = t;
        if (e.type == PointerEventType::Up || e.type == PointerEventType::Cancel) _droppingPress = false;
        return;
    }
    ++_pointerEvents;
    take::PointerRow r;
    r.e = PointerTypeName(e.type);
    r.x = e.x;
    r.y = e.y;
    r.b = e.button;
    r.bs = e.buttons;
    r.m = e.modifiers;
    r.dev = DeviceName(e.pointerType);
    r.p = e.pressure;
    r.tx = e.tiltX;
    r.ty = e.tiltY;
    r.tw = e.twist;
    r.eraser = e.eraser;
    r.id = e.pointerId;
    r.ts = e.timestamp;
    r.injected = e.injected;
    r.ui = OnPanel(e.x, e.y);
    AppendInput({t, r});
    HoldInput(t);
    if (e.type == PointerEventType::Down) {
        _lastPointerDownMs = t;
    } else if (e.type == PointerEventType::Move || e.type == PointerEventType::Up) {
        // A still pointer is idle; a moving one is not.
    }
    _lastButtons = e.buttons;
}

void TakeRecorder::OnKey(const KeyboardEvent& e, TakeKeyDoor door) {
    if (!_recording) return;
    const HookCost cost(*this, "key");
    const double t = NowMs();
    if (e.type == KeyEventType::Up && !_keysDown.erase(e.code)) return;
    if (e.type == KeyEventType::Down) _keysDown.insert(e.code);
    ++_keyEvents;
    take::KeyRow r;
    r.e = e.type == KeyEventType::Down ? "down" : "up";
    r.hidden = _secretProbe && _secretProbe();
    if (!r.hidden) {
        r.key = e.key;
        r.code = e.code;
    }
    r.m = e.modifiers;
    // A paste into a terminal is Cmd+V; another Cmd chord types nothing.
    if (r.hidden && e.type == KeyEventType::Down && (!(e.modifiers & Modifier::Meta) || e.key == "v" || e.key == "V")) NoteTyped(t);
    if (door == TakeKeyDoor::Equivalent) r.door = "equivalent";
    r.repeat = e.repeat;
    r.composing = e.isComposing;
    // A press waits for the next input row: if it is the key that stops the
    // take, Stop drops it (its release never comes).
    if (e.type == KeyEventType::Down) {
        FlushHeldKey();
        _heldKeyDown = take::InputRow{t, r};
    } else {
        AppendInput({t, r});
    }
    HoldInput(t);
    if (e.type == KeyEventType::Down) {
        _lastKeyDownMs = t;
        // The readable line for a key is JS's: it knows what took the key
        // (keybindings/keyDiag.ts names the command).
    }
}

void TakeRecorder::OnModifiers(uint32_t modifiers) {
    if (!_recording) return;
    const HookCost cost(*this, "modifiers");
    // A modifier change does not write a held press first: it goes with the
    // press (the stopping chord's modifiers stay, harmless to a replay). It
    // goes ahead of the press, so it takes the press's time: the rows stay in
    // time order, which the player's seek relies on.
    std::optional<take::InputRow> held = std::move(_heldKeyDown);
    _heldKeyDown.reset();
    double t = NowMs();
    if (held) t = std::min(t, held->t);
    AppendInput({t, take::ModsRow{modifiers}});
    HoldInput(t);
    _heldKeyDown = std::move(held);
}

void TakeRecorder::OnScroll(float dx, float dy, float x, float y, bool wheel) {
    if (!_recording) return;
    const HookCost cost(*this, "scroll");
    if (OnPanel(x, y)) return;
    const double t = NowMs();
    AppendInput({t, take::ScrollRow{dx, dy, x, y, wheel}});
    HoldInput(t);
}

void TakeRecorder::OnMagnify(float magnification, float x, float y) {
    if (!_recording) return;
    const HookCost cost(*this, "pinch");
    if (OnPanel(x, y)) return;
    const double t = NowMs();
    AppendInput({t, take::PinchRow{magnification, x, y}});
    HoldInput(t);
}

void TakeRecorder::OnFileDrop(const std::vector<std::string>& files, float x, float y) {
    if (!_recording) return;
    const HookCost cost(*this, "drop");
    const double t = NowMs();
    take::DropRow r{x, y, {}};
    for (size_t i = 0; i < files.size(); ++i) {
        take::DropFile f{KeptPath(files[i]), 0, 0};
        auto stats = GetFileSystem().Stat(files[i]);
        if (auto* st = std::get_if<FileStats>(&stats)) {
            f.size = st->size;
            f.mtime = static_cast<int64_t>(st->modifiedAt);
        }
        r.files.push_back(std::move(f));
    }
    AppendInput({t, std::move(r)});
    // The bytes, read on the writer thread: a folder has none.
    for (const auto& file : files) {
        std::error_code ec;
        if (std::filesystem::is_regular_file(OsFsPath(file), ec)) {
            AddPayload("dropFile", file.substr(file.find_last_of("/\\") + 1), "", file, {});
        }
    }
    // A drop ends a drag from another app (no exit comes after it).
    _dragging = false;
    HoldInput(t);
}

void TakeRecorder::OnDialog(take::DialogRow row) {
    if (!_recording) return;
    const HookCost cost(*this, "dialog");
    const double t = NowMs();
    std::vector<std::string> regular;
    for (take::DialogFile& f : row.files) {
        auto stats = GetFileSystem().Stat(f.path);
        if (auto* st = std::get_if<FileStats>(&stats)) {
            f.size = st->size;
            f.mtime = static_cast<int64_t>(st->modifiedAt);
        }
        std::error_code ec;
        if (std::filesystem::is_regular_file(OsFsPath(f.path), ec)) regular.push_back(f.path);
        else f.dir = std::filesystem::is_directory(OsFsPath(f.path), ec);
        f.path = KeptPath(f.path);
    }
    AppendInput({t, std::move(row)});
    // The bytes, read on the writer thread: a folder has none.
    for (const auto& file : regular) AddPayload("dialogFile", file.substr(file.find_last_of("/\\") + 1), "", file, {});
}

void TakeRecorder::NoteTyped(double t) {
    if (!_light || (_lastTypedMs >= 0 && t - _lastTypedMs < 1000)) return;
    _lastTypedMs = t;
    Append(take::Table::Ui, t, "voice", "{\"t\":" + Num(t, 3) + ",\"k\":\"voice\",\"do\":\"typed\",\"at\":" + Num(t, 1) + "}");
}

std::string TakeRecorder::KeptPath(const std::string& path) const {
    return _light ? path.substr(path.find_last_of("/\\") + 1) : path;
}

void TakeRecorder::OnText(TakeTextKind kind, const std::string& text, const std::string& focusedTestId) {
    if (!_recording) return;
    const HookCost cost(*this, "text");
    const double t = NowMs();
    const char* name = kind == TakeTextKind::Insert ? "insert" : kind == TakeTextKind::Mark ? "mark" : "unmark";
    take::TextRow r{name, text, focusedTestId};
    if (_secretProbe && _secretProbe()) {
        r.text.clear();
        r.hidden = true;
        NoteTyped(t);
    }
    AppendInput({t, std::move(r)});
}

void TakeRecorder::OnCursorStyle(const std::string& style, bool isOverride) {
    if (!_recording) return;
    const HookCost cost(*this, "cursor");
    take::CursorRow r;
    r.style = style;
    r.styleOverride = isOverride;
    AppendInput({NowMs(), r});
}

void TakeRecorder::OnCustomCursor(const uint8_t* rgba, int width, int height, int hotspotX, int hotspotY) {
    if (!_recording) return;
    const HookCost cost(*this, "cursor");
    const double t = NowMs();
    if (!rgba || width <= 0 || height <= 0) {
        take::CursorRow cleared;
        cleared.customCleared = true;
        AppendInput({t, cleared});
        return;
    }
    take::CursorRow r;
    r.custom = StoreImage(rgba, width, height, hotspotX, hotspotY);
    r.w = width;
    r.h = height;
    r.hx = hotspotX;
    r.hy = hotspotY;
    AppendInput({t, r});
}

std::string TakeRecorder::StoreImage(const uint8_t* rgba, int width, int height, int hotspotX, int hotspotY) {
    const size_t bytes = static_cast<size_t>(width) * height * 4;
    uint64_t h = Fnv1a(rgba, bytes);
    const uint32_t dims[2] = {static_cast<uint32_t>(width), static_cast<uint32_t>(height)};
    h = Fnv1a(reinterpret_cast<const uint8_t*>(dims), sizeof(dims), h);
    char hex[17];
    std::snprintf(hex, sizeof(hex), "%016llx", static_cast<unsigned long long>(h));
    const std::string name = hex;
    if (!_customCursorsWritten.count(name) && _writer) {
        _customCursorsWritten[name] = true;
        TakeWriter::Cursor c;
        c.hash = name;
        c.w = width;
        c.h = height;
        c.hx = hotspotX;
        c.hy = hotspotY;
        c.png = EncodeStoredPng(rgba, width, height);
        _writer->Push(std::move(c));
    }
    return name;
}

void TakeRecorder::OnExternalDrag(const ExternalDrag& drag) {
    if (!_recording) return;
    const HookCost cost(*this, "drag");
    const double t = NowMs();
    take::DragRow r;
    r.x = drag.x;
    r.y = drag.y;
    r.op = drag.op;
    switch (drag.phase) {
        case ExternalDrag::Phase::Enter:
            r.ph = "enter";
            r.n = drag.count;
            for (const auto& m : drag.images) {
                if (m.width <= 0 || m.height <= 0 || m.rgba.size() < static_cast<size_t>(m.width) * m.height * 4) continue;
                r.items.push_back({StoreImage(m.rgba.data(), m.width, m.height, 0, 0), m.width, m.height, m.x, m.y, m.w, m.h});
            }
            _dragging = true;
            break;
        case ExternalDrag::Phase::Move:
            // AppKit asks again while the pointer is still: only a change is a row.
            if (!_dragging || (drag.x == _dragX && drag.y == _dragY && drag.op == _dragOp)) return;
            r.ph = "move";
            break;
        case ExternalDrag::Phase::Exit:
            if (!_dragging) return;
            r.ph = "exit";
            _dragging = false;
            break;
    }
    _dragX = drag.x;
    _dragY = drag.y;
    _dragOp = drag.op;
    AppendInput({t, std::move(r)});
}

void TakeRecorder::OnWindowSize(int width, int height) {
    if (!_recording) return;
    const HookCost cost(*this, "window");
    const double t = NowMs();
    AppendInput({t, take::WindowRow{width, height}});
}

void TakeRecorder::OnWindowFocus(bool focused) {
    if (!_recording) return;
    const HookCost cost(*this, "window");
    AppendInput({NowMs(), take::FocusRow{focused}});
}

void TakeRecorder::OnCaptureLost() {
    if (!_recording) return;
    const HookCost cost(*this, "pointer");
    AppendInput({NowMs(), take::LostRow{}});
}

void TakeRecorder::OnBackingScale(float scale) {
    if (!_recording) return;
    const HookCost cost(*this, "window");
    AppendInput({NowMs(), take::ScaleRow{scale}});
}

// Graph changes

TakeRecorder::NodeMirror TakeRecorder::Mirror(const NodeData& n, uint64_t content) {
    NodeMirror m;
    m.type = n.type;
    m.label = n.label;
    m.x = n.x;
    m.y = n.y;
    m.w = n.width.value_or(-1);
    m.h = n.height.value_or(-1);
    m.rot = n.rotation.value_or(0);
    m.paramsJson = n.paramsJson;
    m.flags = Flags(n);
    m.content = content;
    return m;
}

std::string TakeRecorder::Flags(const NodeData& n) {
    return std::string(n.hidden ? "h" : "") + (n.minimal ? "m" : "") + (n.exported ? "e" : "") +
           (n.managedBy.empty() ? "" : "@" + n.managedBy);
}

bool TakeRecorder::SameFlags(const std::string& f, const NodeData& n) {
    // Flags(n) == f, built from nothing.
    size_t i = 0;
    auto has = [&](bool on, char c) { return !on || (i < f.size() && f[i++] == c); };
    if (!has(n.hidden, 'h') || !has(n.minimal, 'm') || !has(n.exported, 'e')) return false;
    if (n.managedBy.empty()) return i == f.size();
    return f.size() == i + 1 + n.managedBy.size() && f[i] == '@' && f.compare(i + 1, std::string::npos, n.managedBy) == 0;
}

void TakeRecorder::SnapshotGraph(const GraphCore& graph, GraphMirror& out) const {
    out = GraphMirror{};
    graph.ForEachNode([&](const NodeData& n, uint64_t content) {
        out.nodeOrder.push_back(n.id);
        out.nodes.emplace(n.id, Mirror(n, content));
    });
    graph.ForEachConnection([&](const ConnectionData& c) {
        if (IsPhantomWire(c.id)) return;
        out.wireOrder.push_back(c.id);
        out.wires.emplace(c.id, WireMirror{c.fromNodeId, c.fromPortId, c.toNodeId, c.toPortId});
    });
}

void TakeRecorder::EmitNodeAdded(double t, const std::string& graphId, const std::string& id, const NodeMirror& n) {
    AppendDelta({t, graphId, id, take::NodeAdded{State(n)}});
}

void TakeRecorder::EmitNodeRemoved(double t, const std::string& graphId, const std::string& id, const NodeMirror& n) {
    AppendDelta({t, graphId, id, take::NodeRemoved{}});
}

void TakeRecorder::UpdateNode(double t, const std::string& graphId, const std::string& id, NodeMirror& m,
                              const NodeData& n, uint64_t content) {
    const float w = n.width.value_or(-1), h = n.height.value_or(-1), rot = n.rotation.value_or(0);
    if (m.x != n.x || m.y != n.y) {
        m.x = n.x;
        m.y = n.y;
        m.rectDirty = _rectsDirty = true;
        AppendDelta({t, graphId, id, take::NodeMoved{m.x, m.y}});
    }
    if (m.w != w || m.h != h || m.rot != rot) {
        m.rectDirty = _rectsDirty = true;
        m.w = w;
        m.h = h;
        m.rot = rot;
        AppendDelta({t, graphId, id, take::NodeResized{w, h, rot}});
    }
    if (m.label != n.label) {
        m.label = n.label;
        AppendDelta({t, graphId, id, take::NodeRenamed{m.label}});
    }
    if (!SameFlags(m.flags, n)) {
        m.flags = Flags(n);
        AppendDelta({t, graphId, id, take::NodeFlagsSet{m.flags}});
    }
    // The same content hash as when the mirror read the params: the same
    // params, so a push that moved nothing compares no params at all. 0 is
    // "not known" (a node read on its own), and compares them.
    if (content != 0 && content == m.content) return;
    m.content = content;
    if (m.paramsJson == n.paramsJson) return;
    std::vector<std::string> keys = ChangedMembers(m.paramsJson, n.paramsJson);
    m.paramsJson = n.paramsJson;
    m.paramsHash.clear();
    if (keys.empty()) return;
    AppendDelta({t, graphId, id, take::ParamsSet{keys, PutParams(PickMembers(m.paramsJson, keys))}});
}

void TakeRecorder::EmitWire(double t, const std::string& graphId, const std::string& id, const WireMirror& w, bool added) {
    AppendDelta({t, graphId, id, take::WireSet{added, w.from, w.fromPort, w.to, w.toPort}});
}

void TakeRecorder::SyncGraph(double t, const std::string& graphId, const GraphCore& graph, GraphMirror& m) {
    const uint32_t pass = ++m.pass;
    // What the push holds, read in place, each matched to its mirror once.
    // The references last through this call: nothing here changes the graph.
    struct Pushed {
        const NodeData* node;
        uint64_t content;
        NodeMirror* had;
    };
    std::vector<Pushed> nodes;
    nodes.reserve(m.nodeOrder.size() + 8);
    const bool ordered = !m.orderedStale && m.ordered.size() == m.nodeOrder.size();
    graph.ForEachNode([&](const NodeData& n, uint64_t content) {
        const size_t i = nodes.size();
        NodeMirror* had = nullptr;
        if (ordered && i < m.nodeOrder.size() && m.nodeOrder[i] == n.id) {
            had = m.ordered[i];
        } else {
            auto it = m.nodes.find(n.id);
            if (it != m.nodes.end()) had = &it->second;
        }
        if (had) had->seen = pass;
        nodes.push_back({&n, content, had});
    });
    struct PushedWire {
        const ConnectionData* wire;
        WireMirror* had;
    };
    std::vector<PushedWire> wires;
    wires.reserve(m.wireOrder.size() + 8);
    const bool wiresOrdered = !m.wiresStale && m.orderedWires.size() == m.wireOrder.size();
    graph.ForEachConnection([&](const ConnectionData& c) {
        if (IsPhantomWire(c.id)) return;
        const size_t i = wires.size();
        WireMirror* had = nullptr;
        if (wiresOrdered && i < m.wireOrder.size() && m.wireOrder[i] == c.id) {
            had = m.orderedWires[i];
        } else {
            auto it = m.wires.find(c.id);
            if (it != m.wires.end()) had = &it->second;
        }
        if (had) had->seen = pass;
        wires.push_back({&c, had});
    });
    // Removals first, in creation order; none when the push matched every
    // node the mirror holds.
    size_t matched = 0;
    for (const Pushed& p : nodes) matched += p.had ? 1 : 0;
    if (matched != m.nodes.size()) {
        for (const auto& id : m.nodeOrder) {
            auto it = m.nodes.find(id);
            if (it == m.nodes.end() || it->second.seen == pass) continue;
            EmitNodeRemoved(t, graphId, id, it->second);
            m.nodes.erase(it);
        }
    }
    // In the push's order: nodes made in one push are added in the order they
    // were made, as the replay will make them.
    bool sameOrder = nodes.size() == m.nodeOrder.size();
    for (size_t i = 0; i < nodes.size(); ++i) {
        const Pushed& p = nodes[i];
        const NodeData& n = *p.node;
        if (sameOrder && m.nodeOrder[i] != n.id) sameOrder = false;
        if (p.had) {
            UpdateNode(t, graphId, n.id, *p.had, n, p.content);
            continue;
        }
        NodeMirror made = Mirror(n, p.content);
        _rectsDirty = true;
        made.seen = pass;
        EmitNodeAdded(t, graphId, n.id, made);
        m.nodes.emplace(n.id, std::move(made));
    }
    if (!sameOrder) {
        m.nodeOrder.clear();
        for (const Pushed& p : nodes) m.nodeOrder.push_back(p.node->id);
    }
    if (!sameOrder || !ordered) {
        m.ordered.clear();
        m.ordered.reserve(m.nodeOrder.size());
        for (const auto& id : m.nodeOrder) m.ordered.push_back(&m.nodes.at(id));
        m.orderedStale = false;
    }
    // Wires: the ones gone, then the new ones.
    size_t wiresMatched = 0;
    for (const PushedWire& p : wires) wiresMatched += p.had ? 1 : 0;
    const bool wiresGone = wiresMatched != m.wires.size();
    if (wiresGone) {
        for (const auto& id : m.wireOrder) {
            auto it = m.wires.find(id);
            if (it == m.wires.end() || it->second.seen == pass) continue;
            EmitWire(t, graphId, id, it->second, false);
            m.wires.erase(it);
        }
    }
    bool sameWires = wires.size() == m.wireOrder.size();
    bool wiresAdded = false;
    for (size_t i = 0; i < wires.size(); ++i) {
        const ConnectionData& c = *wires[i].wire;
        if (sameWires && m.wireOrder[i] != c.id) sameWires = false;
        if (WireMirror* had = wires[i].had) {
            // A wire keeps its id across a push; its ends, when they moved.
            if (had->from != c.fromNodeId) had->from = c.fromNodeId;
            if (had->fromPort != c.fromPortId) had->fromPort = c.fromPortId;
            if (had->to != c.toNodeId) had->to = c.toNodeId;
            if (had->toPort != c.toPortId) had->toPort = c.toPortId;
            continue;
        }
        WireMirror w{c.fromNodeId, c.fromPortId, c.toNodeId, c.toPortId};
        w.seen = pass;
        EmitWire(t, graphId, c.id, w, true);
        m.wires.emplace(c.id, std::move(w));
        wiresAdded = true;
    }
    if (!sameWires) {
        m.wireOrder.clear();
        for (const PushedWire& p : wires) m.wireOrder.push_back(p.wire->id);
    }
    if (!sameWires || !wiresOrdered || wiresGone || wiresAdded) {
        m.orderedWires.clear();
        m.orderedWires.reserve(m.wireOrder.size());
        for (const auto& id : m.wireOrder) m.orderedWires.push_back(&m.wires.at(id));
        m.wiresStale = false;
    }
}

void TakeRecorder::OnGraphChange(const std::string& graphId, const GraphChangeEvent& ev, const GraphCore& graph) {
    if (!_recording) return;
    const HookCost cost(*this, "graph");
    const double t = NowMs();
    ++_graphChanges;
    using Kind = GraphChangeEvent::Kind;
    auto mit = _mirrors.find(graphId);
    if (ev.kind == Kind::BulkChange || mit == _mirrors.end()) {
        // A setGraph replaces the whole graph in one event: sync the mirror to
        // it. A node whose content hash did not move costs a few compares.
        SyncGraph(t, graphId, graph, _mirrors[graphId]);
        return;
    }
    // One node or one wire: read just that, so a slider drag costs one node
    // a step, not the graph.
    GraphMirror& mirror = mit->second;
    switch (ev.kind) {
        case Kind::ConnectionAdded:
        case Kind::ConnectionRemoved: {
            if (IsPhantomWire(ev.connectionId)) return;
            if (ev.kind == Kind::ConnectionAdded) {
                auto c = graph.GetConnection(ev.connectionId);
                if (!c) return;
                WireMirror w{c->fromNodeId, c->fromPortId, c->toNodeId, c->toPortId};
                if (!mirror.wires.count(ev.connectionId)) mirror.wireOrder.push_back(ev.connectionId);
                mirror.wires[ev.connectionId] = w;
                mirror.wiresStale = true;
                EmitWire(t, graphId, ev.connectionId, w, true);
            } else {
                auto it = mirror.wires.find(ev.connectionId);
                WireMirror w = it != mirror.wires.end() ? it->second : WireMirror{ev.fromNodeId, "", ev.toNodeId, ""};
                if (it != mirror.wires.end()) {
                    mirror.wires.erase(it);
                    Forget(mirror.wireOrder, ev.connectionId);
                    mirror.wiresStale = true;
                }
                EmitWire(t, graphId, ev.connectionId, w, false);
            }
            return;
        }
        default: break;
    }
    const std::string& id = ev.nodeId;
    auto nit = mirror.nodes.find(id);
    if (ev.kind == Kind::NodeRemoved) {
        if (nit == mirror.nodes.end()) return;
        EmitNodeRemoved(t, graphId, id, nit->second);
        mirror.nodes.erase(nit);
        Forget(mirror.nodeOrder, id);
        mirror.orderedStale = true;
        // A node's wires go with it.
        for (auto w = mirror.wires.begin(); w != mirror.wires.end();) {
            if (w->second.from == id || w->second.to == id) {
                Forget(mirror.wireOrder, w->first);
                w = mirror.wires.erase(w);
                mirror.wiresStale = true;
            } else {
                ++w;
            }
        }
        return;
    }
    // Added or changed: read the node once. Its content hash is not read
    // here (0), so the next push compares its params.
    auto data = graph.GetNode(id);
    if (!data) return;
    if (nit == mirror.nodes.end()) {
        NodeMirror made = Mirror(*data, 0);
        _rectsDirty = true;
        made.seen = mirror.pass;
        mirror.nodeOrder.push_back(id);
        mirror.orderedStale = true;
        EmitNodeAdded(t, graphId, id, made);
        mirror.nodes.emplace(id, std::move(made));
        return;
    }
    UpdateNode(t, graphId, id, nit->second, *data, 0);
}

void TakeRecorder::OnAction(const ActionLogEvent& ev, const ActionLog& log) {
    if (!_recording) return;
    const HookCost cost(*this, "action");
    const char* kind = nullptr;
    switch (ev.kind) {
        case ActionLogEventKind::Appended: kind = "append"; break;
        case ActionLogEventKind::Undone: kind = "undo"; break;
        case ActionLogEventKind::Redone: kind = "redo"; break;
        case ActionLogEventKind::Merged: kind = "merge"; break;
        default: return;
    }
    const double t = NowMs();
    const ActionRecord* r = log.Get(ev.actionId);
    const std::string label = r ? r->label : "";
    AppendDelta({t, "", ev.actionId, take::ActionNote{kind, log.Id(), r ? r->kind : "", r ? r->scope : "", label}});
}

void TakeRecorder::Tick() {
    if (!_recording) return;
    // Only after something happened, at most once a second: an idle take
    // writes nothing and wakes nothing.
    const double t = NowMs();
    if (_rowsSinceCheckpoint > 0 && t - _lastCheckpointMs >= kCheckpointMs) {
        const HookCost cost(*this, "checkpoint");
        WriteCheckpoint(t, _uiState ? _uiState() : "{}");
    }
    CloseFrame();
}

void TakeRecorder::WriteCheckpoint(double t, const std::string& uiJson) {
    // JS's view, selection and tool beside the graph's rects: those that
    // changed since the last checkpoint (all, in the first).
    // JS's state unreadable: the checkpoint still has the graph's rects.
    json::Value v;
    if (!json::Parse(uiJson, v)) v = json::Value::MakeNull();
    take::CheckpointRow c;
    c.t = t;
    if (const json::Value* view = v.FindObject("view")) c.view = take::View{view->NumberOr("x", 0), view->NumberOr("y", 0), view->NumberOr("scale", 1)};
    if (const json::Value* sel = v.FindArray("selection")) {
        for (const auto& id : sel->AsArray()) if (id.IsString()) c.selection.push_back(id.AsString());
    }
    c.tool = v.StringOr("tool", "");
    std::vector<json::RawMember> members;
    if (json::ParseObjectMembers(uiJson, members)) {
        for (const auto& m : members) if (m.key == "subgraphPath") c.subgraphPath = std::string(m.value);
    }
    // The rects: only when a node moved, resized or came since the last.
    const bool rects = _rectsDirty;
    _rectsDirty = false;
    for (const auto& [graphId, m] : _mirrors) {
        c.wires += m.wires.size();
        if (!rects) continue;
        for (const auto& [id, n] : m.nodes) {
            if (!n.rectDirty) continue;
            n.rectDirty = false;
            const take::Rect r{n.x, n.y, n.w, n.h};
            auto last = _lastRects.find(id);
            if (last != _lastRects.end() && last->second.x == r.x && last->second.y == r.y && last->second.w == r.w && last->second.h == r.h) continue;
            _lastRects[id] = r;
            c.rects[id] = r;
        }
    }
    // The board's content as hashes, the ones that changed since the last
    // checkpoint: what a replay checks its board against.
    if (_graphs) c.board = record::HashHex(_hasher.Changes(*_graphs, c.hashes, c.gone));
    const std::optional<take::View> view = c.view;
    Count(take::Table::Checkpoints);
    if (_writer) _writer->Push(std::move(c));
    if (t - _lastKeyframeMs >= kKeyframeMs) WriteKeyframe(t, view);
    _lastCheckpointMs = t;
    _rowsSinceCheckpoint = 0;
}

void TakeRecorder::Note(TakeNoteStream stream, const std::string& jsonText) {
    if (!_recording) return;
    const HookCost cost(*this, "note");
    const double t = NowMs();
    json::Value v;
    if (!json::Parse(jsonText, v) || !v.IsObject()) return;
    std::vector<json::RawMember> members;
    if (!json::ParseObjectMembers(jsonText, members)) return;
    if (stream == TakeNoteStream::Checkpoint) {
        WriteCheckpoint(t, jsonText);
        return;
    }
    // JS's note under the take's time; a timeline note is kind "timeline"
    // (TakeTimeline reads its text, kind and coalescing key).
    const std::string kind = stream == TakeNoteStream::Timeline ? "timeline" : v.StringOr("k", "");
    std::string line = "{\"t\":" + Num(t, 3) + ",\"k\":" + Q(kind);
    for (const auto& m : members) {
        if (m.key == "t" || m.key == "k") continue;
        line += "," + Q(m.key) + ":" + std::string(m.value);
    }
    line += "}";
    Append(take::Table::Ui, t, kind, line);
}

} // namespace magerie
