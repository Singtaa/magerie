#include "runtime/AgentRouter.h"
#include "os/Files.h"
#include "os/Process.h"

#include <algorithm>
#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <sstream>

namespace magerie {
namespace AgentRouter {

namespace {

bool EndsWith(const std::string& s, const std::string& tail) {
    return s.size() >= tail.size() && s.compare(s.size() - tail.size(), tail.size(), tail) == 0;
}

bool AllDigits(const std::string& s) {
    if (s.empty()) return false;
    for (char c : s) {
        if (!std::isdigit(static_cast<unsigned char>(c))) return false;
    }
    return true;
}

long long ToLongLong(const std::string& s) {
    return AllDigits(s) ? std::strtoll(s.c_str(), nullptr, 10) : 0;
}

std::string Join(const std::string& dir, const std::string& name) { return os::JoinPath(dir, name); }

// "%41" -> "A": the board name is written percent-encoded (spaces included).
std::string Unescape(const std::string& v) {
    std::string out;
    for (size_t i = 0; i < v.size(); ++i) {
        if (v[i] == '%' && i + 2 < v.size()) {
            const std::string hex = v.substr(i + 1, 2);
            char* end = nullptr;
            const long c = std::strtol(hex.c_str(), &end, 16);
            if (end == hex.c_str() + 2) { out += static_cast<char>(c); i += 2; continue; }
        }
        out += v[i];
    }
    return out;
}

// "window=w2 port=7897 focused=123 dirty=no board=Foo%20bar document=/a b/c.mage":
// document is last and runs to the end of the line.
Window ParseWindowLine(const std::string& value) {
    Window w;
    const std::string docKey = " document=";
    std::string head = value;
    if (size_t at = value.find(docKey); at != std::string::npos) {
        w.document = value.substr(at + docKey.size());
        head = value.substr(0, at);
    }
    std::istringstream words(head);
    std::string word;
    bool first = true;
    while (words >> word) {
        if (first) { w.id = word; first = false; continue; }
        const size_t eq = word.find('=');
        if (eq == std::string::npos) continue;
        const std::string k = word.substr(0, eq), v = word.substr(eq + 1);
        if (k == "port") w.port = static_cast<int>(ToLongLong(v));
        else if (k == "focused") w.focusedMs = ToLongLong(v);
        else if (k == "dirty") w.dirty = v == "yes";
        else if (k == "board") w.board = Unescape(v);
    }
    if (w.document.empty()) w.document = "untitled";
    return w;
}

std::string UrlOf(int port) {
    return "http://127.0.0.1:" + std::to_string(port) + "/mcp";
}

// A document's path, file name, or file name without .mage, against `spec`.
bool DocumentMatches(const std::string& document, const std::string& spec) {
    if (document == "untitled" || spec.empty()) return false;
    if (document == spec) return true;
    const size_t slash = document.find_last_of("/\\");
    const std::string base = slash == std::string::npos ? document : document.substr(slash + 1);
    if (base == spec) return true;
    return EndsWith(base, ".mage") && base.substr(0, base.size() - 5) == spec;
}

std::string Lower(const std::string& s) {
    std::string out = s;
    for (char& c : out) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    return out;
}

// The names a window answers to: its board name and its document's file name
// without .mage, lowercased ("" left out).
std::vector<std::string> NamesOf(const Target& t) {
    std::vector<std::string> names;
    if (!t.board.empty()) names.push_back(Lower(t.board));
    if (t.document != "untitled" && !t.document.empty()) {
        const size_t slash = t.document.find_last_of("/\\");
        std::string base = slash == std::string::npos ? t.document : t.document.substr(slash + 1);
        if (EndsWith(base, ".mage")) base = base.substr(0, base.size() - 5);
        if (!base.empty()) names.push_back(Lower(base));
    }
    return names;
}

// 3 = the whole name, 2 = it starts with spec, 1 = it holds spec, 0 = none.
int NameMatch(const Target& t, const std::string& spec) {
    const std::string want = Lower(spec);
    if (want.empty()) return 0;
    int best = 0;
    for (const std::string& n : NamesOf(t)) {
        if (n == want) return 3;
        if (n.compare(0, want.size(), want) == 0) best = std::max(best, 2);
        else if (n.find(want) != std::string::npos) best = std::max(best, 1);
    }
    return best;
}

std::string JsonString(const std::string& s) {
    std::string out = "\"";
    for (unsigned char c : s) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof buf, "\\u%04x", c);
                    out += buf;
                } else {
                    out += static_cast<char>(c);
                }
        }
    }
    return out + "\"";
}

