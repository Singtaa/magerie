// Windows IWebVideoPlayer (core/webvideo/WebVideoPlayer.h), the twin of
// AppleWebVideoPlayer.mm, which is the spec. Each player is a WebView2
// COMPOSITION controller (visual hosting), not a windowed one: a windowed
// WebView2's input window belongs to the browser process and would take every
// press itself, so the board could never take them first. Here the view has
// no window: its visual sits in a DirectComposition target over the main
// window (topmost, so it draws over the board as an NSView does), our window
// gets all input, and Click / the bottom strip hand presses on through
// SendMouseInput, which the page sees as the person's own.
//   - The page must load at its base URL, or YouTube refuses the embed
//     (Error 153): the view navigates there and the one document request is
//     answered with the player page.
//   - The state probe runs in the player frame's main world (WebView2 has no
//     isolated world for an injected script): the page can see it, and could
//     spoof only its own player's state report, which nothing trusts further.
// Everything runs on the main thread (an STA), as WebView2 requires.
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include "platform/windows/WindowsWebVideoPlayer.h"
#include "os/WinString.h"
#include "platform/windows/WebView2DataDir.h"
#include "runtime/TestConfig.h"


#include <windows.h>
#include <windowsx.h>
#include <objbase.h>
#include <dcomp.h>
#include <dwmapi.h>
#include <dxgi.h>
#include <wrl.h>
#include <WebView2.h>
#include <WebView2EnvironmentOptions.h>

#include <algorithm>
#include <climits>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <string>
#include <vector>

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;
using Microsoft::WRL::Make;

namespace magerie {
namespace {

// In the player's frame only: report ready, errors, and play/pause/end, as
// "<type>\n<message>". The same probe as the Mac's.
const wchar_t* kProbeScript = LR"JS((function(){
var h = location.host;
if (h !== 'www.youtube-nocookie.com' && h !== 'player.vimeo.com') return;
var post = function(t, m){ try { window.chrome.webview.postMessage(t + '\n' + (m || '')) } catch (e) {} };
var readySent = false, hooked = null, lastError = '';
function tick(){
  var err = document.querySelector('.ytp-error-content-wrap-reason, .ytp-error, .vp-error-title');
  var text = err && err.innerText ? err.innerText.trim().slice(0, 200) : '';
  if (text && text !== lastError) { lastError = text; post('error', text) }
  var v = document.querySelector('video');
  var ready = h.indexOf('youtube') >= 0 ? !!document.querySelector('.html5-video-player') : !!v;
  if (ready && !readySent && !text) { readySent = true; post('ready') }
  if (v && v !== hooked) { hooked = v;
    v.addEventListener('playing', function(){ post('playing') });
    v.addEventListener('pause', function(){ post('paused') });
    v.addEventListener('ended', function(){ post('ended') }); }
  setTimeout(tick, readySent && hooked ? 1000 : 100);
}
tick();
})();)JS";

// The caller's frameStyle, in the player host's frame only (%s: the CSS as a
// JSON string). The rules are which parts of the player are hidden; see
// js/src/webvideo/playerPage.ts. A document-created script runs before the
// page has a head, so it waits for the DOM, as the Mac's document-end does.
const wchar_t* kFrameStyleScript = LR"JS((function(){
var h = location.host;
if (h !== 'www.youtube-nocookie.com' && h !== 'player.vimeo.com') return;
var add = function(){ var s = document.createElement('style'); s.textContent = %s; (document.head || document.documentElement).appendChild(s) };
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add); else add();
})();)JS";

// Test mode only: 1.5 s after each pause, what the player's frame shows, as
// a frameReport event; the Mac's kFrameReportScript, posted the probe's way.
const wchar_t* kFrameReportScript = LR"JS((function(){
var h = location.host;
if (h !== 'www.youtube-nocookie.com' && h !== 'player.vimeo.com') return;
var post = function(m){ try { window.chrome.webview.postMessage('frameReport\n' + m) } catch (e) {} };
var desc = function(e){ var c = typeof e.className === 'string' ? e.className.trim() : ''; return e.tagName.toLowerCase() + (c ? '.' + c.split(/\s+/).join('.') : '') };
var shown = function(e){ var r = e.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return null;
  for (var a = e; a && a.nodeType === 1; a = a.parentElement) { var cs = getComputedStyle(a); if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return null }
  return r };
var onTop = function(e, r){ var t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!t && (t === e || e.contains(t)) };
var report = function(){
  var out = { labels: [], times: [], boxes: [] }, H = innerHeight;
  document.querySelectorAll('*').forEach(function(e){
    var r = shown(e); if (!r) return;
    var l = e.getAttribute('aria-label') || e.getAttribute('title');
    if (l) out.labels.push({ label: l, top: onTop(e, r) });
    var t = (e.textContent || '').trim();
    if (e.children.length <= 4 && t.length < 40 && /\d+:\d\d/.test(t) && out.times.indexOf(t) < 0) out.times.push(t);
    var bg = getComputedStyle(e).backgroundColor;
    if (r.top > H * 0.66 && r.width < 200 && bg && bg !== 'transparent' && bg.indexOf('rgba(0, 0, 0, 0)') < 0)
      out.boxes.push(desc(e) + '@' + Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
  });
  post(JSON.stringify(out));
};
var hook = function(){ var v = document.querySelector('video'); if (!v) { setTimeout(hook, 200); return; }
  v.addEventListener('pause', function(){ setTimeout(report, 1500) }); };
hook();
})();)JS";

// A JSON string literal, so nothing in the CSS can end the script.
std::wstring JsonString(const std::wstring& s) {
    std::wstring out = L"\"";
    for (wchar_t c : s) {
        switch (c) {
            case L'"': out += L"\\\""; break;
            case L'\\': out += L"\\\\"; break;
            case L'\n': out += L"\\n"; break;
            case L'\r': out += L"\\r"; break;
            case L'\t': out += L"\\t"; break;
            case L'<': out += L"\\u003c"; break;
            default:
                if (c < 0x20 || c == 0x2028 || c == 0x2029) {
                    wchar_t buf[8];
                    swprintf(buf, 8, L"\\u%04x", (unsigned)c);
                    out += buf;
                } else {
                    out += c;
                }
        }
    }
    return out + L"\"";
}

