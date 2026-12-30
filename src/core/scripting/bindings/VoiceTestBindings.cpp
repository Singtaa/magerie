// magerie._fakeSpeechForTests (test-only, magerie-testing.d.ts): the real
// streaming speech engine (voice/StreamingSpeechEngine.h) on a decoder and a
// mic that follow a script, so a test drives magerie.voice with no speech
// model and no sound. RegisterTestInjectionAPIs calls it.

#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "json/Json.h"
#include "voice/SpeechEngine.h"
#include "voice/StreamingSpeechEngine.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

namespace magerie {
namespace internal {

namespace {

void Wait(double ms) {
    if (ms > 0) std::this_thread::sleep_for(std::chrono::duration<double, std::milli>(ms));
}

// Gives each token of the script once it was fed that much sound.
class ScriptedDecoder final : public ISpeechDecoder {
public:
    ScriptedDecoder(std::shared_ptr<const json::Value> script, const std::string& modelDir) : _script(std::move(script)) {
        if (const json::Value* tokens = _script->FindArray("tokens")) {
            for (const json::Value& t : tokens->AsArray()) _tokens.push_back({t.AsArray().at(0).AsString(), t.AsArray().at(1).AsNumber()});
        }
        const std::string opens = _script->StringOr("opens", "");
        if (opens.empty()) return;
        const std::string path = modelDir + "/" + opens;
        _open.open(std::filesystem::path(std::u8string(path.begin(), path.end())), std::ios::binary);
        if (!_open) throw std::runtime_error("no " + opens);
    }
    ~ScriptedDecoder() override { Wait(_script->NumberOr("unloadMs", 0)); }

    void Accept(const float* samples, size_t count, int rate) override {
        _rate = rate;
        _samples += count;
        _fedMs = static_cast<double>(_samples) * 1000 / rate;
        MakeUp(samples, count);
        if (_fedMs >= _script->NumberOr("throwAtMs", 1e12)) throw std::runtime_error("scripted");
    }
    // The words begun before the end; one that begins at it is the next part's.
    void Finish(const float* tail, size_t count) override {
        MakeUp(tail, count);
        _tailMs = _script->NumberOr("lateMs", 0);
    }
    void NextPart() override {
        NextSentence();
        _tailMs = 0;
        _partFrom = _fedMs;
    }
    std::vector<SpeechToken> Tokens() override {
        std::vector<SpeechToken> out;
        for (size_t i = _sentence; i < _tokens.size() && (_tokens[i].ms <= _fedMs || _tokens[i].ms < _fedMs + _tailMs); ++i)
            out.push_back({_tokens[i].text, _tokens[i].ms - _partFrom});
        return out;
    }
    bool AtPause() override {
        const auto tokens = Tokens();
        return !tokens.empty() && _fedMs - _partFrom - tokens.back().ms >= _script->NumberOr("pauseMs", 1200);
    }
    void NextSentence() override { _sentence += Tokens().size(); }

private:
    // `overZeros`: a word nobody said, 200 ms into every run of zeros (under half a 16-bit step), as the real model's.
    void MakeUp(const float* samples, size_t count) {
        const std::string word = _script->StringOr("overZeros", "");
        if (word.empty()) return;
        for (size_t i = 0; i < count; ++i) {
            _zeros = std::abs(samples[i]) < 1.0f / 65536 ? _zeros + 1 : 0;
            if (_zeros != static_cast<size_t>(_rate) / 5) continue;
            const auto next = std::find_if(_tokens.begin(), _tokens.end(), [&](const SpeechToken& t) { return t.ms > _fedMs; });
            _tokens.insert(next, {word, _fedMs});
        }
    }

