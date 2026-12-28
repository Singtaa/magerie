// magerie-route: which running Magerie window a shell command means.
// The `magerie` CLI (assets/terminal/bin) asks it on every call; the rule
// itself is src/core/runtime/AgentRouter (README.md beside this file).
//
//   magerie-route list [--json] [--session KEY]
//   magerie-route resolve [--target SPEC] [--session KEY]
//                         [--home-pid P] [--home-window W] [--home-url U]
//   magerie-route call    the far end of `magerie --host`: one request on
//                         stdin, one reply on stdout (call.cpp)
//   magerie-route run <script> [-o file] [-- args]
//                         `magerie run` on a headless Magerie of its own,
//                         Windows (run.cpp); exit 120: magerie.cmd runs the
//                         launcher instead
//   magerie-route off-board --self PID --script S [--exit N]
//                         the line a launcher's `magerie run` prints after it
//                         built on its own headless app (PID) while a window
//                         is open; nothing when none is
//
// resolve prints key=value lines (url, target, pid, window, kind, document,
// bin, how, open) and exits 0, or prints why on stderr and exits with the
// CLI's code: 2 usage, 3 not reachable, 4 name one.

#include "tools/route/call.h"
#include "tools/route/held_app.h"

#include "os/Files.h"
#include "runtime/AgentRouter.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

namespace magerie::route {
int RunScript(const std::vector<std::string>& args, const std::string& runDir);
}

namespace {

std::string RunDir() {
    // MAGERIE_AGENT_DIR names the agent dir, as for the launchers and the auth
    // helpers: a --test process sets its own for every child (#1424).
    if (const char* d = std::getenv("MAGERIE_AGENT_DIR"); d && *d) return magerie::os::JoinPath(d, "run");
    const std::string home = magerie::os::HomeDir();
    if (home.empty()) return {};
    return magerie::os::JoinPath(magerie::os::JoinPath(home, ".magerie"), "run");
}

int Usage() {
    std::fprintf(stderr, "usage: magerie-route list [--json] [--session KEY]\n"
                         "       magerie-route resolve [--target SPEC] [--session KEY] [--home-pid P] [--home-window W] [--home-url U]\n"
                         "       magerie-route call < request\n"
                         "       magerie-route off-board --self PID --script S [--exit N]\n");
    return 2;
}

} // namespace

int main(int argc, char** argv) {
    using namespace magerie;
    if (argc < 2) return Usage();
    const std::string verb = argv[1];
    if (verb == "call") return argc == 2 ? route::RunCall(RunDir()) : Usage();
    if (verb == "run") {
        const auto args = route::Utf8Args(argc, argv);
        return route::RunScript(std::vector<std::string>(args.begin() + 2, args.end()), RunDir());
    }
    std::string target, session, self, script, exitCode = "0";
    bool json = false;
    AgentRouter::Home home;
    for (int i = 2; i < argc; i++) {
        const std::string a = argv[i];
        auto value = [&](std::string& into) {
            if (i + 1 >= argc) return false;
            into = argv[++i];
            return true;
        };
        std::string v;
        if (a == "--json") json = true;
        else if (a == "--target") { if (!value(target)) return Usage(); }
        else if (a == "--session") { if (!value(session)) return Usage(); }
        else if (a == "--home-pid") { if (!value(v)) return Usage(); home.pid = std::strtol(v.c_str(), nullptr, 10); }
        else if (a == "--home-window") { if (!value(home.window)) return Usage(); }
        else if (a == "--home-url") { if (!value(home.url)) return Usage(); }
        else if (a == "--self") { if (!value(self)) return Usage(); }
        else if (a == "--script") { if (!value(script)) return Usage(); }
        else if (a == "--exit") { if (!value(exitCode)) return Usage(); }
        else return Usage();
    }
    const auto instances = AgentRouter::ReadInstances(RunDir());
    if (verb == "list") {
        std::printf("%s\n", AgentRouter::FormatList(instances, session, json).c_str());
        return 0;
    }
    if (verb == "off-board") {
        if (script.empty()) return Usage();
        const std::string note = AgentRouter::OffBoardNote(instances, std::strtol(self.c_str(), nullptr, 10), script,
                                                                 std::atoi(exitCode.c_str()));
        if (!note.empty()) std::fprintf(stderr, "magerie: %s\n", note.c_str());
        return 0;
    }
    if (verb == "resolve") {
        const auto r = AgentRouter::Resolve(instances, target, home, session);
        if (r.exitCode != 0) {
            std::fprintf(stderr, "magerie: %s\n", r.error.c_str());
            return r.exitCode;
        }
        std::fputs(AgentRouter::FormatResolved(r).c_str(), stdout);
        return 0;
    }
    return Usage();
}