const wchar_t* kResumeScript = L"(function(){ var v = document.querySelector('video'); if (v && v.paused) { var p = v.play(); if (p && p.catch) p.catch(function(){}); } })();";
const wchar_t* kPauseScript = L"(function(){ var v = document.querySelector('video'); if (v && !v.paused) v.pause(); })();";

std::wstring Take(LPWSTR w) {
    std::wstring s = w ? w : L"";
    if (w) CoTaskMemFree(w);
    return s;
}

bool HasPrefix(const std::wstring& s, const wchar_t* p) { return s.rfind(p, 0) == 0; }

bool IsPlayerHost(const std::wstring& url) {
    return HasPrefix(url, L"https://www.youtube-nocookie.com/") || HasPrefix(url, L"https://player.vimeo.com/");
}

bool Trace() {
    static const bool on = [] { const char* v = std::getenv("MAGERIE_WEBVIDEO_TRACE"); return v && *v == '1'; }();
    return on;
}

double NowMs() {
    LARGE_INTEGER f, t;
    QueryPerformanceFrequency(&f);
    QueryPerformanceCounter(&t);
    return 1000.0 * (double)t.QuadPart / (double)f.QuadPart;
}

}  // namespace

struct WindowsWebVideoPlayer::Impl {
    struct Player {
        std::wstring html;
        std::wstring baseUrl;
        std::wstring frameStyle;   // CSS for the player host's frame; "" for none
        ComPtr<ICoreWebView2CompositionController> comp;
        ComPtr<ICoreWebView2Controller> controller;
        ComPtr<ICoreWebView2> view;
        ComPtr<ICoreWebView2Frame> videoFrame;
        ComPtr<IDCompositionVisual> clipVisual;
        ComPtr<IDCompositionVisual> webVisual;
        Rect rect;
        Rect clip;
        bool shown = false;
        bool placed = false;
        // The window scale it was last placed at: a DPI change keeps every rect
        // in points, so the scale alone has to re-place it.
        float placedScale = 0;
        // What Apply last gave WebView2 and the visual, in physical pixels
        // (the placement report, test only).
        float appliedX = 0, appliedY = 0;
        int appliedW = 0, appliedH = 0;
        bool inTree = false;
        float passthroughBottom = 0;
        // The page asked for fullscreen: the view fills the window.
        bool fullscreen = false;
        // Its renderer (or the browser) is gone; a click brings it back.
        bool stopped = false;
    };

    HWND window = nullptr;
    ComPtr<ICoreWebView2Environment> env;
    bool envCreating = false;
    bool envFailed = false;
    ComPtr<IDCompositionDevice> dcomp;
    ComPtr<IDCompositionTarget> target;
    ComPtr<IDCompositionVisual> root;
    std::map<int, Player> players;
    std::vector<int> waiting;  // opened before the environment was there
    int nextId = 0;
    EventSink sink;
    // The player the pointer is over (hover reaches it), and the one that
    // took a press until its button comes up.
    int hovered = 0;
    int captured = 0;
    bool tracking = false;
    // The browser process exited: every view needs a new environment.
    bool browserGone = false;
    // WebView2 can answer a pending create after the player is gone (during
    // the window's DestroyWindow at quit): its completions hold this weakly.
    std::shared_ptr<char> life = std::make_shared<char>();
    // The per-frame lag pin (test only, WM_MAGERIE_TEST_INPUT 24/25): for each
    // frame that moves a player, the compositor frame its visual's commit
    // reaches against the one that frame's Present reaches, both on DWM's
    // composition grid (DXGI frame statistics answer nothing for this window).
    struct LagPin {
        bool on = false;
        int delay = 0;          // red check: hold each commit this many presents
        int held = 0;           // presents left before a held commit goes
        UINT heldFor = 0;       // the frame (present count) the held commit belongs to
        UINT presents = 0;      // the renderer's present count, as last seen
        std::map<UINT, int64_t> commitAt;    // frame -> QPC when its commit went
        std::map<UINT, int64_t> presentAt;   // frame -> QPC when its Present returned
    } lag;
    // Test only (WM_MAGERIE_TEST_INPUT 26): a window scale in place of the
    // window's DPI, as a move to another monitor gives; 0 for the real one.
    float scaleForTests = 0;
    float Scale() const {
        if (scaleForTests > 0) return scaleForTests;
        return window ? (float)GetDpiForWindow(window) / 96.0f : 1.0f;
    }

    void Emit(int id, const std::string& type, const std::string& message = "", const std::string& url = "") {
        if (Trace()) fprintf(stderr, "[WebVideo] %.1f player %d %s %s %s\n", NowMs(), id, type.c_str(), message.c_str(), url.c_str());
        if (!players.count(id) || !sink) return;
        sink(id, WebVideoEvent{type, message, url});
    }

    bool EnsureComposition() {
        if (root) return true;
        if (FAILED(DCompositionCreateDevice2(nullptr, IID_PPV_ARGS(&dcomp)))) return false;
        if (FAILED(dcomp->CreateTargetForHwnd(window, TRUE, &target))) return false;
        if (FAILED(dcomp->CreateVisual(&root))) return false;
        target->SetRoot(root.Get());
        dcomp->Commit();
        return true;
    }

    void Commit() {
        if (!dcomp) return;
        if (lag.on && lag.delay > 0) {
            // The red check: the commit waits, as a follow pass a frame late would.
            if (lag.held == 0) { lag.held = lag.delay; lag.heldFor = lag.presents + 1; }
            return;
        }
        dcomp->Commit();
        if (lag.on) NoteCommit(lag.presents + 1);
        if (Trace()) fprintf(stderr, "[WebVideo] %.3f commit\n", NowMs());
    }

