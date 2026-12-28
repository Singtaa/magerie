#include "voice/StreamingSpeechEngine.h"

#include "json/Json.h"
#include "voice/SpeechIntake.h"
#include "voice/SpeechResults.h"
#include "voice/SpeechWav.h"

#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <cstdio>
#include <exception>
#include <future>
#include <mutex>
#include <optional>
#include <system_error>
#include <thread>
#include <utility>
#include <vector>

namespace magerie {

namespace {

using Clock = std::chrono::steady_clock;

constexpr std::chrono::milliseconds kReopenEvery{100};
constexpr const char* kBroke = "The speech model stopped working.";

double Ms(Clock::duration d) { return std::chrono::duration<double, std::milli>(d).count(); }
Clock::duration FromMs(double ms) { return std::chrono::duration_cast<Clock::duration>(std::chrono::duration<double, std::milli>(ms)); }

// One recording. Its thread owns it: the engine may forget it at any time.
class Session : public std::enable_shared_from_this<Session> {
public:
    Session(std::shared_ptr<const SpeechEngineParts> parts, SpeechRequest request, std::function<void(const std::string&)> onResult,
            std::shared_ptr<std::atomic<int>> holding)
        : _parts(std::move(parts)), _request(std::move(request)), _onResult(std::move(onResult)),
          _micId(_request.mic), _intake(kSpeechMicRate, [this](const std::string& json) { Send(json); }), _holding(std::move(holding)) {
        if (_request.listening) _intake.Open(0);
    }

    bool Begin() {
        ++*_holding;
        try {
            std::thread([self = shared_from_this()] { self->Run(); }).detach();
        } catch (const std::system_error&) {
            --*_holding;
            return false;
        }
        return true;
    }

    void Stop() {
        std::lock_guard<std::mutex> lock(_mutex);
        _stopping = true;
        _wake.notify_all();
    }

    void Cancel() {
        {
            std::lock_guard<std::mutex> lock(_mutex);
            _cancelled = true;
            _wake.notify_all();
        }
        // Waits out a result on its way: none comes after this.
        std::lock_guard<std::mutex> lock(_sendMutex);
        _onResult = nullptr;
    }

    void Listen(bool on) {
        std::lock_guard<std::mutex> lock(_mutex);
        if (_stopping || _cancelled || _ended) return;
        if (on) _intake.Open(Now());
        else _intake.Close(Now());
        _wake.notify_all();
    }

    void SetMic(const std::string& id) {
        std::lock_guard<std::mutex> lock(_mutex);
        if (id == _micId) return;
        _micId = id;
        _micChanged = true;
        _wake.notify_all();
    }

    void Cut(double at, bool before) {
        std::lock_guard<std::mutex> lock(_mutex);
        if (_stopping || _cancelled || _ended) return;
        _intake.Cut(at, before);
        _wake.notify_all();
    }

    // Stopped, cancelled, or ended by itself: another may start.
    bool Over() {
        std::lock_guard<std::mutex> lock(_mutex);
        return _stopping || _cancelled || _ended;
    }

private:
    struct Loaded {
        std::unique_ptr<ISpeechDecoder> decoder;
        std::string error;
    };

    void Run() {
        std::string error;
        try {
            error = _request.wavPath.empty() ? Hear() : Read();
        } catch (const std::exception&) {
            error = kBroke;
        }
        // The model is gone by now, whichever way it ended.
        --*_holding;
        if (!error.empty()) SendError(error);
        {
            std::lock_guard<std::mutex> lock(_mutex);
            _ended = true;
        }
        Send("{\"kind\":\"done\"}");
    }

