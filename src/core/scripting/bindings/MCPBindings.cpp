#include "scripting/bindings/MCPBindings.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "app/App.h"
#include "runtime/AgentRuntimeFile.h"
#include "os/Process.h"
#include "os/Files.h"
#include "os/CommandPath.h"
#include "runtime/AgentShellToken.h"
#include "runtime/AppDataDir.h"
#include "runtime/TestConfig.h"
#include "runtime/TestTempDir.h"
#include "fs/FileSystem.h"
#include "http/HTTPServer.h"
#include "power/UserActivity.h"
#include "os/Spawn.h"
#include "os/WinString.h"
#include "os/Socket.h"
#include "scripting/JSCallSafe.h"
#include "scripting/HeldCallback.h"
#include "codexconfig/CodexConfig.h"
#include "json/Json.h"

#include <atomic>
#include <mutex>
#include <memory>
#include <cstdlib>
#include <functional>
#include <optional>
#include <regex>
#include <string>
#include <vector>

namespace magerie {

namespace {

// Outcome of the Claude Code registration worker (crosses the TaskQueue
// worker -> main-thread boundary as plain data).
struct ClaudeRegisterOutcome {
    bool ok = false;
    // registered | removed | not-there | kept | foreign | unreadable |
    // cli-not-found | add-failed | remove-failed | spawn-failed
    std::string code;
    std::string detail;  // stderr/stdout tail for the Settings status row
    std::string cliPath;
};

std::string TrimWhitespace(const std::string& s) {
    size_t b = s.find_first_not_of(" \t\r\n");
    if (b == std::string::npos) return "";
    size_t e = s.find_last_not_of(" \t\r\n");
    return s.substr(b, e - b + 1);
}

// A fixture profile for the CLI lookup and the auth helper path, set by
// _setClaudeRootsForTests: the profile (HOME), %APPDATA% and the agent dir
// the process's environment would give. With one set only candidates under it
// count and the PATH probe is skipped, so a test never registers with this
// machine's real claude. JS thread only: the binding hands the worker a copy.
struct ClaudeRoots {
    std::string home;
    std::string appData;
    std::string agentDir;
};
std::optional<ClaudeRoots> g_claudeRootsForTests;

// Under --test, the profile the agents' configs are read and written under
// when no test set one: this process's own, empty, so no claude CLI is found
// and Codex is not installed. A suite once registered its short-lived server
// and a helper in its temp folder with the person's Claude Code and Codex,
// through a test whose teardown cleared its fixture with a Connect switch
// still on. Never the person's profile from a test process,
// whatever a test forgets; scripts/home-entries.mjs is the guard that goes red.
std::string ScratchAgentProfile() {
    return GetFileSystem().Join({TestTempDir::ForProcess(), "agent-profile"});
}

std::optional<ClaudeRoots> ClaudeRootsNow() {
    if (g_claudeRootsForTests || !g_testConfig.testMode) return g_claudeRootsForTests;
    IFileSystem& fs = GetFileSystem();
    const std::string home = ScratchAgentProfile();
    return ClaudeRoots{home, fs.Join({home, "AppData"}), AppData::AgentDir(fs)};
}

// Magerie's auth helper in the agent dir, the one both agents' entries run:
// a .cmd on Windows, a POSIX shell script elsewhere.
struct AuthHelper {
    std::string path;
    bool windows = false;
};

AuthHelper AuthHelperIn(IFileSystem& fs, const std::string& agentDir) {
#ifdef _WIN32
    return {fs.Join({agentDir, "mcp-auth-helper.cmd"}), true};
#else
    return {fs.Join({agentDir, "mcp-auth-helper.sh"}), false};
#endif
}

// Locate the `claude` CLI: fixed install locations first, then the PATH (covers
// nvm / volta / npm-prefix installs): a login shell's on the Mac, %PATH% x
// %PATHEXT% on Windows (os::FindOnPath). Empty = not found.
std::string ResolveClaudeCLI(const std::optional<ClaudeRoots>& fixture) {
#ifdef _WIN32
    // The wide environment: getenv's is ANSI, and a profile name outside the
    // code page comes back as '?'.
    const wchar_t* profile = _wgetenv(L"USERPROFILE");
    const wchar_t* appdata = _wgetenv(L"APPDATA");
    const std::string h = fixture ? fixture->home : (profile ? os::WideToUtf8(profile) : "");
    const std::string appData = fixture ? fixture->appData : (appdata ? os::WideToUtf8(appdata) : "");
    const std::string candidates[] = {
        h + "\\.claude\\local\\claude.exe",
        h + "\\.claude\\local\\claude.cmd",
        appData + "\\npm\\claude.cmd",
    };
    for (const auto& c : candidates) {
        if (c.size() > 15 && os::IsExecutableFile(c)) return c;
    }
    if (!fixture) return os::FindOnPath("claude");
#else
    const char* home = getenv("HOME");
    const std::string h = fixture ? fixture->home : (home ? home : "");
    const std::string candidates[] = {
        h + "/.claude/local/claude",
        "/opt/homebrew/bin/claude",
        "/usr/local/bin/claude",
        h + "/.local/bin/claude",
        h + "/bin/claude",
    };
    for (const auto& c : candidates) {
        if (fixture && c.rfind(h + "/", 0) != 0) continue;
        if (c.size() > 8 && os::IsExecutableFile(c)) return c;
    }
    if (fixture) return "";
    const char* shell = getenv("SHELL");
    os::ProcessResult r = os::RunProcess(shell && *shell ? shell : "/bin/sh",
                                 {"-lc", "command -v claude"}, 8000);
    if (r.ran && r.status == 0) {
        std::string first = TrimWhitespace(r.out.substr(0, r.out.find('\n')));
        if (!first.empty() && os::IsExecutableFile(first)) return first;
    }
#endif
    return "";
}

// The environment the `claude` CLI runs in. Under a fixture profile, its home
// and no CLAUDE_CONFIG_DIR, so the CLI reads and writes the fixture's
// .claude.json and never the person's (Codex review medium 10).
// Both home variables on every OS: each OS reads its own, and the other is
// harmless in a fixture's child.
std::vector<os::EnvChange> ClaudeEnv(const std::optional<ClaudeRoots>& fixture) {
    if (!fixture) return {};
    return {{"HOME", fixture->home}, {"USERPROFILE", fixture->home}, {"CLAUDE_CONFIG_DIR", std::nullopt}};
}

// The .claude.json the CLI keeps its user-scope servers in:
// $CLAUDE_CONFIG_DIR/.claude.json when set, else the home folder's.
std::string ClaudeConfigPath(IFileSystem& fs, const std::optional<ClaudeRoots>& fixture) {
    if (fixture) return fs.Join({fixture->home, ".claude.json"});
    if (const std::string dir = os::GetEnv("CLAUDE_CONFIG_DIR"); !dir.empty()) return fs.Join({dir, ".claude.json"});
    const std::string home = os::HomeDir();
    return home.empty() ? "" : fs.Join({home, ".claude.json"});
}

// What the user-scope "magerie" server in .claude.json is (Codex review
// high 1): Magerie changes or removes only an entry it can prove it wrote.
struct ClaudeEntry {
    enum Kind { None, Ours, Foreign, Unreadable } kind = None;
    std::string url;      // Ours: its URL
    std::string detail;   // Foreign: the entry as JSON; Unreadable: why
};

// Magerie's own entry is exactly what RegisterClaudeCodeWorker writes: type
// http, a loopback URL on /mcp and this agent dir's helper, no other key.
ClaudeEntry ReadClaudeEntry(IFileSystem& fs, const std::string& path, const std::string& helper) {
    ClaudeEntry e;
    if (path.empty() || !fs.Exists(path)) return e;
    auto read = fs.ReadFile(path);
    if (auto* err = std::get_if<FSError>(&read)) {
        e.kind = ClaudeEntry::Unreadable;
        e.detail = "Could not read " + path + ": " + err->message;
        return e;
    }
    json::Value root;
    json::ParseError perr;
    if (!json::Parse(std::get<std::string>(read), root, &perr) || !root.IsObject()) {
        e.kind = ClaudeEntry::Unreadable;
        e.detail = path + " is not a JSON object"
            + (perr.message.empty() ? std::string(".") : " (" + perr.message + " at byte " + std::to_string(perr.offset) + ").")
            + " Nothing changed.";
        return e;
    }
    const json::Value* servers = root.Find("mcpServers");
    const json::Value* mine = servers && servers->IsObject() ? servers->Find("magerie") : nullptr;
    if (!mine) return e;
    static const std::regex loopback(R"(^http://127\.0\.0\.1:[0-9]{1,5}/mcp$)");
    const bool ours = mine->IsObject() && mine->AsObject().size() == 3
        && mine->StringOr("type", "") == "http"
        && std::regex_match(mine->StringOr("url", ""), loopback)
        && mine->StringOr("headersHelper", "") == helper;
    if (ours) {
        e.kind = ClaudeEntry::Ours;
        e.url = mine->StringOr("url", "");
    } else {
        e.kind = ClaudeEntry::Foreign;
        e.detail = "Claude Code already has a server named magerie that Magerie did not add: "
            + json::Stringify(*mine) + ". Remove or rename it in Claude Code, then connect again.";
    }
    return e;
}

// The test bindings' probe: `holders` already hold a magerie command;
// %NAME% expands from `vars` (name, value pairs).
os::CommandPathProbe TestPathProbe(const std::vector<std::string>& holders, const std::vector<std::string>& vars) {
    os::CommandPathProbe probe;
    probe.expand = [vars](const std::string& e) {
        std::string s = e;
        for (size_t k = 0; k + 1 < vars.size(); k += 2) {
            const std::string key = "%" + vars[k] + "%";
            for (size_t at = s.find(key); at != std::string::npos; at = s.find(key, at + vars[k + 1].size())) s.replace(at, key.size(), vars[k + 1]);
        }
        return s;
    };
    probe.holdsCommand = [holders, probe](const std::string& folder) {
        for (const auto& h : holders) if (os::SamePathEntry(h, folder, probe)) return true;
        return false;
    };
    return probe;
}

// Tests: written over the fixture's .claude.json once, after a worker reads
// it and before it runs the CLI: the person's edit in that window (Codex
// review high 1). Set on the JS thread, taken on a worker.
std::mutex g_claudeRaceMutex;
std::string g_claudeRaceForTests;

void ClaudeRaceForTests(IFileSystem& fs, const std::string& path) {
    std::string text;
    {
        std::lock_guard<std::mutex> lock(g_claudeRaceMutex);
        text.swap(g_claudeRaceForTests);
    }
    if (!text.empty()) fs.WriteFile(path, text);
}

// Tests: what getEnvPort answers in place of MAGERIE_MCP_PORT (a dev
// launch); -1: the real one. JS thread only.
int g_envPortForTests = -1;

// Tests: a pid another live Magerie serves `port` with, in place of the
// runtime files (a second live app in a suite is not cheap). Set and read on
// workers too, hence atomic; 0 port clears.
std::atomic<int> g_otherPortForTests{0};
std::atomic<long> g_otherPidForTests{0};

// The pid of another live Magerie whose server is on `port`, or 0.
long OtherInstanceOnPort(int port) {
    if (g_testConfig.testMode && g_otherPortForTests.load() != 0) {
        return port == g_otherPortForTests.load() ? g_otherPidForTests.load() : 0;
    }
    return AgentRuntimeFile::FindOtherInstanceOnPort(port);
}

int PortOfUrl(const std::string& url) {
    const size_t colon = url.rfind(':');
    return colon == std::string::npos ? 0 : std::atoi(url.c_str() + colon + 1);
}

std::string EntryJson(const std::string& url, const std::string& helper) {
    return "{\"type\":\"http\",\"url\":" + json::Quote(url) + ",\"headersHelper\":" + json::Quote(helper) + "}";
}

// The last look before the CLI edits .claude.json (Codex re-review high 1):
// still Magerie's own entry on `url`? The CLI removes by name, so an entry
// the person put there since Magerie read the file would go with it. False
// with the outcome said when it is not. The window left: between this read
// and the CLI's own read-modify-write of the file, which Magerie cannot
// reach (the CLI takes no lock to share).
bool StillOurs(IFileSystem& fs, const std::string& configPath, const std::string& helper, const std::string& url,
               ClaudeRegisterOutcome& outcome) {
    const ClaudeEntry now = ReadClaudeEntry(fs, configPath, helper);
    if (now.kind == ClaudeEntry::Ours && now.url == url) return true;
    switch (now.kind) {
        case ClaudeEntry::Foreign: outcome.code = "foreign"; outcome.detail = now.detail; break;
        case ClaudeEntry::Unreadable: outcome.code = "unreadable"; outcome.detail = now.detail; break;
        default:
            outcome.code = "changed";
            outcome.detail = "Claude Code's magerie entry changed while Magerie worked. Nothing removed; connect again.";
    }
    return false;
}

std::string OutputTail(const os::ProcessResult& r) {
    const std::string& src = !r.err.empty() ? r.err : r.out;
    return TrimWhitespace(src.size() > 400 ? src.substr(src.size() - 400) : src);
}

// Register Magerie's MCP server with Claude Code at USER scope. Runs on a
// TaskQueue worker (CLI runs; node startup can take seconds). Reads
// .claude.json first: an entry Magerie cannot prove it wrote is named and
// left (foreign); Magerie's own on this port needs no call; Magerie's own on
// a port another live Magerie serves stays (kept: that instance owns it,
// high 3); Magerie's own elsewhere is replaced, and put back as it was if
// the add fails.
ClaudeRegisterOutcome RegisterClaudeCodeWorker(int port, const std::optional<ClaudeRoots>& fixture) {
    ClaudeRegisterOutcome outcome;

    const std::string cli = ResolveClaudeCLI(fixture);
    if (cli.empty()) {
        outcome.code = "cli-not-found";
        outcome.detail = "The `claude` CLI was not found on this machine.";
        return outcome;
    }
    outcome.cliPath = cli;

    // The shared agent dir (runtime/AppDataDir.h): every build registers the
    // same helper, so a dev launch and the real app agree on one token.
    IFileSystem& fs = GetFileSystem();
    const std::string agentDir = fixture ? fixture->agentDir : AppData::AgentDir(fs);
    const std::string helper = AuthHelperIn(fs, agentDir).path;

    // The config JSON is built HERE, never from JS input: the only variable
    // pieces are the validated port and the fixed helper path, so the most a
    // hostile caller of the binding can do is re-register Magerie itself.
    // 127.0.0.1, never `localhost` (H1): mirrors MCP_LOOPBACK_HOST in
    // js/src/mcp/types.ts.
    const std::string url = "http://127.0.0.1:" + std::to_string(port) + "/mcp";

    const std::string configPath = ClaudeConfigPath(fs, fixture);
    const ClaudeEntry was = ReadClaudeEntry(fs, configPath, helper);
    if (was.kind == ClaudeEntry::Unreadable || was.kind == ClaudeEntry::Foreign) {
        outcome.code = was.kind == ClaudeEntry::Unreadable ? "unreadable" : "foreign";
        outcome.detail = was.detail;
        return outcome;
    }
    if (was.kind == ClaudeEntry::Ours && was.url == url) {
        outcome.ok = true;
        outcome.code = "registered";
        return outcome;
    }
    if (was.kind == ClaudeEntry::Ours) {
        const int theirs = PortOfUrl(was.url);
        if (const long pid = OtherInstanceOnPort(theirs)) {
            outcome.ok = true;
            outcome.code = "kept";
            outcome.detail = "Claude Code is connected to your other Magerie (pid " + std::to_string(pid)
                + ", port " + std::to_string(theirs) + ").";
            return outcome;
        }
    }

    const std::vector<os::EnvChange> env = ClaudeEnv(fixture);
    if (fixture) ClaudeRaceForTests(fs, configPath);
    if (was.kind == ClaudeEntry::Ours) {
        if (!StillOurs(fs, configPath, helper, was.url, outcome)) return outcome;
        // add-json fails on an existing name: Magerie's own old entry goes first.
        os::ProcessResult rm = os::RunProcess(cli, {"mcp", "remove", "magerie", "--scope", "user"}, 15000, env);
        if (!rm.ran || rm.status != 0) {
            outcome.code = rm.ran ? "remove-failed" : "spawn-failed";
            outcome.detail = rm.ran ? OutputTail(rm) : "Could not run the `claude` CLI (spawn failure or timeout).";
            return outcome;
        }
    }

    os::ProcessResult add = os::RunProcess(cli,
        {"mcp", "add-json", "magerie", "--scope", "user", EntryJson(url, helper)}, 15000, env);
    if (add.ran && add.status == 0) {
        outcome.ok = true;
        outcome.code = "registered";
        return outcome;
    }
    outcome.code = add.ran ? "add-failed" : "spawn-failed";
    outcome.detail = add.ran ? OutputTail(add) : "Could not run the `claude` CLI (spawn failure or timeout).";
    // The add failed after the old entry went: put it back as it was, and say
    // so when that fails too, with the line that restores it by hand.
    if (was.kind == ClaudeEntry::Ours) {
        const std::string oldJson = EntryJson(was.url, helper);
        os::ProcessResult back = os::RunProcess(cli, {"mcp", "add-json", "magerie", "--scope", "user", oldJson}, 15000, env);
        if (!back.ran || back.status != 0) {
            outcome.code = "restore-failed";
            outcome.detail = "Claude Code's magerie entry (" + was.url + ") was taken out to move it, and neither the new "
                "entry nor the old one went back in" + (add.ran ? " (" + OutputTail(add) + ")" : std::string()) + ". To restore it: "
                "claude mcp add-json magerie --scope user '" + oldJson + "'";
        }
    }
    return outcome;
}

// Remove Magerie's user-scope entry from Claude Code (#695): the reverse of
// RegisterClaudeCodeWorker, run when the user turns registration off. Same
// narrow shape: the argv is fixed here, JS supplies nothing. Only an entry
// Magerie can prove it wrote is removed; with none there it is not-there
// (ok), and someone else's is named and left (high 1).
ClaudeRegisterOutcome UnregisterClaudeCodeWorker(const std::optional<ClaudeRoots>& fixture) {
    ClaudeRegisterOutcome outcome;

    const std::string cli = ResolveClaudeCLI(fixture);
    if (cli.empty()) {
        outcome.code = "cli-not-found";
        outcome.detail = "The `claude` CLI was not found on this machine.";
        return outcome;
    }
    outcome.cliPath = cli;

    IFileSystem& fs = GetFileSystem();
    const std::string agentDir = fixture ? fixture->agentDir : AppData::AgentDir(fs);
    const std::string configPath = ClaudeConfigPath(fs, fixture);
    const std::string helper = AuthHelperIn(fs, agentDir).path;
    const ClaudeEntry was = ReadClaudeEntry(fs, configPath, helper);
    if (was.kind == ClaudeEntry::None) {
        outcome.ok = true;
        outcome.code = "not-there";
        return outcome;
    }
    if (was.kind != ClaudeEntry::Ours) {
        outcome.code = was.kind == ClaudeEntry::Unreadable ? "unreadable" : "foreign";
        outcome.detail = was.detail;
        return outcome;
    }
    // Another live Magerie serves it: that one's, left (Codex re-review high 3).
    if (const long pid = OtherInstanceOnPort(PortOfUrl(was.url))) {
        outcome.ok = true;
        outcome.code = "kept";
        outcome.detail = "Claude Code stays connected to your other Magerie (pid " + std::to_string(pid)
            + ", port " + std::to_string(PortOfUrl(was.url)) + ").";
        return outcome;
    }

    if (fixture) ClaudeRaceForTests(fs, configPath);
    if (!StillOurs(fs, configPath, helper, was.url, outcome)) return outcome;
    os::ProcessResult rm = os::RunProcess(cli, {"mcp", "remove", "magerie", "--scope", "user"}, 15000, ClaudeEnv(fixture));
    if (!rm.ran) {
        outcome.code = "spawn-failed";
        outcome.detail = "Could not run the `claude` CLI (spawn failure or timeout).";
        return outcome;
    }
    if (rm.status != 0) {
        outcome.code = "remove-failed";
        outcome.detail = OutputTail(rm);
        return outcome;
    }
    outcome.ok = true;
    outcome.code = "removed";
    return outcome;
}

// Run a Claude Code CLI worker on the TaskQueue and hand its outcome to `cb`
// on the main thread. Takes ownership of `cb` (a duplicated JS function).
void SubmitClaudeWorker(JSContext* c, App* app, ::JSValue cb,
                        std::function<ClaudeRegisterOutcome()> work, const char* tag) {
    app->GetTaskQueue().Submit<ClaudeRegisterOutcome>(
        std::move(work),
        [held = HoldJSCallback(c, cb, "mcp Claude registration callback"), tag](ClaudeRegisterOutcome r) {
            JSContext* c = held->Context();
            if (!c) return;   // the runtime went in a reload (#828)
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "ok", JS_NewBool(c, r.ok));
            JS_SetPropertyStr(c, obj, "code", JS_NewString(c, r.code.c_str()));
            JS_SetPropertyStr(c, obj, "detail", JS_NewString(c, r.detail.c_str()));
            if (!r.cliPath.empty()) {
                JS_SetPropertyStr(c, obj, "cliPath", JS_NewString(c, r.cliPath.c_str()));
            }
            ::JSValue result = held->Call(1, &obj);
            JS_FreeValue(c, result);
            JS_FreeValue(c, obj);
            held->Release();
        },
        nullptr, tag);
}

// Codex's folder and the agent dir for _setCodexRootsForTests: with them set,
// connectCodex and disconnectCodex never touch this machine's ~/.codex. JS
// thread only: the binding hands the worker a copy.
struct CodexRoots {
    std::string codexDir;
    std::string agentDir;
};
std::optional<CodexRoots> g_codexRootsForTests;

// Under --test with no test's roots: the scratch profile's .codex, never
// made, so Codex reads as not installed (ClaudeRootsNow says why).
std::optional<CodexRoots> CodexRootsNow() {
    if (g_codexRootsForTests || !g_testConfig.testMode) return g_codexRootsForTests;
    IFileSystem& fs = GetFileSystem();
    return CodexRoots{fs.Join({ScratchAgentProfile(), ".codex"}), AppData::AgentDir(fs)};
}

// Write or remove Magerie's [mcp_servers.magerie] table in Codex's
// config.toml (codexconfig/CodexConfig.h) on the TaskQueue, and hand `cb`
// { ok, code, detail, path } on the main thread. `port` 0 removes. The URL and
// the helper command are built here, never from JS: the most a hostile caller
// can do is point Codex at Magerie itself.
void SubmitCodexWorker(JSContext* c, App* app, ::JSValue cb, int port, const char* tag) {
    std::optional<CodexRoots> fixture = CodexRootsNow();
    app->GetTaskQueue().Submit<codexconfig::Outcome>(
        [port, fixture]() {
            const std::string codexDir = fixture ? fixture->codexDir : codexconfig::DefaultCodexDir();
            IFileSystem& fs = GetFileSystem();
            const std::string agentDir = fixture ? fixture->agentDir : AppData::AgentDir(fs);
            const AuthHelper helper = AuthHelperIn(fs, agentDir);
            const std::string ownHelper = codexconfig::HelperCommand(helper.path, helper.windows);
            const auto servedElsewhere = [](const std::string& url) { return OtherInstanceOnPort(PortOfUrl(url)) != 0; };
            if (port == 0) return codexconfig::Disconnect(codexDir, ownHelper, servedElsewhere);
            codexconfig::Entry entry;
            entry.url = "http://127.0.0.1:" + std::to_string(port) + "/mcp";
            entry.helper = ownHelper;
            entry.servedElsewhere = servedElsewhere;
            return codexconfig::Connect(codexDir, entry);
        },
        [held = HoldJSCallback(c, cb, "mcp Codex config callback")](codexconfig::Outcome r) {
            JSContext* c = held->Context();
            if (!c) return;   // the runtime went in a reload (#828)
            using codexconfig::State;
            const bool ok = r.state == State::Written || r.state == State::Unchanged || r.state == State::Kept
                || r.state == State::Removed || r.state == State::NotThere;
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "ok", JS_NewBool(c, ok));
            JS_SetPropertyStr(c, obj, "code", JS_NewString(c, codexconfig::StateCode(r.state)));
            JS_SetPropertyStr(c, obj, "detail", JS_NewString(c, r.detail.c_str()));
            JS_SetPropertyStr(c, obj, "path", JS_NewString(c, r.path.c_str()));
            ::JSValue result = held->Call(1, &obj);
            JS_FreeValue(c, result);
            JS_FreeValue(c, obj);
            held->Release();
        },
        nullptr, tag);
}

} // namespace