    void NoteCommit(UINT frame) {
        LARGE_INTEGER now;
        QueryPerformanceCounter(&now);
        lag.commitAt.emplace(frame, now.QuadPart);
    }
    void EnsureEnvironment() {
        if (env || envCreating || envFailed) return;
        envCreating = true;
        const std::wstring dataDir = WebView2DataDir(L"WebVideo");
        auto options = Make<CoreWebView2EnvironmentOptions>();
        // Loaded with the board: it plays only when the person presses play.
        options->put_AdditionalBrowserArguments(L"--autoplay-policy=user-gesture-required");
        const HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(nullptr, dataDir.c_str(), options.Get(),
            Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
                [this, alive = std::weak_ptr<char>(life)](HRESULT result, ICoreWebView2Environment* e) -> HRESULT {
                    if (alive.expired()) return S_OK;
                    envCreating = false;
                    if (FAILED(result) || !e) {
                        fprintf(stderr, "[WebVideo] environment failed: 0x%08lx\n", (unsigned long)result);
                        envFailed = true;
                        for (int id : waiting) Emit(id, "error", "Needs the Microsoft Edge WebView2 Runtime");
                        waiting.clear();
                        return S_OK;
                    }
                    env = e;
                    std::vector<int> ids;
                    ids.swap(waiting);
                    for (int id : ids) CreateView(id);
                    return S_OK;
                }).Get());
        if (FAILED(hr)) { envCreating = false; envFailed = true; }
    }

    void CreateView(int id) {
        ComPtr<ICoreWebView2Environment3> env3;
        if (!env || FAILED(env.As(&env3))) { Emit(id, "error", "The player could not open."); return; }
        env3->CreateCoreWebView2CompositionController(window,
            Callback<ICoreWebView2CreateCoreWebView2CompositionControllerCompletedHandler>(
                [this, id, alive = std::weak_ptr<char>(life)](HRESULT result, ICoreWebView2CompositionController* c) -> HRESULT {
                    const bool gone = alive.expired();
                    auto it = gone ? decltype(players)::iterator{} : players.find(id);
                    if (gone || it == players.end()) { if (c) { ComPtr<ICoreWebView2Controller> cc; if (SUCCEEDED(c->QueryInterface(IID_PPV_ARGS(&cc)))) cc->Close(); } return S_OK; }
                    if (FAILED(result) || !c) {
                        fprintf(stderr, "[WebVideo] controller failed: 0x%08lx\n", (unsigned long)result);
                        Emit(id, "error", "The player could not open.");
                        return S_OK;
                    }
                    Hook(id, it->second, c);
                    return S_OK;
                }).Get());
    }

    void Hook(int id, Player& p, ICoreWebView2CompositionController* c) {
        p.comp = c;
        c->QueryInterface(IID_PPV_ARGS(&p.controller));
        p.controller->get_CoreWebView2(&p.view);
        if (!p.view || !EnsureComposition()) { Emit(id, "error", "The player could not open."); return; }
        dcomp->CreateVisual(&p.clipVisual);
        dcomp->CreateVisual(&p.webVisual);
        p.clipVisual->AddVisual(p.webVisual.Get(), FALSE, nullptr);
        p.comp->put_RootVisualTarget(p.webVisual.Get());
        ComPtr<ICoreWebView2Controller3> c3;
        if (SUCCEEDED(p.controller.As(&c3))) {
            c3->put_ShouldDetectMonitorScaleChanges(FALSE);
            c3->put_RasterizationScale(Scale());
        }
        p.controller->put_IsVisible(FALSE);

        ComPtr<ICoreWebView2Settings> s;
        if (SUCCEEDED(p.view->get_Settings(&s))) {
            s->put_AreDefaultContextMenusEnabled(FALSE);
            s->put_AreDevToolsEnabled(FALSE);
            s->put_IsStatusBarEnabled(FALSE);
            s->put_IsZoomControlEnabled(FALSE);
            s->put_AreDefaultScriptDialogsEnabled(FALSE);
            ComPtr<ICoreWebView2Settings3> s3;
            if (SUCCEEDED(s.As(&s3))) s3->put_AreBrowserAcceleratorKeysEnabled(FALSE);
        }
        // Silent where the app is: test and golden runs (MAGERIE_MUTE_OUTPUT),
        // or a dev run on a shared machine (MAGERIE_WEBVIDEO_MUTE=1).
        if (std::getenv("MAGERIE_MUTE_OUTPUT") || std::getenv("MAGERIE_WEBVIDEO_MUTE")) {
            ComPtr<ICoreWebView2_8> v8;
            if (SUCCEEDED(p.view.As(&v8))) v8->put_IsMuted(TRUE);
        }
        p.view->AddScriptToExecuteOnDocumentCreated(kProbeScript, nullptr);
        if (!p.frameStyle.empty()) {
            std::wstring style = kFrameStyleScript;
            style.replace(style.find(L"%s"), 2, JsonString(p.frameStyle));
            p.view->AddScriptToExecuteOnDocumentCreated(style.c_str(), nullptr);
        }
        if (g_testConfig.testMode) p.view->AddScriptToExecuteOnDocumentCreated(kFrameReportScript, nullptr);

        EventRegistrationToken tok;
        // The page itself: the one document at the base URL, answered with
        // the player page, so the frame's Referer is the app's id.
        const std::wstring base = p.baseUrl;
        p.view->AddWebResourceRequestedFilter((base + L"*").c_str(), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT);
        p.view->add_WebResourceRequested(Callback<ICoreWebView2WebResourceRequestedEventHandler>(
            [this, id](ICoreWebView2*, ICoreWebView2WebResourceRequestedEventArgs* a) -> HRESULT {
                auto it = players.find(id);
                if (it == players.end() || !env) return S_OK;
                ComPtr<ICoreWebView2WebResourceRequest> req;
                if (FAILED(a->get_Request(&req))) return S_OK;
                LPWSTR uri = nullptr;
                req->get_Uri(&uri);
                const std::wstring url = Take(uri);
                const std::string body = url == it->second.baseUrl ? os::WideToUtf8(it->second.html) : std::string();
                ComPtr<IStream> stream;
                if (FAILED(CreateStreamOnHGlobal(nullptr, TRUE, &stream))) return S_OK;
                ULONG wrote = 0;
                if (!body.empty()) stream->Write(body.data(), (ULONG)body.size(), &wrote);
                LARGE_INTEGER zero{};
                stream->Seek(zero, STREAM_SEEK_SET, nullptr);
                ComPtr<ICoreWebView2WebResourceResponse> resp;
                const int status = body.empty() ? 404 : 200;
                if (SUCCEEDED(env->CreateWebResourceResponse(stream.Get(), status, status == 200 ? L"OK" : L"Not Found",
                                                             L"Content-Type: text/html; charset=utf-8", &resp))) {
                    a->put_Response(resp.Get());
                }
                return S_OK;
            }).Get(), &tok);
        // Only the page it was given, at its base URL. A link the person
        // follows out of the player leaves for the system browser.
        p.view->add_NavigationStarting(Callback<ICoreWebView2NavigationStartingEventHandler>(
            [this, id](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* a) -> HRESULT {
                auto it = players.find(id);
                LPWSTR uri = nullptr;
                a->get_Uri(&uri);
                const std::wstring url = Take(uri);
                if (it != players.end() && (url == it->second.baseUrl || HasPrefix(url, L"about:"))) return S_OK;
                a->put_Cancel(TRUE);
                BOOL user = FALSE;
                a->get_IsUserInitiated(&user);
                if (user && HasPrefix(url, L"https://")) Emit(id, "openExternal", "", os::WideToUtf8(url));
                return S_OK;
            }).Get(), &tok);
        p.view->add_FrameNavigationStarting(Callback<ICoreWebView2NavigationStartingEventHandler>(
            [](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* a) -> HRESULT {
                LPWSTR uri = nullptr;
                a->get_Uri(&uri);
                const std::wstring url = Take(uri);
                if (!IsPlayerHost(url) && !HasPrefix(url, L"about:") && !HasPrefix(url, L"https://")) a->put_Cancel(TRUE);
                return S_OK;
            }).Get(), &tok);
        // target=_blank ("Watch on YouTube"): never a new view.
        p.view->add_NewWindowRequested(Callback<ICoreWebView2NewWindowRequestedEventHandler>(
            [this, id](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* a) -> HRESULT {
                LPWSTR uri = nullptr;
                a->get_Uri(&uri);
                const std::wstring url = Take(uri);
                a->put_Handled(TRUE);
                if (HasPrefix(url, L"https://")) Emit(id, "openExternal", "", os::WideToUtf8(url));
                return S_OK;
            }).Get(), &tok);
        // The players share one renderer (one site, one profile), so a crash
        // stops them all; each says so, and a click on any brings them back.
        p.view->add_ProcessFailed(Callback<ICoreWebView2ProcessFailedEventHandler>(
            [this, id](ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs* a) -> HRESULT {
                COREWEBVIEW2_PROCESS_FAILED_KIND kind = COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED;
                a->get_ProcessFailedKind(&kind);
                if (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED) return S_OK;   // restarts itself
                if (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED) browserGone = true;
                auto it = players.find(id);
                if (it == players.end() || it->second.stopped) return S_OK;
                it->second.stopped = true;
                Emit(id, "error", "The player stopped. Click it to load it again.");
                return S_OK;
            }).Get(), &tok);
        p.view->add_ContainsFullScreenElementChanged(Callback<ICoreWebView2ContainsFullScreenElementChangedEventHandler>(
            [this, id](ICoreWebView2* v, IUnknown*) -> HRESULT {
                auto it = players.find(id);
                if (it == players.end()) return S_OK;
                BOOL full = FALSE;
                v->get_ContainsFullScreenElement(&full);
                it->second.fullscreen = full == TRUE;
                if (!full && captured == id) captured = 0;
                Apply(it->second);
                return S_OK;
            }).Get(), &tok);
        p.comp->add_CursorChanged(Callback<ICoreWebView2CursorChangedEventHandler>(
            [this, id](ICoreWebView2CompositionController*, IUnknown*) -> HRESULT {
                if (hovered == id && OwnsCursor(id)) ApplyCursor(id);
                return S_OK;
            }).Get(), &tok);
        // The probe posts from the player's frame, which only a tracked frame
        // can hear.
        ComPtr<ICoreWebView2_4> v4;
        if (SUCCEEDED(p.view.As(&v4))) {
            v4->add_FrameCreated(Callback<ICoreWebView2FrameCreatedEventHandler>(
                [this, id](ICoreWebView2*, ICoreWebView2FrameCreatedEventArgs* a) -> HRESULT {
                    ComPtr<ICoreWebView2Frame> frame;
                    if (FAILED(a->get_Frame(&frame))) return S_OK;
                    ComPtr<ICoreWebView2Frame2> f2;
                    if (FAILED(frame.As(&f2))) return S_OK;
                    EventRegistrationToken t;
                    f2->add_WebMessageReceived(Callback<ICoreWebView2FrameWebMessageReceivedEventHandler>(
                        [this, id](ICoreWebView2Frame* sender, ICoreWebView2WebMessageReceivedEventArgs* m) -> HRESULT {
                            LPWSTR raw = nullptr;
                            if (FAILED(m->TryGetWebMessageAsString(&raw)) || !raw) return S_OK;
                            const std::wstring msg = Take(raw);
                            OnProbe(id, sender, msg);
                            return S_OK;
                        }).Get(), &t);
                    return S_OK;
                }).Get(), &tok);
        }
        p.view->Navigate(p.baseUrl.c_str());
        if (p.placed) Apply(p);
    }

    void OnProbe(int id, ICoreWebView2Frame* frame, const std::wstring& msg) {
        auto it = players.find(id);
        if (it == players.end()) return;
        const size_t nl = msg.find(L'\n');
        const std::wstring type = msg.substr(0, nl);
        const std::wstring text = nl == std::wstring::npos ? L"" : msg.substr(nl + 1);
        if (type != L"ready" && type != L"playing" && type != L"paused" && type != L"ended" && type != L"error" && type != L"frameReport") return;
        it->second.videoFrame = frame;
        if (type == L"playing") {
            // One playing at a time: a player that starts pauses the others.
            for (auto& [other, q] : players) if (other != id) RunInFrame(q, kPauseScript);
        }
        Emit(id, os::WideToUtf8(type), os::WideToUtf8(text));
    }

    void RunInFrame(Player& p, const wchar_t* script) {
        ComPtr<ICoreWebView2Frame2> f2;
        if (p.videoFrame && SUCCEEDED(p.videoFrame.As(&f2))) f2->ExecuteScript(script, nullptr);
    }

    // The player's place in physical pixels: the clip visual at the clip,
    // the view inside it at the player's offset.
    void Apply(Player& p) {
        if (!p.controller || !root) return;
        if (!p.shown && !p.fullscreen) {
            if (p.inTree) { root->RemoveVisual(p.clipVisual.Get()); p.inTree = false; }
            p.controller->put_IsVisible(FALSE);
            Commit();
            return;
        }
        const float s = Scale();
        float cx = std::round(p.clip.x * s), cy = std::round(p.clip.y * s);
        float cw = std::round(p.clip.width * s), ch = std::round(p.clip.height * s);
        float rx = std::round(p.rect.x * s), ry = std::round(p.rect.y * s);
        int rw = std::max(1, (int)std::lround(p.rect.width * s)), rh = std::max(1, (int)std::lround(p.rect.height * s));
        if (p.fullscreen) {
            // The Mac's WebKit opens its own fullscreen window; here the
            // view grows to the whole window, over the board and the rest.
            RECT client{};
            GetClientRect(window, &client);
            cx = cy = rx = ry = 0;
            cw = (float)(client.right - client.left);
            ch = (float)(client.bottom - client.top);
            rw = std::max(1, (int)cw);
            rh = std::max(1, (int)ch);
            if (p.inTree) { root->RemoveVisual(p.clipVisual.Get()); p.inTree = false; }
        }
        p.clipVisual->SetOffsetX(cx);
        p.clipVisual->SetOffsetY(cy);
        p.clipVisual->SetClip(D2D_RECT_F{0, 0, cw, ch});
        p.webVisual->SetOffsetX(rx - cx);
        p.webVisual->SetOffsetY(ry - cy);
        ComPtr<ICoreWebView2Controller3> c3;
        if (SUCCEEDED(p.controller.As(&c3))) c3->put_RasterizationScale(s);
        p.controller->put_Bounds(RECT{0, 0, rw, rh});
        p.appliedX = rx;
        p.appliedY = ry;
        p.appliedW = rw;
        p.appliedH = rh;
        p.controller->put_IsVisible(TRUE);
        if (!p.inTree) { root->AddVisual(p.clipVisual.Get(), TRUE, nullptr); p.inTree = true; }
        Commit();
    }

    // The part of a player that shows, in window points.
    static bool Visible(const Player& p, float& l, float& t, float& r, float& b) {
        l = std::max(p.rect.x, p.clip.x);
        r = std::min(p.rect.x + p.rect.width, p.clip.x + p.clip.width);
        t = std::max(p.rect.y, p.clip.y);
        b = std::min(p.rect.y + p.rect.height, p.clip.y + p.clip.height);
        return r > l && b > t;
    }

    int Fullscreen() const {
        for (const auto& [id, p] : players) if (p.fullscreen && p.comp) return id;
        return 0;
    }

    // The player under a window point, and whether the point is in the part
    // that takes presses itself (the selected player's bottom strip).
    int PlayerAt(float x, float y, bool* inStrip) {
        if (inStrip) *inStrip = false;
        if (const int f = Fullscreen()) { if (inStrip) *inStrip = true; return f; }
        for (auto& [id, p] : players) {
            if (!p.shown || !p.comp) continue;
            float l, t, r, b;
            if (!Visible(p, l, t, r, b) || x < l || x >= r || y < t || y >= b) continue;
            if (inStrip) *inStrip = p.passthroughBottom > 0 && y >= p.rect.y + p.rect.height - p.passthroughBottom;
            return id;
        }
        return 0;
    }

    bool OwnsCursor(int id) {
        auto it = players.find(id);
        if (it == players.end()) return false;
        if (it->second.fullscreen || captured == id) return true;
        POINT pt;
        if (!GetCursorPos(&pt) || !ScreenToClient(window, &pt)) return false;
        const float s = Scale();
        bool strip = false;
        return PlayerAt(pt.x / s, pt.y / s, &strip) == id && strip;
    }

    void ApplyCursor(int id) {
        auto it = players.find(id);
        if (it == players.end() || !it->second.comp) return;
        HCURSOR c = nullptr;
        if (SUCCEEDED(it->second.comp->get_Cursor(&c)) && c) SetCursor(c);
    }

    void Send(Player& p, COREWEBVIEW2_MOUSE_EVENT_KIND kind, WPARAM wp, UINT32 data, float x, float y) {
        const float s = Scale();
        // MK_* and the WebView2 virtual-key flags are the same bits.
        const auto keys = (COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS)(GET_KEYSTATE_WPARAM(wp) & 0x7F);
        const POINT at{(LONG)std::lround(x * s - (p.fullscreen ? 0.0f : std::round(p.rect.x * s))),
                       (LONG)std::lround(y * s - (p.fullscreen ? 0.0f : std::round(p.rect.y * s)))};
        p.comp->SendMouseInput(kind, keys, data, at);
    }

    void Leave() {
        auto it = players.find(hovered);
        hovered = 0;
        if (it != players.end() && it->second.comp)
            it->second.comp->SendMouseInput(COREWEBVIEW2_MOUSE_EVENT_KIND_LEAVE, COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS_NONE, 0, POINT{0, 0});
    }

    // A mouse message from the main window. True: the player took it and
    // the board must not see it. Hover always reaches the player under the
    // pointer, as the Mac's tracking areas do, and the board sees it too.
    bool HandleMouse(UINT msg, WPARAM wp, LPARAM lp) {
        if (msg == WM_MOUSELEAVE) { tracking = false; if (!captured) Leave(); return false; }
        const float s = Scale();
        float x, y;
        if (msg == WM_MOUSEWHEEL || msg == WM_MOUSEHWHEEL) {
            POINT pt{GET_X_LPARAM(lp), GET_Y_LPARAM(lp)};
            ScreenToClient(window, &pt);
            x = pt.x / s;
            y = pt.y / s;
        } else {
            x = GET_X_LPARAM(lp) / s;
            y = GET_Y_LPARAM(lp) / s;
        }
        // A press the player took stays its own until the button comes up.
        if (captured) {
            auto it = players.find(captured);
            if (it == players.end() || !it->second.comp) { captured = 0; return false; }
            Player& p = it->second;
            // The button came up where this window never saw it (the press
            // opened a link and the browser took the foreground): the press
            // ends here, and the page hears its up, or every later move and
            // press would stay the player's.
            if (msg == WM_MOUSEMOVE && !(wp & MK_LBUTTON)) {
                Send(p, COREWEBVIEW2_MOUSE_EVENT_KIND_LEFT_BUTTON_UP, wp, 0, x, y);
                captured = 0;
                if (GetCapture() == window) ReleaseCapture();
                return false;
            }
            switch (msg) {
                case WM_MOUSEMOVE: Send(p, COREWEBVIEW2_MOUSE_EVENT_KIND_MOVE, wp, 0, x, y); return true;
                case WM_LBUTTONUP:
                    Send(p, COREWEBVIEW2_MOUSE_EVENT_KIND_LEFT_BUTTON_UP, wp, 0, x, y);
                    captured = 0;
                    if (GetCapture() == window) ReleaseCapture();
                    return true;
                default: return true;
            }
        }
        bool strip = false;
        const int id = PlayerAt(x, y, &strip);
        if (msg == WM_MOUSEMOVE) {
            if (id != hovered) Leave();
            if (!id) return false;
            hovered = id;
            if (!tracking) {
                TRACKMOUSEEVENT tme{sizeof(tme), TME_LEAVE, window, 0};
                tracking = TrackMouseEvent(&tme) == TRUE;
            }
            Send(players[id], COREWEBVIEW2_MOUSE_EVENT_KIND_MOVE, wp, 0, x, y);
            return Fullscreen() != 0;
        }
        if (!id || !strip) return false;
        Player& p = players[id];
        switch (msg) {
            case WM_LBUTTONDOWN:
                Send(p, COREWEBVIEW2_MOUSE_EVENT_KIND_LEFT_BUTTON_DOWN, wp, 0, x, y);
                captured = id;
                SetCapture(window);
                return true;
            case WM_LBUTTONUP: Send(p, COREWEBVIEW2_MOUSE_EVENT_KIND_LEFT_BUTTON_UP, wp, 0, x, y); return true;
            case WM_MOUSEWHEEL: Send(p, COREWEBVIEW2_MOUSE_EVENT_KIND_WHEEL, wp, (UINT32)(INT16)HIWORD(wp), x, y); return true;
            case WM_MOUSEHWHEEL: Send(p, COREWEBVIEW2_MOUSE_EVENT_KIND_HORIZONTAL_WHEEL, wp, (UINT32)(INT16)HIWORD(wp), x, y); return true;
            default: return Fullscreen() != 0;   // fullscreen: the board sees nothing
        }
    }

    // Escape leaves fullscreen, as in a browser.
    bool HandleKey(UINT msg, WPARAM wp) {
        const int f = Fullscreen();
        if (!f) return false;
        if (msg == WM_KEYDOWN && wp == VK_ESCAPE) {
            players[f].view->ExecuteScript(L"document.exitFullscreen && document.exitFullscreen()", nullptr);
        }
        // Every key the board would see, typed text and IME included; WinMain
        // still gives the system keys to Windows (Alt+F4 closes the window).
        switch (msg) {
            case WM_KEYDOWN: case WM_KEYUP: case WM_SYSKEYDOWN: case WM_SYSKEYUP: case WM_CHAR:
            case WM_IME_STARTCOMPOSITION: case WM_IME_COMPOSITION: case WM_IME_ENDCOMPOSITION:
                return true;
            default: return false;
        }
    }

    // Every stopped player loads again: a new renderer for a crashed one, a
    // new environment when the browser process itself went.
    void Recover() {
        std::vector<int> ids;
        for (auto& [id, p] : players) if (p.stopped) ids.push_back(id);
        if (ids.empty()) return;
        fprintf(stderr, "[WebVideo] the player renderer stopped; loading %zu player(s) again%s\n", ids.size(),
                browserGone ? " in a new browser process" : "");
        if (browserGone) {
            for (auto& [id, p] : players) {
                const std::wstring html = p.html, base = p.baseUrl, style = p.frameStyle;
                const Rect rect = p.rect, clip = p.clip;
                const bool shown = p.shown, placed = p.placed;
                const float strip = p.passthroughBottom;
                Teardown(p);
                p.html = html; p.baseUrl = base; p.frameStyle = style; p.rect = rect; p.clip = clip;
                p.shown = shown; p.placed = placed; p.passthroughBottom = strip;
                waiting.push_back(id);
            }
            Commit();
            env.Reset();
            browserGone = false;
            hovered = captured = 0;
            EnsureEnvironment();
            return;
        }
        for (int id : ids) {
            Player& p = players[id];
            p.stopped = false;
            p.videoFrame.Reset();
            if (p.view) p.view->Reload();
        }
    }

    void Teardown(Player& p) {
        if (p.inTree && root) root->RemoveVisual(p.clipVisual.Get());
        if (p.comp) p.comp->put_RootVisualTarget(nullptr);
        if (p.controller) p.controller->Close();
        p = Player{};
    }
};

