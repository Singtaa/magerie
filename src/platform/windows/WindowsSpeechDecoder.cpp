// sherpa-onnx's C API behind ISpeechDecoder. Compiled with /EHs, not the
// project's /EHsc: ONNX Runtime's exceptions come out through sherpa's
// extern "C" functions, which /EHsc takes as never throwing.

#include "platform/windows/WindowsSpeechDecoder.h"

#include "json/Json.h"
#include "os/WinString.h"

#include <sherpa-onnx/c-api/c-api.h>

#include <cstdio>
#include <exception>
#include <filesystem>
#include <stdexcept>
#include <system_error>
#include <vector>

namespace magerie {

namespace {

// The model of docs/design/voice-notes.md 15.1: the names it is published under.
constexpr const char* kEncoder = "encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx";
constexpr const char* kDecoder = "decoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx";
constexpr const char* kJoiner = "joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx";
constexpr const char* kTokens = "tokens.txt";

// Quiet after a word that ends the sentence, and after nothing said.
constexpr float kPauseSeconds = 1.2f;
constexpr float kIdleSeconds = 2.4f;
// sherpa also cuts at a length, mid-word: never.
constexpr float kNoLimitSeconds = 1e6f;
// Silence fed after the last sample, so the words still in the model come out.
constexpr double kTailSeconds = 1.0;

struct FreeRecognizer {
    void operator()(const SherpaOnnxOnlineRecognizer* r) const { SherpaOnnxDestroyOnlineRecognizer(r); }
};
struct FreeStream {
    void operator()(const SherpaOnnxOnlineStream* s) const { SherpaOnnxDestroyOnlineStream(s); }
};
struct FreeResult {
    void operator()(const SherpaOnnxOnlineRecognizerResult* r) const { SherpaOnnxDestroyOnlineRecognizerResult(r); }
};
using Recognizer = std::unique_ptr<const SherpaOnnxOnlineRecognizer, FreeRecognizer>;
using Stream = std::unique_ptr<const SherpaOnnxOnlineStream, FreeStream>;
using Result = std::unique_ptr<const SherpaOnnxOnlineRecognizerResult, FreeResult>;

class SherpaDecoder final : public ISpeechDecoder {
public:
    SherpaDecoder(Recognizer recognizer, Stream stream) : _recognizer(std::move(recognizer)), _stream(std::move(stream)) {}

    void Accept(const float* samples, size_t count, int rate) override {
        _rate = rate;
        SherpaOnnxOnlineStreamAcceptWaveform(_stream.get(), rate, samples, static_cast<int32_t>(count));
        Decode();
    }

    void Finish() override {
        const std::vector<float> tail(static_cast<size_t>(_rate * kTailSeconds), 0.0f);
        SherpaOnnxOnlineStreamAcceptWaveform(_stream.get(), _rate, tail.data(), static_cast<int32_t>(tail.size()));
        SherpaOnnxOnlineStreamInputFinished(_stream.get());
        Decode();
    }

    void NextPart() override {
        // A stream takes no more sound after its InputFinished.
        _stream.reset(SherpaOnnxCreateOnlineStream(_recognizer.get()));
        if (!_stream) throw std::runtime_error("no stream");
        _tokens.clear();
    }

    std::vector<SpeechToken> Tokens() override { return _tokens; }

    bool AtPause() override { return SherpaOnnxOnlineStreamIsEndpoint(_recognizer.get(), _stream.get()) != 0; }

    void NextSentence() override {
        SherpaOnnxOnlineStreamReset(_recognizer.get(), _stream.get());
        _tokens.clear();
    }

private:
    void Decode() {
        bool decoded = false;
        while (SherpaOnnxIsOnlineStreamReady(_recognizer.get(), _stream.get())) {
            SherpaOnnxDecodeOnlineStream(_recognizer.get(), _stream.get());
            decoded = true;
        }
        if (!decoded) return;
        const Result result(SherpaOnnxGetOnlineStreamResult(_recognizer.get(), _stream.get()));
        _tokens.clear();
        if (!result || result->count == 0 || !result->timestamps) return;
        // Token times count from the last reset, which only the JSON gives.
        json::Value whole;
        const double start = result->json && json::Parse(result->json, whole) ? whole.NumberOr("start_time", 0) : 0;
        for (int32_t i = 0; i < result->count; ++i) {
            _tokens.push_back({result->tokens_arr[i], (start + static_cast<double>(result->timestamps[i])) * 1000});
        }
    }

    // The stream goes first: it is the recognizer's.
    const Recognizer _recognizer;
    Stream _stream;
    std::vector<SpeechToken> _tokens;
    int _rate = 16000;
};

} // namespace

std::unique_ptr<ISpeechDecoder> LoadSherpaDecoder(const std::string& modelDir, std::string& error) {
    const auto path = [&](const char* name) { return modelDir + "\\" + name; };
    const std::string encoder = path(kEncoder), decoder = path(kDecoder), joiner = path(kJoiner), tokens = path(kTokens);
    // sherpa-onnx ends the process on a missing file: look first.
    for (const std::string& file : {encoder, decoder, joiner, tokens}) {
        std::error_code ec;
        const auto size = std::filesystem::file_size(os::Utf8ToWide(file), ec);
        if (modelDir.empty() || ec || size == 0) {
            error = "The speech model is not complete. Remove it in Settings > Addons, then install it again.";
            return nullptr;
        }
    }
    SherpaOnnxOnlineRecognizerConfig config = {};
    config.feat_config.sample_rate = 16000;
    config.feat_config.feature_dim = 80;
    config.model_config.transducer.encoder = encoder.c_str();
    config.model_config.transducer.decoder = decoder.c_str();
    config.model_config.transducer.joiner = joiner.c_str();
    config.model_config.tokens = tokens.c_str();
    config.model_config.model_type = "zipformer2";   // else it loads the encoder twice, once to ask
    config.model_config.num_threads = 1;
    config.model_config.provider = "cpu";
    config.decoding_method = "greedy_search";
    config.max_active_paths = 4;
    config.enable_endpoint = 1;
    config.rule1_min_trailing_silence = kIdleSeconds;
    config.rule2_min_trailing_silence = kPauseSeconds;
    config.rule3_min_utterance_length = kNoLimitSeconds;
    try {
        Recognizer recognizer(SherpaOnnxCreateOnlineRecognizer(&config));
        if (recognizer) {
            Stream stream(SherpaOnnxCreateOnlineStream(recognizer.get()));
            if (stream) return std::make_unique<SherpaDecoder>(std::move(recognizer), std::move(stream));
        }
    } catch (const std::exception& e) {
        std::fprintf(stderr, "[voice] the speech model did not load: %s\n", e.what());
    }
    error = "The speech model could not be loaded. Remove it in Settings > Addons, then install it again.";
    return nullptr;
}

} // namespace magerie
