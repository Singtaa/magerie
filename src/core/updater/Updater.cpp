#include "updater/Updater.h"
#include "runtime/PlatformServices.h"

#include <atomic>
#include <memory>

namespace magerie {

const char* UpdaterStateToString(UpdaterState s) {
    switch (s) {
        case UpdaterState::Idle:        return "idle";
        case UpdaterState::Downloading: return "downloading";
        case UpdaterState::Ready:       return "ready";
    }
    return "idle";
}

namespace {

// NullUpdater: the entry point's explicit choice where nothing updates the
// app (Steam, test mode, a build without Sparkle or Velopack). Every
// method is a no-op; state is permanently Idle. Subscribers can be added
// and removed but never receive callbacks — by design.
class NullUpdater : public IUpdater {
public:
    void CheckForUpdates() override {}
    UpdaterState GetState() const override { return UpdaterState::Idle; }
    void InstallPendingUpdate() override {}
    uint64_t Subscribe(StateCallback) override { return _nextId++; }
    void Unsubscribe(uint64_t) override {}
private:
    std::atomic<uint64_t> _nextId{1};
};

} // namespace

IUpdater& GetUpdater() {
    return *Platform().updater;
}

std::unique_ptr<IUpdater> MakeNullUpdater() {
    return std::make_unique<NullUpdater>();
}

} // namespace magerie