WindowsWebVideoPlayer::WindowsWebVideoPlayer(HWND__* window) : _impl(std::make_unique<Impl>()) {
    _impl->window = window;
}

WindowsWebVideoPlayer::~WindowsWebVideoPlayer() {
    for (auto& [id, p] : _impl->players) _impl->Teardown(p);
    _impl->players.clear();
    _impl->Commit();
}

void WindowsWebVideoPlayer::SetEventSink(EventSink sink) { _impl->sink = std::move(sink); }

bool WindowsWebVideoPlayer::HandleMouse(unsigned msg, uintptr_t wp, intptr_t lp) { return _impl->HandleMouse(msg, wp, lp); }

bool WindowsWebVideoPlayer::HandleKey(unsigned msg, uintptr_t wp) { return _impl->HandleKey(msg, wp); }

bool WindowsWebVideoPlayer::HandleSetCursor() {
    if (!_impl->hovered || !_impl->OwnsCursor(_impl->hovered)) return false;
    _impl->ApplyCursor(_impl->hovered);
    return true;
}

int WindowsWebVideoPlayer::Open(const std::string& html, const std::string& baseUrl, const std::string& frameStyle) {
    if (!_impl->window || html.empty() || baseUrl.rfind("https://", 0) != 0 || _impl->envFailed) return 0;
    const int id = ++_impl->nextId;
    Impl::Player& p = _impl->players[id];
    p.html = os::Utf8ToWide(html);
    p.baseUrl = os::Utf8ToWide(baseUrl);
    p.frameStyle = os::Utf8ToWide(frameStyle);
    if (_impl->env) {
        _impl->CreateView(id);
    } else {
        _impl->waiting.push_back(id);
        _impl->EnsureEnvironment();
    }
    return id;
}