MCPBindingState::MCPBindingState() = default;

MCPBindingState::~MCPBindingState() {
    if (server) {
        server->Stop();
    }
    if (handlerCtx && !JS_IsUndefined(handlerCallback)) {
        JS_FreeValue(handlerCtx, handlerCallback);
    }
}

// Under the test surface, each startServer that found its port taken, with who
// holds it, read at the moment of the failure (the holder may be gone by the
// end of the run). The runner takes them into the failing test's FAIL line.
static std::vector<std::string> g_failedBindsForTests;

static MCPBindingState* GetMCPState(JSContext* ctx) {
    return JSRuntime::FindState<MCPBindingState>(ctx);
}

// Parse a JS response object ({ status, contentType, body, headers?, isSSE?,
// deferred? }) into an HTTPServerResponse. Shared by the request handler and
// completeRequest.
static void ParseResponseObject(JSContext* ctx, ::JSValue result, HTTPServerResponse& resp) {
    ::JSValue statusVal = JS_GetPropertyStr(ctx, result, "status");
    if (JS_IsNumber(statusVal)) {
        int32_t s;
        JS_ToInt32(ctx, &s, statusVal);
        resp.statusCode = s;
    }
    JS_FreeValue(ctx, statusVal);

    ::JSValue ctVal = JS_GetPropertyStr(ctx, result, "contentType");
    if (JS_IsString(ctVal)) {
        const char* s = JS_ToCString(ctx, ctVal);
        if (s) { resp.contentType = s; JS_FreeCString(ctx, s); }
    }
    JS_FreeValue(ctx, ctVal);

    ::JSValue bodyVal = JS_GetPropertyStr(ctx, result, "body");
    if (JS_IsString(bodyVal)) {
        const char* s = JS_ToCString(ctx, bodyVal);
        if (s) { resp.body = s; JS_FreeCString(ctx, s); }
    }
    JS_FreeValue(ctx, bodyVal);

    // Parse extra headers (optional array of { key, value })
    ::JSValue headersVal = JS_GetPropertyStr(ctx, result, "headers");
    if (JS_IsArray(headersVal)) {
        ::JSValue lenVal = JS_GetPropertyStr(ctx, headersVal, "length");
        int32_t len = 0;
        JS_ToInt32(ctx, &len, lenVal);
        JS_FreeValue(ctx, lenVal);
        for (int32_t i = 0; i < len; i++) {
            ::JSValue item = JS_GetPropertyUint32(ctx, headersVal, i);
            if (JS_IsObject(item)) {
                ::JSValue k = JS_GetPropertyStr(ctx, item, "key");
                ::JSValue v = JS_GetPropertyStr(ctx, item, "value");
                const char* ks = JS_ToCString(ctx, k);
                const char* vs = JS_ToCString(ctx, v);
                if (ks && vs) {
                    resp.headers.push_back({ks, vs});
                }
                if (ks) JS_FreeCString(ctx, ks);
                if (vs) JS_FreeCString(ctx, vs);
                JS_FreeValue(ctx, k);
                JS_FreeValue(ctx, v);
            }
            JS_FreeValue(ctx, item);
        }
    }
    JS_FreeValue(ctx, headersVal);

    // Parse isSSE flag (for Server-Sent Events connections)
    ::JSValue sseVal = JS_GetPropertyStr(ctx, result, "isSSE");
    if (JS_IsBool(sseVal) && JS_ToBool(ctx, sseVal)) {
        resp.isSSE = true;
    }
    JS_FreeValue(ctx, sseVal);

    // Parse deferred flag (park the socket; JS completes via completeRequest)
    ::JSValue defVal = JS_GetPropertyStr(ctx, result, "deferred");
    if (JS_IsBool(defVal) && JS_ToBool(ctx, defVal)) {
        resp.deferred = true;
    }
    JS_FreeValue(ctx, defVal);
}

void MCPBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    JSContext* ctx = runtime.GetContext();

    auto mcp = runtime.NewObject();

    mcp.SetProperty("startServer", runtime.NewFunction("startServer",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) return JSValue(c, JS_FALSE);
            if (!JS_IsNumber(argv[0]) || !JS_IsFunction(c, argv[1])) {
                return JSValue(c, JS_FALSE);
            }

            auto* state = GetMCPState(c);
            if (!state) return JSValue(c, JS_FALSE);

            // Stop existing server if running
            if (state->server && state->server->IsRunning()) {
                state->server->Stop();
                state->server.reset();
            }

            // Free previous handler
            if (!JS_IsUndefined(state->handlerCallback)) {
                JS_FreeValue(state->handlerCtx, state->handlerCallback);
            }

            // Store new handler
            state->handlerCtx = c;
            state->handlerCallback = JS_DupValue(c, argv[1]);

            int32_t port;
            JS_ToInt32(c, &port, argv[0]);

            // Create HTTP server with a handler that queues to main thread
            state->server = std::make_unique<HTTPServer>(port,
                [state](const HTTPServerRequest& req) -> HTTPServerResponse {
                    JSContext* ctx = state->handlerCtx;
                    if (!ctx || JS_IsUndefined(state->handlerCallback)) {
                        return {500, "application/json", R"({"error":"No handler"})"};
                    }

                    // Build JS request object
                    ::JSValue jsReq = JS_NewObject(ctx);
                    JS_SetPropertyStr(ctx, jsReq, "requestId",
                        JS_NewFloat64(ctx, static_cast<double>(req.requestId)));
                    JS_SetPropertyStr(ctx, jsReq, "method",
                        JS_NewString(ctx, req.method.c_str()));
                    JS_SetPropertyStr(ctx, jsReq, "path",
                        JS_NewString(ctx, req.path.c_str()));
                    // By length, not c_str(): a NUL in the body must not
                    // truncate it (#693 L3).
                    JS_SetPropertyStr(ctx, jsReq, "body",
                        JS_NewStringLen(ctx, req.body.data(), req.body.size()));
                    JS_SetPropertyStr(ctx, jsReq, "contentType",
                        JS_NewString(ctx, req.contentType.c_str()));
                    JS_SetPropertyStr(ctx, jsReq, "origin",
                        JS_NewString(ctx, req.origin.c_str()));
                    JS_SetPropertyStr(ctx, jsReq, "host",
                        JS_NewString(ctx, req.host.c_str()));
                    JS_SetPropertyStr(ctx, jsReq, "accept",
                        JS_NewString(ctx, req.accept.c_str()));
                    JS_SetPropertyStr(ctx, jsReq, "mcpSessionId",
                        JS_NewString(ctx, req.mcpSessionId.c_str()));
                    JS_SetPropertyStr(ctx, jsReq, "mcpProtocolVersion",
                        JS_NewString(ctx, req.mcpProtocolVersion.c_str()));
                    JS_SetPropertyStr(ctx, jsReq, "authorization",
                        JS_NewString(ctx, req.authorization.c_str()));

                    // Call JS handler synchronously (we're on main thread via ProcessPending),
                    // as one dispatch: one React batch, so a graph_action of N
                    // edits renders the board once at its end, not once per
                    // edit (#712, the #784 rule for every native entry to JS).
                    ::JSValue result = JS_UNDEFINED;
                    auto call = [&] { result = SafeJSCall(ctx, state->handlerCallback, JS_UNDEFINED, 1, &jsReq, "mcp request handler"); };
                    if (App* app = static_cast<App*>(JSRuntime::GetAppContext(ctx))) {
                        app->RunInputDispatch(InputDispatch::AgentRequest, call);
                    } else {
                        call();
                    }
                    JS_FreeValue(ctx, jsReq);

                    HTTPServerResponse resp;

                    if (JS_IsException(result)) {
                        JS_FreeValue(ctx, result);
                        resp.statusCode = 500;
                        resp.body = R"({"error":"Handler exception"})";
                        return resp;
                    }

                    if (!JS_IsObject(result)) {
                        JS_FreeValue(ctx, result);
                        resp.statusCode = 500;
                        resp.body = R"({"error":"Handler must return an object"})";
                        return resp;
                    }

                    // Parse response object (shared with completeRequest)
                    ParseResponseObject(ctx, result, resp);

                    JS_FreeValue(ctx, result);
                    return resp;
                });

            // Every agent server request keeps App Nap (and its Windows
            // twin) off until 30 s after the last one: an agent drives the
            // board while the person is in another app. The hold begins
            // before the first handler that needs it runs.
            state->server->SetOnRequestQueued([] { useractivity::Touch(); });
            state->server->SetBeforeDispatch([] { useractivity::Tick(); });
            bool started = state->server->Start();
            if (!started) {
                state->server.reset();
                if (TestOnlyBindingsEnabled()) {
                    const std::string holder = os::DescribeListeners(port);
                    g_failedBindsForTests.push_back("port " + std::to_string(port) + " is taken by " + (holder.empty() ? "no listener the OS names" : holder));
                }
            }
            // Board control for Terminal-node shells (#618): the bound port
            // (this exact one - JS walks the fallback range by calling us
            // again) composes the spawn environment natively.
            if (App* app = static_cast<App*>(JSRuntime::GetAppContext(c))) {
                app->SetMCPEndpointPort(started ? port : 0);
            }

            return JSValue(c, started ? JS_TRUE : JS_FALSE);
        }));

    mcp.SetProperty("stopServer", runtime.NewFunction("stopServer",
        [](JSContext* c, int /*argc*/, ::JSValue* /*argv*/) -> JSValue {
            auto* state = GetMCPState(c);
            if (state && state->server) {
                state->server->Stop();
                state->server.reset();
            }
            if (App* app = static_cast<App*>(JSRuntime::GetAppContext(c))) {
                app->SetMCPEndpointPort(0);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    mcp.SetProperty("getPort", runtime.NewFunction("getPort",
        [](JSContext* c, int /*argc*/, ::JSValue* /*argv*/) -> JSValue {
            auto* state = GetMCPState(c);
            if (state && state->server && state->server->IsRunning()) {
                return JSValue(c, JS_NewInt32(c, state->server->GetPort()));
            }
            return JSValue(c, JS_NewInt32(c, 0));
        }));

    mcp.SetProperty("isRunning", runtime.NewFunction("isRunning",
        [](JSContext* c, int /*argc*/, ::JSValue* /*argv*/) -> JSValue {
            auto* state = GetMCPState(c);
            if (state && state->server) {
                return JSValue(c, state->server->IsRunning() ? JS_TRUE : JS_FALSE);
            }
            return JSValue(c, JS_FALSE);
        }));

    mcp.SetProperty("pushSSEEvent", runtime.NewFunction("pushSSEEvent",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !JS_IsString(argv[0])) {
                return JSValue(c, JS_NewInt32(c, 0));
            }
            auto* state = GetMCPState(c);
            if (!state || !state->server || !state->server->IsRunning()) {
                return JSValue(c, JS_NewInt32(c, 0));
            }
            const char* data = JS_ToCString(c, argv[0]);
            if (!data) return JSValue(c, JS_NewInt32(c, 0));
            int count = state->server->PushSSEEvent(data);
            JS_FreeCString(c, data);
            return JSValue(c, JS_NewInt32(c, count));
        }));

    mcp.SetProperty("completeRequest", runtime.NewFunction("completeRequest",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2 || !JS_IsNumber(argv[0]) || !JS_IsObject(argv[1])) {
                return JSValue(c, JS_FALSE);
            }
            auto* state = GetMCPState(c);
            if (!state || !state->server) return JSValue(c, JS_FALSE);

            double idNum = 0;
            JS_ToFloat64(c, &idNum, argv[0]);

            HTTPServerResponse resp;
            ParseResponseObject(c, argv[1], resp);
            // A deferred completion is a terminal write: never SSE, never
            // re-deferred.
            resp.isSSE = false;
            resp.deferred = false;

            const bool ok = state->server->CompleteDeferred(
                static_cast<uint64_t>(idNum), resp);
            return JSValue(c, ok ? JS_TRUE : JS_FALSE);
        }));

    mcp.SetProperty("getSSEConnectionCount", runtime.NewFunction("getSSEConnectionCount",
        [](JSContext* c, int /*argc*/, ::JSValue* /*argv*/) -> JSValue {
            auto* state = GetMCPState(c);
            if (state && state->server) {
                return JSValue(c, JS_NewInt32(c, state->server->GetSSEConnectionCount()));
            }
            return JSValue(c, JS_NewInt32(c, 0));
        }));

    mcp.SetProperty("closeSSEConnections", runtime.NewFunction("closeSSEConnections",
        [](JSContext* c, int /*argc*/, ::JSValue* /*argv*/) -> JSValue {
            auto* state = GetMCPState(c);
            if (state && state->server) {
                return JSValue(c, JS_NewInt32(c, state->server->CloseSSEConnections()));
            }
            return JSValue(c, JS_NewInt32(c, 0));
        }));

    mcp.SetProperty("getEnvPort", runtime.NewFunction("getEnvPort",
        [](JSContext* c, int /*argc*/, ::JSValue* /*argv*/) -> JSValue {
            if (g_testConfig.testMode && g_envPortForTests >= 0) return JSValue(c, JS_NewInt32(c, g_envPortForTests));
            const char* val = getenv("MAGERIE_MCP_PORT");
            if (val) {
                int port = atoi(val);
                if (port > 0) return JSValue(c, JS_NewInt32(c, port));
            }
            return JSValue(c, JS_NewInt32(c, 0));
        }));

    SetTestOnlyProperty(mcp, "_takeFailedBindsForTests", runtime.NewFunction("_takeFailedBindsForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            ::JSValue arr = JS_NewArray(c);
            for (uint32_t i = 0; i < g_failedBindsForTests.size(); i++) {
                JS_SetPropertyUint32(c, arr, i, JS_NewString(c, g_failedBindsForTests[i].c_str()));
            }
            g_failedBindsForTests.clear();
            return JSValue(c, arr);
        }));

    // A bare IPv4 loopback listener on `port`, so a test can take a port from
    // startServer inside one process. The caller releases it.
    SetTestOnlyProperty(mcp, "_holdPortForTests", runtime.NewFunction("_holdPortForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t port = 0;
            if (argc < 1 || JS_ToInt32(c, &port, argv[0]) != 0 || !os::StartSockets()) return JSValue(c, JS_NewInt32(c, os::kNoSocket));
            return JSValue(c, JS_NewInt32(c, os::OpenLoopbackListener(false, port, nullptr)));
        }));

    SetTestOnlyProperty(mcp, "_releasePortForTests", runtime.NewFunction("_releasePortForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t sock = os::kNoSocket;
            if (argc >= 1 && JS_ToInt32(c, &sock, argv[0]) == 0 && sock != os::kNoSocket) os::CloseSocket(sock);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(mcp, "_setRuntimeDirForTests", runtime.NewFunction("_setRuntimeDirForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            std::string dir;
            if (argc >= 1) {
                const char* s = JS_ToCString(c, argv[0]);
                if (s) { dir = s; JS_FreeCString(c, s); }
            }
            AgentRuntimeFile::SetDirForTests(dir);
            return JSValue(c, JS_UNDEFINED);
        }));

    mcp.SetProperty("setAdvertised", runtime.NewFunction("setAdvertised",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const bool advertised = argc < 1 || JS_ToBool(c, argv[0]) != 0;
            AgentRuntimeFile::SetAdvertised(advertised);
            return JSValue(c, JS_UNDEFINED);
        }));

    mcp.SetProperty("isShellAuthorization", runtime.NewFunction("isShellAuthorization",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            bool match = false;
            if (argc >= 1 && JS_IsString(argv[0])) {
                const char* s = JS_ToCString(c, argv[0]);
                if (s) { match = AgentShellToken::MatchesAuthorization(s); JS_FreeCString(c, s); }
            }
            return JSValue(c, match ? JS_TRUE : JS_FALSE);
        }));

    mcp.SetProperty("otherInstanceOnPort", runtime.NewFunction("otherInstanceOnPort",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t port = 0;
            if (argc >= 1) JS_ToInt32(c, &port, argv[0]);
            return JSValue(c, JS_NewFloat64(c, static_cast<double>(AgentRuntimeFile::FindOtherInstanceOnPort(port))));
        }));

    mcp.SetProperty("otherInstanceWithDocument", runtime.NewFunction("otherInstanceWithDocument",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const std::string path = argc >= 1 && JS_IsString(argv[0]) ? JSValue(c, JS_DupValue(c, argv[0])).ToString() : "";
            return JSValue(c, JS_NewFloat64(c, static_cast<double>(AgentRuntimeFile::FindOtherInstanceWithDocument(path))));
        }));

    // This board's id among its process's windows ("w1", ...): App::AgentWindowId.
    mcp.SetProperty("getWindowId", runtime.NewFunction("getWindowId",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            return JSValue(c, JS_NewString(c, app ? app->AgentWindowId().c_str() : ""));
        }));

    mcp.SetProperty("getPid", runtime.NewFunction("getPid",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            return JSValue(c, JS_NewFloat64(c, static_cast<double>(os::CurrentProcessId())));
        }));

    SetTestOnlyProperty(mcp, "_setClaudeRaceForTests", runtime.NewFunction("_setClaudeRaceForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            std::string text;
            if (argc >= 1) {
                if (const char* s = JS_ToCString(c, argv[0])) { text = s; JS_FreeCString(c, s); }
            }
            std::lock_guard<std::mutex> lock(g_claudeRaceMutex);
            g_claudeRaceForTests = text;
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(mcp, "_setEnvPortForTests", runtime.NewFunction("_setEnvPortForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t port = -1;
            if (argc >= 1) JS_ToInt32(c, &port, argv[0]);
            g_envPortForTests = port;
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(mcp, "_setOtherInstanceForTests", runtime.NewFunction("_setOtherInstanceForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t port = 0;
            double pid = 0;
            if (argc >= 2) { JS_ToInt32(c, &port, argv[0]); JS_ToFloat64(c, &pid, argv[1]); }
            g_otherPidForTests = static_cast<long>(pid);
            g_otherPortForTests = port;
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(mcp, "_setClaudeRootsForTests", runtime.NewFunction("_setClaudeRootsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3) {
                g_claudeRootsForTests.reset();
                return JSValue(c, JS_UNDEFINED);
            }
            ClaudeRoots roots;
            std::string* fields[] = {&roots.home, &roots.appData, &roots.agentDir};
            for (int i = 0; i < 3; i++) {
                const char* s = JS_ToCString(c, argv[i]);
                if (s) { *fields[i] = s; JS_FreeCString(c, s); }
            }
            g_claudeRootsForTests = std::move(roots);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(mcp, "_noteFocusedAtForTests", runtime.NewFunction("_noteFocusedAtForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            double ms = 0;
            if (argc >= 1) JS_ToFloat64(c, &ms, argv[0]);
            AgentRuntimeFile::NoteFocusedAtForTests(static_cast<long long>(ms), JSRuntime::GetAppContext(c));
            return JSValue(c, JS_UNDEFINED);
        }));

    // Tests only: the user-PATH planner the Windows install hooks use
    // (src/core/os/CommandPath.h). op "add" | "remove"; holders: the folders that
    // already hold a magerie command; %NAME% expands from vars; recorded: the
    // entry an install recorded adding. Returns the new PATH value, or null
    // for no change.
    SetTestOnlyProperty(mcp, "_commandPathPlanForTests", runtime.NewFunction("_commandPathPlanForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto str = [&](int i) { std::string out; if (i < argc) { if (const char* p = JS_ToCString(c, argv[i])) { out = p; JS_FreeCString(c, p); } } return out; };
            auto list = [&](int i) { std::vector<std::string> out; if (i < argc && JS_IsArray(argv[i])) { uint32_t n = 0; ::JSValue len = JS_GetPropertyStr(c, argv[i], "length"); JS_ToUint32(c, &n, len); JS_FreeValue(c, len); for (uint32_t k = 0; k < n; ++k) { ::JSValue v = JS_GetPropertyUint32(c, argv[i], k); if (const char* p = JS_ToCString(c, v)) { out.push_back(p); JS_FreeCString(c, p); } JS_FreeValue(c, v); } } return out; };
            const std::string op = str(0), path = str(1), dir = str(2);
            const std::vector<std::string> holders = list(3), vars = list(4);
            const std::string recorded = str(5);
            const os::CommandPathProbe probe = TestPathProbe(holders, vars);
            const auto next = op == "remove" ? os::PathRemovingCommandDir(path, dir, probe, recorded) : os::PathAddingCommandDir(path, dir, probe);
            return next ? JSValue(c, JS_NewString(c, next->c_str())) : JSValue(c, JS_NULL);
        }));

    // Test-only: an install's or uninstall's whole edit of the user PATH
    // (os::AddCommandDirToPath / RemoveCommandDirFromPath) over a store held
    // in strings: (op, path, dir, record, race, recordRace). `race`, when
    // set, is the PATH someone else writes once, right after Magerie first
    // reads it; `recordRace` the same for the record.
    // Returns { ok, path, record }.
    SetTestOnlyProperty(mcp, "_commandPathEditForTests", runtime.NewFunction("_commandPathEditForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto str = [&](int i) { std::string out; if (i < argc && JS_IsString(argv[i])) { if (const char* p = JS_ToCString(c, argv[i])) { out = p; JS_FreeCString(c, p); } } return out; };
            const std::string op = str(0), dir = str(2);
            auto path = std::make_shared<std::string>(str(1));
            auto record = std::make_shared<std::string>(str(3));
            auto race = std::make_shared<std::optional<std::string>>();
            if (argc >= 5 && JS_IsString(argv[4])) *race = str(4);
            auto recordRace = std::make_shared<std::optional<std::string>>();
            if (argc >= 6 && JS_IsString(argv[5])) *recordRace = str(5);
            os::UserPathStore store;
            store.readPath = [path, race]() -> std::optional<std::string> {
                const std::string was = *path;
                if (*race) { *path = **race; race->reset(); }
                return was;
            };
            store.writePath = [path](const std::string& next) { *path = next; return true; };
            store.readRecord = [record, recordRace] {
                const std::string was = *record;
                if (*recordRace) { *record = **recordRace; recordRace->reset(); }
                return was;
            };
            store.writeRecord = [record](const std::string& entry) { *record = entry; };
            const os::CommandPathProbe probe = TestPathProbe({}, {});
            bool changed = false;
            const bool ok = op == "remove" ? os::RemoveCommandDirFromPath(store, dir, probe, &changed)
                                           : os::AddCommandDirToPath(store, dir, probe, &changed);
            ::JSValue out = JS_NewObject(c);
            JS_SetPropertyStr(c, out, "ok", JS_NewBool(c, ok));
            JS_SetPropertyStr(c, out, "path", JS_NewString(c, path->c_str()));
            JS_SetPropertyStr(c, out, "record", JS_NewString(c, record->c_str()));
            return JSValue(c, out);
        }));

    SetTestOnlyProperty(mcp, "_isProcessAliveForTests", runtime.NewFunction("_isProcessAliveForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            double pid = 0;
            if (argc >= 1) JS_ToFloat64(c, &pid, argv[0]);
            return JSValue(c, JS_NewBool(c, os::IsProcessAlive(static_cast<long>(pid))));
        }));

    // Runs, on the TaskQueue worker:
    //   claude mcp remove magerie --scope user   (best-effort)
    //   claude mcp add-json magerie --scope user '<json>'
    // The JSON names a headersHelper (~/.magerie/mcp-auth-helper, written by
    // the JS transport on server start), so the registration holds no secret
    // and survives token rotation. A hostile caller can at worst re-register
    // Magerie's own server.
    mcp.SetProperty("registerClaudeCode", runtime.NewFunction("registerClaudeCode",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2 || !JS_IsNumber(argv[0]) || !JS_IsFunction(c, argv[1])) {
                return JSValue(c, JS_FALSE);
            }
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app) return JSValue(c, JS_FALSE);
            int32_t port = 0;
            JS_ToInt32(c, &port, argv[0]);
            if (port < 1024 || port > 65535) return JSValue(c, JS_FALSE);

            SubmitClaudeWorker(c, app, JS_DupValue(c, argv[1]),
                [port, fixture = ClaudeRootsNow()]() { return RegisterClaudeCodeWorker(port, fixture); }, "registerClaudeCode");
            return JSValue(c, JS_TRUE);
        }));

    mcp.SetProperty("unregisterClaudeCode", runtime.NewFunction("unregisterClaudeCode",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !JS_IsFunction(c, argv[0])) return JSValue(c, JS_FALSE);
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app) return JSValue(c, JS_FALSE);
            SubmitClaudeWorker(c, app, JS_DupValue(c, argv[0]),
                [fixture = ClaudeRootsNow()]() { return UnregisterClaudeCodeWorker(fixture); }, "unregisterClaudeCode");
            return JSValue(c, JS_TRUE);
        }));

    // Codex: one [mcp_servers.magerie] table in its
    // config.toml, written natively with a TOML parse before and after.
    mcp.SetProperty("connectCodex", runtime.NewFunction("connectCodex",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2 || !JS_IsNumber(argv[0]) || !JS_IsFunction(c, argv[1])) return JSValue(c, JS_FALSE);
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app) return JSValue(c, JS_FALSE);
            int32_t port = 0;
            JS_ToInt32(c, &port, argv[0]);
            if (port < 1024 || port > 65535) return JSValue(c, JS_FALSE);
            SubmitCodexWorker(c, app, JS_DupValue(c, argv[1]), port, "connectCodex");
            return JSValue(c, JS_TRUE);
        }));

    mcp.SetProperty("disconnectCodex", runtime.NewFunction("disconnectCodex",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !JS_IsFunction(c, argv[0])) return JSValue(c, JS_FALSE);
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app) return JSValue(c, JS_FALSE);
            SubmitCodexWorker(c, app, JS_DupValue(c, argv[0]), 0, "disconnectCodex");
            return JSValue(c, JS_TRUE);
        }));

    // (codexDir, agentDir): a test's scratch folders; no arguments: the
    // process's scratch profile (CodexRootsNow), never the person's.
    SetTestOnlyProperty(mcp, "_setCodexRootsForTests", runtime.NewFunction("_setCodexRootsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) {
                g_codexRootsForTests.reset();
                return JSValue(c, JS_UNDEFINED);
            }
            CodexRoots roots;
            std::string* fields[] = {&roots.codexDir, &roots.agentDir};
            for (int i = 0; i < 2; i++) {
                const char* s = JS_ToCString(c, argv[i]);
                if (s) { *fields[i] = s; JS_FreeCString(c, s); }
            }
            g_codexRootsForTests = std::move(roots);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(mcp, "_setCodexRaceForTests", runtime.NewFunction("_setCodexRaceForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            std::string text;
            if (argc >= 1) {
                if (const char* s = JS_ToCString(c, argv[0])) { text = s; JS_FreeCString(c, s); }
            }
            codexconfig::SetRaceForTests(text);
            return JSValue(c, JS_UNDEFINED);
        }));

    magerieNS.SetProperty("mcp", std::move(mcp));
}

bool MCPBindings::ProcessPending(JSRuntime* runtime) {
    MCPBindingState* state = runtime ? runtime->FindState<MCPBindingState>() : nullptr;
    return state && state->server && state->server->ProcessPending();
}

std::optional<std::chrono::steady_clock::time_point> MCPBindings::NextDeadline(JSRuntime* runtime) {
    MCPBindingState* state = runtime ? runtime->FindState<MCPBindingState>() : nullptr;
    if (!state || !state->server) return std::nullopt;
    return state->server->NextDeadline();
}

} // namespace magerie
