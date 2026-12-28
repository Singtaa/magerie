#include "voice/ScriptedSpeech.h"

#include "json/Json.h"

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <fstream>
#include <mutex>
#include <sstream>
#include <thread>

namespace magerie {

namespace {

using Clock = std::chrono::steady_clock;
using Members = std::vector<std::pair<std::string, json::Value>>;

constexpr double kLevelEvery = 100;   // ms, as the Mac's engine
constexpr double kVoice = 0.1;        // RMS while a word is said
constexpr double kRoom = 0.001;       // and between words

/** A result and when it is given out, ms: from the key's down in the file, on
 *  the session's clock once its hold began. */
struct Row {
    double due = 0;
    json::Value result;
};

/** `v` with every time in it `by` ms later, and its `seq` past the finals before. */
json::Value Later(const json::Value& v, double by, double seqs) {
    if (v.IsArray()) {
        std::vector<json::Value> out;
        for (const auto& item : v.AsArray()) out.push_back(Later(item, by, seqs));
        return json::Value::MakeArray(std::move(out));
    }
    if (!v.IsObject()) return v;
    Members out;
    for (const auto& [key, value] : v.AsObject()) {
        const bool time = key == "t0" || key == "t1" || key == "start" || key == "t";
        if (value.IsNumber() && (time || key == "seq")) out.emplace_back(key, json::Value::MakeNumber(value.AsNumber() + (time ? by : seqs)));
        else out.emplace_back(key, Later(value, by, seqs));
    }
    return json::Value::MakeObject(std::move(out));
}

/** The file's holds; `error` says what is wrong with it. */
std::vector<std::vector<Row>> ReadHolds(const std::string& path, std::string& error) {
    std::ifstream file(path, std::ios::binary);
    std::stringstream text;
    text << file.rdbuf();
    json::Value top;
    json::ParseError wrong;
    if (!file) error = "cannot be read";
    else if (!json::Parse(text.str(), top, &wrong)) error = wrong.message + " at byte " + std::to_string(wrong.offset);
    const json::Value* list = top.FindArray("holds");
    if (error.empty() && !list) error = "has no \"holds\"";
    std::vector<std::vector<Row>> holds;
    if (!error.empty()) return holds;
    for (const auto& hold : list->AsArray()) {
        auto& rows = holds.emplace_back();
        double last = 0;
        for (const auto& row : hold.AsArray()) {
            Members result;
            for (const auto& member : row.AsObject()) if (member.first != "at") result.push_back(member);
            last = std::max(last, row.NumberOr("at", last));
            rows.push_back({last, json::Value::MakeObject(std::move(result))});
        }
    }
    return holds;
}

class ScriptedSpeech final : public ISpeechEngine {
public:
    explicit ScriptedSpeech(std::string path) : _path(std::move(path)) {}
    ~ScriptedSpeech() override { Cancel(); }

    std::string Availability() override { return ""; }
    std::string MicPermission() override { return "granted"; }

    bool Start(const SpeechRequest& request, std::function<void(const std::string&)> onResult) override {
        {
            std::lock_guard<std::mutex> lock(_mutex);
            if (_running) return false;
        }
        Join();
        std::string error;
        _holds = ReadHolds(_path, error);
        _onResult = std::move(onResult);
        _start = Clock::now();
        _queue.clear();
        _said.clear();
        _hold = 0;
        _seqs = 0;
        _listening = false;
        _inHold = false;
        _ending = false;
        _running = true;
        if (!error.empty()) Push(0, {{"kind", Text("error")}, {"message", Text("The test voice " + _path + " " + error + ".")}});
        _thread = std::thread([this] { Run(); });
        if (request.listening) Listen(true);
        return true;
    }

    void Stop() override {
        std::lock_guard<std::mutex> lock(_mutex);
        _ending = true;
        _wake.notify_all();
    }

    void Cancel() override {
        {
            std::lock_guard<std::mutex> lock(_mutex);
            _running = false;
            _wake.notify_all();
        }
        Join();
    }