void WindowsWebVideoPlayer::Place(int id, const Rect& rect, const Rect& clip, bool shown) {
    auto it = _impl->players.find(id);
    if (it == _impl->players.end()) return;
    Impl::Player& p = it->second;
    const bool visible = shown && clip.width >= 1 && clip.height >= 1;
    const bool same = p.placed && visible == p.shown && rect.x == p.rect.x && rect.y == p.rect.y
        && rect.width == p.rect.width && rect.height == p.rect.height && clip.x == p.clip.x
        && clip.y == p.clip.y && clip.width == p.clip.width && clip.height == p.clip.height
        && p.placedScale == _impl->Scale();
    if (same && !p.fullscreen) return;
    p.placedScale = _impl->Scale();
    if (p.fullscreen) {
        // Fullscreen is the page's until it leaves: the node's place, cover
        // and scroll do not move or hide it, only the window's size does.
        p.rect = rect;
        p.clip = clip;
        p.shown = visible;
        p.placed = true;
        _impl->Apply(p);
        return;
    }
    if (!visible && p.shown) _impl->RunInFrame(p, kPauseScript);
    p.placed = true;
    p.rect = rect;
    p.clip = clip;
    p.shown = visible;
    _impl->Apply(p);
}

void WindowsWebVideoPlayer::Pause(int id) {
    auto it = _impl->players.find(id);
    if (it != _impl->players.end()) _impl->RunInFrame(it->second, kPauseScript);
}

