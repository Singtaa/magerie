// Windows IWebpageRenderer (core/webpage/WebpageRenderer.h) over an offscreen
// WebView2, the twin of AppleWebpageRenderer.mm, which is the spec:
//   - One render at a time; the view stays warm 10 s, so a resize re-renders
//     without the network, then the controller, the environment and with them
//     the browser processes go.
//   - Settle on a timer, not animation frames, then a picture of the view
//     (CapturePreviewAsync, PNG).
//   - The cap is a normal path: a real page may never finish loading.
//   - Every navigation, frame and subresource passes IsRenderableWebUrl.
// The host is a popup window parked left of every monitor, shown but never
// activated: WebView2 does not paint a view whose window is hidden.
// Everything runs on the main thread (an STA), as WebView2 requires.
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include "platform/windows/WindowsWebpageRenderer.h"
#include "os/WinString.h"


#include "platform/windows/WicFactory.h"
#include "platform/windows/WebView2DataDir.h"
#include "runtime/TestConfig.h"
#include "webpage/WebProxy.h"

#include <windows.h>
#include <objbase.h>
#include <wincodec.h>
#include <winhttp.h>
#include <wrl.h>
#include <WebView2.h>
#include <WebView2EnvironmentOptions.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <deque>
#include <map>
#include <memory>
#include <string>

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;
using Microsoft::WRL::Make;

namespace magerie {
namespace {

constexpr UINT kWarmMs = 10000;
constexpr UINT kQuietMs = 250;
// A texture's side: a full page stops here (16384 device px).
constexpr int kMaxDevicePx = 16384;
// The settle script's own steps add up to ~4.3 s; past this the picture is
// taken anyway, so a page that never answers cannot hold the queue.
constexpr UINT kSettleCapMs = 6000;
const wchar_t* kHostClass = L"MagerieWebpageHost";
// A view made while the last one's browser is still leaving is refused (its
// proxy port was another one): asked again this often, this many times.
constexpr UINT kBrowserLeavingMs = 250;
constexpr int kBrowserLeavingTries = 20;

// A COM string out-parameter, freed.
std::string TakeString(LPWSTR w) {
    std::string s = w ? os::WideToUtf8(w) : std::string();
    if (w) CoTaskMemFree(w);
    return s;
}

// Pages the view itself makes: the test markup and blank frames.
bool IsInternalUrl(const std::string& url) {
    return url.rfind("about:", 0) == 0 || url.rfind("data:", 0) == 0 || url.rfind("blob:", 0) == 0;
}

std::string NavigationError(COREWEBVIEW2_WEB_ERROR_STATUS s) {
    switch (s) {
        case COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT:
        case COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED:
        case COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS:
        case COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED:
        case COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID:
            return "The site's certificate is not valid";
        case COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE:
        case COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT:
        case COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED:
        case COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED:
        case COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET:
            return "The server could not be reached";
        case COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT:
            return "The page timed out";
        case COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED:
            return "No internet connection";
        default:
            return "The page could not be loaded";
    }
}

// Whether this PC reaches the web through a proxy of its own.
bool SystemUsesProxy() {
    WINHTTP_CURRENT_USER_IE_PROXY_CONFIG c{};
    if (!WinHttpGetIEProxyConfigForCurrentUser(&c)) return false;
    const bool uses = c.lpszProxy || c.lpszAutoConfigUrl;
    if (c.lpszProxy) GlobalFree(c.lpszProxy);
    if (c.lpszProxyBypass) GlobalFree(c.lpszProxyBypass);
    if (c.lpszAutoConfigUrl) GlobalFree(c.lpszAutoConfigUrl);
    return uses;
}

struct Job {
    uint64_t id = 0;
    WebpageRenderRequest request;
    std::function<void(const WebpageRenderResult&)> done;
};

}  // namespace

struct WindowsWebpageRenderer::Impl {
    std::deque<Job> queue;
    bool running = false;
    Job current;
    uint64_t nextId = 1;
    // Bumped by every start, cancel and teardown, so a stale callback from
    // WebView2 (a late capture, an old timer) finds its job gone.
    uint64_t generation = 0;