    void Listen(bool on) override {
        std::lock_guard<std::mutex> lock(_mutex);
        if (!_running || _listening == on) return;
        _listening = on;
        const double at = Now();
        Push(at, {{"kind", Text("mic")}, {"open", json::Value::MakeBool(on)}, {"at", Number(at)}});
        // The key's down with the mic closed opens it, and asks for no cut.
        if (!on) _inHold = false;
        else if (!_inHold) BeginHold(at);
    }

    // The key's down begins the next hold (Listen, when the mic was closed); its up is answered once the hold's rows are out.
    void Cut(double at, bool before) override {
        std::lock_guard<std::mutex> lock(_mutex);
        if (!_running) return;
        Push(Now(), {{"kind", Text("cut")}, {"at", Number(at)}, {"t", Number(at)}});
        Push(Now(), {{"kind", Text("said")}, {"at", Number(at)}});
        if (before) BeginHold(at);
        else _inHold = false;
    }

private:
    void BeginHold(double at) {
        _inHold = true;
        if (_hold >= _holds.size()) return;
        double finals = 0;
        for (const Row& row : _holds[_hold++]) {
            json::Value result = Later(row.result, at, _seqs);
            if (row.result.StringOr("kind", "") == "final") finals++;
            if (const auto* words = result.FindArray("words"))
                for (const auto& w : words->AsArray()) _said.emplace_back(w.NumberOr("t0", 0), w.NumberOr("t1", 0));
            _queue.push_back({at + row.due, std::move(result)});
        }
        _seqs += finals;
        _wake.notify_all();
    }

    static json::Value Text(std::string s) { return json::Value::MakeString(std::move(s)); }
    static json::Value Number(double n) { return json::Value::MakeNumber(n); }

    double Now() const { return std::chrono::duration<double, std::milli>(Clock::now() - _start).count(); }

    void Push(double due, Members members) {
        _queue.push_back({due, json::Value::MakeObject(std::move(members))});
        _wake.notify_all();
    }

    void Join() {
        if (_thread.joinable()) _thread.join();
    }

    void Send(std::unique_lock<std::mutex>& lock, const json::Value& result) {
        const std::string line = json::Stringify(result);
        lock.unlock();
        _onResult(line);
        lock.lock();
    }

    void Run() {
        std::unique_lock<std::mutex> lock(_mutex);
        double level = kLevelEvery;
        while (_running) {
            const double now = Now();
            // In order: a row waits for the one before it, as the engine's do.
            if (!_queue.empty() && _queue.front().due <= now) {
                const json::Value result = std::move(_queue.front().result);
                _queue.pop_front();
                Send(lock, result);
                continue;
            }
            if (_ending && _queue.empty()) {
                Send(lock, json::Value::MakeObject({{"kind", Text("done")}}));
                _running = false;
                return;
            }
            if (now >= level) {
                level = now + kLevelEvery;
                if (_listening) {
                    const bool voice = std::any_of(_said.begin(), _said.end(), [&](const auto& w) { return now >= w.first && now - kLevelEvery <= w.second; });
                    Send(lock, json::Value::MakeObject({{"kind", Text("level")}, {"rms", Number(voice ? kVoice : kRoom)}, {"t", Number(now)}}));
                    continue;
                }
            }
            const double next = _queue.empty() ? level : std::min(level, _queue.front().due);
            _wake.wait_for(lock, std::chrono::duration<double, std::milli>(std::max(1.0, next - now)));
        }
    }

    const std::string _path;
    std::mutex _mutex;
    std::condition_variable _wake;
    std::thread _thread;
    std::function<void(const std::string&)> _onResult;
    Clock::time_point _start;
    std::vector<std::vector<Row>> _holds;
    std::deque<Row> _queue;
    /** Every word's span so far, on the session's clock, for the level. */
    std::vector<std::pair<double, double>> _said;
    size_t _hold = 0;
    double _seqs = 0;
    bool _listening = false;
    /** A hold's rows are being given out and its key is not up yet. */
    bool _inHold = false;
    bool _ending = false;
    bool _running = false;
};

} // namespace

std::unique_ptr<ISpeechEngine> MakeScriptedSpeech(std::string path) {
    return std::make_unique<ScriptedSpeech>(std::move(path));
}

} // namespace magerie