    // The mic, open while somebody listens, until Stop, Cancel or its loss.
    // "" or what went wrong.
    std::string Hear() {
        // On a thread of its own: what is said meanwhile is kept, whenever the mic opens.
        auto loading = std::async(std::launch::async, [this] {
            Loaded loaded;
            const auto from = Clock::now();
            try {
                loaded.decoder = _parts->loadDecoder(_request.modelDir, loaded.error);
            } catch (const std::exception&) {
                loaded.error = kBroke;
            }
            if (loaded.decoder) std::fprintf(stderr, "[voice] speech model loaded in %.0f ms\n", Ms(Clock::now() - from));
            else std::fprintf(stderr, "[voice] speech model not loaded: %s\n", loaded.error.c_str());
            std::lock_guard<std::mutex> lock(_mutex);
            _loaded = true;
            _wake.notify_all();
            return loaded;
        });
        MicKeeper mic(*this);
        std::unique_ptr<ISpeechDecoder> decoder;
        std::optional<SpeechResults> results;
        std::string error;
        const auto take = [&] {
            Loaded loaded = loading.get();
            error = loaded.error;
            decoder = std::move(loaded.decoder);
            if (decoder) results.emplace(*decoder, kSpeechMicRate, _parts->lateMs, [this](const std::string& json) { Send(json); });
            return decoder != nullptr;
        };
        for (bool over = false; !over;) {
            bool stop = false, loaded = false;
            {
                std::unique_lock<std::mutex> lock(_mutex);
                for (;;) {
                    const auto shutBy = _intake.ShutBy();
                    if (shutBy && Now() >= *shutBy) _intake.Shut();
                    if (_stopping || _cancelled || mic.Due() || (_loaded && !results) || (results && Ready(kSpeechMicRate))) break;
                    auto until = mic.NextTry();
                    if (shutBy) until = std::min(until, _start + FromMs(*shutBy));
                    if (until == Clock::time_point::max()) _wake.wait(lock);
                    else _wake.wait_until(lock, until);
                }
                stop = _stopping || _cancelled;
                loaded = _loaded;
            }
            if (stop) mic.Close();
            else mic.Tend();
            over = stop || !mic.Failed().empty();
            if (Cancelled()) return "";
            // At the end its load is waited for: what was said meanwhile is still decoded.
            if (!results && (loaded || over) && !take()) return error;
            if (!results) continue;
            Guarded(*results, [&] { Feed(*results, kSpeechMicRate, over); });
        }
        std::lock_guard<std::mutex> lock(_mutex);
        return _stopping ? "" : mic.Failed();
    }

    // The mic of the session's thread: open while the intake is. One that is
    // lost is opened again, whichever is the default then.
    class MicKeeper {
    public:
        explicit MicKeeper(Session& session) : _session(session) {
            _sink.audio = [&session](const float* samples, size_t count, Clock::time_point at) { session.TakeSound(samples, count, at); };
            _sink.lost = [&session](const std::string& why) {
                std::lock_guard<std::mutex> lock(session._mutex);
                session._lost = why;
                session._wake.notify_all();
            };
        }

        // Tend has something to do. The session's mutex held.
        bool Due() const {
            if (!_session._lost.empty() || _session._micChanged) return true;
            const bool open = _session._intake.IsOpen();
            return _mic ? !open : open && Clock::now() >= _nextTry;
        }
        // When it is due by itself. The session's mutex held.
        Clock::time_point NextTry() const { return !_mic && _session._intake.IsOpen() ? _nextTry : Clock::time_point::max(); }
        // No mic, and none will come: why.
        const std::string& Failed() const { return _failed; }

        void Tend() {
            bool open = false;
            size_t heard = 0;
            std::string lost, id;
            bool changed = false;
            {
                std::lock_guard<std::mutex> lock(_session._mutex);
                id = _session._micId;
                changed = std::exchange(_session._micChanged, false);
                open = _session._intake.IsOpen();
                heard = _session._intake.Heard();
                lost = _session._lost;
            }
            // Another was picked: this one goes, and its loss with it.
            if (changed || !open) Close();
            if (!open) return;
            if (changed) lost.clear();
            if (!lost.empty()) {
                Drop();
                // One that keeps failing with no sound between does not start the time anew.
                if (_why.empty() || heard > _heardBefore) _giveUp = Clock::now() + _session._parts->reopenFor;
                _heardBefore = heard;
                _why = lost;
                _nextTry = Clock::now() + kReopenEvery;
                return;
            }
            if (_mic || Clock::now() < _nextTry) return;
            if (!_why.empty() && Clock::now() >= _giveUp) {
                _failed = _why;
                return;
            }
            std::string error;
            _mic = _session._parts->openMic(id, _sink, error);
            if (_mic) {
                const SpeechMicInfo which = _mic->Which();
                if (!which.id.empty()) _session.Send("{\"kind\":\"using\",\"id\":" + json::Quote(which.id) + ",\"name\":" + json::Quote(which.name) + "}");
                return;
            }
            if (_why.empty()) _failed = error;
            else _nextTry = Clock::now() + kReopenEvery;
        }