// A home path shortened to ~ for the table: the agent reads fewer tokens.
std::string Short(const std::string& path) {
    const std::string h = os::HomeDir();
    if (!h.empty()) {
        if (path.size() > h.size() && path.compare(0, h.size(), h) == 0 && (path[h.size()] == '/' || path[h.size()] == '\\')) {
            return "~" + path.substr(h.size());
        }
    }
    return path;
}

std::string Line(const Target& t) {
    std::string s = (t.board.empty() ? std::string() : "\"" + t.board + "\"  ") + t.id + "  " + t.kind + "  " + Short(t.document);
    if (!t.name.empty() && t.id != t.name) s += "  name " + t.name;
    if (t.dirty) s += "  unsaved";
    if (t.frontmost) s += "  frontmost";
    if (t.yours) s += "  yours";
    return s;
}

std::string Candidates(const std::vector<const Target*>& list) {
    std::string s;
    for (const Target* t : list) s += "\n  " + Line(*t);
    return s;
}

std::string ServerOffMessage(const Instance& i) {
    if (i.behind) {
        return "Magerie (pid " + std::to_string(i.pid) + ") is running, but could not update its runtime file yet "
               "(another program may have it open). Run this again in a moment.";
    }
    return "Magerie (pid " + std::to_string(i.pid) + ") is running, but its Agent Server is off. "
           "Turn it on in Settings > Integrations > Agent Server, then run this again.";
}

} // namespace

const char* HowName(How how) {
    switch (how) {
        case How::Named: return "named";
        case How::Only: return "only";
        case How::Home: return "home";
        case How::FrontmostRead: return "frontmost-read";
        case How::Frontmost: return "frontmost";
    }
    return "named";
}

std::vector<Instance> ReadInstances(const std::string& runDir) {
    std::vector<Instance> out;
    if (runDir.empty()) return out;
    for (const std::string& name : os::ListFileNames(runDir)) {
        if (!EndsWith(name, ".info")) continue;
        std::string body;
        if (!os::ReadFileBytes(Join(runDir, name), body)) continue;
        // The pid the file says (the app names it <pid>.info, and the shell
        // CLI always read the field), else the one its name says.
        long pid = 0;
        const size_t at = body.rfind("pid=", 0) == 0 ? 0 : body.find("\npid=");
        if (at != std::string::npos) pid = std::strtol(body.c_str() + at + (at == 0 ? 4 : 5), nullptr, 10);
        const std::string digits = name.substr(0, name.size() - 5);
        if (pid <= 0 && AllDigits(digits)) pid = std::strtol(digits.c_str(), nullptr, 10);
        if (pid <= 0 || !os::IsOwnMagerieProcess(pid)) continue;
        Instance inst;
        inst.pid = pid;
        inst.kind = "window";
        int topPort = 0;
        std::string topDocument;
        std::string topUrl;
        bool topDirty = false;
        std::istringstream lines(body);
        std::string line;
        while (std::getline(lines, line)) {
            if (!line.empty() && line.back() == '\r') line.pop_back();
            const size_t eq = line.find('=');
            if (eq == std::string::npos) continue;
            const std::string k = line.substr(0, eq), v = line.substr(eq + 1);
            if (k == "kind") inst.kind = v;
            else if (k == "name") inst.name = v;
            else if (k == "version") inst.version = v;
            else if (k == "owner") inst.owner = v;
            else if (k == "agent") inst.agentWindow = v == "window";
            else if (k == "bin") inst.bin = v;
            else if (k == "log") inst.log = v;
            else if (k == "server") inst.serverOn = v == "on";
            else if (k == "shells") inst.shellsOnly = v == "on";
            else if (k == "started") inst.startedMs = ToLongLong(v);
            else if (k == "focused") inst.focusedMs = ToLongLong(v);
            else if (k == "port") topPort = static_cast<int>(ToLongLong(v));
            else if (k == "document") topDocument = v;
            else if (k == "url") topUrl = v;
            else if (k == "dirty") topDirty = v == "yes";
            else if (k == "window") inst.windows.push_back(ParseWindowLine(v));
        }
        // A file from a build before window= lines: one window, the top-level server.
        if (inst.windows.empty()) {
            Window w;
            w.port = inst.serverOn ? topPort : 0;
            w.focusedMs = inst.focusedMs;
            w.dirty = topDirty;
            w.document = topDocument.empty() ? "untitled" : topDocument;
            w.url = topUrl;
            inst.windows.push_back(w);
        }
        // The server is off: no window is reachable, whatever ports it names.
        if (!inst.serverOn) {
            for (Window& w : inst.windows) w.port = 0;
        }
        inst.behind = os::PathExists(Join(runDir, name + ".pending"));
        out.push_back(std::move(inst));
    }
    std::sort(out.begin(), out.end(), [](const Instance& a, const Instance& b) { return a.pid < b.pid; });
    return out;
}

