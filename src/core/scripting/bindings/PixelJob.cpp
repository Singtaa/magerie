// PixelJob.h: an exact CPU pass over a texture's pixels, sync or async.
#include "scripting/bindings/PixelJob.h"
#include "scripting/bindings/BindingServices.h"
#include "scripting/bindings/RuntimeLedger.h"
#include "scripting/HeldCallback.h"
#include "async/TaskQueue.h"
#include "renderer/IRenderer.h"
#include "renderer/TextureRegistry.h"
#include <memory>
#include <unordered_map>

namespace magerie {

namespace {

// The async jobs not yet landed or cancelled, by id. Main thread only.
std::unordered_map<uint32_t, CancelToken>& Jobs() {
    static std::unordered_map<uint32_t, CancelToken> jobs;
    return jobs;
}
uint32_t g_lastJob = 0;

::JSValue NumbersToJS(JSContext* c, const std::vector<float>& numbers) {
    return JS_NewArrayBufferCopy(c, reinterpret_cast<const uint8_t*>(numbers.data()), numbers.size() * sizeof(float));
}

// The async machinery both kinds share. `work` turns the pixels into a
// result on the worker (null drops it); `toJS` hands the result to `done` on
// the main thread (JS_NULL when it could not).
template <typename Result>
uint32_t StartJob(JSContext* c, const std::string& src,
                  std::function<std::shared_ptr<Result>(std::vector<uint8_t>&, int, int, const std::atomic<bool>*)> work,
                  std::function<::JSValue(JSContext*, TextureRegistry*, const Result&, int, int)> toJS,
                  ::JSValue done, const char* name) {
    if (!JS_IsFunction(c, done)) return 0;
    const BindingServices* svc = JSRuntime::Services(c);
    int w = 0, h = 0;
    if (!svc || !svc->textures || !svc->tasks || !svc->textures->GetTextureInfo(src, w, h)) return 0;
    TextureRegistry* textures = svc->textures;
    TaskQueue* tasks = svc->tasks;
    const uint32_t id = ++g_lastJob;
    CancelToken token = MakeCancelToken();
    Jobs()[id] = token;
    auto held = HoldJSCallback(c, JS_DupValue(c, done), name);
    using Landed = std::shared_ptr<Result>;

    // Main thread. A cancelled job's callback is never called, only released;
    // one whose runtime went has no owner for a texture.
    auto land = [textures, held, token, id, w, h, toJS](Landed result) {
        Jobs().erase(id);
        JSContext* cc = held->Context();
        if (token->load() || !cc) { held->Release(); return; }
        ::JSValue arg = result ? toJS(cc, textures, *result, w, h) : JS_NULL;
        ::JSValue answer = held->Call(1, &arg);
        JS_FreeValue(cc, answer);
        JS_FreeValue(cc, arg);
        held->Release();
    };
    // `pack` gives the pixels on the worker.
    auto run = [tasks, land, token, work, w, h, name](std::function<std::vector<uint8_t>()> pack) {
        tasks->Submit<Landed>(
            [pack, token, work, w, h]() -> Landed {
                if (token->load()) return nullptr;
                std::vector<uint8_t> px = pack();
                if (px.size() != static_cast<size_t>(w) * static_cast<size_t>(h) * 4) return nullptr;
                return work(px, w, h, token.get());
            },
            land, nullptr, name);
    };
    const bool started = textures->ReadbackThen(src,
        [run, land, token, w, h](IRenderer::ReadbackState st, const IRenderer::ReadbackView& view) {
            if (token->load() || st != IRenderer::ReadbackState::Ready || !view.data
                || view.width != w || view.height != h) {
                land(nullptr);
                return;
            }
            // The staging memory goes back to the pool once copied, not when
            // the task is done.
            auto kept = std::make_shared<IRenderer::ReadbackView>(view);
            run([kept]() {
                std::vector<uint8_t> out(static_cast<size_t>(kept->width) * static_cast<size_t>(kept->height) * 4);
                TextureRegistry::CopyReadbackToRGBA(*kept, out.data());
                kept->owner.reset();
                kept->data = nullptr;
                return out;
            });
        });
    if (!started) {
        // A texture the async copy cannot take: read it now, work on the
        // worker all the same.
        auto px = std::make_shared<std::vector<uint8_t>>();
        int rw = 0, rh = 0;
        if (!textures->ReadTextureData(src, *px, rw, rh) || rw != w || rh != h) {
            Jobs().erase(id);
            held->Release();
            return 0;
        }
        run([px]() { return std::move(*px); });
    }
    return id;
}

} // namespace

::JSValue RunPixelJob(JSContext* c, const std::string& src, const PixelWork& work) {
    const BindingServices* svc = JSRuntime::Services(c);
    if (!svc || !svc->textures) return JS_NewString(c, "");
    std::vector<uint8_t> px;
    int w = 0, h = 0;
    if (!svc->textures->ReadTextureData(src, px, w, h) || !work(px, w, h, nullptr)) return JS_NewString(c, "");
    return HandOutTexture(c, svc->textures->CreateTextureFromRGBABytes(px.data(), w, h));
}

uint32_t StartPixelJob(JSContext* c, const std::string& src, PixelWork work, ::JSValue done, const char* name) {
    using Pixels = std::vector<uint8_t>;
    return StartJob<Pixels>(c, src,
        [work](Pixels& px, int w, int h, const std::atomic<bool>* cancel) -> std::shared_ptr<Pixels> {
            if (!work(px, w, h, cancel)) return nullptr;
            return std::make_shared<Pixels>(std::move(px));
        },
        [](JSContext* cc, TextureRegistry* textures, const Pixels& px, int w, int h) -> ::JSValue {
            const std::string tex = textures->CreateTextureFromRGBABytes(px.data(), w, h);
            return tex.empty() ? JS_NULL : HandOutTexture(cc, tex);
        },
        done, name);
}

::JSValue RunPixelRead(JSContext* c, const std::string& src, const PixelRead& read) {
    const BindingServices* svc = JSRuntime::Services(c);
    if (!svc || !svc->textures) return JS_NULL;
    std::vector<uint8_t> px;
    std::vector<float> out;
    int w = 0, h = 0;
    if (!svc->textures->ReadTextureData(src, px, w, h) || !read(px, w, h, out, nullptr)) return JS_NULL;
    return NumbersToJS(c, out);
}

uint32_t StartPixelRead(JSContext* c, const std::string& src, PixelRead read, ::JSValue done, const char* name) {
    using Numbers = std::vector<float>;
    return StartJob<Numbers>(c, src,
        [read](std::vector<uint8_t>& px, int w, int h, const std::atomic<bool>* cancel) -> std::shared_ptr<Numbers> {
            auto out = std::make_shared<Numbers>();
            if (!read(px, w, h, *out, cancel)) return nullptr;
            return out;
        },
        [](JSContext* cc, TextureRegistry*, const Numbers& numbers, int, int) -> ::JSValue {
            return NumbersToJS(cc, numbers);
        },
        done, name);
}

void CancelPixelJob(uint32_t id) {
    const auto found = Jobs().find(id);
    if (found == Jobs().end()) return;
    found->second->store(true);
    Jobs().erase(found);
}

} // namespace magerie