        void Close() {
            Drop();
            _why.clear();
            _nextTry = {};
        }

    private:
        void Drop() {
            _mic.reset();
            // It may have been lost as it closed.
            std::lock_guard<std::mutex> lock(_session._mutex);
            _session._lost.clear();
        }

        Session& _session;
        SpeechMicSink _sink;
        std::unique_ptr<ISpeechMic> _mic;
        std::string _why;   // the last loss, until it closes
        std::string _failed;
        size_t _heardBefore = 0;
        Clock::time_point _giveUp{};
        Clock::time_point _nextTry{};
    };

    // The mic's thread.
    void TakeSound(const float* samples, size_t count, Clock::time_point at) {
        std::lock_guard<std::mutex> lock(_mutex);
        if (_stopping || _cancelled) return;
        _intake.Take(samples, count, Ms(at - _start));
        if (Ready(kSpeechMicRate)) _wake.notify_all();
    }

    // The wav, as a mic would hear it from the start on when `realtime`: a quiet
    // room after its end. Stop lets the file end first (as the Mac's); its end waits for Stop.
    std::string Read() {
        SpeechAudio audio;
        std::string error;
        if (!ReadSpeechWav(_request.wavPath, audio, error)) return error;
        auto decoder = _parts->loadDecoder(_request.modelDir, error);
        if (!decoder) return error;
        {
            std::lock_guard<std::mutex> lock(_mutex);
            _intake.SetRate(audio.rate);
        }
        SpeechResults results(*decoder, audio.rate, _parts->lateMs, [this](const std::string& json) { Send(json); });
        Guarded(results, [&] {
            const size_t step = static_cast<size_t>(audio.rate) / 10;
            const std::vector<float> quiet(step, 0.0f);
            for (size_t at = 0;;) {
                const bool said = at < audio.samples.size();
                const size_t count = said ? std::min(step, audio.samples.size() - at) : step;
                {
                    std::unique_lock<std::mutex> lock(_mutex);
                    if (!said && (_stopping || !_request.realtime)) break;
                    if (_request.realtime) _wake.wait_until(lock, _start + FromMs(static_cast<double>(at + count) * 1000 / audio.rate), [&] { return _cancelled; });
                    if (_cancelled) return;
                    _intake.Take(said ? audio.samples.data() + at : quiet.data(), count, static_cast<double>(at) * 1000 / audio.rate);
                }
                at += count;
                Feed(results, audio.rate, false);
            }
            {
                std::lock_guard<std::mutex> lock(_mutex);
                _intake.End();
            }
            for (bool stop = false; !stop;) {
                {
                    std::unique_lock<std::mutex> lock(_mutex);
                    _wake.wait(lock, [&] { return _stopping || _cancelled || _intake.Marked(); });
                    stop = _stopping || _cancelled;
                }
                Feed(results, audio.rate, stop);
            }
        });
        return "";
    }

    // Enough was heard for the decoder. The mutex held.
    bool Ready(int rate) const { return _intake.Waiting() >= static_cast<size_t>(rate) / 10 || _intake.Marked(); }