    HWND host = nullptr;
    ComPtr<ICoreWebView2Environment> env;
    ComPtr<ICoreWebView2Controller> controller;
    ComPtr<ICoreWebView2> view;
    // The view's only way to the network; it lives as long as the view.
    std::unique_ptr<WebProxy> proxy;
    bool creating = false;
    int createTries = 0;
    // Why the view cannot be made at all (no runtime): every job gets it.
    std::string unavailable;

    std::string loadedUrl;
    // Where the top-level page is going, redirects followed.
    std::string goingTo;
    bool navigationDone = false;
    bool timedOut = false;
    bool settling = false;
    int shotHeight = 0;
    bool grown = false;
    bool capped = false;
    std::wstring settleToken;

    std::map<UINT_PTR, std::function<void()>> timers;
    UINT_PTR nextTimer = 1;
    UINT_PTR teardownTimer = 0;

    ~Impl() { Teardown(); if (host) DestroyWindow(host); }

    void After(UINT ms, std::function<void()> fn);
    void Pump();
    void Start();
    void Navigated();
    void Settle();
    void Settled(int pageHeight);
    void Snapshot();
    void Finish(WebpageRenderResult result);
    void Fail(const std::string& why) { WebpageRenderResult r; r.error = why; Finish(r); }
    void ScheduleTeardown();
    void Teardown();
    bool EnsureHost();
    void CreateView();
    void CreateEnvironment();
    bool RetryCreate(HRESULT result);
    void EnvironmentMade(HRESULT result, ICoreWebView2Environment* e);
    void ControllerMade(HRESULT result, ICoreWebView2Controller* c);
    void GuardPages();
    void PagesGuarded(HRESULT result);
    void FailQueued(const std::string& why);
    std::string ConnectionFailure() const;
    void Hook();
    void SizeView(int cssW, int cssH, float scale);

    static LRESULT CALLBACK HostProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp);
};

