#include "record/TakeTimeline.h"

#include "json/Json.h"
#include "record/TakeFile.h"
#include "record/TakeFormat.h"

#include <algorithm>
#include <cstdio>
#include <optional>
#include <unordered_map>
#include <variant>

namespace magerie {

namespace {

// No input for this long reads as a wait.
constexpr double kIdleMs = 2000.0;
// Changes to one thing closer than this read as one line.
constexpr double kCoalesceMs = 1000.0;
// Typing into one field with a pause shorter than this reads as one line.
constexpr double kTypingGapMs = 3000.0;

template <class... Ts>
struct Overloaded : Ts... {
    using Ts::operator()...;
};
template <class... Ts>
Overloaded(Ts...) -> Overloaded<Ts...>;

std::string Q(std::string_view s) { return json::Quote(s); }

// mm:ss.mmm, or h:mm:ss.mmm past an hour.
// A recording's press (its wall clock, UTC ISO) as the readable layer says
// it, in UTC as the layer's "Started" line is: "5 Nov 15:20 UTC". "" when
// it does not read.
std::string RecordedWhen(const std::string& iso) {
    int y = 0, mo = 0, d = 0, h = 0, mi = 0;
    if (std::sscanf(iso.c_str(), "%d-%d-%dT%d:%d", &y, &mo, &d, &h, &mi) != 5 || mo < 1 || mo > 12) return "";
    static const char* const kMonths[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
    char out[32];
    std::snprintf(out, sizeof(out), "%d %s %02d:%02d UTC", d, kMonths[mo - 1], h, mi);
    return out;
}

std::string Clock(double ms) {
    if (ms < 0) ms = 0;
    const int64_t total = static_cast<int64_t>(ms + 0.5);
    const int64_t h = total / 3600000;
    const int64_t m = (total / 60000) % 60;
    const int64_t s = (total / 1000) % 60;
    const int64_t r = total % 1000;
    char buf[32];
    if (h > 0) std::snprintf(buf, sizeof(buf), "%lld:%02lld:%02lld.%03lld", (long long)h, (long long)m, (long long)s, (long long)r);
    else std::snprintf(buf, sizeof(buf), "%02lld:%02lld.%03lld", (long long)m, (long long)s, (long long)r);
    return buf;
}

std::string Secs(double ms) { return take::Number(ms / 1000.0, ms < 10000 ? 2 : 1) + " s"; }

std::string BaseName(const std::string& path) {
    const size_t cut = path.find_last_of("/\\");
    return cut == std::string::npos ? path : path.substr(cut + 1);
}

std::string JoinKeys(const std::vector<std::string>& keys, size_t max = 6) {
    std::string s;
    for (size_t i = 0; i < keys.size() && i < max; ++i) {
        if (i) s += ", ";
        s += keys[i];
    }
    if (keys.size() > max) s += ", +" + std::to_string(keys.size() - max);
    return s;
}

// One row of any table, for the walk in time order.
struct Event {
    double t = 0;
    int table = 0;  // input, deltas, ui: the tie order at one time
    size_t index = 0;
};

class Builder {
public:
    struct Line {
        double t = 0, tEnd = 0;
        std::string kind, text, key;  // key: the coalescing key, "" = never
        int count = 1;
        std::vector<std::string> keys;  // params changed, for a params line
    };
    struct Node {
        std::string type, label;
        double w = -1, h = -1, rot = 0;
    };

    std::vector<Line> lines;

    void Seed(const take::KeyframeRow& k) {
        for (const auto& g : k.graphs) {
            auto& nodes = _graphs[g.id];
            for (const auto& n : g.nodes) nodes[n.id] = {n.n.type, n.n.label, n.n.w, n.n.h, n.n.rot};
        }
    }

    void Input(const take::InputRow& row) {
        const double t = row.t;
        std::visit(Overloaded{
                       [&](const take::PointerRow& r) {
                           // A still pointer is idle; a moving one is not.
                           if (r.e == "down" || r.e == "move" || r.e == "up") Activity(t);
                       },
                       [&](const take::KeyRow& r) {
                           // The readable line for a key is JS's: it knows what
                           // took the key (keybindings/keyDiag.ts).
                           if (r.e == "down") Activity(t);
                       },
                       [&](const take::ScrollRow&) {
                           Activity(t);
                           AddLine(t, "scroll", "scroll", "scroll");
                       },
                       [&](const take::PinchRow&) {
                           Activity(t);
                           AddLine(t, "pinch", "pinch", "pinch");
                       },
                       [&](const take::DropRow& r) {
                           std::string names;
                           for (size_t i = 0; i < r.files.size() && i < 3; ++i) names += (i ? ", " : "") + BaseName(r.files[i].path);
                           if (r.files.size() > 3) names += ", +" + std::to_string(r.files.size() - 3);
                           Activity(t);
                           AddLine(t, "drop", "drop " + names + " at " + take::Number(r.x, 0) + "," + take::Number(r.y, 0));
                       },
                       [&](const take::TextRow& r) {
                           Activity(t);
                           if (r.e != "insert" || r.hidden) return;
                           if (!_typingText.empty() && (_typingField != r.focus || t - _typingEnd > kTypingGapMs)) FlushTyping();
                           if (_typingText.empty()) {
                               _typingStart = t;
                               _typingField = r.focus;
                           }
                           _typingText += r.text;
                           _typingEnd = t;
                       },
                       [&](const take::WindowRow& r) {
                           AddLine(t, "window", "window " + std::to_string(r.w) + "x" + std::to_string(r.h), "window");
                       },
                       [&](const take::FocusRow& r) { AddLine(t, "window", r.in ? "window focused" : "window loses focus"); },
                       [&](const take::LostRow&) { AddLine(t, "pointer", "drag cut short (the OS took the pointer)"); },
                       [&](const take::ScaleRow& r) { AddLine(t, "window", "display scale " + take::Number(r.scale, 2)); },
                       // A dialog's answer, as its chip says it.
                       [&](const take::DialogRow& r) {
                           Activity(t);
                           std::string text;
                           if (r.kind == "alert") {
                               text = r.label.empty() ? "alert closed" : "alert: " + r.label;
                           } else if (r.kind == "open") {
                               std::string names;
                               for (size_t i = 0; i < r.files.size() && i < 3; ++i) names += (i ? ", " : "") + BaseName(r.files[i].path);
                               if (r.files.size() > 3) names += ", +" + std::to_string(r.files.size() - 3);
                               text = r.files.empty() ? "open cancelled" : "opened " + names;
                           } else if (r.kind == "save") {
                               text = r.path.empty() ? "save cancelled" : "saved as " + BaseName(r.path);
                           } else {
                               text = r.color.empty() ? "eyedropper cancelled" : "picked " + r.color;
                           }
                           AddLine(t, "dialog", text);
                       },
                       // A drag from another app: the OS has the pointer. Its
                       // drop is the drop row's line.
                       [&](const take::DragRow& r) {
                           Activity(t);
                           if (r.ph == "enter") {
                               AddLine(t, "drag", "drag " + std::to_string(r.n) + (r.n == 1 ? " item" : " items") + " in from another app at " +
                                                      take::Number(r.x, 0) + "," + take::Number(r.y, 0));
                           } else if (r.ph == "exit") {
                               AddLine(t, "drag", "drag leaves the window");
                           }
                       },
                       [&](const auto&) {},
                   },
                   row.body);
    }

    // The deltas one change wrote for one node (or one wire), together: the
    // lines name the node as the change left it.
    void Deltas(const std::vector<const take::DeltaRow*>& group) {
        const take::DeltaRow& head = *group.front();
        const double t = head.t;
        if (const auto* a = std::get_if<take::ActionNote>(&head.body)) {
            if (a->label.empty()) return;
            if (a->e == "append") AddLine(t, "action", a->label);
            else if (a->e == "undo") AddLine(t, "action", "undo " + a->label);
            else if (a->e == "redo") AddLine(t, "action", "redo " + a->label);
            return;
        }
        if (const auto* w = std::get_if<take::WireSet>(&head.body)) {
            AddLine(t, "wire", std::string(w->added ? "wire " : "unwire ") + Name(head.g, w->from) + " -> " + Name(head.g, w->to));
            return;
        }
        auto& nodes = _graphs[head.g];
        const Node before = nodes.count(head.id) ? nodes[head.id] : Node{};
        if (const auto* added = std::get_if<take::NodeAdded>(&head.body)) {
            nodes[head.id] = {added->n.type, added->n.label, added->n.w, added->n.h, added->n.rot};
            const std::string label = added->n.label.empty() ? "" : " " + Q(added->n.label);
            AddLine(t, "node", "add " + added->n.type + label + " at " + take::Number(added->n.x, 0) + "," + take::Number(added->n.y, 0));
            return;
        }
        if (std::holds_alternative<take::NodeRemoved>(head.body)) {
            AddLine(t, "node", "remove " + (before.label.empty() ? before.type : Q(before.label)));
            nodes.erase(head.id);
            return;
        }
        Node after = before;
        for (const auto* d : group) {
            std::visit(Overloaded{
                           [&](const take::NodeResized& r) {
                               after.w = r.w;
                               after.h = r.h;
                               after.rot = r.rot;
                           },
                           [&](const take::NodeRenamed& r) { after.label = r.label; },
                           [&](const auto&) {},
                       },
                       d->body);
        }
        nodes[head.id] = after;
        const std::string name = Name(head.g, head.id);
        for (const auto* d : group) {
            std::visit(Overloaded{
                           [&](const take::NodeMoved&) { AddLine(t, "node", "move " + name, "move:" + head.id); },
                           [&](const take::NodeResized&) {
                               const bool turned = before.rot != after.rot && before.w == after.w && before.h == after.h;
                               AddLine(t, "node", (turned ? "rotate " : "resize ") + name, "size:" + head.id);
                           },
                           [&](const take::NodeRenamed& r) {
                               AddLine(t, "node", "rename " + (before.label.empty() ? after.type : Q(before.label)) + " to " + Q(r.label));
                           },
                           [&](const take::ParamsSet& p) { AddLine(t, "params", "params on " + name, "params:" + head.id, &p.keys); },
                           [&](const auto&) {},
                       },
                       d->body);
        }
    }

    void Ui(const take::UiRow& row) {
        if (row.kind != "timeline") return;
        json::Value v;
        if (!json::Parse(row.json, v) || !v.IsObject()) return;
        const std::string text = v.StringOr("text", "");
        if (text.empty()) return;
        FlushTyping();
        AddLine(row.t, v.StringOr("kind", "note"), text, v.StringOr("coalesce", ""));
    }

    void Start() { AddLine(0, "take", "Record"); }

    // A punch-in in use takes over at `t` on the played path.
    void RecordingStarts(double t, int64_t id, const std::string& started) {
        const std::string when = RecordedWhen(started);
        AddLine(t, "recording", "Recording " + std::to_string(id) + " starts" + (when.empty() ? "" : ", recorded " + when));
    }

    void End(double t) {
        FlushTyping();
        NoteIdle(t);
        AddLine(t, "take", "Stop");
    }

private:
    std::string Name(const std::string& graphId, const std::string& nodeId) {
        auto g = _graphs.find(graphId);
        if (g != _graphs.end()) {
            auto n = g->second.find(nodeId);
            if (n != g->second.end()) {
                if (!n->second.label.empty()) return Q(n->second.label);
                return n->second.type + " " + nodeId.substr(0, std::min<size_t>(8, nodeId.size()));
            }
        }
        return "node " + nodeId;
    }

    void AddLine(double t, const std::string& kind, const std::string& text, const std::string& key = "",
                 const std::vector<std::string>* keys = nullptr) {
        if (!key.empty()) {
            auto it = _open.find(key);
            if (it != _open.end() && it->second < lines.size()) {
                Line& open = lines[it->second];
                if (t - open.tEnd <= kCoalesceMs) {
                    open.tEnd = t;
                    ++open.count;
                    if (keys) {
                        for (const auto& k : *keys) {
                            if (std::find(open.keys.begin(), open.keys.end(), k) == open.keys.end()) open.keys.push_back(k);
                        }
                    }
                    return;
                }
            }
        }
        Line l;
        l.t = l.tEnd = t;
        l.kind = kind;
        l.text = text;
        l.key = key;
        if (keys) l.keys = *keys;
        lines.push_back(std::move(l));
        if (!key.empty()) _open[key] = lines.size() - 1;
    }

    // No input from the last press or move until `t`: one range, from the
    // last thing the take shows (the paste the press made, say) to `t`.
    void NoteIdle(double t) {
        if (t - _lastInputMs < kIdleMs) return;
        const double from = std::max(_lastInputMs, lines.empty() ? 0.0 : std::min(lines.back().tEnd, t));
        AddLine(from, "idle", "idle " + Secs(t - from));
        lines.back().tEnd = t;
    }

    void Activity(double t) {
        NoteIdle(t);
        _lastInputMs = t;
    }

    void FlushTyping() {
        if (_typingText.empty()) return;
        const std::string where = _typingField.empty() ? "a field" : _typingField;
        std::string shown = _typingText;
        if (shown.size() > 120) shown = shown.substr(0, 117) + "...";
        Line l;
        l.t = _typingStart;
        l.tEnd = _typingEnd;
        l.kind = "text";
        l.text = "text " + Q(shown) + " into " + where;
        lines.push_back(std::move(l));
        _typingText.clear();
        _typingField.clear();
    }

    std::unordered_map<std::string, std::unordered_map<std::string, Node>> _graphs;
    std::unordered_map<std::string, size_t> _open;  // coalescing key -> index in lines
    double _lastInputMs = 0;
    std::string _typingField, _typingText;
    double _typingStart = 0, _typingEnd = 0;
};

} // namespace

TakeTimeline BuildTakeTimeline(TakeReader& reader, double endMs, const std::string& title, const std::string& startWallClock) {
    std::vector<take::InputRow> input;
    std::vector<take::DeltaRow> deltas;
    std::vector<take::UiRow> ui;
    std::optional<take::KeyframeRow> first;
    reader.EachInput([&](const take::InputRow& r) { input.push_back(r); });
    reader.EachDelta([&](const take::DeltaRow& r) { deltas.push_back(r); });
    reader.EachUi([&](const take::UiRow& r) { ui.push_back(r); });
    reader.EachKeyframe([&](const take::KeyframeRow& k) {
        if (!first) first = k;
    });

    std::vector<Event> events;
    events.reserve(input.size() + deltas.size() + ui.size());
    for (size_t i = 0; i < input.size(); ++i) events.push_back({input[i].t, 0, i});
    for (size_t i = 0; i < deltas.size(); ++i) events.push_back({deltas[i].t, 1, i});
    for (size_t i = 0; i < ui.size(); ++i) events.push_back({ui[i].t, 2, i});
    std::stable_sort(events.begin(), events.end(), [](const Event& a, const Event& b) {
        return a.t != b.t ? a.t < b.t : a.table < b.table;
    });

    Builder b;
    if (first) b.Seed(*first);
    b.Start();
    for (size_t e = 0; e < events.size(); ++e) {
        const Event& ev = events[e];
        if (ev.table == 0) {
            b.Input(input[ev.index]);
        } else if (ev.table == 2) {
            b.Ui(ui[ev.index]);
        } else {
            // The run of deltas one change wrote for one node: same time,
            // graph and node, in the order written.
            std::vector<const take::DeltaRow*> group{&deltas[ev.index]};
            while (e + 1 < events.size() && events[e + 1].table == 1) {
                const take::DeltaRow& next = deltas[events[e + 1].index];
                const take::DeltaRow& head = *group.front();
                const bool nodeChange = !std::holds_alternative<take::ActionNote>(head.body) &&
                                        !std::holds_alternative<take::WireSet>(head.body) &&
                                        !std::holds_alternative<take::NodeAdded>(head.body) &&
                                        !std::holds_alternative<take::NodeRemoved>(head.body);
                const bool sameChange = next.t == head.t && next.g == head.g && next.id == head.id;
                const bool joins = nodeChange && sameChange && !std::holds_alternative<take::NodeAdded>(next.body) &&
                                   !std::holds_alternative<take::NodeRemoved>(next.body);
                if (!joins) break;
                group.push_back(&next);
                ++e;
            }
            b.Deltas(group);
        }
    }
    // Each recording after the first on the played path, where it takes over.
    const auto& path = reader.Path();
    for (size_t i = 1; i < path.size(); ++i) {
        std::string started;
        for (const auto& r : reader.Recordings()) {
            if (r.id == path[i].recording) started = r.started;
        }
        b.RecordingStarts(path[i].shiftMs + path[i].fromMs, path[i].recording, started);
    }
    b.End(endMs);

    std::stable_sort(b.lines.begin(), b.lines.end(), [](const Builder::Line& x, const Builder::Line& y) { return x.t < y.t; });
    TakeTimeline out;
    std::string md = "# Take " + title + "\n\n";
    md += "Started " + startWallClock + ". Times are from Record. A range is one gesture or a run of changes.\n\n";
    md += "```\n";
    for (const auto& l : b.lines) {
        std::string text = l.text;
        if (l.kind == "params" && !l.keys.empty()) text += ": " + JoinKeys(l.keys);
        if (l.count > 1 && (l.kind == "params" || l.kind == "node" || l.kind == "scroll" || l.kind == "pinch")) {
            text += " (" + std::to_string(l.count) + " steps)";
        }
        std::string when = Clock(l.t);
        if (l.tEnd - l.t >= 50) when += "-" + Clock(l.tEnd);
        else when += std::string(Clock(l.t).size() + 1, ' ');
        md += when + "  " + text + "\n";

        if (l.t > endMs + 0.05 && l.kind != "take") continue;
        TakeTimelineLine line;
        line.t = l.t;
        line.tEnd = l.tEnd;
        line.kind = l.kind;
        line.text = l.kind == "params" && !l.keys.empty() ? l.text + ": " + JoinKeys(l.keys, 50) : l.text;
        line.count = l.count;
        out.lines.push_back(std::move(line));
    }
    md += "```\n";
    out.markdown = std::move(md);
    return out;
}

} // namespace magerie