void WindowsWebVideoPlayer::Resume(int id) {
    auto it = _impl->players.find(id);
    if (it != _impl->players.end()) _impl->RunInFrame(it->second, kResumeScript);
}

void WindowsWebVideoPlayer::SetPassthroughBottom(int id, float points) {
    auto it = _impl->players.find(id);
    if (it != _impl->players.end()) it->second.passthroughBottom = points > 0 ? points : 0;
}

bool WindowsWebVideoPlayer::Click(int id, float x, float y, int clickCount) {
    auto it = _impl->players.find(id);
    if (it == _impl->players.end()) return false;
    Impl::Player& p = it->second;
    if (p.stopped) { _impl->Recover(); return true; }
    if (!p.shown) return false;
    // The view is still being created (WebView2 makes it asynchronously; the
    // Mac's exists at once): the press is the player's all the same, and like
    // a click on a page still loading it reaches nothing.
    if (!p.comp) {
        if (Trace()) fprintf(stderr, "[WebVideo] %.1f click player %d before its view exists: dropped\n", NowMs(), id);
        return true;
    }
    const float s = _impl->Scale();
    const POINT at{(LONG)std::lround(x * s), (LONG)std::lround(y * s)};
    const auto none = COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS_NONE;
    if (clickCount >= 2) {
        p.comp->SendMouseInput(COREWEBVIEW2_MOUSE_EVENT_KIND_LEFT_BUTTON_DOUBLE_CLICK, COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS_LEFT_BUTTON, 0, at);
    } else {
        p.comp->SendMouseInput(COREWEBVIEW2_MOUSE_EVENT_KIND_MOVE, none, 0, at);
        p.comp->SendMouseInput(COREWEBVIEW2_MOUSE_EVENT_KIND_LEFT_BUTTON_DOWN, COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS_LEFT_BUTTON, 0, at);
    }
    p.comp->SendMouseInput(COREWEBVIEW2_MOUSE_EVENT_KIND_LEFT_BUTTON_UP, none, 0, at);
    if (Trace()) fprintf(stderr, "[WebVideo] %.1f click player %d at %ld,%ld count %d\n", NowMs(), id, at.x, at.y, clickCount);
    return true;
}

