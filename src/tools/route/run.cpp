// magerie-route run: `magerie run <script> [-o file] [-- args]` on a headless
// Magerie of its own, with no PowerShell between (Windows). magerie.cmd hands
// `run` here first; this is magerie-launcher.ps1's Invoke-Run on its usual
// path. Anything else (--host, a target, --types, a usage error, a missing
// file) declines: exit kDecline with nothing printed, and magerie.cmd runs
// the launcher, which handles or explains it.

#include "tools/route/call.h"
#include "tools/route/held_app.h"

#include "os/Files.h"
#include "os/Process.h"
#include "os/Socket.h"
#include "runtime/AgentRouter.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <random>
#include <string>
#include <vector>

namespace magerie::route {

namespace {

constexpr int kDecline = 120;

std::string Env(const char* name) {
    const char* v = std::getenv(name);
    return v ? v : "";
}

int Seconds(const char* name, int fallback) {
    const int n = std::atoi(Env(name).c_str());
    return n > 0 ? n : fallback;
}

std::string DirOf(const std::string& path) {
    const size_t at = path.find_last_of("\\/");
    return at == std::string::npos ? std::string() : path.substr(0, at);
}

std::string NameOf(const std::string& path) {
    const size_t at = path.find_last_of("\\/");
    return at == std::string::npos ? path : path.substr(at + 1);
}

// MAGERIE_APP (Magerie.exe or its folder), else the Magerie.exe beside this
// tool, else the default install: Get-AppBinary's order.
std::string AppBinary() {
    if (const std::string app = Env("MAGERIE_APP"); !app.empty()) {
        const std::string inFolder = os::JoinPath(app, "Magerie.exe");
        if (os::PathExists(inFolder)) return inFolder;
        return os::PathExists(app) ? app : std::string();
    }
    const std::string beside = os::JoinPath(DirOf(os::CurrentExecutablePath()), "Magerie.exe");
    if (os::PathExists(beside)) return beside;
    if (const std::string local = Env("LOCALAPPDATA"); !local.empty()) {
        const std::string installed = os::JoinPath(os::JoinPath(os::JoinPath(local, "Magerie"), "current"), "Magerie.exe");
        if (os::PathExists(installed)) return installed;
    }
    return {};
}

std::map<std::string, std::string> ReadRuntimeFile(const std::string& path) {
    std::map<std::string, std::string> f;
    std::string text;
    if (!os::ReadFileBytes(path, text)) return f;
    size_t at = 0;
    while (at < text.size()) {
        size_t end = text.find('\n', at);
        if (end == std::string::npos) end = text.size();
        std::string line = text.substr(at, end - at);
        at = end + 1;
        if (!line.empty() && line.back() == '\r') line.pop_back();
        const size_t eq = line.find('=');
        if (eq != std::string::npos && eq > 0) f[line.substr(0, eq)] = line.substr(eq + 1);
    }
    return f;
}

void Err(const std::string& s) {
    std::fwrite(s.data(), 1, s.size(), stderr);
    std::fflush(stderr);
}

void PrintLogTail(const std::string& log) {
    std::string text;
    if (!os::ReadFileBytes(log, text)) return;
    size_t from = text.size(), lines = 0;
    while (from > 0 && lines <= 15) {
        from--;
        if (text[from] == '\n' && from + 1 < text.size()) lines++;
    }
    if (lines > 15) from++;
    Err(text.substr(from));
    if (!text.empty() && text.back() != '\n') Err("\n");
}

Reply Post(const std::string& runDir, long pid, const std::string& op) {
    std::map<std::string, std::string> req{
        {"verb", "cli"}, {"target", std::to_string(pid)}, {"op", op},
        {"busy", std::to_string(Seconds("MAGERIE_CLI_BUSY_SECONDS", 5))},
        {"max", std::to_string(Seconds("MAGERIE_CLI_MAX_SECONDS", 50))}};
    return Call(runDir, req);
}

} // namespace

int RunScript(const std::vector<std::string>& args, const std::string& runDir) {
    if (runDir.empty() || !Env("MAGERIE_HOST").empty() || !Env("MAGERIE_TARGET").empty() || !Env("MAGERIE_INSTANCE").empty()) return kDecline;
    std::string typed;  // the script as the command named it
    std::string file, out;
    bool light = false;
    std::vector<std::string> scriptArgs;
    for (size_t i = 0; i < args.size(); i++) {
        const std::string& a = args[i];
        // --light: the app's Direct3D device is WARP, off the graphics card.
        if (a == "--light") {
            light = true;
            continue;
        }
        if (a == "--") {
            scriptArgs.assign(args.begin() + static_cast<long>(i) + 1, args.end());
            break;
        }
        if (a == "-o") {
            if (i + 1 >= args.size() || args[i + 1].empty() || args[i + 1][0] == '~') return kDecline;
            out = AbsolutePath(args[++i]);
            continue;
        }
        if (a.empty() || a[0] == '-' || a[0] == '~' || !file.empty()) return kDecline;
        file = AbsolutePath(a);
        typed = a;
    }
    std::string source;
    if (file.empty() || !os::ReadFileBytes(file, source)) return kDecline;
    if (source.compare(0, 3, "\xEF\xBB\xBF") == 0) source.erase(0, 3);
    const std::string exe = AppBinary();
    if (exe.empty()) return kDecline;

    std::string op = "{\"op\":\"call\",\"tool\":\"run_script\",\"args\":{\"source\":" + JsonString(source) +
        ",\"name\":" + JsonString(NameOf(file)) + ",\"dir\":" + JsonString(DirOf(file)) + ",\"args\":[";
    for (size_t i = 0; i < scriptArgs.size(); i++) op += (i ? "," : "") + JsonString(scriptArgs[i]);
    op += "]";
    if (!out.empty()) op += ",\"saveTo\":" + JsonString(out);
    op += "}}";

    // The child gets none of this shell's Magerie connection (Start-Headless).
    for (const char* k : {"MAGERIE_MCP_URL", "MAGERIE_MCP_HELPER", "MAGERIE_MCP_PID", "MAGERIE_MCP_WINDOW", "MAGERIE_MCP_SHELL_TOKEN",
                          "MAGERIE_TERMINAL_ID", "MAGERIE_INSTANCE", "MAGERIE_TARGET", "MAGERIE_INSTANCE_OWNER", "MAGERIE_MCP_PORT",
                          "MAGERIE_STDERR_TO_CONSOLE"}) {
        os::UnsetEnv(k);
    }
    std::string session = Env("MAGERIE_SESSION");
    if (session.empty()) session = Env("CLAUDE_CODE_SESSION_ID");
    if (!session.empty()) os::SetEnv("MAGERIE_INSTANCE_OWNER", session);
    const std::string port = Env("MAGERIE_HEADLESS_PORT");
    os::SetEnv("MAGERIE_MCP_PORT", port.empty() ? "7970" : port);

    char tag[16];
    std::snprintf(tag, sizeof tag, "%08x", static_cast<unsigned>(std::random_device{}()));
    const std::string stem = os::JoinPath(os::TempDir(), std::string("magerie-headless-") + tag);
    const std::string log = stem + ".log";
    std::string error;
    std::vector<std::string> appArgs{"--headless", "--parent-pipe"};
    if (light) appArgs.push_back("--light");
    auto app = StartHeldApp(exe, appArgs, log, stem + ".out.log", error);
    if (!app) {
        Err("magerie: could not start " + exe + " (" + error + ")\n");
        return 3;
    }

    // Up when its runtime file says server=on: woken by the folder's change,
    // not a poll (the app writes the file right after its server listens).
    const std::string info = os::JoinPath(runDir, std::to_string(app->Pid()) + ".info");
    const int startS = Seconds("MAGERIE_START_SECONDS", 60);
    const auto until = std::chrono::steady_clock::now() + std::chrono::seconds(startS);
    app->WaitExitOrDirChange(runDir, 0);
    for (;;) {
        if (app->Exited(0)) {
            Err("magerie: Magerie stopped while starting. The end of its log, " + log + ":\n");
            PrintLogTail(log);
            return 3;
        }
        const auto f = ReadRuntimeFile(info);
        if (auto s = f.find("server"); s != f.end() && s->second == "on" && f.count("url") && !f.at("url").empty()) break;
        const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(until - std::chrono::steady_clock::now()).count();
        if (left <= 0) {
            app->ClosePipe();
            Err("magerie: Magerie did not come up within " + std::to_string(startS) + " s, so it was stopped. Its log: " + log + "\n");
            return 3;
        }
        // The cap covers a change the folder watch missed.
        app->WaitExitOrDirChange(runDir, static_cast<int>(left < 250 ? left : 250));
    }
    // The app republishes its runtime file as it settles, and a read mid-replace
    // lists no instance: resolve before posting, until it names the app.
    const std::string pidSpec = std::to_string(app->Pid());
    while (AgentRouter::Resolve(AgentRouter::ReadInstances(runDir), pidSpec, AgentRouter::Home{}, "").exitCode != 0 &&
           !app->Exited(0) && std::chrono::steady_clock::now() < until) {
        app->WaitExitOrDirChange(runDir, 50);
    }

    os::SetBinaryStdio();
    os::StartSockets();
    const Reply r = Post(runDir, app->Pid(), op);
    std::fwrite(r.body.data(), 1, r.body.size(), stdout);
    std::fflush(stdout);
    if (!r.err.empty()) Err(r.err);
    if (!r.target.empty() && Env("MAGERIE_QUIET").empty()) Err("magerie: on " + r.target + "\n");

    // Its board was this run's alone: the pipe closing quits it at once, with
    // no save (-o saved it), and ends it 15 s on if the quit does not finish.
    // Not quit_app: that waits 0.25 s for its reply to go out (fd9cf7dda).
    app->ClosePipe();
    while (!app->Exited(200)) {}
    // Another board open: it did not change, and how to run on it.
    const std::string note = AgentRouter::OffBoardNote(AgentRouter::ReadInstances(runDir), app->Pid(), typed, r.exit);
    if (!note.empty()) Err("magerie: " + note + "\n");
    return r.exit;
}

} // namespace magerie::route
