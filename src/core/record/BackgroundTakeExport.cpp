#include "record/BackgroundTakeExport.h"

#include "json/Json.h"
#include "runtime/PlatformServices.h"

#include <cstdio>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <system_error>

namespace magerie {

namespace {

constexpr const char* kPrefix = "magerie-export: ";

std::filesystem::path Path(const std::string& utf8) {
    return std::filesystem::path(std::u8string(utf8.begin(), utf8.end()));
}

std::string Utf8(const std::filesystem::path& p) {
    const std::u8string u8 = p.u8string();
    return std::string(u8.begin(), u8.end());
}

// The writer's temp file beside the .mp4 (AppleVideoFileWriter's name).
std::filesystem::path WritingPath(const std::string& out) {
    const std::filesystem::path p = Path(out);
    return p.parent_path() / Path("." + Utf8(p.stem()) + ".writing.mp4");
}

std::string Failed(const std::string& error) {
    return std::string("{\"type\":\"finished\",\"ok\":false,\"path\":\"\",\"error\":") + json::Quote(error) +
           ",\"endedBy\":\"failed\",\"seconds\":0,\"takeMs\":0,\"frames\":0,\"newFrames\":0,\"readBack\":0,\"dropped\":0,\"videoLate\":0,\"width\":0,"
           "\"height\":0,\"audioFrames\":0,\"soundOutput\":false,\"background\":true}";
}

}  // namespace

bool BackgroundTakeExport::Available() {
    return Platform().headlessExport;
}

std::unique_ptr<BackgroundTakeExport> BackgroundTakeExport::Start(const BackgroundExportSpec& spec, std::string* error) {
    auto fail = [&](const std::string& why) -> std::unique_ptr<BackgroundTakeExport> {
        if (error) *error = why;
        return nullptr;
    };
    if (spec.exe.empty()) return fail("Export is not available here yet");
    if (spec.width <= 0 || spec.height <= 0) return fail("The take has no window size to export at");
    std::error_code ec;
    const std::filesystem::path dir = Path(spec.jobDir);
    std::filesystem::remove_all(dir, ec);
    std::filesystem::create_directories(dir / "data", ec);
    if (ec) return fail("The export's work folder could not be made");
    {
        std::ofstream job(dir / "job.json", std::ios::binary);
        job << "{\"take\":" << json::Quote(spec.take) << ",\"out\":" << json::Quote(spec.out) << ",\"fps\":" << spec.fps
            << ",\"cursor\":" << (spec.cursor ? "true" : "false") << ",\"keys\":" << (spec.keys ? "true" : "false") << "}";
        if (!job) return fail("The export's job could not be written");
    }
    char scale[32];
    std::snprintf(scale, sizeof(scale), "%g", spec.scale);
    // A dev build's UI-driving door stays the parent's (MAGERIE_DEV_UI);
    // the child has no one to drive it.
    std::vector<std::pair<std::string, std::string>> env = {{"MAGERIE_DEV_UI", ""}};
    env.insert(env.end(), spec.env.begin(), spec.env.end());
    const std::vector<std::string> args = {
        "--export-job=" + spec.jobDir,
        "--viewport=" + std::to_string(spec.width) + "x" + std::to_string(spec.height),
        std::string("--scale=") + scale,
        spec.take,
    };
    auto job = std::unique_ptr<BackgroundTakeExport>(new BackgroundTakeExport());
    job->_spec = spec;
    job->_child = os::StartProcess(spec.exe, args, env, Utf8(dir / "log"));
    if (!job->_child) {
        std::filesystem::remove_all(dir, ec);
        return fail("The background export did not start");
    }
    std::fprintf(stderr, "[export] background: pid %ld, %dx%d at %s, %s\n", job->_child->Pid(), spec.width, spec.height, scale,
                 spec.out.c_str());
    return job;
}

BackgroundTakeExport::~BackgroundTakeExport() {
    if (_child) {
        Gone();
        _child->CloseInput();
    }
    std::error_code ec;
    // A child that did not finish its file leaves none: it cancels on the
    // EOF, and a temp file a killed one left goes here.
    if (!_finishedOk && !_spec.out.empty()) std::filesystem::remove(WritingPath(_spec.out), ec);
    if (_gone) std::filesystem::remove_all(Path(_spec.jobDir), ec);
    // Still running: it is reaped beside this (os::StartProcess), and its
    // folder stays in the temp folder.
}

bool BackgroundTakeExport::Gone() {
    if (_gone) return true;
    if (!_child || !_child->Exited(&_status)) return false;
    _gone = true;
    return true;
}

void BackgroundTakeExport::Stop() {
    if (_child && !_finished) _child->Write("stop\n");
}

bool BackgroundTakeExport::Poll(const Events& events) {
    if (!_child) return false;
    bool any = false;
    // Its exit first, so the output it wrote before it is all read below.
    const bool gone = Gone();
    _pending += _child->ReadOutput();
    size_t start = 0;
    for (size_t nl; (nl = _pending.find('\n', start)) != std::string::npos; start = nl + 1) {
        const std::string line = _pending.substr(start, nl - start);
        if (line.rfind(kPrefix, 0) == 0) {
            Line(line.substr(std::char_traits<char>::length(kPrefix)), events);
            any = true;
        }
    }
    _pending.erase(0, start);
    if (gone && !_finished) {
        _finished = true;
        const std::string why = LastLogLine();
        std::string error = "The background export stopped";
        if (_status > 0) error += " (exit " + std::to_string(_status) + ")";
        if (!why.empty()) error += ": " + why;
        if (events) events(Failed(error));
        any = true;
    }
    return any;
}

void BackgroundTakeExport::Line(const std::string& text, const Events& events) {
    json::Value v;
    if (!json::Parse(text, v) || !v.IsObject()) return;
    const std::string type = v.StringOr("type", "");
    if (type == "finished") {
        if (_finished) return;
        _finished = true;
        _finishedOk = v.BoolOr("ok", false);
    }
    if (type != "started" && type != "progress" && type != "finished") return;
    // The window's handlers know a background event by its flag.
    std::string json = text;
    const size_t close = json.rfind('}');
    if (close == std::string::npos) return;
    json.insert(close, ",\"background\":true");
    if (events) events(json);
}

std::string BackgroundTakeExport::LastLogLine() const {
    std::ifstream log(Path(_spec.jobDir) / "log", std::ios::binary);
    if (!log) return std::string();
    std::stringstream all;
    all << log.rdbuf();
    std::string text = all.str();
    while (!text.empty() && (text.back() == '\n' || text.back() == '\r' || text.back() == ' ')) text.pop_back();
    const size_t nl = text.rfind('\n');
    std::string last = nl == std::string::npos ? text : text.substr(nl + 1);
    if (last.size() > 300) last = last.substr(last.size() - 300);
    return last;
}

}  // namespace magerie