bool WindowsWebVideoPlayer::TakesPressAtForTests(float x, float y) {
    for (auto& [id, p] : _impl->players) {
        if (!p.shown || p.passthroughBottom <= 0) continue;
        const float left = std::max(p.rect.x, p.clip.x), right = std::min(p.rect.x + p.rect.width, p.clip.x + p.clip.width);
        const float top = std::max(p.rect.y, p.clip.y), bottom = std::min(p.rect.y + p.rect.height, p.clip.y + p.clip.height);
        const float stripTop = p.rect.y + p.rect.height - p.passthroughBottom;
        if (x >= left && x < right && y >= std::max(top, stripTop) && y < bottom) return true;
    }
    return false;
}

void WindowsWebVideoPlayer::Close(int id) {
    auto it = _impl->players.find(id);
    if (it == _impl->players.end()) return;
    _impl->waiting.erase(std::remove(_impl->waiting.begin(), _impl->waiting.end(), id), _impl->waiting.end());
    if (_impl->hovered == id) _impl->hovered = 0;
    if (_impl->captured == id) { _impl->captured = 0; if (GetCapture() == _impl->window) ReleaseCapture(); }
    _impl->Teardown(it->second);
    _impl->players.erase(it);
    _impl->Commit();
}

void WindowsWebVideoPlayer::StartLagPinForTests(int delayFrames) {
    _impl->lag = Impl::LagPin{};
    _impl->lag.on = true;
    _impl->lag.delay = delayFrames > 0 ? delayFrames : 0;
}