LRESULT CALLBACK WindowsWebpageRenderer::Impl::HostProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    if (msg == WM_TIMER) {
        auto* self = reinterpret_cast<Impl*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
        KillTimer(hwnd, wp);
        if (!self) return 0;
        auto it = self->timers.find(wp);
        if (it == self->timers.end()) return 0;
        auto fn = std::move(it->second);
        self->timers.erase(it);
        fn();
        return 0;
    }
    if (msg == WM_MOUSEACTIVATE) return MA_NOACTIVATEANDEAT;
    if (msg == WM_GETMINMAXINFO) {
        // A top-level window is clamped to about the screen's size; a full
        // page grows the host to 16384 device px.
        auto* mm = reinterpret_cast<MINMAXINFO*>(lp);
        mm->ptMaxTrackSize = POINT{kMaxDevicePx, kMaxDevicePx};
        mm->ptMaxSize = POINT{kMaxDevicePx, kMaxDevicePx};
        return 0;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

void WindowsWebpageRenderer::Impl::After(UINT ms, std::function<void()> fn) {
    // No host means no view either: nothing to wait for.
    if (!EnsureHost()) { fn(); return; }
    const UINT_PTR id = nextTimer++;
    timers[id] = std::move(fn);
    SetTimer(host, id, ms, nullptr);
}

bool WindowsWebpageRenderer::Impl::EnsureHost() {
    if (host) return true;
    static bool registered = false;
    if (!registered) {
        WNDCLASSEXW wc{sizeof(wc)};
        wc.lpfnWndProc = HostProc;
        wc.hInstance = GetModuleHandleW(nullptr);
        wc.lpszClassName = kHostClass;
        registered = RegisterClassExW(&wc) != 0 || GetLastError() == ERROR_CLASS_ALREADY_EXISTS;
    }
    // Left of every monitor: shown (a hidden host does not paint) but never on
    // screen, never activated, not in the taskbar or Alt+Tab.
    host = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, kHostClass, L"", WS_POPUP,
                           GetSystemMetrics(SM_XVIRTUALSCREEN) - 20000, GetSystemMetrics(SM_YVIRTUALSCREEN),
                           64, 64, nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
    if (!host) return false;
    SetWindowLongPtrW(host, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(this));
    EnableWindow(host, FALSE);
    return true;
}

void WindowsWebpageRenderer::Impl::Pump() {
    if (running || creating || queue.empty()) return;
    current = std::move(queue.front());
    queue.pop_front();
    running = true;
    Start();
}

void WindowsWebpageRenderer::Impl::SizeView(int cssW, int cssH, float scale) {
    const int pw = std::max(1, (int)std::lround(cssW * scale));
    const int ph = std::max(1, (int)std::lround(cssH * scale));
    SetWindowPos(host, nullptr, 0, 0, pw, ph, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
    ComPtr<ICoreWebView2Controller3> c3;
    if (SUCCEEDED(controller.As(&c3))) {
        c3->put_ShouldDetectMonitorScaleChanges(FALSE);
        c3->put_RasterizationScale(scale);
    }
    controller->put_Bounds(RECT{0, 0, pw, ph});
}

void WindowsWebpageRenderer::Impl::Start() {
    const WebpageRenderRequest& r = current.request;
    const uint64_t gen = ++generation;
    if (teardownTimer) { timers.erase(teardownTimer); KillTimer(host, teardownTimer); teardownTimer = 0; }
    timedOut = false;
    settling = false;
    shotHeight = r.cssHeight;
    grown = false;
    capped = false;
    const bool testHtml = !r.html.empty() && g_testConfig.testMode;
    std::string why;
    if (!testHtml && !IsRenderableWebUrl(r.url, &why)) { Fail(why); return; }
    if (!unavailable.empty()) { Fail(unavailable); return; }
    if (!view) {
        // Made on demand; the job starts again once the view is there.
        running = false;
        queue.push_front(std::move(current));
        current = Job{};
        CreateView();
        return;
    }
    const bool warm = !testHtml && loadedUrl == r.url && navigationDone;
    SizeView(r.cssWidth, r.cssHeight, r.scale);

    // The cap: whatever is there renders then.
    After((UINT)std::max(1, r.timeoutMs), [this, gen] {
        if (gen != generation || !running) return;
        timedOut = !navigationDone;
        if (timedOut) Navigated();
    });

    if (warm) { Settle(); return; }
    navigationDone = false;
    loadedUrl = testHtml ? std::string() : r.url;
    const HRESULT hr = testHtml ? view->NavigateToString(os::Utf8ToWide(r.html).c_str()) : view->Navigate(os::Utf8ToWide(r.url).c_str());
    if (FAILED(hr)) { loadedUrl.clear(); Fail("Not a web address"); }
}

// Answers every queued job with `why`.
void WindowsWebpageRenderer::Impl::FailQueued(const std::string& why) {
    while (!queue.empty()) {
        current = std::move(queue.front());
        queue.pop_front();
        running = true;
        Fail(why);
    }
}

void WindowsWebpageRenderer::Impl::CreateView() {
    if (creating) return;
    if (!EnsureHost()) { unavailable = "The page could not be drawn"; Pump(); return; }
    LPWSTR version = nullptr;
    if (FAILED(GetAvailableCoreWebView2BrowserVersionString(nullptr, &version)) || !version) {
        // Answer what is queued, then keep answering.
        unavailable = "Needs the Microsoft Edge WebView2 Runtime";
        FailQueued(unavailable);
        return;
    }
    CoTaskMemFree(version);
    proxy = WebProxy::Start();
    if (!proxy) { FailQueued("The page could not be loaded"); return; }
    creating = true;
    createTries = 0;
    ShowWindow(host, SW_SHOWNOACTIVATE);
    CreateEnvironment();
}

void WindowsWebpageRenderer::Impl::CreateEnvironment() {
    const std::wstring dataDir = WebView2RunDir(L"WebView2");
    auto options = Make<CoreWebView2EnvironmentOptions>();
    // An offscreen view is "occluded": without the first line's last three it
    // would throttle its timers and stop painting, and the settle and the
    // picture would stall. No scrollbars: a classic one takes ~15 px of the
    // page's width and lands in the picture (the Mac's overlay scrollbars take
    // neither).
    // Everything goes through the proxy: loopback and link-local too (the
    // browser would connect to those itself), and WebRTC, which else sends UDP
    // straight to any address a page names. QUIC is UDP as well. The WebRTC
    // switch goes in under both its names, as the runtime updates by itself
    // and drops a name without a word; GuardPages is what WebRTC relies on.
    const std::wstring arguments =
        L"--hide-scrollbars --disable-background-timer-throttling --disable-renderer-backgrounding"
        L" --disable-backgrounding-occluded-windows"
        L" --proxy-server=http://127.0.0.1:" + std::to_wstring(proxy->Port()) +
        L" --proxy-bypass-list=<-loopback>"
        L" --webrtc-ip-handling-policy=disable_non_proxied_udp"
        L" --force-webrtc-ip-handling-policy=disable_non_proxied_udp"
        L" --disable-quic";
    options->put_AdditionalBrowserArguments(arguments.c_str());
    const HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(nullptr, dataDir.c_str(), options.Get(),
        Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
            [this](HRESULT result, ICoreWebView2Environment* e) -> HRESULT {
                EnvironmentMade(result, e);
                return S_OK;
            }).Get());
    if (FAILED(hr)) EnvironmentMade(hr, nullptr);
}

// True when the last view's browser is still leaving, and another try is set.
bool WindowsWebpageRenderer::Impl::RetryCreate(HRESULT result) {
    if (result != HRESULT_FROM_WIN32(ERROR_INVALID_STATE) || ++createTries > kBrowserLeavingTries) return false;
    env.Reset();
    After(kBrowserLeavingMs, [this] { CreateEnvironment(); });
    return true;
}

void WindowsWebpageRenderer::Impl::EnvironmentMade(HRESULT result, ICoreWebView2Environment* e) {
    if (FAILED(result) || !e) {
        if (RetryCreate(result)) return;
        fprintf(stderr, "[Webpage] WebView2 environment failed: 0x%08lx\n", (unsigned long)result);
        creating = false;
        proxy.reset();
        unavailable = "Needs the Microsoft Edge WebView2 Runtime";
        FailQueued(unavailable);
        return;
    }
    env = e;
    auto made = Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
        [this](HRESULT result, ICoreWebView2Controller* c) -> HRESULT {
            ControllerMade(result, c);
            return S_OK;
        });
    // Private: no cookies, storage or cache outlive the view.
    HRESULT hr;
    ComPtr<ICoreWebView2Environment10> env10;
    ComPtr<ICoreWebView2ControllerOptions> copts;
    if (SUCCEEDED(env.As(&env10)) && SUCCEEDED(env10->CreateCoreWebView2ControllerOptions(&copts))) {
        copts->put_IsInPrivateModeEnabled(TRUE);
        hr = env10->CreateCoreWebView2ControllerWithOptions(host, copts.Get(), made.Get());
    } else {
        hr = env->CreateCoreWebView2Controller(host, made.Get());
    }
    if (FAILED(hr)) ControllerMade(hr, nullptr);
}

