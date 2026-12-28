#include "runtime/TestConfig.h"
#include "MagerieDevBuild.h"   // generated: MAGERIE_DEV_BUILD_ENABLED (item 20)

#include <atomic>
#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <string>
#include <system_error>

namespace magerie {

// The artifact marker the release lanes check (item 20):
// the built executable carries exactly one of "magerie:dev-build=1" or
// "magerie:dev-build=0", so a lane can ask the BINARY it is about to ship,
// not the last configure (a skipped build reuses whatever is on disk).
// Read through a volatile pointer so no optimiser folds the string away,
// and never compared against the other value's literal, which would put
// both strings in every binary.
#if MAGERIE_DEV_BUILD_ENABLED
#define MAGERIE_DEV_BUILD_MARKER "magerie:dev-build=1"
#else
#define MAGERIE_DEV_BUILD_MARKER "magerie:dev-build=0"
#endif
static const char* volatile g_devBuildMarker = MAGERIE_DEV_BUILD_MARKER;

bool IsDevBuild() {
    const char* marker = g_devBuildMarker;
    return marker[sizeof(MAGERIE_DEV_BUILD_MARKER) - 2] == '1';
}

TestConfig TestConfig::Parse(int argc, const char* argv[]) {
    TestConfig config;

    for (int i = 1; i < argc; i++) {
        std::string arg = argv[i];

        // "--test <path>" takes the next argument only when it is not
        // itself a flag, so "--test --test-log=<file>" stays a flagged run.
        if (arg == "--test" && i + 1 < argc && std::string(argv[i + 1]).rfind("--", 0) != 0) {
            config.testMode = true;
            config.testPath = argv[++i];
        } else if (arg == "--headless") {
            config.headless = true;
        } else if (arg.rfind("--export-job=", 0) == 0 && arg.size() > 13) {
            config.exportJob = arg.substr(13);
            config.headless = true;
        } else if (arg == "--light") {
            config.light = true;
        } else if (arg == "--parent-pipe") {
            config.parentPipe = true;
            config.headless = true;
        } else if (arg.rfind("--test=", 0) == 0) {
            config.testMode = true;
            config.testPath = arg.substr(7);
        } else if (arg.rfind("--test-log=", 0) == 0) {
            config.testLogPath = arg.substr(11);
        } else if (arg == "--test") {
            // --test without path - just enable test mode
            config.testMode = true;
        } else if (arg == "--agent-window") {
            config.agentWindow = true;
        } else if (arg == "--dev-ui") {
            config.devUI = true;
        } else if (arg == "--background") {
            config.background = true;
        } else if (arg.rfind("--name=", 0) == 0) {
            config.instanceName = arg.substr(7);
        } else if (arg.rfind("--viewport=", 0) == 0) {
            char* end = nullptr;
            const long w = std::strtol(arg.c_str() + 11, &end, 10);
            const long h = (end && *end == 'x') ? std::strtol(end + 1, nullptr, 10) : 0;
            if (w >= 64 && h >= 64 && w <= 8192 && h <= 8192) {
                config.viewportWidth = static_cast<int>(w);
                config.viewportHeight = static_cast<int>(h);
            }
        } else if (arg.rfind("--scale=", 0) == 0) {
            const float s = std::strtof(arg.c_str() + 8, nullptr);
            if (s >= 1.0f && s <= 4.0f) config.viewportScale = s;
        } else if (config.openPath.empty() && arg.size() > 4 && arg.rfind("--", 0) != 0 &&
                   ((arg.size() > 5 && arg.compare(arg.size() - 5, 5, ".mage") == 0) || arg.compare(arg.size() - 4, 4, ".mgr") == 0)) {
            // A board, or a take: the JS boot opens a .mgr as its replay
            // (App.tsx, openTakeReplay), on a scratch clone of the take's
            // board, so a save never writes the take.
            config.openPath = arg;
        }
    }
    if (const char* e = std::getenv("MAGERIE_INSTANCE_NAME")) {
        if (*e && config.instanceName.empty()) config.instanceName = e;
    }
    // A name is a runtime-file value and a CLI argument: letters, digits,
    // '-' and '_', at most 40.
    if (!config.instanceName.empty()) {
        bool ok = config.instanceName.size() <= 40;
        for (char ch : config.instanceName) {
            if (!std::isalnum(static_cast<unsigned char>(ch)) && ch != '-' && ch != '_') ok = false;
        }
        if (!ok) {
            std::fprintf(stderr, "magerie: instance name \"%s\" ignored: letters, digits, - and _ only, at most 40\n",
                         config.instanceName.c_str());
            config.instanceName.clear();
        }
    }
    if (const char* e = std::getenv("MAGERIE_PARENT_GRACE_MS")) {
        const int ms = std::atoi(e);
        if (ms > 0 && ms < config.parentGraceMs) config.parentGraceMs = ms;
    }
    if (const char* e = std::getenv("MAGERIE_DEV_UI")) {
        if (*e && std::string(e) != "0") config.devUI = true;
    }
    if (const char* e = std::getenv("MAGERIE_BACKGROUND")) {
        if (*e && std::string(e) != "0") config.background = true;
    }
    if (config.devUI && !IsDevBuild()) {
        config.devUI = false;
        std::fprintf(stderr, "magerie: --dev-ui / MAGERIE_DEV_UI ignored: this is a release build "
            "(dev UI needs a MAGERIE_DEV_BUILD=ON configure, which ./run.sh and .\\run.ps1 do)\n");
    }
    if (config.testMode && !config.testPath.empty()) {
        std::error_code ec;
        const std::u8string u8(config.testPath.begin(), config.testPath.end());
        if (!std::filesystem::exists(std::filesystem::path(u8), ec)) {
            std::fprintf(stderr, "magerie: --test %s: no such bundle. A test filter goes to the runner: "
                "./test.sh --filter <file>, .\\test.ps1 -Filter <file>\n", config.testPath.c_str());
            std::exit(2);
        }
    }
    return config;
}

// Global test configuration
TestConfig g_testConfig;

namespace {
std::atomic<int> g_silencedAudioStarts{0};
std::atomic<bool> g_forceUntapped{false};
std::atomic<bool> g_forceSoundOff{false};
std::atomic<int> g_soundOutputsOpened{0};
}

bool TestAudioSilenced() {
#ifdef __APPLE__
    if (!g_testConfig.testMode) return false;
    if (g_forceUntapped.load()) return true;
    static const bool tapped = std::getenv("MAGERIE_TEST_AUDIO_MUTED") != nullptr
        || std::getenv("MAGERIE_TEST_AUDIBLE") != nullptr;
    return !tapped;
#else
    return false;   // test.sh's tap is macOS only; the Windows engine reads none of this
#endif
}

void NoteSilencedAudioStart() {
    if (g_silencedAudioStarts.fetch_add(1) == 0 && !g_forceUntapped.load()) {
        fprintf(stderr, "[audio] SILENCED: a --test run with no muted tap played sound; run it through test.sh "
                        "(or MAGERIE_TEST_AUDIBLE=1 to hear it). The run fails.\n");
    }
}

int SilencedAudioStarts() { return g_silencedAudioStarts.load(); }
void ForceTestAudioUntapped(bool on) { g_forceUntapped.store(on); }
void ResetSilencedAudioStarts() { g_silencedAudioStarts.store(0); }

bool SoundOutputAllowed() { return !g_testConfig.headlessHost && !g_forceSoundOff.load(); }
void ForceSoundOutputOffForTests(bool on) { g_forceSoundOff.store(on); }
void NoteSoundOutputOpened() { g_soundOutputsOpened.fetch_add(1); }
int SoundOutputsOpened() { return g_soundOutputsOpened.load(); }

namespace {
std::atomic<int> g_attentionAsked{0};
std::atomic<int> g_attentionDeclined{0};
}

bool MayRequestAttention() {
    g_attentionAsked.fetch_add(1);
    if (!g_testConfig.testMode && !g_testConfig.background) return true;
    g_attentionDeclined.fetch_add(1);
    return false;
}

AttentionRequests AttentionRequestsForTests() {
    return { g_attentionAsked.load(), g_attentionDeclined.load() };
}

} // namespace magerie
