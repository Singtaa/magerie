#include "codexconfig/CodexConfig.h"

#include "fs/FileSystem.h"
#include "os/Files.h"
#include "os/Process.h"

#define TOML_EXCEPTIONS 0
#define TOML_ENABLE_FORMATTERS 0
#include "codexconfig/tomlplusplus/toml.hpp"

#include <algorithm>
#include <cstdlib>
#include <optional>
#include <regex>
#include <set>
#include <string_view>
#include <variant>
#include <vector>

namespace magerie::codexconfig {

namespace {

constexpr std::string_view kBom = "\xEF\xBB\xBF";

// TOML basic string: backslash and double quote escaped (no control
// characters reach here: a URL and a path).
std::string BasicString(const std::string& s) {
    std::string out = "\"";
    for (char c : s) {
        if (c == '\\' || c == '"') out += '\\';
        out += c;
    }
    return out + "\"";
}

std::vector<std::string> SplitLines(const std::string& text) {
    std::vector<std::string> lines;
    size_t start = 0;
    for (;;) {
        size_t nl = text.find('\n', start);
        if (nl == std::string::npos) { lines.push_back(text.substr(start)); break; }
        lines.push_back(text.substr(start, nl - start));
        start = nl + 1;
    }
    return lines;  // a text ending in '\n' ends with ""
}

std::string JoinLines(const std::vector<std::string>& lines) {
    std::string out;
    for (size_t i = 0; i < lines.size(); ++i) {
        if (i) out += '\n';
        out += lines[i];
    }
    return out;
}

// Blank, or only a comment (a line of a multi-line string never asks).
bool BlankOrComment(const std::string& line) {
    size_t i = line.find_first_not_of(" \t\r");
    return i == std::string::npos || line[i] == '#';
}

bool Blank(const std::string& line) {
    return line.find_first_not_of(" \t\r") == std::string::npos;
}

// The character at a parse position (1-based line and column), or 0.
char CharAt(const std::vector<std::string>& lines, const toml::source_position& p) {
    if (p.line == 0 || p.line > lines.size()) return 0;
    const std::string& l = lines[p.line - 1];
    return p.column >= 1 && p.column <= l.size() ? l[p.column - 1] : 0;
}

// The lines (0-based) the magerie entry takes: each [..] header of its
// tables, and every value's lines, from its key to its end (a multi-line
// string or array included). Dotted keys, inline tables and arrays are
// values here; tables defined by a header are walked.
void CollectLines(const toml::node& node, const std::vector<std::string>& lines, std::set<size_t>& out) {
    const auto& src = node.source();
    if (const toml::table* t = node.as_table(); t && !t->is_inline()) {
        if (CharAt(lines, src.begin) == '[') out.insert(src.begin.line - 1);
        for (auto&& [key, value] : *t) {
            // A key's own line: a dotted-key table starts at its key.
            if (key.source().begin.line > 0) out.insert(key.source().begin.line - 1);
            CollectLines(value, lines, out);
        }
        return;
    }
    if (const toml::array* a = node.as_array(); a && a->is_array_of_tables()) {
        bool headed = false;
        for (auto&& element : *a) {
            if (CharAt(lines, element.source().begin) == '[') headed = true;
            CollectLines(element, lines, out);
        }
        if (headed) return;
    }
    if (src.begin.line == 0) return;
    size_t last = std::max(src.begin.line, src.end.line);
    for (size_t l = src.begin.line; l <= last; ++l) out.insert(l - 1);
}

// The magerie table Magerie writes: a loopback URL on /mcp and exactly
// Magerie's own helper command (`ownHelper`). Anything else in that name is
// someone else's, even another loopback server with a helper of its own
// (Codex review high 4): nothing of Magerie's changes an entry it cannot
// prove it wrote.
bool IsOurs(const toml::table& t, const std::string& ownHelper) {
    const auto url = t["url"].value<std::string>();
    const auto helper = t["http_headers_helper"].value<std::string>();
    static const std::regex loopback(R"(^http://127\.0\.0\.1:[0-9]{1,5}/mcp$)");
    return url && helper && std::regex_match(*url, loopback) && *helper == ownHelper;
}

// The magerie table less the two values Magerie writes: what the person
// added to it (low 11), which an edit must leave as it was. Empty for none.
toml::table PersonsPart(const toml::node* magerie) {
    toml::table rest;
    if (const toml::table* t = magerie ? magerie->as_table() : nullptr) {
        rest = *t;
        rest.erase("url");
        rest.erase("http_headers_helper");
    }
    return rest;
}

// What follows a node on its last line (spaces and a comment, re-review
// low 11), without the line's '\r': kept when the value changes, and the
// person's when it holds a comment. toml++ counts columns in code points.
std::string After(const std::vector<std::string>& lines, const toml::source_region& at) {
    if (at.end.line == 0 || at.end.line > lines.size()) return "";
    std::string line = lines[at.end.line - 1];
    if (!line.empty() && line.back() == '\r') line.pop_back();
    size_t byte = 0;
    for (toml::source_index cp = 1; byte < line.size() && cp < at.end.column; ++cp) {
        ++byte;
        while (byte < line.size() && (static_cast<unsigned char>(line[byte]) & 0xC0) == 0x80) ++byte;
    }
    return line.substr(byte);
}

// Magerie's table holds a comment of the person's (round 3): after its
// header or a value, or on a line of its own between them. Magerie writes
// none, so a Disconnect would take theirs.
bool HoldsComment(const toml::table& t, const std::vector<std::string>& lines) {
    if (After(lines, t.source()).find('#') != std::string::npos) return true;
    std::set<size_t> ours = {t.source().begin.line};
    size_t last = t.source().begin.line;
    for (auto&& [key, value] : t) {
        if (After(lines, value.source()).find('#') != std::string::npos) return true;
        for (size_t l = key.source().begin.line; l <= value.source().end.line; ++l) ours.insert(l);
        last = std::max<size_t>(last, value.source().end.line);
    }
    for (size_t l = t.source().begin.line + 1; l < last; ++l) {
        if (!ours.count(l) && !Blank(lines[l - 1])) return true;
    }
    return false;
}

// What a foreign entry is, for the card.
std::string Describe(const toml::node& n) {
    const toml::table* t = n.as_table();
    if (!t) return "mcp_servers.magerie is not a table";
    if (auto url = (*t)["url"].value<std::string>()) return "mcp_servers.magerie points at " + *url;
    if (auto cmd = (*t)["command"].value<std::string>()) return "mcp_servers.magerie runs " + *cmd;
    return "mcp_servers.magerie is set";
}

// The config without Magerie's entry, for the before / after compare: an
// mcp_servers left empty goes too (our header alone may have made it).
toml::table WithoutOurs(const toml::table& root) {
    toml::table copy = root;
    if (toml::table* servers = copy["mcp_servers"].as_table()) {
        servers->erase("magerie");
        if (servers->empty()) copy.erase("mcp_servers");
    }
    return copy;
}

std::string ParseError(const toml::parse_error& e) {
    const auto& at = e.source().begin;
    return "line " + std::to_string(at.line) + ", column " + std::to_string(at.column) + ": "
        + std::string(e.description());
}

} // namespace

const char* StateCode(State state) {
    switch (state) {
        case State::Written: return "written";
        case State::Unchanged: return "unchanged";
        case State::Kept: return "kept";
        case State::Removed: return "removed";
        case State::NotThere: return "not-there";
        case State::NoCodex: return "no-codex";
        case State::Unparseable: return "unparseable";
        case State::Foreign: return "foreign";
        case State::Theirs: return "theirs";
        case State::Failed: return "failed";
    }
    return "failed";
}

Edit EditConfig(const std::string& original, const Entry* entry, const std::string& ownHelper,
                const std::function<bool(const std::string& url)>& servedElsewhere) {
    Edit edit;
    const bool bom = std::string_view(original).substr(0, kBom.size()) == kBom;
    const std::string text = bom ? original.substr(kBom.size()) : original;
    const std::string eol = text.find("\r\n") != std::string::npos ? "\r\n" : "\n";
    const bool finalNewline = !text.empty() && text.back() == '\n';

    toml::parse_result before = toml::parse(text);
    if (!before) {
        edit.state = State::Unparseable;
        edit.detail = ParseError(before.error());
        return edit;
    }
    const toml::table& root = before.table();
    std::vector<std::string> lines = SplitLines(text);

    const toml::node* existing = root.at_path("mcp_servers.magerie").node();
    std::set<size_t> span;
    if (existing) {
        const toml::table* t = existing->as_table();
        const bool headed = t && !t->is_inline() && CharAt(lines, t->source().begin) == '[';
        if (!headed || !IsOurs(*t, ownHelper)) {
            edit.state = State::Foreign;
            edit.detail = headed ? Describe(*existing) : Describe(*existing) + " (written as an inline table or dotted keys)";
            return edit;
        }
        if (entry && (*t)["url"].value<std::string>() == entry->url
            && (*t)["http_headers_helper"].value<std::string>() == entry->helper) {
            edit.state = State::Unchanged;
            return edit;
        }
        const std::string theirs = (*t)["url"].value<std::string>().value_or("");
        if (servedElsewhere && servedElsewhere(theirs)) {
            edit.state = State::Kept;
            edit.detail = "Codex is connected to your other Magerie (" + theirs + ").";
            return edit;
        }
        // Keys the person added to the table are theirs: a Disconnect that
        // took the table would take them too (low 11), and one that took
        // only Magerie's two would leave Codex a server with no url. The
        // table stays, and the card says why.
        if (!entry) {
            const toml::table persons = PersonsPart(existing);
            if (!persons.empty()) {
                std::string keys;
                for (auto&& [key, value] : persons) keys += (keys.empty() ? "" : ", ") + std::string(key.str());
                edit.state = State::Theirs;
                edit.detail = "mcp_servers.magerie holds keys of yours (" + keys
                    + "), so Magerie leaves the table. Take it out of config.toml yourself to disconnect Codex.";
                return edit;
            }
            if (HoldsComment(*t, lines)) {
                edit.state = State::Theirs;
                edit.detail = "mcp_servers.magerie holds a comment of yours, so Magerie leaves the table. "
                    "Take it out of config.toml yourself to disconnect Codex.";
                return edit;
            }
        }
        CollectLines(*existing, lines, span);
        // Comment and blank lines between two of ours are the table's too.
        if (!span.empty()) {
            std::set<size_t> filled = span;
            for (auto it = span.begin(); std::next(it) != span.end(); ++it) {
                size_t a = *it, b = *std::next(it);
                bool gap = true;
                for (size_t l = a + 1; l < b; ++l) gap = gap && BlankOrComment(lines[l]);
                if (gap) for (size_t l = a + 1; l < b; ++l) filled.insert(l);
            }
            span = std::move(filled);
        }
    } else if (!entry) {
        edit.state = State::NotThere;
        return edit;
    }

    std::vector<std::string> table;
    if (entry) {
        const std::string cr = eol == "\r\n" ? "\r" : "";
        table = {"[mcp_servers.magerie]" + cr,
                 "url = " + BasicString(entry->url) + cr,
                 "http_headers_helper = " + BasicString(entry->helper) + cr};
    }

    // Connect over Magerie's own table: only its two values are rewritten,
    // where they stand, each on one line now (one written over lines too);
    // the person's keys, comments, and the text after each value stay
    // (low 11, round 3).
    std::vector<std::string> out;
    struct Value { size_t first = 0, last = 0; std::string after; };
    std::optional<Value> url, helper;
    if (entry && existing) {
        for (auto&& [key, value] : *existing->as_table()) {
            if (key.source().begin.line == 0 || value.source().end.line == 0) continue;
            const Value v{key.source().begin.line - 1, value.source().end.line - 1, After(lines, value.source())};
            if (key.str() == "url") url = v;
            if (key.str() == "http_headers_helper") helper = v;
        }
    }
    if (url && helper) {
        auto line = [&](const Value& v, const char* key, const std::string& value) {
            const std::string& was = lines[v.first];
            const size_t indent = std::min(was.find_first_not_of(" \t"), was.size());
            const bool cr = !lines[v.last].empty() && lines[v.last].back() == '\r';
            return was.substr(0, indent) + key + " = " + BasicString(value) + v.after + (cr ? "\r" : "");
        };
        for (size_t l = 0; l < lines.size(); ++l) {
            if (l == url->first) out.push_back(line(*url, "url", entry->url));
            else if (l == helper->first) out.push_back(line(*helper, "http_headers_helper", entry->helper));
            else if ((l > url->first && l <= url->last) || (l > helper->first && l <= helper->last)) continue;
            else out.push_back(lines[l]);
        }
    } else if (!span.empty()) {
        const size_t first = *span.begin(), last = *span.rbegin();
        bool tail = true;
        for (size_t l = last + 1; l < lines.size(); ++l) tail = tail && Blank(lines[l]);
        for (size_t l = 0; l < lines.size(); ++l) {
            if (l == first) out.insert(out.end(), table.begin(), table.end());
            if (span.count(l)) continue;
            if (tail && l > last) continue;  // blank lines after a table at the end
            out.push_back(lines[l]);
        }
        if (!entry) {
            if (tail) {
                // The table ended the file: the one blank line Connect put
                // before it goes too, and the file ends as it did; blank
                // lines that were the person's stay (low 11).
                if (!out.empty() && Blank(out.back())) out.pop_back();
                if (finalNewline && !out.empty()) out.push_back("");
            } else if (first > 0 && first < out.size() && Blank(out[first - 1]) && Blank(out[first])) {
                out.erase(out.begin() + static_cast<long>(first));  // no double blank where it was
            }
        } else if (tail && finalNewline) {
            out.push_back("");
        }
    } else {
        // Appended at the end, one blank line before it.
        out = lines;
        if (finalNewline) out.pop_back();
        if (text.empty()) {
            out = table;
            out.push_back("");  // a new table ends its line
        } else {
            // The last line had no line ending; in a CRLF file it gets its '\r'.
            if (!finalNewline && eol == "\r\n") out.back() += "\r";
            // Always one blank line of Magerie's, even after the person's own
            // blank lines: Disconnect takes exactly one back (low 11).
            out.push_back(eol == "\r\n" ? "\r" : "");
            out.insert(out.end(), table.begin(), table.end());
            if (finalNewline) out.push_back("");
        }
    }
    // A file without a final line ending keeps none: in a CRLF file the
    // last line's '\r' goes too, or it would end in a bare CR.
    if (!finalNewline && !out.empty() && !out.back().empty() && out.back().back() == '\r') out.back().pop_back();
    std::string next = JoinLines(out);
    if (!entry && std::all_of(out.begin(), out.end(), [](const std::string& l) { return Blank(l); })) next.clear();

    // The after-parse: the new text is TOML, Magerie's entry is what was
    // meant, and every other key reads as before.
    toml::parse_result after = toml::parse(next);
    if (!after) {
        edit.state = State::Failed;
        edit.detail = "The edit would not parse (" + ParseError(after.error()) + "). Nothing written.";
        return edit;
    }
    const toml::node* mine = after.table().at_path("mcp_servers.magerie").node();
    bool meant = entry
        ? mine && mine->as_table()
            && (*mine->as_table())["url"].value<std::string>() == entry->url
            && (*mine->as_table())["http_headers_helper"].value<std::string>() == entry->helper
            && PersonsPart(mine) == PersonsPart(existing)
        : mine == nullptr;
    if (!meant || WithoutOurs(after.table()) != WithoutOurs(root)) {
        edit.state = State::Failed;
        edit.detail = "The edit would change more than the magerie table. Nothing written.";
        return edit;
    }
    edit.state = entry ? State::Written : State::Removed;
    edit.text = bom ? std::string(kBom) + next : next;
    return edit;
}

std::string DefaultCodexDir() {
    if (const std::string home = os::GetEnv("CODEX_HOME"); !home.empty()) return home;
    const std::string home = os::HomeDir();
    return home.empty() ? "" : os::JoinPath(home, ".codex");
}

std::string HelperCommand(const std::string& helperPath, bool windows) {
    if (windows) return "\"" + helperPath + "\"";
    std::string out = "'";
    for (char c : helperPath) {
        if (c == '\'') out += "'\\''";
        else out += c;
    }
    return out + "'";
}

namespace {

std::string g_raceForTests;

// Read, edit, then write only while the file still holds what was read
// (high 2): Codex or the person may write it meanwhile, and their edit must
// not be lost. A change in between redoes the edit on the new text.
Outcome Apply(const std::string& codexDir, const Entry* entry, const std::string& ownHelper,
              const std::function<bool(const std::string& url)>& servedElsewhere) {
    Outcome outcome;
    IFileSystem& fs = GetFileSystem();
    if (codexDir.empty() || !fs.Exists(codexDir)) {
        outcome.state = State::NoCodex;
        outcome.detail = "No Codex folder at " + (codexDir.empty() ? std::string("~/.codex") : codexDir) + ".";
        return outcome;
    }
    outcome.path = fs.Join({codexDir, "config.toml"});
    for (int attempt = 0; attempt < 5; ++attempt) {
        FileSnapshot before;
        if (fs.Exists(outcome.path)) {
            auto read = fs.ReadFile(outcome.path);
            if (auto* err = std::get_if<FSError>(&read)) {
                outcome.state = State::Failed;
                outcome.detail = "Could not read " + outcome.path + ": " + err->message;
                return outcome;
            }
            before.existed = true;
            before.content = std::get<std::string>(std::move(read));
        } else if (!entry) {
            outcome.state = State::NotThere;
            return outcome;
        }
        Edit edit = EditConfig(before.content, entry, ownHelper, servedElsewhere);
        outcome.state = edit.state;
        outcome.detail = edit.detail;
        if (edit.state != State::Written && edit.state != State::Removed) return outcome;
        if (!g_raceForTests.empty()) {
            fs.WriteFile(outcome.path, before.content + g_raceForTests);
            g_raceForTests.clear();
        }
        auto wrote = fs.UpdateFileIfUnchanged(outcome.path, edit.text, before);
        if (auto* err = std::get_if<FSError>(&wrote)) {
            outcome.state = State::Failed;
            outcome.detail = "Could not write " + outcome.path + ": " + err->message;
            return outcome;
        }
        if (std::get<bool>(wrote)) return outcome;
    }
    outcome.state = State::Failed;
    outcome.detail = outcome.path + " kept changing while Magerie wrote it. Nothing written.";
    return outcome;
}

} // namespace

Outcome Connect(const std::string& codexDir, const Entry& entry) {
    return Apply(codexDir, &entry, entry.helper, entry.servedElsewhere);
}
Outcome Disconnect(const std::string& codexDir, const std::string& ownHelper,
                   const std::function<bool(const std::string& url)>& servedElsewhere) {
    return Apply(codexDir, nullptr, ownHelper, servedElsewhere);
}

void SetRaceForTests(const std::string& text) {
    g_raceForTests = text;
}

} // namespace magerie::codexconfig