void WindowsWebpageRenderer::Impl::ControllerMade(HRESULT result, ICoreWebView2Controller* c) {
    if (FAILED(result) || !c) {
        if (RetryCreate(result)) return;
        fprintf(stderr, "[Webpage] WebView2 controller failed: 0x%08lx\n", (unsigned long)result);
        creating = false;
        env.Reset();
        proxy.reset();
        FailQueued("The page could not be drawn");
        return;
    }
    controller = c;
    controller->get_CoreWebView2(&view);
    Hook();
    GuardPages();
}

// WebRTC and WebTransport can connect to any address a page names, around the
// proxy, and a picture of a page needs neither: a script takes them away in
// every frame before the page's own run. The first page waits for it, and
// without it none loads.
void WindowsWebpageRenderer::Impl::GuardPages() {
    const HRESULT hr = view->AddScriptToExecuteOnDocumentCreated(
        L"['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport'].forEach(name => { delete globalThis[name] })",
        Callback<ICoreWebView2AddScriptToExecuteOnDocumentCreatedCompletedHandler>(
            [this](HRESULT result, LPCWSTR) -> HRESULT {
                PagesGuarded(result);
                return S_OK;
            }).Get());
    if (FAILED(hr)) PagesGuarded(hr);
}

void WindowsWebpageRenderer::Impl::PagesGuarded(HRESULT result) {
    creating = false;
    if (FAILED(result) || !view) {
        fprintf(stderr, "[Webpage] WebView2 page script failed: 0x%08lx\n", (unsigned long)result);
        Teardown();
        FailQueued("The page could not be drawn");
        return;
    }
    if (queue.empty()) ScheduleTeardown();   // its job was cancelled meanwhile
    Pump();
}