    const std::shared_ptr<const json::Value> _script;
    std::vector<SpeechToken> _tokens;
    size_t _zeros = 0;
    int _rate = 16000;
    std::ifstream _open;
    size_t _sentence = 0;
    size_t _samples = 0;
    double _fedMs = 0;
    double _tailMs = 0;
    double _partFrom = 0;
};

class ScriptedMic final : public ISpeechMic {
public:
    explicit ScriptedMic(SpeechMicInfo which) : _which(std::move(which)) {}
    SpeechMicInfo Which() const override { return _which; }

private:
    const SpeechMicInfo _which;
};

// The script's `mics`: [{ id, name, isDefault, isVirtual, muted, volume }].
std::vector<SpeechMicInfo> ScriptedMics(const json::Value& script) {
    std::vector<SpeechMicInfo> out;
    if (const json::Value* list = script.FindArray("mics")) {
        for (const json::Value& m : list->AsArray()) out.push_back({m.StringOr("id", ""), m.StringOr("name", ""), m.BoolOr("isDefault", false), m.BoolOr("isVirtual", false), m.BoolOr("muted", false), m.NumberOr("volume", 1)});
    }
    return out;
}

// All of the script's sound at once, each 10 ms with the time it would have come at.
void Speak(const json::Value& mic, const SpeechMicSink& sink) {
    using Clock = std::chrono::steady_clock;
    const auto from = Clock::now();
    const size_t packet = kSpeechMicRate / 100;
    std::vector<float> sound;
    if (const json::Value* parts = mic.FindArray("parts")) {
        for (const json::Value& part : parts->AsArray()) {
            const auto count = static_cast<size_t>(part.AsArray().at(0).AsNumber() * kSpeechMicRate / 1000);
            const double loud = part.AsArray().at(1).AsNumber();
            for (size_t i = 0; i < count; ++i) sound.push_back(static_cast<float>(loud * std::sin(2 * 3.14159265358979 * 200 * static_cast<double>(i) / kSpeechMicRate)));
        }
    }
    for (size_t at = 0; at + packet <= sound.size(); at += packet) {
        double ms = static_cast<double>(at) * 1000 / kSpeechMicRate;
        if (ms >= mic.NumberOr("gapAtMs", 1e12)) ms += mic.NumberOr("gapMs", 0);
        ms += mic.NumberOr("offsetMs", 0);
        sink.audio(sound.data() + at, packet, from + std::chrono::duration_cast<Clock::duration>(std::chrono::duration<double, std::milli>(ms)));
    }
    const std::string lost = mic.StringOr("lost", "");
    if (!lost.empty()) sink.lost(lost);
}

// The script's mic, or its list of them: one an open, then none is left.
const json::Value* NextMic(const json::Value& script, size_t opened) {
    if (const json::Value* list = script.FindArray("mic")) return opened < list->AsArray().size() ? &list->AsArray()[opened] : nullptr;
    return opened == 0 ? script.FindObject("mic") : nullptr;
}

std::unique_ptr<ISpeechEngine> ScriptedEngine(std::shared_ptr<const json::Value> script) {
    SpeechEngineParts parts;
    parts.reopenFor = std::chrono::milliseconds(static_cast<int>(script->NumberOr("reopenMs", 200)));
    parts.lateMs = script->NumberOr("lateMs", 0);
    parts.micPermission = [] { return std::string("granted"); };
    parts.mics = [script] { return ScriptedMics(*script); };
    parts.openMic = [script, opened = size_t{0}](const std::string& id, SpeechMicSink sink, std::string& error) mutable -> std::unique_ptr<ISpeechMic> {
        SpeechMicInfo which;
        for (const SpeechMicInfo& m : ScriptedMics(*script)) if (id.empty() ? m.isDefault : m.id == id) which = m;
        if (!id.empty() && which.id.empty()) {
            error = "not connected";
            return nullptr;
        }
        const json::Value* mic = NextMic(*script, opened++);
        error = mic ? mic->StringOr("error", "") : "The script has no mic.";
        if (!error.empty()) return nullptr;
        Speak(*mic, sink);
        return std::make_unique<ScriptedMic>(std::move(which));
    };
    parts.loadDecoder = [script](const std::string& modelDir, std::string& error) -> std::unique_ptr<ISpeechDecoder> {
        Wait(script->NumberOr("loadMs", 0));
        error = script->StringOr("loadError", "");
        if (script->StringOr("modelDir", modelDir) != modelDir) error = "asked for " + modelDir;
        if (!error.empty()) return nullptr;
        return std::make_unique<ScriptedDecoder>(script, modelDir);
    };
    return MakeStreamingSpeechEngine(std::move(parts));
}

} // namespace

void RegisterVoiceTestAPIs(JSRuntime& runtime, JSValue& magerie) {
    SetTestOnlyProperty(magerie, "_fakeSpeechForTests", runtime.NewFunction("_fakeSpeechForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !JS_IsObject(argv[0])) {
                SetSpeechForTests(nullptr);
                return JSValue(c, JS_UNDEFINED);
            }
            ::JSValue text = JS_JSONStringify(c, argv[0], JS_UNDEFINED, JS_UNDEFINED);
            auto script = std::make_shared<json::Value>();
            bool read = false;
            if (const char* s = JS_ToCString(c, text)) {
                read = json::Parse(s, *script);
                JS_FreeCString(c, s);
            }
            JS_FreeValue(c, text);
            if (!read) return JSValue(c, JS_ThrowTypeError(c, "_fakeSpeechForTests: not a script"));
            SetSpeechForTests(ScriptedEngine(std::move(script)));
            return JSValue(c, JS_UNDEFINED);
        }));
}

} // namespace internal
} // namespace magerie
