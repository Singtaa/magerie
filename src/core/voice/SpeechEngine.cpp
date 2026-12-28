#include "voice/SpeechEngine.h"

#include "runtime/PlatformServices.h"
#include "voice/ScriptedSpeech.h"

namespace magerie {

namespace {

class NullSpeechEngine final : public ISpeechEngine {
public:
    explicit NullSpeechEngine(std::string why) : _why(std::move(why)) {}
    std::string Availability() override { return _why; }
    std::string MicPermission() override { return ""; }
    bool Start(const SpeechRequest&, std::function<void(const std::string&)>) override { return false; }
    void Stop() override {}
    void Cancel() override {}
    void Cut(double, bool) override {}
    void Listen(bool) override {}

private:
    std::string _why;
};

std::unique_ptr<ISpeechEngine> g_forTests;
std::unique_ptr<ISpeechEngine> g_testVoice;
std::string g_testVoicePath;

} // namespace

ISpeechEngine& GetSpeech() {
    if (g_forTests) return *g_forTests;
    return g_testVoice ? *g_testVoice : *Platform().speech;
}

void SetSpeechForTests(std::unique_ptr<ISpeechEngine> engine) {
    if (g_forTests) g_forTests->Cancel();
    g_forTests = std::move(engine);
}

void SetTestVoice(const std::string& path) {
    if (path == g_testVoicePath) return;
    g_testVoicePath = path;
    g_testVoice = path.empty() ? nullptr : MakeScriptedSpeech(path);
}

std::unique_ptr<ISpeechEngine> MakeNullSpeechEngine(std::string why) {
    return std::make_unique<NullSpeechEngine>(std::move(why));
}

} // namespace magerie