void WindowsWebpageRenderer::Impl::Hook() {
    controller->put_IsVisible(TRUE);
    ComPtr<ICoreWebView2Settings> s;
    if (SUCCEEDED(view->get_Settings(&s))) {
        s->put_AreDefaultScriptDialogsEnabled(FALSE);
        s->put_AreDefaultContextMenusEnabled(FALSE);
        s->put_AreDevToolsEnabled(FALSE);
        s->put_IsStatusBarEnabled(FALSE);
        s->put_IsZoomControlEnabled(FALSE);
        s->put_IsWebMessageEnabled(TRUE);
        ComPtr<ICoreWebView2Settings3> s3;
        if (SUCCEEDED(s.As(&s3))) s3->put_AreBrowserAcceleratorKeysEnabled(FALSE);
    }
    ComPtr<ICoreWebView2_8> v8;
    if (SUCCEEDED(view.As(&v8))) v8->put_IsMuted(TRUE);

    EventRegistrationToken tok;
    // Every navigation, through every redirect, passes the same check as the
    // asked URL; a refused top-level one ends the render with its reason.
    view->add_NavigationStarting(Callback<ICoreWebView2NavigationStartingEventHandler>(
        [this](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* a) -> HRESULT {
            LPWSTR uri = nullptr;
            a->get_Uri(&uri);
            const std::string url = TakeString(uri);
            goingTo = url;
            std::string why;
            if (IsInternalUrl(url) || IsRenderableWebUrl(url, &why)) return S_OK;
            a->put_Cancel(TRUE);
            if (running) { loadedUrl.clear(); Fail(why); }
            return S_OK;
        }).Get(), &tok);
    view->add_FrameNavigationStarting(Callback<ICoreWebView2NavigationStartingEventHandler>(
        [](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* a) -> HRESULT {
            LPWSTR uri = nullptr;
            a->get_Uri(&uri);
            const std::string url = TakeString(uri);
            if (!IsInternalUrl(url) && !IsRenderableWebUrl(url, nullptr)) a->put_Cancel(TRUE);
            return S_OK;
        }).Get(), &tok);
    // Subresources: the same rule, answered with a refusal instead of a load.
    view->AddWebResourceRequestedFilter(L"*", COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
    view->add_WebResourceRequested(Callback<ICoreWebView2WebResourceRequestedEventHandler>(
        [this](ICoreWebView2*, ICoreWebView2WebResourceRequestedEventArgs* a) -> HRESULT {
            ComPtr<ICoreWebView2WebResourceRequest> req;
            if (FAILED(a->get_Request(&req))) return S_OK;
            LPWSTR uri = nullptr;
            req->get_Uri(&uri);
            const std::string url = TakeString(uri);
            if (IsInternalUrl(url) || IsRenderableWebUrl(url, nullptr)) return S_OK;
            ComPtr<ICoreWebView2WebResourceResponse> resp;
            if (env && SUCCEEDED(env->CreateWebResourceResponse(nullptr, 403, L"Blocked", L"", &resp)))
                a->put_Response(resp.Get());
            return S_OK;
        }).Get(), &tok);
    view->add_NavigationCompleted(Callback<ICoreWebView2NavigationCompletedEventHandler>(
        [this](ICoreWebView2*, ICoreWebView2NavigationCompletedEventArgs* a) -> HRESULT {
            if (!running) return S_OK;
            BOOL ok = FALSE;
            a->get_IsSuccess(&ok);
            COREWEBVIEW2_WEB_ERROR_STATUS status = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
            a->get_WebErrorStatus(&status);
            // The proxy's own answer: an error page over http, a failed
            // tunnel over https.
            const std::string failure = ok ? std::string() : ConnectionFailure();
            if (!failure.empty()) { loadedUrl.clear(); Fail(failure); return S_OK; }
            // A page the server answered, even with an error status, drew
            // something: render that, as the Mac does.
            int http = 0;
            ComPtr<ICoreWebView2NavigationCompletedEventArgs2> a2;
            if (SUCCEEDED(a->QueryInterface(IID_PPV_ARGS(&a2)))) a2->get_HttpStatusCode(&http);
            if (ok || http > 0) { Navigated(); return S_OK; }
            if (status == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED) return S_OK;   // ours, already answered
            loadedUrl.clear();
            Fail(NavigationError(status));
            return S_OK;
        }).Get(), &tok);
    view->add_WebMessageReceived(Callback<ICoreWebView2WebMessageReceivedEventHandler>(
        [this](ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* a) -> HRESULT {
            LPWSTR s = nullptr;
            if (FAILED(a->TryGetWebMessageAsString(&s)) || !s) return S_OK;
            std::wstring msg = s;
            CoTaskMemFree(s);
            // "<token> <height>": only our own settle script knows the token.
            if (!settling || settleToken.empty() || msg.rfind(settleToken + L" ", 0) != 0) return S_OK;
            const int height = _wtoi(msg.c_str() + settleToken.size() + 1);
            settleToken.clear();
            Settled(height);
            return S_OK;
        }).Get(), &tok);
    // No popups, no downloads, no dialogs.
    view->add_NewWindowRequested(Callback<ICoreWebView2NewWindowRequestedEventHandler>(
        [](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* a) -> HRESULT {
            a->put_Handled(TRUE);
            return S_OK;
        }).Get(), &tok);
    ComPtr<ICoreWebView2_4> v4;
    if (SUCCEEDED(view.As(&v4))) {
        v4->add_DownloadStarting(Callback<ICoreWebView2DownloadStartingEventHandler>(
            [this](ICoreWebView2*, ICoreWebView2DownloadStartingEventArgs* a) -> HRESULT {
                a->put_Cancel(TRUE);
                a->put_Handled(TRUE);
                if (running) { loadedUrl.clear(); Fail("Not a web page (a download)"); }
                return S_OK;
            }).Get(), &tok);
    }
}

// Why the proxy did not connect the top-level page, or empty.
std::string WindowsWebpageRenderer::Impl::ConnectionFailure() const {
    const std::string why = proxy ? proxy->FailureFor(goingTo) : std::string();
    return why.empty() || why == WebProxy::kPrivate || !SystemUsesProxy() ? why : WebProxy::kNeedsSystemProxy;
}

void WindowsWebpageRenderer::Impl::Navigated() {
    if (!running) return;
    navigationDone = navigationDone || !timedOut;
    if (settling) return;
    Settle();
}

void WindowsWebpageRenderer::Impl::Settle() {
    // Laid out at the node's width, fonts in, then a quiet moment (a timer:
    // rAF does not run offscreen), each step capped so a hostile page cannot
    // hold the queue. The answer comes back as a web message.
    settling = true;
    const uint64_t gen = generation;
    wchar_t token[48];
    swprintf(token, 48, L"magerie-settle-%llu-%u", (unsigned long long)gen, (unsigned)GetTickCount());
    settleToken = token;
    wchar_t js[1024];
    swprintf(js, 1024,
        L"(async () => { const t0 = performance.now();"
        L"while (innerWidth !== %d && performance.now() - t0 < 2000) await new Promise(r => setTimeout(r, 5));"
        L"await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 2000))]);"
        L"await new Promise(r => setTimeout(r, %u));"
        L"const h = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);"
        L"window.chrome.webview.postMessage('%ls ' + h); })()",
        current.request.cssWidth, kQuietMs, token);
    view->ExecuteScript(js, nullptr);
    After(kSettleCapMs, [this, gen] {
        if (gen != generation || !running || !settling || settleToken.empty()) return;
        settleToken.clear();
        Settled(current.request.cssHeight);
    });
}

void WindowsWebpageRenderer::Impl::Settled(int pageHeight) {
    if (!running) return;
    const WebpageRenderRequest& r = current.request;
    if (r.fullPage && !grown) {
        // Grow to the page, then settle once more: content that sizes to the
        // viewport re-lays out at the new height.
        grown = true;
        const int cap = (int)std::floor(kMaxDevicePx / std::max(1.0f, r.scale));
        capped = pageHeight > cap;
        shotHeight = std::max(r.cssHeight, std::min(pageHeight, cap));
        if (shotHeight != r.cssHeight) {
            SizeView(r.cssWidth, shotHeight, r.scale);
            Settle();
            return;
        }
    }
    Snapshot();
}

void WindowsWebpageRenderer::Impl::Snapshot() {
    const uint64_t gen = generation;
    ComPtr<IStream> stream;
    if (FAILED(CreateStreamOnHGlobal(nullptr, TRUE, &stream))) { Fail("The page could not be drawn"); return; }
    const HRESULT hr = view->CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, stream.Get(),
        Callback<ICoreWebView2CapturePreviewCompletedHandler>([this, gen, stream](HRESULT result) -> HRESULT {
            if (gen != generation || !running) return S_OK;
            const WebpageRenderRequest r = current.request;
            WebpageRenderResult res;
            res.timedOut = timedOut;
            LPWSTR title = nullptr;
            view->get_DocumentTitle(&title);
            res.title = TakeString(title);
            LPWSTR source = nullptr;
            view->get_Source(&source);
            res.finalUrl = TakeString(source);
            if (FAILED(result)) { res.error = "The page could not be drawn"; Finish(res); return S_OK; }

            // The picture is the view's pixels; draw it at the asked size.
            const UINT pw = (UINT)std::lround(r.cssWidth * r.scale);
            const UINT ph = (UINT)std::lround(shotHeight * r.scale);
            IWICImagingFactory* wic = ThreadWicFactory();
            LARGE_INTEGER zero{};
            stream->Seek(zero, STREAM_SEEK_SET, nullptr);
            ComPtr<IWICBitmapDecoder> dec;
            ComPtr<IWICBitmapFrameDecode> frame;
            if (!wic || FAILED(wic->CreateDecoderFromStream(stream.Get(), nullptr, WICDecodeMetadataCacheOnLoad, &dec))
                || FAILED(dec->GetFrame(0, &frame))) {
                res.error = "The page could not be drawn";
                Finish(res);
                return S_OK;
            }
            ComPtr<IWICBitmapSource> src = frame;
            UINT sw = 0, sh = 0;
            frame->GetSize(&sw, &sh);
            if (sw != pw || sh != ph) {
                ComPtr<IWICBitmapScaler> scaler;
                if (SUCCEEDED(wic->CreateBitmapScaler(&scaler))
                    && SUCCEEDED(scaler->Initialize(frame.Get(), pw, ph, WICBitmapInterpolationModeHighQualityCubic)))
                    src = scaler;
            }
            const std::wstring out = os::Utf8ToWide(r.outPath);
            const std::wstring tmp = out + L".part";
            ComPtr<IWICStream> file;
            ComPtr<IWICBitmapEncoder> enc;
            ComPtr<IWICBitmapFrameEncode> fenc;
            WICPixelFormatGUID fmt = GUID_WICPixelFormat32bppBGRA;
            bool wrote = SUCCEEDED(wic->CreateStream(&file))
                && SUCCEEDED(file->InitializeFromFilename(tmp.c_str(), GENERIC_WRITE))
                && SUCCEEDED(wic->CreateEncoder(GUID_ContainerFormatPng, nullptr, &enc))
                && SUCCEEDED(enc->Initialize(file.Get(), WICBitmapEncoderNoCache))
                && SUCCEEDED(enc->CreateNewFrame(&fenc, nullptr))
                && SUCCEEDED(fenc->Initialize(nullptr))
                && SUCCEEDED(fenc->SetSize(pw, ph))
                && SUCCEEDED(fenc->SetPixelFormat(&fmt))
                && SUCCEEDED(fenc->WriteSource(src.Get(), nullptr))
                && SUCCEEDED(fenc->Commit())
                && SUCCEEDED(enc->Commit());
            fenc.Reset();
            enc.Reset();
            file.Reset();
            wrote = wrote && MoveFileExW(tmp.c_str(), out.c_str(), MOVEFILE_REPLACE_EXISTING);
            if (!wrote) {
                DeleteFileW(tmp.c_str());
                res.error = "The render could not be saved";
                Finish(res);
                return S_OK;
            }
            res.ok = true;
            res.path = r.outPath;
            res.pixelWidth = (int)pw;
            res.pixelHeight = (int)ph;
            res.cssHeight = shotHeight;
            res.capped = capped;
            Finish(res);
            return S_OK;
        }).Get());
    if (FAILED(hr)) Fail("The page could not be drawn");
}

