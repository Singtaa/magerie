#include "record/TakeFormat.h"

#include "json/Json.h"
#include "storage/Sha256.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <limits>
#include <map>

namespace magerie::take {

namespace {

constexpr const char* kTableNames[kTableCount] = {"take_input", "take_deltas", "take_checkpoints", "take_ui", "take_keyframes"};

// The row's head: {"t":<t>,"k":"<kind>"
std::string Head(double t, std::string_view kind) {
    // To the microsecond, as the recorder stamps it: read back, the same.
    return "{\"t\":" + Number(t, 3) + ",\"k\":" + Quote(kind);
}

std::string Field(std::string_view name, std::string_view rawValue) {
    return std::string(",\"") + std::string(name) + "\":" + std::string(rawValue);
}

std::string Str(std::string_view name, std::string_view value) { return Field(name, Quote(value)); }
std::string Num(std::string_view name, double v, int prec = 2) { return Field(name, Number(v, prec)); }
// Input as the OS gave it: a float read back bit for bit (%.9g), a double
// (%.17g), so a replay's events carry the numbers the board had.
std::string Exact(double v, int digits) {
    if (!std::isfinite(v)) return "0";
    char buf[40];
    std::snprintf(buf, sizeof(buf), "%.*g", digits, v);
    return std::string(buf) == "-0" ? "0" : buf;
}
std::string F32(std::string_view name, float v) { return Field(name, Exact(v, 9)); }
std::string F64(std::string_view name, double v) { return Field(name, Exact(v, 17)); }
std::string Int(std::string_view name, int64_t v) { return Field(name, std::to_string(v)); }
std::string Bool(std::string_view name, bool v) { return Field(name, v ? "true" : "false"); }

std::string StringArray(const std::vector<std::string>& items) {
    std::string out = "[";
    for (size_t i = 0; i < items.size(); ++i) out += (i ? "," : "") + Quote(items[i]);
    return out + "]";
}

// A member's exact source text, "" when absent.
std::string RawMember(std::string_view object, std::string_view key) {
    std::vector<json::RawMember> members;
    if (!json::ParseObjectMembers(object, members)) return "";
    std::string out;
    for (const auto& m : members) {
        if (m.key == key) out = std::string(m.value);
    }
    return out;
}

std::string ParamsField(std::string_view name, const std::string& hash, const ParamsResolver* resolve) {
    if (resolve && *resolve) {
        if (auto full = (*resolve)(hash)) return Field(name, *full);
    }
    return Str(name, hash);
}

float F(const json::Value& v, std::string_view key, double fallback = 0) {
    return static_cast<float>(v.NumberOr(key, fallback));
}
uint32_t U(const json::Value& v, std::string_view key) {
    const double n = v.NumberOr(key, 0);
    return n > 0 ? static_cast<uint32_t>(n) : 0;
}

bool Object(std::string_view json, json::Value& v) {
    return json::Parse(json, v) && v.IsObject() && v.Find("t") && v.Find("t")->IsNumber();
}

std::vector<std::string> Strings(const json::Value& v, std::string_view key) {
    std::vector<std::string> out;
    if (const json::Value* a = v.FindArray(key)) {
        for (const auto& s : a->AsArray()) {
            if (s.IsString()) out.push_back(s.AsString());
        }
    }
    return out;
}

std::string EncodeView(const std::optional<View>& view) {
    if (!view) return "null";
    return "{\"x\":" + Number(view->x) + ",\"y\":" + Number(view->y) + ",\"scale\":" + Number(view->scale, 4) + "}";
}

std::optional<View> DecodeView(const json::Value* v) {
    if (!v || !v->IsObject()) return std::nullopt;
    return View{v->NumberOr("x", 0), v->NumberOr("y", 0), v->NumberOr("scale", 1)};
}

std::string EncodeNode(const NodeState& n, const ParamsResolver* resolve) {
    return Str("type", n.type) + Str("label", n.label) + Num("x", n.x) + Num("y", n.y) + Num("w", n.w) + Num("h", n.h) +
           Num("rot", n.rot, 3) + Str("flags", n.flags) + ParamsField("params", n.params, resolve);
}

NodeState DecodeNode(const json::Value& v) {
    NodeState n;
    n.type = v.StringOr("type", "");
    n.label = v.StringOr("label", "");
    n.x = v.NumberOr("x", 0);
    n.y = v.NumberOr("y", 0);
    n.w = v.NumberOr("w", -1);
    n.h = v.NumberOr("h", -1);
    n.rot = v.NumberOr("rot", 0);
    n.flags = v.StringOr("flags", "");
    n.params = v.StringOr("params", "");
    return n;
}

// The object with its "t" member set to `t`, every other member as written
// (a ui note is JS's own text).
std::string WithT(std::string_view object, double t) {
    std::vector<json::RawMember> members;
    if (!json::ParseObjectMembers(object, members)) return std::string(object);
    std::string out = "{";
    bool first = true;
    for (const auto& m : members) {
        out += (first ? "" : ",") + Quote(m.key) + ":" + (m.key == "t" ? Number(t, 3) : std::string(m.value));
        first = false;
    }
    return out + "}";
}

template <class... Ts>
struct Overloaded : Ts... {
    using Ts::operator()...;
};
template <class... Ts>
Overloaded(Ts...) -> Overloaded<Ts...>;

}  // namespace

const char* TableName(Table table) { return kTableNames[static_cast<int>(table)]; }

std::optional<Table> TableNamed(std::string_view name) {
    for (int i = 0; i < kTableCount; ++i) {
        const std::string_view full = kTableNames[i];
        if (name == full || name == full.substr(5)) return static_cast<Table>(i);
    }
    return std::nullopt;
}

const char* const kSchema =
    "CREATE TABLE IF NOT EXISTS take_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);"
    "CREATE TABLE IF NOT EXISTS take_input (seq INTEGER PRIMARY KEY, t REAL NOT NULL, kind TEXT NOT NULL, json TEXT NOT NULL,"
    " seg INTEGER NOT NULL DEFAULT 1);"
    "CREATE TABLE IF NOT EXISTS take_deltas (seq INTEGER PRIMARY KEY, t REAL NOT NULL, kind TEXT NOT NULL, json TEXT NOT NULL,"
    " seg INTEGER NOT NULL DEFAULT 1);"
    "CREATE TABLE IF NOT EXISTS take_checkpoints (seq INTEGER PRIMARY KEY, t REAL NOT NULL, kind TEXT NOT NULL, json TEXT NOT NULL,"
    " seg INTEGER NOT NULL DEFAULT 1);"
    "CREATE TABLE IF NOT EXISTS take_ui (seq INTEGER PRIMARY KEY, t REAL NOT NULL, kind TEXT NOT NULL, json TEXT NOT NULL,"
    " seg INTEGER NOT NULL DEFAULT 1);"
    "CREATE TABLE IF NOT EXISTS take_keyframes (seq INTEGER PRIMARY KEY, t REAL NOT NULL, kind TEXT NOT NULL, json TEXT NOT NULL,"
    " seg INTEGER NOT NULL DEFAULT 1);"
    "CREATE TABLE IF NOT EXISTS take_params (hash TEXT PRIMARY KEY, json TEXT NOT NULL);"
    "CREATE TABLE IF NOT EXISTS take_cursors (hash TEXT PRIMARY KEY, width INTEGER, height INTEGER, hx INTEGER, hy INTEGER, png BLOB);"
    "CREATE TABLE IF NOT EXISTS take_payloads (seq INTEGER PRIMARY KEY, t REAL NOT NULL, kind TEXT NOT NULL, name TEXT, mime TEXT,"
    " hash TEXT, size INTEGER, seg INTEGER NOT NULL DEFAULT 1);"
    "CREATE TABLE IF NOT EXISTS take_chunks (hash TEXT NOT NULL, n INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (hash, n));"
    "CREATE TABLE IF NOT EXISTS take_timeline (seq INTEGER PRIMARY KEY, t REAL NOT NULL, t_end REAL NOT NULL, kind TEXT NOT NULL,"
    " text TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 1, seg INTEGER NOT NULL DEFAULT 1);"
    "CREATE TABLE IF NOT EXISTS take_text (name TEXT PRIMARY KEY, text TEXT NOT NULL);"
    "CREATE TABLE IF NOT EXISTS take_edits (seq INTEGER PRIMARY KEY, json TEXT NOT NULL);"
    "CREATE TABLE IF NOT EXISTS take_segments (id INTEGER PRIMARY KEY, parent INTEGER NOT NULL DEFAULT 0,"
    " at_ms REAL NOT NULL DEFAULT 0, end_ms REAL NOT NULL DEFAULT 0, started TEXT NOT NULL DEFAULT '',"
    " board TEXT NOT NULL DEFAULT '');";

std::vector<PathSpan> PlayedPath(const std::vector<Recording>& recordings, const std::vector<int64_t>& off) {
    auto isOff = [&](int64_t id) { return std::find(off.begin(), off.end(), id) != off.end(); };
    auto find = [&](int64_t id) -> const Recording* {
        for (const auto& r : recordings) {
            if (r.id == id) return &r;
        }
        return nullptr;
    };
    std::vector<PathSpan> path;
    const Recording* at = find(1);
    double pathMs = 0;
    // Each recording is entered at its own 0; a child names a parent, so the
    // walk cannot loop, and it ends at a recording with no child in use.
    while (at && path.size() <= recordings.size()) {
        const Recording* next = nullptr;
        for (const auto& c : recordings) {
            if (c.parent != at->id || c.id == at->id || isOff(c.id) || c.atMs < 0 || c.atMs > at->endMs) continue;
            if (!next || c.atMs < next->atMs || (c.atMs == next->atMs && c.id > next->id)) next = &c;
        }
        const double to = next ? next->atMs : at->endMs;
        path.push_back({at->id, 0, next ? to : std::numeric_limits<double>::infinity(), pathMs});
        pathMs += to;
        at = next;
    }
    return path;
}

std::vector<int64_t> RecordingsOff(const std::vector<std::string>& editRows) {
    std::map<int64_t, bool> use;
    for (const auto& row : editRows) {
        json::Value v;
        if (!json::Parse(row, v) || !v.IsObject()) continue;
        const json::Value* id = v.Find("recording");
        const json::Value* inUse = v.Find("use");
        if (!id || !id->IsNumber() || !inUse || !inUse->IsBool()) continue;
        use[static_cast<int64_t>(id->AsNumber())] = inUse->AsBool();
    }
    std::vector<int64_t> out;
    for (const auto& [id, on] : use) {
        if (!on) out.push_back(id);
    }
    return out;
}

std::string ParamsHash(std::string_view paramsJson) {
    return Sha256::Compute(paramsJson.data(), paramsJson.size()).substr(0, 32);
}

std::string Quote(std::string_view s) { return json::Quote(s); }

std::string Number(double v, int prec) {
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

std::string Kind(const InputBody& body) {
    return std::visit(Overloaded{
                          [](const StateRow&) { return std::string("state"); },
                          [](const PointerRow&) { return std::string("ptr"); },
                          [](const KeyRow&) { return std::string("key"); },
                          [](const ModsRow&) { return std::string("mods"); },
                          [](const ScrollRow&) { return std::string("scroll"); },
                          [](const PinchRow&) { return std::string("pinch"); },
                          [](const DropRow&) { return std::string("drop"); },
                          [](const TextRow&) { return std::string("text"); },
                          [](const CursorRow&) { return std::string("cursor"); },
                          [](const WindowRow&) { return std::string("window"); },
                          [](const FocusRow&) { return std::string("focus"); },
                          [](const LostRow&) { return std::string("lost"); },
                          [](const ScaleRow&) { return std::string("scale"); },
                          [](const DragRow&) { return std::string("drag"); },
                          [](const DialogRow&) { return std::string("dialog"); },
                      },
                      body);
}

std::string Kind(const DeltaBody& body) {
    return std::visit(Overloaded{
                          [](const NodeAdded&) { return std::string("nodeAdded"); },
                          [](const NodeRemoved&) { return std::string("nodeRemoved"); },
                          [](const NodeMoved&) { return std::string("nodeMoved"); },
                          [](const NodeResized&) { return std::string("nodeResized"); },
                          [](const NodeRenamed&) { return std::string("nodeRenamed"); },
                          [](const NodeFlagsSet&) { return std::string("nodeFlags"); },
                          [](const ParamsSet&) { return std::string("params"); },
                          [](const WireSet& w) { return std::string(w.added ? "wireAdded" : "wireRemoved"); },
                          [](const ActionNote&) { return std::string("action"); },
                      },
                      body);
}

// Input

std::string Encode(const InputRow& row) {
    std::string s = Head(row.t, Kind(row.body));
    std::visit(Overloaded{
                   [&](const StateRow& r) {
                       s += F32("x", r.x) + F32("y", r.y) + Int("bs", r.bs) + Int("m", r.m) + Str("cursor", r.cursor) +
                            Str("override", r.cursorOverride) + Bool("custom", r.custom) + Str("focus", r.focus) + Int("w", r.w) +
                            Int("h", r.h) + Num("scale", r.scale, 3) + Bool("focused", r.focused);
                   },
                   [&](const PointerRow& r) {
                       s += Str("e", r.e) + F32("x", r.x) + F32("y", r.y) + Int("b", r.b) + Int("bs", r.bs) + Int("m", r.m);
                       if (r.dev != "mouse") s += Str("dev", r.dev);
                       if (r.dev == "pen" || r.p != 1.0f) s += F32("p", r.p);
                       if (r.tx != 0 || r.ty != 0) s += F32("tx", r.tx) + F32("ty", r.ty);
                       if (r.tw != 0) s += F32("tw", r.tw);
                       if (r.eraser) s += Bool("eraser", true);
                       if (r.id != 0) s += Int("id", r.id);
                       if (r.ts != 0) s += F64("ts", r.ts);
                       if (r.injected) s += Bool("injected", true);
                       if (r.ui) s += Bool("ui", true);
                   },
                   [&](const KeyRow& r) {
                       s += Str("e", r.e) + Str("key", r.key) + Str("code", r.code) + Int("m", r.m);
                       if (r.repeat) s += Bool("repeat", true);
                       if (r.composing) s += Bool("composing", true);
                       if (r.hidden) s += Bool("hidden", true);
                       if (!r.door.empty()) s += Str("door", r.door);
                   },
                   [&](const ModsRow& r) { s += Int("m", r.m); },
                   [&](const ScrollRow& r) {
                       s += F32("dx", r.dx) + F32("dy", r.dy) + F32("x", r.x) + F32("y", r.y);
                       if (r.wheel) s += Bool("wheel", true);
                   },
                   [&](const PinchRow& r) { s += F32("mag", r.mag) + F32("x", r.x) + F32("y", r.y); },
                   [&](const DropRow& r) {
                       std::string files = "[";
                       for (size_t i = 0; i < r.files.size(); ++i) {
                           const DropFile& f = r.files[i];
                           files += std::string(i ? "," : "") + "{\"path\":" + Quote(f.path) + ",\"size\":" + std::to_string(f.size) +
                                    ",\"mtime\":" + std::to_string(f.mtime) + "}";
                       }
                       s += F32("x", r.x) + F32("y", r.y) + Field("files", files + "]");
                   },
                   [&](const TextRow& r) {
                       s += Str("e", r.e) + Str("text", r.text) + Str("focus", r.focus);
                       if (r.hidden) s += Bool("hidden", true);
                   },
                   [&](const CursorRow& r) {
                       if (r.customCleared) {
                           s += Field("custom", "null");
                       } else if (!r.custom.empty()) {
                           s += Str("custom", r.custom) + Int("w", r.w) + Int("h", r.h) + Int("hx", r.hx) + Int("hy", r.hy);
                       } else {
                           s += Str("style", r.style);
                           if (r.styleOverride) s += Bool("override", true);
                       }
                   },
                   [&](const WindowRow& r) { s += Int("w", r.w) + Int("h", r.h); },
                   [&](const FocusRow& r) { s += Bool("in", r.in); },
                   [&](const LostRow&) {},
                   [&](const ScaleRow& r) { s += Num("scale", r.scale, 3); },
                   [&](const DragRow& r) {
                       s += Str("ph", r.ph);
                       if (r.ph == "exit") return;
                       s += F32("x", r.x) + F32("y", r.y) + Str("op", r.op);
                       if (r.ph != "enter") return;
                       std::string items = "[";
                       for (size_t i = 0; i < r.items.size(); ++i) {
                           const DragImageRef& m = r.items[i];
                           items += std::string(i ? "," : "") + "{\"img\":" + Quote(m.hash) + ",\"w\":" + std::to_string(m.w) + ",\"h\":" +
                                    std::to_string(m.h) + F32("x", m.x) + F32("y", m.y) + F32("pw", m.pw) + F32("ph", m.ph) + "}";
                       }
                       s += Int("n", r.n) + Field("items", items + "]");
                   },
                   [&](const DialogRow& r) {
                       s += Str("kind", r.kind);
                       if (r.kind == "alert") {
                           s += Int("button", r.button) + Str("label", r.label);
                       } else if (r.kind == "open") {
                           std::string files = "[";
                           for (size_t i = 0; i < r.files.size(); ++i) {
                               const DialogFile& f = r.files[i];
                               files += std::string(i ? "," : "") + "{\"path\":" + Quote(f.path) + ",\"size\":" + std::to_string(f.size) +
                                        ",\"mtime\":" + std::to_string(f.mtime) + (f.dir ? ",\"dir\":true" : "") + "}";
                           }
                           s += Field("files", files + "]");
                       } else if (r.kind == "eyedropper") {
                           s += Str("color", r.color);
                       } else {
                           s += Str("path", r.path);
                       }
                   },
               },
               row.body);
    return s + "}";
}

std::optional<InputRow> DecodeInput(std::string_view text) {
    json::Value v;
    if (!Object(text, v)) return std::nullopt;
    InputRow row;
    row.t = v.NumberOr("t", 0);
    const std::string k = v.StringOr("k", "");
    if (k == "state") {
        StateRow r;
        r.x = F(v, "x");
        r.y = F(v, "y");
        r.bs = U(v, "bs");
        r.m = U(v, "m");
        r.cursor = v.StringOr("cursor", "");
        r.cursorOverride = v.StringOr("override", "");
        r.custom = v.BoolOr("custom", false);
        r.focus = v.StringOr("focus", "");
        r.w = static_cast<int>(v.NumberOr("w", 0));
        r.h = static_cast<int>(v.NumberOr("h", 0));
        r.scale = F(v, "scale", 1);
        r.focused = v.BoolOr("focused", true);
        row.body = r;
    } else if (k == "ptr") {
        PointerRow r;
        r.e = v.StringOr("e", "");
        r.x = F(v, "x");
        r.y = F(v, "y");
        r.b = U(v, "b");
        r.bs = U(v, "bs");
        r.m = U(v, "m");
        r.dev = v.StringOr("dev", "mouse");
        r.p = F(v, "p", 1);
        r.tx = F(v, "tx");
        r.ty = F(v, "ty");
        r.tw = F(v, "tw");
        r.eraser = v.BoolOr("eraser", false);
        r.id = U(v, "id");
        r.ts = v.NumberOr("ts", 0);
        r.injected = v.BoolOr("injected", false);
        r.ui = v.BoolOr("ui", false);
        row.body = r;
    } else if (k == "key") {
        KeyRow r;
        r.e = v.StringOr("e", "");
        r.key = v.StringOr("key", "");
        r.code = v.StringOr("code", "");
        r.m = U(v, "m");
        r.repeat = v.BoolOr("repeat", false);
        r.composing = v.BoolOr("composing", false);
        r.hidden = v.BoolOr("hidden", false);
        r.door = v.StringOr("door", "");
        row.body = r;
    } else if (k == "mods") {
        row.body = ModsRow{U(v, "m")};
    } else if (k == "scroll") {
        row.body = ScrollRow{F(v, "dx"), F(v, "dy"), F(v, "x"), F(v, "y"), v.BoolOr("wheel", false)};
    } else if (k == "pinch") {
        row.body = PinchRow{F(v, "mag"), F(v, "x"), F(v, "y")};
    } else if (k == "drop") {
        DropRow r;
        r.x = F(v, "x");
        r.y = F(v, "y");
        if (const json::Value* files = v.FindArray("files")) {
            for (const auto& f : files->AsArray()) {
                if (!f.IsObject()) continue;
                const double size = f.NumberOr("size", 0);
                r.files.push_back({f.StringOr("path", ""), size > 0 ? static_cast<uint64_t>(size) : 0,
                                   static_cast<int64_t>(f.NumberOr("mtime", 0))});
            }
        }
        row.body = r;
    } else if (k == "text") {
        row.body = TextRow{v.StringOr("e", ""), v.StringOr("text", ""), v.StringOr("focus", ""), v.BoolOr("hidden", false)};
    } else if (k == "cursor") {
        CursorRow r;
        const json::Value* custom = v.Find("custom");
        if (custom && custom->IsNull()) {
            r.customCleared = true;
        } else if (custom && custom->IsString()) {
            r.custom = custom->AsString();
            r.w = static_cast<int>(v.NumberOr("w", 0));
            r.h = static_cast<int>(v.NumberOr("h", 0));
            r.hx = static_cast<int>(v.NumberOr("hx", 0));
            r.hy = static_cast<int>(v.NumberOr("hy", 0));
        } else {
            r.style = v.StringOr("style", "");
            r.styleOverride = v.BoolOr("override", false);
        }
        row.body = r;
    } else if (k == "window") {
        row.body = WindowRow{static_cast<int>(v.NumberOr("w", 0)), static_cast<int>(v.NumberOr("h", 0))};
    } else if (k == "focus") {
        row.body = FocusRow{v.BoolOr("in", false)};
    } else if (k == "lost") {
        row.body = LostRow{};
    } else if (k == "scale") {
        row.body = ScaleRow{F(v, "scale", 1)};
    } else if (k == "drag") {
        DragRow r;
        r.ph = v.StringOr("ph", "");
        if (r.ph != "enter" && r.ph != "move" && r.ph != "exit") return std::nullopt;
        r.x = F(v, "x");
        r.y = F(v, "y");
        r.op = v.StringOr("op", "none");
        r.n = static_cast<int>(v.NumberOr("n", 0));
        if (const json::Value* items = v.FindArray("items")) {
            for (const auto& m : items->AsArray()) {
                if (!m.IsObject()) continue;
                r.items.push_back({m.StringOr("img", ""), static_cast<int>(m.NumberOr("w", 0)), static_cast<int>(m.NumberOr("h", 0)),
                                   F(m, "x"), F(m, "y"), F(m, "pw"), F(m, "ph")});
            }
        }
        row.body = r;
    } else if (k == "dialog") {
        DialogRow r;
        r.kind = v.StringOr("kind", "");
        if (r.kind != "alert" && r.kind != "open" && r.kind != "save" && r.kind != "eyedropper") return std::nullopt;
        r.color = v.StringOr("color", "");
        r.button = static_cast<int>(v.NumberOr("button", -1));
        r.label = v.StringOr("label", "");
        r.path = v.StringOr("path", "");
        if (const json::Value* files = v.FindArray("files")) {
            for (const auto& f : files->AsArray()) {
                if (!f.IsObject()) continue;
                const double size = f.NumberOr("size", 0);
                r.files.push_back({f.StringOr("path", ""), size > 0 ? static_cast<uint64_t>(size) : 0,
                                   static_cast<int64_t>(f.NumberOr("mtime", 0)), f.BoolOr("dir", false)});
            }
        }
        row.body = r;
    } else {
        return std::nullopt;
    }
    return row;
}

// Deltas

std::string Encode(const DeltaRow& row, const ParamsResolver* resolve) {
    const bool wire = std::holds_alternative<WireSet>(row.body);
    const bool action = std::holds_alternative<ActionNote>(row.body);
    std::string s = Head(row.t, Kind(row.body));
    if (!action) s += Str("g", row.g);
    s += Str(wire ? "wire" : action ? "id" : "node", row.id);
    std::visit(Overloaded{
                   [&](const NodeAdded& r) { s += EncodeNode(r.n, resolve); },
                   [&](const NodeRemoved&) {},
                   [&](const NodeMoved& r) { s += Num("x", r.x) + Num("y", r.y); },
                   [&](const NodeResized& r) { s += Num("w", r.w) + Num("h", r.h) + Num("rot", r.rot, 3); },
                   [&](const NodeRenamed& r) { s += Str("label", r.label); },
                   [&](const NodeFlagsSet& r) { s += Str("flags", r.flags); },
                   [&](const ParamsSet& r) { s += Field("keys", StringArray(r.keys)) + ParamsField("values", r.values, resolve); },
                   [&](const WireSet& r) { s += Str("from", r.from) + Str("fromPort", r.fromPort) + Str("to", r.to) + Str("toPort", r.toPort); },
                   [&](const ActionNote& r) {
                       s += Str("e", r.e) + Str("log", r.log) + Str("kind", r.kind) + Str("scope", r.scope) + Str("label", r.label);
                   },
               },
               row.body);
    return s + "}";
}

std::optional<DeltaRow> DecodeDelta(std::string_view text) {
    json::Value v;
    if (!Object(text, v)) return std::nullopt;
    DeltaRow row;
    row.t = v.NumberOr("t", 0);
    row.g = v.StringOr("g", "");
    const std::string k = v.StringOr("k", "");
    row.id = v.StringOr(k == "wireAdded" || k == "wireRemoved" ? "wire" : k == "action" ? "id" : "node", "");
    if (row.id.empty()) return std::nullopt;
    if (k == "nodeAdded") row.body = NodeAdded{DecodeNode(v)};
    else if (k == "nodeRemoved") row.body = NodeRemoved{};
    else if (k == "nodeMoved") row.body = NodeMoved{v.NumberOr("x", 0), v.NumberOr("y", 0)};
    else if (k == "nodeResized") row.body = NodeResized{v.NumberOr("w", -1), v.NumberOr("h", -1), v.NumberOr("rot", 0)};
    else if (k == "nodeRenamed") row.body = NodeRenamed{v.StringOr("label", "")};
    else if (k == "nodeFlags") row.body = NodeFlagsSet{v.StringOr("flags", "")};
    else if (k == "params") row.body = ParamsSet{Strings(v, "keys"), v.StringOr("values", "")};
    else if (k == "wireAdded" || k == "wireRemoved") {
        row.body = WireSet{k == "wireAdded", v.StringOr("from", ""), v.StringOr("fromPort", ""), v.StringOr("to", ""), v.StringOr("toPort", "")};
    } else if (k == "action") {
        row.body = ActionNote{v.StringOr("e", ""), v.StringOr("log", ""), v.StringOr("kind", ""), v.StringOr("scope", ""), v.StringOr("label", "")};
    } else {
        return std::nullopt;
    }
    return row;
}

// Checkpoints

// A take from before the board's hashes has none of the three fields.
static std::string EncodeHashes(const CheckpointRow& row) {
    if (row.board.empty()) return "";
    std::string hashes = "{";
    bool first = true;
    for (const auto& [id, h] : row.hashes) {
        hashes += std::string(first ? "" : ",") + Quote(id) + ":" + Quote(h);
        first = false;
    }
    hashes += "}";
    return Str("board", row.board) + Field("hashes", hashes) + Field("gone", StringArray(row.gone));
}

std::string Encode(const CheckpointRow& row) {
    std::string rects = "{";
    bool first = true;
    for (const auto& [id, r] : row.rects) {
        rects += std::string(first ? "" : ",") + Quote(id) + ":[" + Number(r.x) + "," + Number(r.y) + "," + Number(r.w) + "," +
                 Number(r.h) + "]";
        first = false;
    }
    rects += "}";
    return Head(row.t, "checkpoint") + Field("view", EncodeView(row.view)) + Field("selection", StringArray(row.selection)) +
           Str("tool", row.tool) + Field("subgraphPath", row.subgraphPath.empty() ? "[]" : row.subgraphPath) + Field("rects", rects) +
           Int("wires", static_cast<int64_t>(row.wires)) + EncodeHashes(row) + "}";
}

std::optional<CheckpointRow> DecodeCheckpoint(std::string_view text) {
    json::Value v;
    if (!Object(text, v)) return std::nullopt;
    CheckpointRow row;
    row.t = v.NumberOr("t", 0);
    row.view = DecodeView(v.Find("view"));
    row.selection = Strings(v, "selection");
    row.tool = v.StringOr("tool", "");
    const std::string path = RawMember(text, "subgraphPath");
    row.subgraphPath = path.empty() ? "[]" : path;
    if (const json::Value* rects = v.FindObject("rects")) {
        for (const auto& [id, r] : rects->AsObject()) {
            if (!r.IsArray() || r.AsArray().size() != 4) continue;
            const auto& a = r.AsArray();
            row.rects[id] = Rect{a[0].AsNumber(), a[1].AsNumber(), a[2].AsNumber(), a[3].AsNumber()};
        }
    }
    const double wires = v.NumberOr("wires", 0);
    row.wires = wires > 0 ? static_cast<uint64_t>(wires) : 0;
    row.board = v.StringOr("board", "");
    if (const json::Value* hashes = v.FindObject("hashes")) {
        for (const auto& [id, h] : hashes->AsObject()) {
            if (h.IsString()) row.hashes[id] = h.AsString();
        }
    }
    row.gone = Strings(v, "gone");
    return row;
}

// Keyframes

std::string Encode(const KeyframeRow& row, const ParamsResolver* resolve) {
    std::string graphs = "[";
    for (size_t gi = 0; gi < row.graphs.size(); ++gi) {
        const KeyframeGraph& g = row.graphs[gi];
        graphs += std::string(gi ? "," : "") + "{\"id\":" + Quote(g.id) + ",\"nodes\":[";
        for (size_t i = 0; i < g.nodes.size(); ++i) {
            graphs += std::string(i ? "," : "") + "{\"id\":" + Quote(g.nodes[i].id) + EncodeNode(g.nodes[i].n, resolve) + "}";
        }
        graphs += "],\"wires\":[";
        for (size_t i = 0; i < g.wires.size(); ++i) {
            const KeyframeWire& w = g.wires[i];
            graphs += std::string(i ? "," : "") + "{\"id\":" + Quote(w.id) + Str("from", w.from) + Str("fromPort", w.fromPort) +
                      Str("to", w.to) + Str("toPort", w.toPort) + "}";
        }
        graphs += "]}";
    }
    graphs += "]";
    return Head(row.t, "keyframe") + Field("view", EncodeView(row.view)) + Field("graphs", graphs) + "}";
}

std::optional<KeyframeRow> DecodeKeyframe(std::string_view text) {
    json::Value v;
    if (!Object(text, v)) return std::nullopt;
    KeyframeRow row;
    row.t = v.NumberOr("t", 0);
    row.view = DecodeView(v.Find("view"));
    const json::Value* graphs = v.FindArray("graphs");
    if (!graphs) return std::nullopt;
    for (const auto& gv : graphs->AsArray()) {
        if (!gv.IsObject()) return std::nullopt;
        KeyframeGraph g;
        g.id = gv.StringOr("id", "");
        if (const json::Value* nodes = gv.FindArray("nodes")) {
            for (const auto& n : nodes->AsArray()) {
                if (n.IsObject()) g.nodes.push_back({n.StringOr("id", ""), DecodeNode(n)});
            }
        }
        if (const json::Value* wires = gv.FindArray("wires")) {
            for (const auto& w : wires->AsArray()) {
                if (!w.IsObject()) continue;
                g.wires.push_back({w.StringOr("id", ""), w.StringOr("from", ""), w.StringOr("fromPort", ""), w.StringOr("to", ""),
                                   w.StringOr("toPort", "")});
            }
        }
        row.graphs.push_back(std::move(g));
    }
    return row;
}

// Ui notes

std::string Encode(const UiRow& row) { return row.json; }

std::optional<UiRow> DecodeUi(std::string_view text) {
    json::Value v;
    if (!Object(text, v)) return std::nullopt;
    return UiRow{v.NumberOr("t", 0), v.StringOr("k", ""), std::string(text)};
}

std::optional<std::string> Recode(Table table, std::string_view json, const ParamsResolver* resolve, double shiftMs) {
    switch (table) {
        case Table::Input:
            if (auto r = DecodeInput(json)) {
                r->t += shiftMs;
                return Encode(*r);
            }
            break;
        case Table::Deltas:
            if (auto r = DecodeDelta(json)) {
                r->t += shiftMs;
                return Encode(*r, resolve);
            }
            break;
        case Table::Checkpoints:
            if (auto r = DecodeCheckpoint(json)) {
                r->t += shiftMs;
                return Encode(*r);
            }
            break;
        case Table::Ui:
            if (auto r = DecodeUi(json)) {
                if (shiftMs == 0) return Encode(*r);
                return WithT(r->json, r->t + shiftMs);
            }
            break;
        case Table::Keyframes:
            if (auto r = DecodeKeyframe(json)) {
                r->t += shiftMs;
                return Encode(*r, resolve);
            }
            break;
    }
    return std::nullopt;
}

}  // namespace magerie::take
