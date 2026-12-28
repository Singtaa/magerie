#include "platform/apple/shared/AppleSpeechEngine.h"

#import <Foundation/Foundation.h>

#include <dlfcn.h>
#include <mutex>
#include <vector>

namespace magerie {

namespace {

using Callback = void (*)(void* context, const char* json);

class AppleSpeechEngine final : public ISpeechEngine {
public:
    AppleSpeechEngine(void* library)
        : _availability(reinterpret_cast<char* (*)()>(dlsym(library, "mg_speech_availability"))),
          _micPermission(reinterpret_cast<char* (*)()>(dlsym(library, "mg_speech_mic_permission"))),
          _mics(reinterpret_cast<char* (*)()>(dlsym(library, "mg_speech_mics"))),
          _setMic(reinterpret_cast<void (*)(const char*)>(dlsym(library, "mg_speech_set_mic"))),
          _free(reinterpret_cast<void (*)(char*)>(dlsym(library, "mg_speech_free"))),
          _start(reinterpret_cast<int (*)(const char*, int, const char*, int, const char*, Callback, void*)>(dlsym(library, "mg_speech_start"))),
          _stop(reinterpret_cast<void (*)()>(dlsym(library, "mg_speech_stop"))),
          _cancel(reinterpret_cast<void (*)()>(dlsym(library, "mg_speech_cancel"))),
          _cut(reinterpret_cast<void (*)(double, int)>(dlsym(library, "mg_speech_cut"))),
          _listen(reinterpret_cast<void (*)(int)>(dlsym(library, "mg_speech_listen"))) {}

    bool Complete() const { return _availability && _micPermission && _mics && _setMic && _free && _start && _stop && _cancel && _cut && _listen; }

    std::string Availability() override { return Take(_availability()); }
    std::string MicPermission() override { return Take(_micPermission()); }

    std::vector<SpeechMicInfo> Mics() override {
        const std::string text = Take(_mics());
        std::vector<SpeechMicInfo> mics;
        @autoreleasepool {
            NSData* data = [NSData dataWithBytes:text.data() length:text.size()];
            NSArray* list = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            if (![list isKindOfClass:[NSArray class]]) return mics;
            for (NSDictionary* mic in list) {
                SpeechMicInfo info;
                info.id = [mic[@"id"] UTF8String];
                info.name = [mic[@"name"] UTF8String];
                info.isDefault = [mic[@"isDefault"] boolValue];
                info.isVirtual = [mic[@"isVirtual"] boolValue];
                info.muted = [mic[@"muted"] boolValue];
                info.volume = [mic[@"volume"] doubleValue];
                mics.push_back(std::move(info));
            }
        }
        return mics;
    }

    void SetMic(const std::string& id) override { _setMic(id.c_str()); }

    bool Start(const SpeechRequest& request, std::function<void(const std::string&)> onResult) override {
        // The library calls back on its own threads, after the session that
        // started it may have been replaced: each session's results go to the
        // callback it was started with, through a slot that Cancel empties.
        auto slot = std::make_shared<Slot>();
        slot->onResult = std::move(onResult);
        {
            std::lock_guard<std::mutex> lock(_mutex);
            _slot = slot;
        }
        // The library keeps the raw pointer for the session; the engine keeps
        // every slot it handed out, so the pointer stays valid for the process.
        _slots.push_back(slot);
        // The names go one a line; the library copies them before it returns.
        std::string list;
        for (const auto& name : request.names) {
            if (name.empty() || name.find('\n') != std::string::npos) continue;
            list += name;
            list += '\n';
        }
        return _start(request.wavPath.empty() ? nullptr : request.wavPath.c_str(), request.realtime ? 1 : 0, list.empty() ? nullptr : list.c_str(), request.listening ? 1 : 0, request.mic.c_str(), &Deliver, slot.get()) != 0;
    }

    void Stop() override { _stop(); }

    void Cut(double at, bool before) override { _cut(at, before ? 1 : 0); }

    void Listen(bool on) override { _listen(on ? 1 : 0); }

    void Cancel() override {
        {
            std::lock_guard<std::mutex> lock(_mutex);
            if (_slot) {
                std::lock_guard<std::mutex> slotLock(_slot->mutex);
                _slot->onResult = nullptr;
            }
            _slot.reset();
        }
        _cancel();
    }

private:
    struct Slot {
        std::mutex mutex;
        std::function<void(const std::string&)> onResult;
    };

    static void Deliver(void* context, const char* json) {
        auto* slot = static_cast<Slot*>(context);
        std::lock_guard<std::mutex> lock(slot->mutex);
        if (slot->onResult) slot->onResult(json);
    }

    std::string Take(char* s) {
        std::string out = s ? s : "";
        if (s) _free(s);
        return out;
    }

    char* (*_availability)();
    char* (*_micPermission)();
    char* (*_mics)();
    void (*_setMic)(const char*);
    void (*_free)(char*);
    int (*_start)(const char*, int, const char*, int, const char*, Callback, void*);
    void (*_stop)();
    void (*_cancel)();
    void (*_cut)(double, int);
    void (*_listen)(int);
    std::mutex _mutex;
    std::shared_ptr<Slot> _slot;
    std::vector<std::shared_ptr<Slot>> _slots;
};

} // namespace

std::unique_ptr<ISpeechEngine> MakeAppleSpeechEngine() {
    if (@available(macOS 26.0, *)) {
        NSString* frameworks = [[NSBundle mainBundle] privateFrameworksPath];
        NSString* path = [frameworks stringByAppendingPathComponent:@"libMagerieSpeech.dylib"];
        void* library = dlopen(path.fileSystemRepresentation, RTLD_NOW | RTLD_LOCAL);
        if (!library) return MakeNullSpeechEngine("Voice Notes is not in this build.");
        auto engine = std::make_unique<AppleSpeechEngine>(library);
        if (!engine->Complete()) return MakeNullSpeechEngine("Voice Notes is not in this build.");
        return engine;
    }
    return MakeNullSpeechEngine("Voice Notes needs macOS 26 or later.");
}

} // namespace magerie