void WindowsWebpageRenderer::Impl::Finish(WebpageRenderResult result) {
    if (!running) return;
    running = false;
    settling = false;
    settleToken.clear();
    ++generation;
    auto done = std::move(current.done);
    current = Job{};
    if (done) done(result);
    ScheduleTeardown();
    // Often called from inside a WebView2 event; the next job starts from the
    // message loop, never re-entering the view from its own handler.
    if (!queue.empty()) After(0, [this] { Pump(); });
}

void WindowsWebpageRenderer::Impl::ScheduleTeardown() {
    if (!view || !EnsureHost()) return;
    const uint64_t gen = generation;
    const UINT_PTR id = nextTimer++;
    teardownTimer = id;
    timers[id] = [this, gen] {
        teardownTimer = 0;
        if (gen != generation || running) return;
        Teardown();
    };
    SetTimer(host, id, kWarmMs, nullptr);
}

void WindowsWebpageRenderer::Impl::Teardown() {
    // The controller and the environment go together, and with the last
    // reference the browser processes exit.
    if (controller) controller->Close();
    view.Reset();
    controller.Reset();
    env.Reset();
    // A view still being made keeps the proxy it was given.
    if (!creating) proxy.reset();
    loadedUrl.clear();
    navigationDone = false;
    if (host) ShowWindow(host, SW_HIDE);
}