std::vector<Target> TargetsOf(const std::vector<Instance>& instances, const std::string& session) {
    std::vector<Target> out;
    for (const Instance& i : instances) {
        for (const Window& w : i.windows) {
            if (w.port <= 0) continue;
            Target t;
            t.pid = i.pid;
            t.window = w.id;
            t.kind = i.kind;
            t.name = i.name;
            t.version = i.version;
            t.port = w.port;
            t.url = w.url.empty() ? UrlOf(w.port) : w.url;
            t.document = w.document;
            t.board = w.board;
            t.dirty = w.dirty;
            t.bin = i.bin;
            t.owner = i.owner;
            t.agentWindow = i.agentWindow;
            t.yours = !session.empty() && i.owner == session;
            if (i.kind == "headless" && !i.name.empty()) t.id = i.name;
            else if (i.windows.size() == 1 && i.kind == "headless") t.id = std::to_string(i.pid);
            else t.id = w.id.empty() ? std::to_string(i.pid) : std::to_string(i.pid) + "/" + w.id;
            out.push_back(std::move(t));
        }
    }
    // Frontmost: the person's window focused last; a headless one never is.
    long long best = -1;
    Target* front = nullptr;
    for (Target& t : out) {
        if (t.kind == "headless") continue;
        long long f = 0;
        for (const Instance& i : instances) {
            if (i.pid != t.pid) continue;
            for (const Window& w : i.windows) {
                if (w.id == t.window) f = w.focusedMs > 0 ? w.focusedMs : i.startedMs;
            }
        }
        if (f > best) { best = f; front = &t; }
    }
    if (front) front->frontmost = true;
    std::stable_sort(out.begin(), out.end(), [](const Target& a, const Target& b) {
        if (a.frontmost != b.frontmost) return a.frontmost;
        if (a.pid != b.pid) return a.pid < b.pid;
        return a.window.size() != b.window.size() ? a.window.size() < b.window.size() : a.window < b.window;
    });
    return out;
}

