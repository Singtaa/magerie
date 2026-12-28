#include "record/TakeExport.h"

#include "async/MainThreadQueue.h"
#include "json/Json.h"
#include "power/LongJob.h"
#include "record/TakeFrameClock.h"
#include "record/TakePlayer.h"
#include "runtime/TestConfig.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <vector>

namespace magerie {

namespace {

std::string Num(double v) {
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%.3f", v);
    return buf;
}

int64_t SteadyNs() {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// The test capture: a window that draws every frame, on the steady clock.
// Its size is the window's at Start, as a platform's capture fixes it then.
class FakeWindowVideo final : public IWindowVideoCapture {
public:
    explicit FakeWindowVideo(const TakeExport::WindowProbe& probe) : _probe(probe) {}
    bool Start(const WindowVideoSettings& settings, Started started, Finished finished, std::string* error) override {
        if (_running) {
            if (error) *error = "A capture runs already";
            return false;
        }
        _running = true;
        _marked = false;
        _settings = settings;
        _finished = std::move(finished);
        _clock = std::make_unique<TakeFrameClock>(settings.fps);
        _result = WindowVideoResult();
        _result.path = settings.path;
        const TakeExport::WindowPixels window = _probe ? _probe() : TakeExport::WindowPixels{};
        const float scale = settings.fullDetail ? std::max(1.0f, window.scale) : 1.0f;
        _result.width = Even(window.width * scale);
        _result.height = Even(window.height * scale);
        MainThreadQueue::Post([started = std::move(started)] {
            if (started) started(true, "");
        });
        return true;
    }
    void Mark() override {
        if (!_running || _marked) return;
        _marked = true;
        const int64_t now = SteadyNs();
        _clock->Note(now, 0);
        Draw(now);
    }
    void NoteTake(double takeMs) override {
        if (!_running || !_marked) return;
        const int64_t now = SteadyNs();
        _clock->Note(now, takeMs);
        Draw(now);
    }
    void Stop() override {
        if (!_running) return;
        _running = false;
        if (_marked) {
            _clock->Finish(_clock->LastTakeMs(), [this](uint64_t, int64_t n) { _result.frames += n; }, [](uint64_t) {});
            _result.ok = true;
            _result.seconds = static_cast<double>(_clock->Written()) / _clock->Fps();
            // A sound running all along at 48 kHz: the samples the take's
            // clock moved through, as a platform's capture keeps them.
            std::vector<TakeFrameClock::Run> runs;
            int64_t movedNs = 0;
            const int64_t startNs = _clock->StartHostNs();
            if (_clock->Moving(startNs, _clock->LastHostNs() - startNs, &runs)) {
                for (const auto& run : runs) movedNs += run.ns;
            }
            _result.audioFrames = static_cast<int64_t>(std::llround(static_cast<double>(movedNs) * 48000 / 1e9));
        } else {
            _result.error = "Stopped before the take played";
        }
        MainThreadQueue::Post([finished = _finished, result = _result] {
            if (finished) finished(result);
        });
    }
    bool IsRunning() const override { return _running; }

private:
    void Draw(int64_t now) {
        _clock->Frame(now, _result.newFrames++);
        _clock->Place([this](uint64_t, int64_t n) { _result.frames += n; }, [](uint64_t) {});
    }
    static int Even(float v) {
        const int r = static_cast<int>(std::lround(v));
        return r - (r % 2);
    }
    const TakeExport::WindowProbe& _probe;
    bool _running = false;
    bool _marked = false;
    WindowVideoSettings _settings;
    Finished _finished;
    std::unique_ptr<TakeFrameClock> _clock;
    WindowVideoResult _result;
};

const char* PhaseName(int phase) {
    static const char* const kNames[] = {"idle", "starting", "armed", "running", "finishing"};
    return phase >= 0 && phase < 5 ? kNames[phase] : "idle";
}

}  // namespace

TakeExport::TakeExport() : _alive(std::make_shared<int>(0)) {}

TakeExport::~TakeExport() {
    // A window closing mid-export: the capture finishes its file on its own,
    // and nothing here hears of it.
    _alive.reset();
    if (_capture && _phase != Phase::Idle && !_background) _capture->Stop();
    // A background export's child aborts on its stdin's EOF (_background
    // goes with this).
}

bool TakeExport::Start(const WindowVideoSettings& settings, TakePlayer* player, Events events, std::string* error) {
    auto fail = [&](const char* why) {
        if (error) *error = why;
        return false;
    };
    if (!_capture) return fail("Export is not available here yet");
    if (_phase != Phase::Idle || _capture->IsRunning()) return fail("An export runs already");
    if (settings.path.empty()) return fail("Export needs a file to write");
    std::weak_ptr<int> alive = _alive;
    _events = std::move(events);
    _path = settings.path;
    _cursor = settings.cursor;
    _paceMs = settings.fps > 0 ? 2000.0 / settings.fps : -1;
    _paced = 0;
    _endedBy.clear();
    _startTakeMs = _endTakeMs = 0;
    _holdStartNs = -1;
    _holds = _shortHolds = 0;
    _heldMs = 0;
    // A take bigger than the screen: the window cannot take its size, so
    // neither can a capture of it. A headless Magerie can: no screen.
    if (player && player->IsLoaded() && !player->Fit().fits) {
        if (!StartBackground(settings, *player, error)) {
            _events = nullptr;
            return false;
        }
        return true;
    }
    _phase = Phase::Starting;
    if (player && player->IsLoaded()) player->SizeWindowFor(0);
    // The stepped capture's frames are the board as drawn: at the take's
    // size, or the export says how to get it.
    if (_capture == _offscreen.get() && _offscreen) {
        const WindowPixels window = _windowProbe ? _windowProbe() : WindowPixels{};
        const float scale = std::max(1.0f, window.scale);
        auto even = [](float v) {
            const int r = static_cast<int>(std::lround(v));
            return r - (r % 2);
        };
        _offscreen->Expect(even(window.width * scale), even(window.height * scale));
        // From here the take's clock is the steps': a Play before the first
        // step starts at the step clock, not the wall's.
        if (player) player->SetSteppedClock(true);
    }
    std::string why;
    const bool ok = _capture->Start(
        settings,
        [this, alive](bool started, const std::string& e) {
            if (alive.lock()) OnStarted(started, e);
        },
        [this, alive](const WindowVideoResult& r) {
            if (alive.lock()) OnFinished(r);
        },
        &why);
    if (!ok) {
        _phase = Phase::Idle;
        _events = nullptr;
        if (error) *error = why.empty() ? "The window capture did not start" : why;
        return false;
    }
    _hold = longjob::Take(longjob::Kind::VideoExport);
    return true;
}

bool TakeExport::StartBackground(const WindowVideoSettings& settings, const TakePlayer& player, std::string* error) {
    BackgroundExportSpec spec;
    spec.exe = _exe;
    spec.take = player.TakePath();
    spec.out = settings.path;
    if (!player.StartSize(spec.width, spec.height)) spec.width = spec.height = 0;
    // Full detail: the take's points at the scale it was recorded at; half:
    // its points.
    spec.scale = settings.fullDetail ? std::max(1.0f, player.RecordedScale()) : 1.0f;
    spec.fps = settings.fps;
    spec.cursor = settings.cursor;
    spec.keys = settings.keys;
    spec.env = _bgEnv;
    char name[64];
    std::snprintf(name, sizeof(name), "export-%lld-%d", static_cast<long long>(SteadyNs() / 1000000), ++_jobs);
    spec.jobDir = _jobRoot.empty() ? std::string() : _jobRoot + "/" + name;
    if (spec.jobDir.empty() || spec.take.empty()) {
        if (error) *error = "Export is not available here yet";
        return false;
    }
    _background = BackgroundTakeExport::Start(spec, error);
    if (!_background) return false;
    // The child holds the export's long-job hold: one process holds it.
    _phase = Phase::Running;
    return true;
}

bool TakeExport::TickBackground() {
    bool any = false;
    if (_background) {
        any = _background->Poll([this](const std::string& json) {
            if (json.find("\"type\":\"finished\"") != std::string::npos) {
                _phase = Phase::Idle;
                Emit(json);
                _events = nullptr;
                return;
            }
            Emit(json);
        });
        if (_background->Finished()) _spent.push_back(std::move(_background));
    }
    // A finished job's folder goes once its child has.
    for (size_t i = 0; i < _spent.size();) {
        if (_spent[i]->Gone()) _spent.erase(_spent.begin() + static_cast<std::ptrdiff_t>(i));
        else i++;
    }
    return any;
}

void TakeExport::Abort(const std::string& why) {
    if (_offscreen && _capture == _offscreen.get() && _offscreen->IsRunning()) _offscreen->Abort(why);
}

void TakeExport::UseOffscreenCapture() {
    if (_phase != Phase::Idle) return;
    if (!_offscreen) _offscreen = std::make_unique<OffscreenTakeVideo>([] { return CreateVideoFileWriter(); });
    _capture = _platformCapture = _offscreen.get();
}

void TakeExport::UseOffscreenCaptureForTests(bool on, bool readBack) {
    if (_phase != Phase::Idle) return;
    _readBackForTests = on && readBack;
    if (on && !_offscreen) _offscreen = std::make_unique<OffscreenTakeVideo>([] { return CreateVideoFileWriter(); });
    _capture = on ? _offscreen.get() : _platformCapture;
}

void TakeExport::Stop() {
    if (_background) {
        _background->Stop();
        return;
    }
    if (_phase == Phase::Idle || _phase == Phase::Finishing) return;
    if (_endedBy.empty()) _endedBy = "stop";
    _phase = Phase::Finishing;
    if (_capture) _capture->Stop();
}

void TakeExport::Tick(const TakePlayer& player) {
    if (_background || !_spent.empty()) TickBackground();
    if (_background || !_capture) return;
    // A background export's child: where the take is, a few times a second.
    if (_statusOut && _phase == Phase::Running) {
        const int64_t now = SteadyNs();
        if (now - _progressNs >= 250000000) {
            _progressNs = now;
            Emit("{\"type\":\"progress\",\"takeMs\":" + Num(player.NowMs()) + ",\"endMs\":" + Num(player.EndMs()) + "}");
        }
    }
    if (_phase == Phase::Armed && player.IsPlaying()) {
        _capture->Mark();
        // The video starts where the play did, not where this frame finds
        // the player: the take's clock ran from the play, so a slow first
        // frame left its time out of the video and made it that much short
        // (#1252). The capture's first note is the take's time now.
        _startTakeMs = player.PlayStartMs();
        _endTakeMs = player.NowMs();
        _capture->NoteTake(_endTakeMs - _startTakeMs);
        _phase = Phase::Running;
        return;
    }
    if (_phase != Phase::Running) return;
    // The take's time, held while a gate holds: the capture places its
    // frames by it.
    const double now = player.NowMs();
    _paced = player.PacedFrames();
    NoteHold(player.IsPlaying() && now <= _endTakeMs);
    _endTakeMs = now;
    _capture->NoteTake(_endTakeMs - _startTakeMs);
    if (!player.IsPlaying()) {
        _endedBy = player.PausedByPerson() ? "press" : player.NowMs() >= player.EndMs() - 0.5 ? "end" : "pause";
        _phase = Phase::Finishing;
        _capture->Stop();
    }
}

void TakeExport::NoteHold(bool holding) {
    if (holding && _holdStartNs < 0) _holdStartNs = SteadyNs();
    if (holding || _holdStartNs < 0) return;
    const double ms = static_cast<double>(SteadyNs() - _holdStartNs) / 1e6;
    _holdStartNs = -1;
    _holds++;
    if (ms < 100) _shortHolds++;
    _heldMs += ms;
}

void TakeExport::OnStarted(bool ok, const std::string& error) {
    if (_phase != Phase::Starting) return;
    if (!ok) {
        WindowVideoResult r;
        r.error = error.empty() ? "The window capture did not start" : error;
        _endedBy = "failed";
        OnFinished(r);
        return;
    }
    _phase = Phase::Armed;
    Emit("{\"type\":\"started\"}");
}

void TakeExport::OnFinished(const WindowVideoResult& r) {
    if (_phase == Phase::Idle) return;
    if (_phase == Phase::Running) _endTakeMs = _startTakeMs;  // the capture failed mid-run
    // The capture stopped by itself (the window went): what it wrote is kept.
    if (!r.ok || _endedBy.empty()) _endedBy = "failed";
    const std::string json = std::string("{\"type\":\"finished\",\"ok\":") + (r.ok ? "true" : "false") +
                             ",\"path\":" + json::Quote(r.ok ? r.path : std::string()) +
                             ",\"error\":" + json::Quote(r.error) + ",\"endedBy\":" + json::Quote(_endedBy) +
                             ",\"seconds\":" + Num(r.seconds) + ",\"takeMs\":" + Num(_endTakeMs - _startTakeMs) +
                             ",\"frames\":" + std::to_string(r.frames) + ",\"newFrames\":" + std::to_string(r.newFrames) +
                             ",\"readBack\":" + std::to_string(r.readBack) +
                             ",\"dropped\":" + std::to_string(r.dropped) + ",\"videoLate\":" + std::to_string(r.videoLate) +
                             ",\"width\":" + std::to_string(r.width) +
                             ",\"height\":" + std::to_string(r.height) + ",\"audioFrames\":" + std::to_string(r.audioFrames) +
                             ",\"soundOutput\":" + (SoundOutputAllowed() ? "true" : "false") + "}";
    _phase = Phase::Idle;
    NoteHold(false);
    if (_hold) _hold->Release();
    _hold.reset();
    std::fprintf(stderr, "[export] %s: %s, %.3f s of video for %.3f s of take, %lld frames (%lld drawn, %lld read back, %lld dropped), %dx%d, %lld audio frames (%lld dropped), %d holds left out (%d under 100 ms, %.0f ms), %llu late frames paced%s%s\n",
                 r.ok ? "wrote" : "failed", _endedBy.c_str(), r.seconds, (_endTakeMs - _startTakeMs) / 1000.0,
                 static_cast<long long>(r.frames), static_cast<long long>(r.newFrames), static_cast<long long>(r.readBack), static_cast<long long>(r.dropped), r.width, r.height,
                 static_cast<long long>(r.audioFrames), static_cast<long long>(r.audioDropped), _holds, _shortHolds, _heldMs, static_cast<unsigned long long>(_paced), r.error.empty() ? "" : ": ", r.error.c_str());
    Emit(json);
    _events = nullptr;
}

void TakeExport::UseFakeCaptureForTests(bool on) {
    if (_phase != Phase::Idle) return;
    if (on && !_fakeCapture) _fakeCapture = std::make_unique<FakeWindowVideo>(_windowProbe);
    _capture = on ? _fakeCapture.get() : _platformCapture;
}

void TakeExport::Emit(const std::string& json) {
    // A child's events are its parent's, one line each, sent at once.
    if (_statusOut) {
        std::fprintf(stdout, "magerie-export: %s\n", json.c_str());
        std::fflush(stdout);
    }
    // The handler may start the next export: it runs on a copy.
    if (Events events = _events) events(json);
}

std::string TakeExport::StatusJson() const {
    return std::string("{\"available\":") + (_capture ? "true" : "false") + ",\"running\":" +
           (_phase != Phase::Idle ? "true" : "false") + ",\"phase\":" + json::Quote(PhaseName(static_cast<int>(_phase))) +
           ",\"path\":" + json::Quote(_phase != Phase::Idle ? _path : std::string()) +
           ",\"background\":" + (_background ? "true" : "false") +
           ",\"backgroundAvailable\":" + (BackgroundAvailable() ? "true" : "false") + "}";
}

}  // namespace magerie