    // What was heard since the last time, to the decoder; `last`: no more comes.
    void Feed(SpeechResults& results, int rate, bool last) {
        SpeechIntake::Batch batch;
        {
            std::lock_guard<std::mutex> lock(_mutex);
            if (last) _intake.End();
            batch = _intake.Drain();
        }
        const size_t step = static_cast<size_t>(rate) / 10;
        size_t at = 0;
        const auto hear = [&](size_t to) {
            while (at < to && !Cancelled()) {
                const size_t count = std::min(step, to - at);
                results.Feed(batch.sound.data() + at, count);
                at += count;
            }
        };
        for (const SpeechIntake::Mark& mark : batch.marks) {
            hear(mark.at);
            if (Cancelled()) return;
            if (mark.kind == SpeechIntake::Mark::Kind::Clock) {
                results.SetClock(mark.ms);
                continue;
            }
            results.EndPart();
            if (mark.kind == SpeechIntake::Mark::Kind::Cut) Send("{\"kind\":\"said\",\"at\":" + std::to_string(mark.ms) + "}");
        }
        hear(batch.sound.size());
        if (last && !Cancelled()) results.EndPart();
    }

    // A decoder that throws still leaves the words it gave.
    template <typename Decode>
    void Guarded(SpeechResults& results, Decode decode) {
        try {
            decode();
        } catch (const std::exception&) {
            results.Flush();
            throw;
        }
    }

    bool Cancelled() {
        std::lock_guard<std::mutex> lock(_mutex);
        return _cancelled;
    }

    double Now() const { return Ms(Clock::now() - _start); }

    void SendError(const std::string& message) { Send("{\"kind\":\"error\",\"message\":" + json::Quote(message) + "}"); }

    // With the mutex held or not: this lock is the inner one.
    void Send(const std::string& json) {
        std::lock_guard<std::mutex> lock(_sendMutex);
        if (_onResult) _onResult(json);
    }

    const std::shared_ptr<const SpeechEngineParts> _parts;
    const SpeechRequest _request;
    const Clock::time_point _start = Clock::now();

    std::mutex _sendMutex;   // held while a result goes out
    std::function<void(const std::string&)> _onResult;

    std::mutex _mutex;
    std::condition_variable _wake;
    bool _stopping = false;
    bool _cancelled = false;
    bool _ended = false;
    bool _loaded = false;
    std::string _lost;
    std::string _micId;
    bool _micChanged = false;
    SpeechIntake _intake;

    const std::shared_ptr<std::atomic<int>> _holding;
};

class StreamingSpeechEngine final : public ISpeechEngine {
public:
    explicit StreamingSpeechEngine(SpeechEngineParts parts) : _parts(std::make_shared<const SpeechEngineParts>(std::move(parts))) {}

    std::string Availability() override { return ""; }
    std::string MicPermission() override { return _parts->micPermission ? _parts->micPermission() : ""; }

    bool Start(const SpeechRequest& request, std::function<void(const std::string&)> onResult) override {
        if (_session && !_session->Over()) return false;
        auto session = std::make_shared<Session>(_parts, request, std::move(onResult), _holding);
        if (!session->Begin()) return false;
        _session = std::move(session);
        return true;
    }

    void Stop() override {
        if (_session) _session->Stop();
    }

    void Cancel() override {
        if (_session) _session->Cancel();
        _session.reset();
    }

    void Cut(double at, bool before) override {
        if (_session) _session->Cut(at, before);
    }

    std::vector<SpeechMicInfo> Mics() override { return _parts->mics ? _parts->mics() : std::vector<SpeechMicInfo>{}; }
    void SetMic(const std::string& id) override {
        if (_session) _session->SetMic(id);
    }

    void Listen(bool on) override {
        if (_session) _session->Listen(on);
    }

    bool NeedsModel() override { return true; }
    bool HoldsFiles() override { return *_holding > 0; }

private:
    const std::shared_ptr<const SpeechEngineParts> _parts;
    // The last one started. Main thread, as every call here.
    std::shared_ptr<Session> _session;
    // The sessions whose model is not closed yet.
    const std::shared_ptr<std::atomic<int>> _holding = std::make_shared<std::atomic<int>>(0);
};

} // namespace

std::unique_ptr<ISpeechEngine> MakeStreamingSpeechEngine(SpeechEngineParts parts) {
    return std::make_unique<StreamingSpeechEngine>(std::move(parts));
}

} // namespace magerie