WindowsWebpageRenderer::WindowsWebpageRenderer() : _impl(std::make_unique<Impl>()) {}

WindowsWebpageRenderer::~WindowsWebpageRenderer() = default;

uint64_t WindowsWebpageRenderer::Render(const WebpageRenderRequest& request,
                                        std::function<void(const WebpageRenderResult&)> done) {
    Job job;
    job.id = _impl->nextId++;
    job.request = request;
    job.done = std::move(done);
    const uint64_t id = job.id;
    _impl->queue.push_back(std::move(job));
    _impl->Pump();
    return id;
}

void WindowsWebpageRenderer::Cancel(uint64_t requestId) {
    for (auto it = _impl->queue.begin(); it != _impl->queue.end(); ++it) {
        if (it->id != requestId) continue;
        auto done = std::move(it->done);
        _impl->queue.erase(it);
        WebpageRenderResult res;
        res.error = "Cancelled";
        if (done) done(res);
        return;
    }
    if (_impl->running && _impl->current.id == requestId) {
        if (_impl->view) _impl->view->Stop();
        _impl->loadedUrl.clear();
        _impl->navigationDone = false;
        _impl->Fail("Cancelled");
    }
}

void WindowsWebpageRenderer::CancelAll() {
    std::deque<Job> queued;
    queued.swap(_impl->queue);
    for (auto& job : queued) {
        WebpageRenderResult res;
        res.error = "Cancelled";
        if (job.done) job.done(res);
    }
    if (_impl->running) _impl->Fail("Cancelled");
    ++_impl->generation;
    _impl->Teardown();
}

} // namespace magerie
