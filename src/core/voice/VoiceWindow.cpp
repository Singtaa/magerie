#include "voice/VoiceWindow.h"

#include "runtime/PlatformServices.h"

namespace magerie {

namespace {

class NullVoiceWindow final : public IVoiceWindow {
public:
    explicit NullVoiceWindow(std::string why) : _why(std::move(why)) {}
    std::string Availability() override { return _why; }
    bool On(Events) override { return false; }
    void Off() override {}
    void Pick() override {}
    void Unpick() override {}
    bool StartVideo(const std::string&, int) override { return false; }
    void StopVideo() override {}
    bool Still(const std::string&, int) override { return false; }
    void Pill(const std::string&) override {}
    std::string FrameAt(const std::string&, double, const std::string&) override { return _why; }
    void Feed(const std::string&) override {}

private:
    std::string _why;
};

} // namespace

IVoiceWindow& GetVoiceWindow() {
    return *Platform().voiceWindow;
}

std::unique_ptr<IVoiceWindow> MakeNullVoiceWindow(std::string why) {
    return std::make_unique<NullVoiceWindow>(std::move(why));
}

} // namespace magerie