Resolved Resolve(const std::vector<Instance>& instances, const std::string& spec, const Home& home, const std::string& session) {
    Resolved r;
    const std::vector<Target> targets = TargetsOf(instances, session);
    r.open = targets.size();
    auto found = [&](const Target& t, How how) {
        r.target = t;
        r.how = how;
        return r;
    };
    auto fail = [&](int code, std::string why) {
        r.exitCode = code;
        r.error = std::move(why);
        return r;
    };

    if (spec.empty()) {
        // A Terminal node's shell: its own window, at its live port.
        if (home.pid > 0) {
            for (const Instance& i : instances) {
                if (i.pid != home.pid) continue;
                for (const Target& t : targets) {
                    if (t.pid == home.pid && (home.window.empty() || t.window == home.window || t.window.empty())) return found(t, How::Home);
                }
                // Shell-only (the switch is off, a Terminal node keeps a server
                // up for its own shells): the URL it was spawned with.
                if (i.shellsOnly && !home.url.empty()) {
                    Target t;
                    t.id = home.window.empty() ? std::to_string(i.pid) : std::to_string(i.pid) + "/" + home.window;
                    t.pid = i.pid;
                    t.window = home.window;
                    t.kind = i.kind;
                    t.url = home.url;
                    t.bin = i.bin;
                    t.version = i.version;
                    for (const Window& w : i.windows) {
                        if (w.id == home.window) { t.document = w.document; t.dirty = w.dirty; }
                    }
                    return found(t, How::Home);
                }
                return fail(3, ServerOffMessage(i));
            }
            // The app that spawned this shell is gone or wrote no file (an
            // older build): the URL it was spawned with, if any.
            if (!home.url.empty()) {
                Target t;
                t.id = std::to_string(home.pid);
                t.pid = home.pid;
                t.window = home.window;
                t.url = home.url;
                return found(t, How::Home);
            }
        }
        // A URL with no pid (an MCP client set up by hand, `magerie env`):
        // that server, as the shell was told.
        if (home.pid <= 0 && !home.url.empty()) {
            Target t;
            t.id = home.url;
            t.url = home.url;
            return found(t, How::Home);
        }
        if (targets.empty()) {
            for (const Instance& i : instances) return fail(3, ServerOffMessage(i));
            return fail(3, "Magerie is not running. Start Magerie, then run this again.");
        }
        if (targets.size() == 1) return found(targets.front(), How::Only);
        // Several: a read takes the frontmost window (the app refuses a
        // change). Only headless ones running: there is no frontmost.
        for (const Target& t : targets) {
            if (t.frontmost) return found(t, How::FrontmostRead);
        }
        std::vector<const Target*> all;
        for (const Target& t : targets) all.push_back(&t);
        return fail(4, std::to_string(targets.size()) + " headless Magerie instances are running. Name one with --target:" + Candidates(all));
    }

    if (spec == "frontmost") {
        for (const Target& t : targets) {
            if (t.frontmost) return found(t, How::Frontmost);
        }
        return fail(3, "No Magerie window is open (frontmost names the person's window focused last; a headless one never is).");
    }

    std::vector<const Target*> hits;
    auto addHit = [&](const Target& t) {
        if (std::find(hits.begin(), hits.end(), &t) == hits.end()) hits.push_back(&t);
    };
    const size_t slash = spec.find('/');
    if (AllDigits(spec)) {
        for (const Target& t : targets) {
            if (std::to_string(t.pid) == spec) addHit(t);
        }
    } else if (slash != std::string::npos && AllDigits(spec.substr(0, slash))) {
        for (const Target& t : targets) {
            if (std::to_string(t.pid) == spec.substr(0, slash) && t.window == spec.substr(slash + 1)) addHit(t);
        }
    } else {
        for (const Target& t : targets) {
            if (t.id == spec || (!t.name.empty() && t.name == spec)) addHit(t);
        }
        if (hits.empty()) {
            for (const Target& t : targets) {
                if (DocumentMatches(t.document, spec)) addHit(t);
            }
            // A board named the same as that file is a second answer, not a
            // lesser one: the person sees two "Foobar" pills, so the call is
            // refused with both, never sent to the saved one (14 Nov, the
            // acceptance test on the PC: Foobar.mage beside a board renamed
            // Foobar took the picture).
            if (!hits.empty()) {
                for (const Target& t : targets) {
                    if (!t.board.empty() && Lower(t.board) == Lower(spec)) addHit(t);
                }
            }
        }
        // A name: the board's or the document's, exact before prefix before part.
        for (int level = 3; hits.empty() && level >= 1; --level) {
            for (const Target& t : targets) {
                if (NameMatch(t, spec) == level) addHit(t);
            }
        }
    }
    if (hits.size() == 1) return found(*hits.front(), How::Named);
    if (hits.size() > 1) {
        return fail(4, "--target " + spec + " matches " + std::to_string(hits.size()) + " windows. Name one:" + Candidates(hits));
    }
    // Nothing reachable matches: a process that does, with its server off,
    // says so; else the list.
    for (const Instance& i : instances) {
        const bool pidMatch = AllDigits(spec.substr(0, slash)) && std::to_string(i.pid) == spec.substr(0, slash);
        if (pidMatch || (!i.name.empty() && i.name == spec)) {
            if (!i.serverOn) return fail(3, ServerOffMessage(i));
            return fail(3, "Magerie (pid " + std::to_string(i.pid) + ") has no window " + spec + " open.");
        }
    }
    std::vector<const Target*> all;
    for (const Target& t : targets) all.push_back(&t);
    if (all.empty()) return fail(3, "No running Magerie matches --target " + spec + ", and none is running.");
    return fail(3, "No running Magerie matches --target " + spec + ". Open now:" + Candidates(all));
}