void WindowsWebVideoPlayer::OnPresentForTests(unsigned presentCount, IDXGISwapChain* swapChain) {
    auto& lag = _impl->lag;
    if (!lag.on) return;
    lag.presents = presentCount;
    if (lag.held > 0 && --lag.held == 0 && _impl->dcomp) {
        _impl->dcomp->Commit();
        _impl->NoteCommit(lag.heldFor);
    }
    (void)swapChain;
    LARGE_INTEGER now;
    QueryPerformanceCounter(&now);
    lag.presentAt.emplace(presentCount, now.QuadPart);
}

void WindowsWebVideoPlayer::ReportLagPinForTests() {
    auto& lag = _impl->lag;
    // Frames late: the first composition after the visual's commit, against
    // the first after the same frame's Present, in whole frames (0: together;
    // below 0, the commit went first).
    DWM_TIMING_INFO ti{};
    ti.cbSize = sizeof(ti);
    const bool grid = SUCCEEDED(DwmGetCompositionTimingInfo(nullptr, &ti)) && ti.qpcRefreshPeriod > 0;
    const int64_t period = grid ? (int64_t)ti.qpcRefreshPeriod : 0;
    auto composition = [&](int64_t t) { return (int64_t)std::ceil((double)(t - (int64_t)ti.qpcVBlank) / (double)period); };
    std::string trails;
    int frames = 0, worst = INT_MIN;
    for (const auto& [frame, at] : lag.commitAt) {
        auto it = lag.presentAt.find(frame);
        if (it == lag.presentAt.end() || !grid) continue;
        const int trail = (int)(composition(at) - composition(it->second));
        trails += (trails.empty() ? "" : ",") + std::to_string(trail);
        worst = std::max(worst, trail);
        ++frames;
    }
    const std::string json = "{\"lagPin\":{\"frames\":" + std::to_string(frames) + ",\"commits\":" + std::to_string(lag.commitAt.size())
        + ",\"shown\":" + std::to_string(lag.presentAt.size()) + ",\"maxTrail\":" + std::to_string(frames ? worst : 0)
        + ",\"periodTicks\":" + std::to_string(period) + ",\"trails\":[" + trails + "]}}";
    fprintf(stderr, "[WebVideo] lag pin %s\n", json.c_str());
    lag.on = false;
    // Through the frameReport channel (test only) of the first open player.
    if (!_impl->players.empty()) _impl->Emit(_impl->players.begin()->first, "frameReport", json);
}

void WindowsWebVideoPlayer::SetScaleForTests(float scale) {
    _impl->scaleForTests = scale > 0 ? scale : 0;
    for (auto& [id, p] : _impl->players) {
        if (!p.controller) continue;
        // As WM_DPICHANGED gives the view: its own scale follows the window's.
        p.controller->NotifyParentWindowPositionChanged();
    }
}

void WindowsWebVideoPlayer::ReportPlacementForTests() {
    std::string json = "{\"placement\":{\"scale\":" + std::to_string(_impl->Scale()) + ",\"players\":[";
    bool first = true;
    for (const auto& [id, p] : _impl->players) {
        double raster = 0;
        ComPtr<ICoreWebView2Controller3> c3;
        if (p.controller && SUCCEEDED(p.controller.As(&c3))) c3->get_RasterizationScale(&raster);
        json += std::string(first ? "" : ",") + "{\"id\":" + std::to_string(id) + ",\"x\":" + std::to_string((int)p.appliedX)
            + ",\"y\":" + std::to_string((int)p.appliedY) + ",\"w\":" + std::to_string(p.appliedW) + ",\"h\":" + std::to_string(p.appliedH)
            + ",\"raster\":" + std::to_string(raster) + "}";
        first = false;
    }
    json += "]}}";
    fprintf(stderr, "[WebVideo] placement %s\n", json.c_str());
    if (!_impl->players.empty()) _impl->Emit(_impl->players.begin()->first, "frameReport", json);
}

int WindowsWebVideoPlayer::EndProcessesForTests(bool gpu) {    ComPtr<ICoreWebView2Environment8> env8;
    ComPtr<ICoreWebView2ProcessInfoCollection> infos;
    if (!_impl->env || FAILED(_impl->env.As(&env8)) || FAILED(env8->GetProcessInfos(&infos)) || !infos) return 0;
    UINT count = 0;
    infos->get_Count(&count);
    int ended = 0;
    for (UINT i = 0; i < count; ++i) {
        ComPtr<ICoreWebView2ProcessInfo> info;
        COREWEBVIEW2_PROCESS_KIND kind{};
        INT32 pid = 0;
        if (FAILED(infos->GetValueAtIndex(i, &info)) || FAILED(info->get_Kind(&kind)) || kind != (gpu ? COREWEBVIEW2_PROCESS_KIND_GPU : COREWEBVIEW2_PROCESS_KIND_RENDERER)) continue;
        if (FAILED(info->get_ProcessId(&pid)) || pid <= 0) continue;
        // Only a process of this app's own environment, by its id from WebView2.
        if (HANDLE h = OpenProcess(PROCESS_TERMINATE, FALSE, (DWORD)pid)) {
            if (TerminateProcess(h, 1)) ++ended;
            CloseHandle(h);
        }
    }
    fprintf(stderr, "[WebVideo] test: ended %d %s process(es)\n", ended, gpu ? "GPU" : "renderer");
    // The count, for the test's liveness check (the frameReport channel).
    if (!_impl->players.empty())
        _impl->Emit(_impl->players.begin()->first, "frameReport", "{\"ended\":" + std::to_string(ended) + ",\"gpu\":" + (gpu ? "true" : "false") + "}");
    return ended;
}

} // namespace magerie
