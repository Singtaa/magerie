#include "webvideo/WebVideoHost.h"
#include "elements/BoxElement.h"
#include "elements/Element.h"
#include "input/HitTesting.h"

#include <chrono>

namespace magerie {

WebVideoHost::WebVideoHost(std::unique_ptr<IWebVideoPlayer> player) : _player(std::move(player)) {
    if (!_player) return;
    // Views report by their own id; JS knows the entry's.
    _player->SetEventSink([this](int viewId, const WebVideoEvent& e) {
        for (auto& [id, entry] : _entries) {
            if (entry.viewId == viewId) { OnEvent(id, entry, e); return; }
        }
    });
}

void WebVideoHost::OnEvent(int id, Entry& entry, const WebVideoEvent& event) {
    if (event.type == "playing") entry.playing = true;
    else if (event.type == "paused" || event.type == "ended" || event.type == "error") entry.playing = false;
    if (_sink) _sink(id, event);
}

void WebVideoHost::SetPassthroughBottom(int id, float points) {
    auto it = _entries.find(id);
    if (it == _entries.end()) return;
    it->second.passthroughBottom = points > 0 ? points : 0;
    if (_player && it->second.viewId > 0) _player->SetPassthroughBottom(it->second.viewId, it->second.passthroughBottom);
}

bool WebVideoHost::Click(int id, float x, float y, int clickCount) {
    auto it = _entries.find(id);
    if (!_player || it == _entries.end()) return false;
    Entry& e = it->second;
    if (!e.shown || e.viewId == 0) return false;
    auto anchor = Anchor(e);
    if (!anchor) return false;
    // Layout units to the player's points: the anchor's on-screen scale.
    const Rect& layout = anchor->GetLayoutRect();
    const float sx = layout.width > 0 ? e.rect.width / layout.width : 1.0f;
    const float sy = layout.height > 0 ? e.rect.height / layout.height : 1.0f;
    if (!_player->Click(e.viewId, x * sx, y * sy, clickCount)) return false;
    e.clicks++;
    return true;
}

bool WebVideoHost::TakesPressAtForTests(float x, float y) const {
    return _player && _player->TakesPressAtForTests(x, y);
}

void WebVideoHost::EventForTests(int id, const WebVideoEvent& event) {
    auto it = _entries.find(id);
    if (it != _entries.end()) OnEvent(id, it->second, event);
}

WebVideoHost::~WebVideoHost() {
    CloseAll();
}

double WebVideoHost::Now() const {
    if (_testClockMs >= 0) return _testClockMs;
    using namespace std::chrono;
    return (double)duration_cast<milliseconds>(steady_clock::now().time_since_epoch()).count();
}

void WebVideoHost::AdvanceClockForTests(double ms) {
    if (_testClockMs < 0) _testClockMs = 0;
    _testClockMs += ms;
}

std::shared_ptr<Element> WebVideoHost::Anchor(Entry& e) {
    auto el = e.anchor.lock();
    // Re-found each time it goes: a remount keeps its testID.
    if ((!el || !el->GetParent()) && _lookup) {
        el = _lookup(e.anchorTestId);
        e.anchor = el;
    }
    return el;
}

// Whether an element puts anything a person sees on screen: not hidden, not
// fully transparent, and for a box some fill, border, gradient, shadow,
// glow or backdrop blur. A menu's full-window click-catcher draws nothing.
static bool Draws(const Element* el) {
    float opacity = 1.0f;
    for (const Element* p = el; p; p = p->GetParent()) {
        if (p->IsHidden()) return false;
        opacity *= p->GetOpacity();
    }
    if (opacity <= 0.0f) return false;
    if (el->GetKind() == ElementKind::Element) return false;
    if (el->GetKind() != ElementKind::Box) return true;
    auto* box = static_cast<const BoxElement*>(el);
    return box->GetBackgroundColor().a > 0.0f
        || (box->GetBorderWidth() > 0.0f && box->GetBorderColor().a > 0.0f)
        || box->HasLinearGradient() || box->HasRadialGradient() || box->HasBoxShadow() || box->HasGlow()
        || box->GetBackdropBlurRadius() > 0.0f;
}

static bool SeesThrough(const Element* el) { return !Draws(el); }

// Something of ours painted above the player would draw under its native
// view, and YouTube allows nothing in front of a player: either way it must
// not show. Nine hit tests across its visible rect: the topmost element at
// each is the anchor, inside the node (owner), or beneath them, or it
// covers. Elements that draw nothing (a menu's click-catcher, a see-
// through wrapper) are seen through, their children still count. Hit testing skips pointerEvents "none" layers (a marquee, a
// ring): those only go unseen under the player, they offer nothing to use.
bool WebVideoHost::Covered(Entry& e, Element* anchor, const Rect& clip) {
    std::shared_ptr<Element> root = _root ? _root() : nullptr;
    if (!root) return false;
    Element* owner = nullptr;
    if (!e.ownerTestId.empty()) {
        auto o = e.owner.lock();
        if ((!o || !o->GetParent()) && _lookup) {
            o = _lookup(e.ownerTestId);
            e.owner = o;
        }
        owner = o.get();
    }
    static constexpr float kAt[3] = {0.1f, 0.5f, 0.9f};
    for (float fy : kAt) {
        for (float fx : kAt) {
            const float x = clip.x + clip.width * fx;
            const float y = clip.y + clip.height * fy;
            auto isOwn = [&](Element* hit) {
                for (Element* p = hit; p; p = p->GetParent()) if (p == anchor || p == owner) return true;
                for (Element* q = anchor->GetParent(); q; q = q->GetParent()) if (q == hit) return true;
                return false;
            };
            Element* hit = HitTesting::HitTest(root, x, y, nullptr, SeesThrough);
            if (hit && !isOwn(hit)) return true;
        }
    }
    return false;
}

int WebVideoHost::LoadedCount() const {
    int n = 0;
    for (const auto& [id, e] : _entries) n += e.viewId > 0 ? 1 : 0;
    return n;
}

int WebVideoHost::Open(const std::string& anchorTestId, const std::string& html, const std::string& baseUrl,
                       const std::string& ownerTestId, const std::string& frameStyle) {
    if (!_player || html.empty() || anchorTestId.empty()) return 0;
    Entry e;
    e.anchorTestId = anchorTestId;
    e.html = html;
    e.baseUrl = baseUrl;
    e.ownerTestId = ownerTestId;
    e.frameStyle = frameStyle;
    if (!Anchor(e)) return 0;
    const int id = ++_nextId;
    _entries[id] = std::move(e);
    Follow();
    return id;
}

void WebVideoHost::SetShown(int id, bool shown) {
    auto it = _entries.find(id);
    if (it == _entries.end()) return;
    it->second.wantShown = shown;
    Follow();
}

void WebVideoHost::Pause(int id) {
    auto it = _entries.find(id);
    if (_player && it != _entries.end() && it->second.viewId > 0) _player->Pause(it->second.viewId);
}

void WebVideoHost::Close(int id) {
    auto it = _entries.find(id);
    if (it == _entries.end()) return;
    const int viewId = it->second.viewId;
    _entries.erase(it);
    if (_player && viewId > 0) _player->Close(viewId);
}

void WebVideoHost::CloseAll() {
    std::vector<int> ids;
    for (auto& [id, e] : _entries) ids.push_back(id);
    for (int id : ids) Close(id);
}

void WebVideoHost::SetEventSink(IWebVideoPlayer::EventSink sink) {
    _sink = std::move(sink);
}

void WebVideoHost::Follow() {
    if (!_player) return;
    const double now = Now();
    struct Frame { Entry* e; Rect rect; Rect clip; bool canShow; bool covered; };
    std::vector<Frame> frames;
    frames.reserve(_entries.size());
    int waiting = 0;
    for (auto& [id, e] : _entries) {
        auto el = Anchor(e);
        Frame f{&e, Rect(), Rect(), false, false};
        if (el && el->GetParent()) {
            f.rect = el->GetScreenRect();
            f.clip = f.rect;
            // Clip by every clipping ancestor (the board's viewport, a
            // scrolled panel): the player never draws outside them.
            for (Element* p = el->GetParent(); p; p = p->GetParent()) {
                if (p->ClipsChildren()) f.clip = f.clip.Intersection(p->GetScreenRect());
            }
            const bool visible = e.wantShown && f.rect.width >= kMinSide && f.rect.height >= kMinSide
                && f.clip.width >= 1 && f.clip.height >= 1;
            f.covered = visible && Covered(e, el.get(), f.clip);
            f.canShow = visible && !f.covered;
        }
        if (f.canShow && e.viewId == 0) waiting++;
        frames.push_back(f);
    }
    // A node that can show takes the place of one that cannot, at once:
    // hidden views unload early, longest hidden first.
    int free = kMaxLive - LoadedCount();
    while (waiting > free) {
        Frame* oldest = nullptr;
        for (auto& f : frames) {
            if (!f.canShow && f.e->viewId > 0 && (!oldest || f.e->hiddenSince < oldest->e->hiddenSince)) oldest = &f;
        }
        if (!oldest) break;
        _player->Close(oldest->e->viewId);
        oldest->e->viewId = 0;
        free++;
    }
    for (auto& f : frames) {
        Entry& e = *f.e;
        // Places go in open order.
        if (f.canShow && e.viewId == 0 && free > 0) {
            e.viewId = _player->Open(e.html, e.baseUrl, e.frameStyle);
            if (e.viewId > 0) {
                free--;
                if (e.passthroughBottom > 0) _player->SetPassthroughBottom(e.viewId, e.passthroughBottom);
            }
        }
        const bool shown = f.canShow && e.viewId > 0;
        // YouTube allows no playback from a player the person cannot see, so
        // hiding pauses. Covered while playing (a menu opened over it), it
        // plays again when uncovered; any other hide waits for a press.
        if (!shown && !f.covered) e.resumeOnShow = false;
        else if (e.shown && !shown) e.resumeOnShow = e.playing;
        const bool resume = shown && !e.shown && e.resumeOnShow;
        if (shown) e.resumeOnShow = false;
        e.rect = f.rect;
        e.shown = shown;
        if (shown) e.hiddenSince = -1;
        else if (e.hiddenSince < 0) e.hiddenSince = now;
        if (e.viewId == 0) continue;
        // The platform skips a Place that changes nothing; hiding pauses.
        _player->Place(e.viewId, f.rect, f.clip, shown);
        if (resume) {
            _player->Resume(e.viewId);
            e.resumes++;
        }
        if (!shown && now - e.hiddenSince >= kUnloadMs) {
            _player->Close(e.viewId);
            e.viewId = 0;
            e.playing = false;
            e.resumeOnShow = false;
        }
    }
}

double WebVideoHost::FollowCostUsForTests(int runs) {
    using namespace std::chrono;
    if (runs < 1) runs = 1;
    const auto t0 = steady_clock::now();
    for (int i = 0; i < runs; i++) Follow();
    return (double)duration_cast<nanoseconds>(steady_clock::now() - t0).count() / 1000.0 / runs;
}

std::vector<WebVideoHost::Placed> WebVideoHost::LiveForTests() const {
    std::vector<Placed> out;
    for (auto& [id, e] : _entries) out.push_back({id, e.anchorTestId, e.rect, e.shown, e.viewId > 0, e.resumes, e.clicks, e.passthroughBottom});
    return out;
}

} // namespace magerie