std::string FormatList(const std::vector<Instance>& instances, const std::string& session, bool json) {
    const std::vector<Target> targets = TargetsOf(instances, session);
    std::string out;
    if (json) {
        out = "[";
        bool first = true;
        for (const Target& t : targets) {
            out += first ? "\n" : ",\n";
            first = false;
            out += "  {\"target\":" + JsonString(t.id) + ",\"pid\":" + std::to_string(t.pid) +
                   ",\"window\":" + JsonString(t.window) + ",\"kind\":" + JsonString(t.kind) + (t.agentWindow ? ",\"agent\":\"window\"" : "") +
                   ",\"name\":" + JsonString(t.name) + ",\"board\":" + JsonString(t.board) +
                   ",\"host\":\"local\",\"document\":" + JsonString(t.document) +
                   ",\"dirty\":" + (t.dirty ? "true" : "false") + ",\"frontmost\":" + (t.frontmost ? "true" : "false") +
                   ",\"yours\":" + (t.yours ? "true" : "false") + ",\"version\":" + JsonString(t.version) +
                   ",\"port\":" + std::to_string(t.port) + "}";
        }
        for (const Instance& i : instances) {
            if (i.serverOn) continue;
            out += first ? "\n" : ",\n";
            first = false;
            out += "  {\"target\":null,\"pid\":" + std::to_string(i.pid) + ",\"kind\":" + JsonString(i.kind) +
                   ",\"server\":\"off\",\"version\":" + JsonString(i.version) + "}";
        }
        out += first ? "]" : "\n]";
        return out;
    }
    if (targets.empty() && instances.empty()) return "No Magerie is running.";
    for (const Target& t : targets) out += Line(t) + "\n";
    for (const Instance& i : instances) {
        if (!i.serverOn) out += "pid " + std::to_string(i.pid) + "  " + i.kind + "  Agent Server off" + (i.behind ? " (runtime file behind)" : "") + "\n";
    }
    if (!out.empty() && out.back() == '\n') out.pop_back();
    return out;
}

namespace {

// A word the shells take as one argument; else in double quotes.
std::string ShellWord(const std::string& s) {
    bool plain = !s.empty();
    for (unsigned char c : s) {
        if (!(std::isalnum(c) || c == '.' || c == '_' || c == '-' || c == '/' || c == '\\' || c == ':')) plain = false;
    }
    return plain ? s : "\"" + s + "\"";
}

} // namespace

std::string OffBoardNote(const std::vector<Instance>& instances, long self, const std::string& script, int exitCode) {
    if (exitCode != 0 && exitCode != 22) return {};
    std::vector<Instance> open;
    size_t boards = 0;
    for (const Instance& i : instances) {
        if ((i.kind != "window" && i.kind != "headless") || i.pid == self) continue;
        boards += i.windows.empty() ? 1 : i.windows.size();
        open.push_back(i);
    }
    if (open.empty()) return {};
    const std::vector<Target> reachable = TargetsOf(open, "");
    auto nameOf = [](const Target& t) { return t.board.empty() ? t.id : t.board; };
    if (exitCode == 22) {
        std::string note = std::string("Ran on a new empty board, not the ") + (boards > 1 ? "ones" : "one") + " you have open";
        if (reachable.empty()) return note + ". Turn on Settings > Integrations > Agent Server, then add --target <board>.";
        note += " (";
        for (size_t n = 0; n < reachable.size(); n++) note += (n ? ", \"" : "\"") + nameOf(reachable[n]) + "\"";
        note += "). Add --target ";
        return note + (reachable.size() == 1 ? ShellWord(nameOf(reachable.front())) : std::string("<board>")) + ", or use the board verbs.";
    }
    const std::string run = " run " + ShellWord(script);
    std::string note = std::string("Built in a separate Magerie. Your open board") + (boards > 1 ? "s" : "") + " did not change. ";
    if (reachable.empty()) {
        return note + "To build on it, turn on Settings > Integrations > Agent Server, then: magerie --target <board>" + run;
    }
    if (reachable.size() == 1) {
        const Target& t = reachable.front();
        return note + "To build on it: magerie --target " + ShellWord(nameOf(t)) + run;
    }
    return note + "To build on one: magerie --target <board>" + run + " (magerie list names them)";
}

std::string FormatResolved(const Resolved& r) {
    const Target& t = r.target;
    std::string out;
    out += "url=" + t.url + "\n";
    out += "target=" + t.id + "\n";
    out += "pid=" + std::to_string(t.pid) + "\n";
    out += "window=" + t.window + "\n";
    out += "kind=" + t.kind + "\n";
    // A window a session started: stop's flags answer its unsaved changes.
    out += std::string("agent=") + (t.agentWindow ? "window" : "") + "\n";
    out += "document=" + t.document + "\n";
    out += "bin=" + t.bin + "\n";
    out += std::string("how=") + HowName(r.how) + "\n";
    out += "open=" + std::to_string(r.open) + "\n";
    return out;
}

} // namespace AgentRouter
} // namespace magerie
