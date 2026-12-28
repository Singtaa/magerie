// macOS IWebpageRenderer (core/webpage/WebpageRenderer.h) over an offscreen
// WKWebView. What the #1089 spike measured decides the shape
// (docs/proposals/webpage-node.md section 5):
//   - No window: a windowless view lays out and snapshots like a shown one.
//   - Settle on a timer, not animation frames: rAF never fires offscreen.
//   - The cap is a normal path: a real page may never finish loading.
//   - Warm for 10 s: a resize then re-renders in ~300 ms without the
//     network; after that the view goes, inside its own autorelease pool, and
//     its WebContent process (80 MB to ~1 GB) exits within seconds.
// Everything runs on the main thread, as WebKit requires.
#import "platform/apple/shared/AppleWebpageRenderer.h"
#import "runtime/TestConfig.h"
#import "webpage/WebProxy.h"
#import <AppKit/AppKit.h>
#import <CFNetwork/CFNetwork.h>
#import <Network/Network.h>
#import <WebKit/WebKit.h>

#include <cmath>
#include <deque>

namespace magerie {
namespace {

constexpr double kWarmSeconds = 10.0;
constexpr double kQuietMs = 250.0;
// A texture's side: a full page stops here (16384 device px).
constexpr int kMaxDevicePx = 16384;

// Subresources the page may not load (the top-level navigation and every
// frame are checked by IsRenderableWebUrl in the navigation delegate). WebKit
// connects to this machine without the proxy when the URL itself says so
// (localhost, 127.0.0.1, [::1]), so these rules are what stops those; the rest
// the proxy refuses too. One rule per pattern: a content-rule url-filter has
// no alternation.
NSString* BlockRulesJson() {
    NSArray<NSString*>* filters = @[
        @"^file:",
        @"^[a-z]+://([^/?#]*@)?localhost\\\\.?[:/]",
        @"^[a-z]+://[^/?#]*\\\\.localhost\\\\.?[:/]",
        @"^[a-z]+://[^/?#]*\\\\.local\\\\.?[:/]",
        @"^[a-z]+://([^/?#]*@)?127\\\\.",
        @"^[a-z]+://([^/?#]*@)?10\\\\.",
        @"^[a-z]+://([^/?#]*@)?0\\\\.",
        @"^[a-z]+://([^/?#]*@)?169\\\\.254\\\\.",
        @"^[a-z]+://([^/?#]*@)?192\\\\.168\\\\.",
        @"^[a-z]+://([^/?#]*@)?172\\\\.1[6-9]\\\\.",
        @"^[a-z]+://([^/?#]*@)?172\\\\.2[0-9]\\\\.",
        @"^[a-z]+://([^/?#]*@)?172\\\\.3[01]\\\\.",
        @"^[a-z]+://([^/?#]*@)?\\\\[::",
        @"^[a-z]+://([^/?#]*@)?\\\\[f[cd]",
        @"^[a-z]+://([^/?#]*@)?\\\\[fe80",
    ];
    NSMutableArray<NSString*>* rules = [NSMutableArray array];
    for (NSString* filter in filters)
        [rules addObject:[NSString stringWithFormat:@"{\"trigger\":{\"url-filter\":\"%@\"},\"action\":{\"type\":\"block\"}}", filter]];
    return [NSString stringWithFormat:@"[%@]", [rules componentsJoinedByString:@","]];
}

// Whether this Mac reaches the web through a proxy of its own.
bool SystemUsesProxy() {
    NSDictionary* s = CFBridgingRelease(CFNetworkCopySystemProxySettings());
    for (NSString* key in @[ @"HTTPEnable", @"HTTPSEnable", @"SOCKSEnable", @"ProxyAutoConfigEnable", @"ProxyAutoDiscoveryEnable" ])
        if ([s[key] boolValue]) return true;
    return false;
}

struct Job {
    uint64_t id = 0;
    WebpageRenderRequest request;
    std::function<void(const WebpageRenderResult&)> done;
};

}  // namespace
}  // namespace magerie

using magerie::WebpageRenderResult;

@interface MagerieWebpageDriver : NSObject <WKNavigationDelegate, WKUIDelegate>
@property (nonatomic) magerie::AppleWebpageRenderer::Impl* owner;
@end

namespace magerie {

struct AppleWebpageRenderer::Impl {
    MagerieWebpageDriver* driver = nil;
    WKContentRuleList* rules = nil;
    bool rulesTried = false;
    bool rulesCompiling = false;

    std::deque<Job> queue;
    bool running = false;
    Job current;
    uint64_t nextId = 1;
    // Bumped by every start, cancel and teardown, so a stale callback from
    // WebKit (a late snapshot, an old timer) finds its job gone and does nothing.
    uint64_t generation = 0;

    WKWebView* view = nil;
    // The view's only way to the network; it lives as long as the view.
    std::unique_ptr<WebProxy> proxy;
    // The URL the warm view holds; a request for it re-renders without loading.
    std::string loadedUrl;
    // Where the top-level page is going, redirects followed.
    std::string goingTo;
    bool navigationDone = false;
    bool timedOut = false;
    // Settling or snapshotting: a load that finishes after the cap fired
    // must not start a second settle.
    bool settling = false;
    // The CSS height the snapshot draws: the asked one, or the page's after a
    // full-page grow (grown: that settle already ran).
    int shotHeight = 0;
    bool grown = false;
    bool capped = false;

    void Pump();
    void Start();
    void Navigated();
    void Settle();
    void Snapshot();
    void Finish(WebpageRenderResult result);
    void ScheduleTeardown();
    void Teardown();
    WKWebView* MakeView(int w, int h);
};

void AppleWebpageRenderer::Impl::Pump() {
    if (running || queue.empty()) return;
    if (!rulesTried) {
        // Compile the subresource rules once, before the first page.
        if (rulesCompiling) return;
        rulesCompiling = true;
        [[WKContentRuleListStore defaultStore]
            compileContentRuleListForIdentifier:@"magerie-webpage-block"
                         encodedContentRuleList:BlockRulesJson()
                              completionHandler:^(WKContentRuleList* list, NSError* error) {
            if (error) fprintf(stderr, "[Webpage] content rules: %s\n", error.localizedDescription.UTF8String);
            rules = list;
            rulesTried = true;
            rulesCompiling = false;
            Pump();
        }];
        return;
    }
    current = std::move(queue.front());
    queue.pop_front();
    running = true;
    Start();
}

WKWebView* AppleWebpageRenderer::Impl::MakeView(int w, int h) {
    proxy = WebProxy::Start();
    if (!proxy) return nil;
    nw_endpoint_t endpoint = nw_endpoint_create_host("127.0.0.1", std::to_string(proxy->Port()).c_str());
    nw_proxy_config_t through = nw_proxy_config_create_http_connect(endpoint, nil);
    nw_proxy_config_set_failover_allowed(through, false);
    WKWebViewConfiguration* cfg = [WKWebViewConfiguration new];
    // Nothing persists: no cookies, storage or cache outlive the view.
    cfg.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
    cfg.websiteDataStore.proxyConfigurations = @[ through ];
    cfg.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeAll;
    cfg.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    if (rules) [cfg.userContentController addContentRuleList:rules];
    // No scroll bars in the picture, and the page lays out at the node's
    // width: with a mouse attached macOS shows legacy scroll bars, which take
    // 15-17 px of the width (overlay ones, trackpad only, take none). At
    // document start, before the page's own styles and scripts run.
    [cfg.userContentController addUserScript:[[WKUserScript alloc]
        initWithSource:@"(function(){var s=document.createElement('style');"
                        "s.textContent='::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}';"
                        "(document.head||document.documentElement).appendChild(s)})()"
         injectionTime:WKUserScriptInjectionTimeAtDocumentStart
      forMainFrameOnly:YES]];
    // WebRTC and WebTransport connect to any address a page names, around the
    // proxy, and WebKit has no public setting for them, so a script takes them
    // away. Not airtight: a worker keeps WebTransport, a javascript: frame
    // WebRTC (webpage/README.md, Security).
    [cfg.userContentController addUserScript:[[WKUserScript alloc]
        initWithSource:@"['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport'].forEach(name => { delete globalThis[name] })"
         injectionTime:WKUserScriptInjectionTimeAtDocumentStart
      forMainFrameOnly:NO]];
    WKWebView* wv = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, w, h) configuration:cfg];
    wv.navigationDelegate = driver;
    wv.UIDelegate = driver;
    return wv;
}

void AppleWebpageRenderer::Impl::Start() {
    const WebpageRenderRequest& r = current.request;
    const uint64_t gen = ++generation;
    timedOut = false;
    settling = false;
    shotHeight = r.cssHeight;
    grown = false;
    capped = false;
    const bool testHtml = !r.html.empty() && g_testConfig.testMode;
    std::string why;
    if (!testHtml && !IsRenderableWebUrl(r.url, &why)) {
        WebpageRenderResult res;
        res.error = why;
        Finish(res);
        return;
    }
    const bool warm = view && !testHtml && loadedUrl == r.url && navigationDone;
    if (!view) view = MakeView(r.cssWidth, r.cssHeight);
    if (!view) {
        WebpageRenderResult res;
        res.error = "The page could not be loaded";
        Finish(res);
        return;
    }
    [view setFrame:NSMakeRect(0, 0, r.cssWidth, r.cssHeight)];

    // The cap: whatever is there renders then.
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)r.timeoutMs * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        if (gen != generation || !running) return;
        timedOut = !navigationDone;
        if (timedOut) Navigated();
    });

    if (warm) {
        Settle();
        return;
    }
    navigationDone = false;
    loadedUrl = testHtml ? std::string() : r.url;
    if (testHtml) {
        [view loadHTMLString:[NSString stringWithUTF8String:r.html.c_str()] baseURL:nil];
    } else {
        NSURL* url = [NSURL URLWithString:[NSString stringWithUTF8String:r.url.c_str()]];
        if (!url) {
            WebpageRenderResult res;
            res.error = "Not a web address";
            Finish(res);
            return;
        }
        [view loadRequest:[NSURLRequest requestWithURL:url]];
    }
}

void AppleWebpageRenderer::Impl::Navigated() {
    if (!running) return;
    navigationDone = navigationDone || !timedOut;
    if (settling) return;
    Settle();
}

void AppleWebpageRenderer::Impl::Settle() {
    // Laid out at the node's width, fonts in, then a quiet moment (a timer:
    // rAF never fires offscreen), each step capped so a hostile page cannot
    // hold the queue.
    settling = true;
    const uint64_t gen = generation;
    NSString* js = [NSString stringWithFormat:
        @"const t0 = performance.now();"
         "while (innerWidth !== %d && performance.now() - t0 < 2000) await new Promise(r => setTimeout(r, 5));"
         "await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 2000))]);"
         "await new Promise(r => setTimeout(r, %d));"
         "return Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);",
         current.request.cssWidth, (int)kQuietMs];
    [view callAsyncJavaScript:js arguments:nil inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld
            completionHandler:^(id value, NSError*) {
        if (gen != generation || !running) return;
        const WebpageRenderRequest& r = current.request;
        if (r.fullPage && !grown) {
            // Grow to the page, then settle once more: content that sizes to
            // the viewport re-lays out at the new height.
            grown = true;
            const int pageHeight = [value isKindOfClass:[NSNumber class]] ? [(NSNumber*)value intValue] : r.cssHeight;
            const int cap = (int)std::floor(kMaxDevicePx / std::max(1.0f, r.scale));
            capped = pageHeight > cap;
            shotHeight = std::max(r.cssHeight, std::min(pageHeight, cap));
            if (shotHeight != r.cssHeight) {
                [view setFrame:NSMakeRect(0, 0, r.cssWidth, shotHeight)];
                Settle();
                return;
            }
        }
        Snapshot();
    }];
}

void AppleWebpageRenderer::Impl::Snapshot() {
    const uint64_t gen = generation;
    const WebpageRenderRequest r = current.request;
    WKSnapshotConfiguration* sc = [WKSnapshotConfiguration new];
    sc.afterScreenUpdates = YES;
    sc.snapshotWidth = @(r.cssWidth);
    [view takeSnapshotWithConfiguration:sc completionHandler:^(NSImage* image, NSError* error) {
        if (gen != generation || !running) return;
        WebpageRenderResult res;
        res.timedOut = timedOut;
        res.title = view.title.UTF8String ?: "";
        res.finalUrl = view.URL.absoluteString.UTF8String ?: "";
        CGImageRef cg = image ? [image CGImageForProposedRect:nil context:nil hints:nil] : nullptr;
        if (!cg || error) {
            res.error = "The page could not be drawn";
            Finish(res);
            return;
        }
        // The snapshot comes at the screen's scale; draw it at the asked one.
        const size_t pw = (size_t)std::lround(r.cssWidth * r.scale);
        const size_t ph = (size_t)std::lround(shotHeight * r.scale);
        NSBitmapImageRep* rep = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:nullptr
            pixelsWide:(NSInteger)pw pixelsHigh:(NSInteger)ph bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
            colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
        NSGraphicsContext* ctx = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
        if (!rep || !ctx) {
            res.error = "The page could not be drawn";
            Finish(res);
            return;
        }
        CGContextSetInterpolationQuality(ctx.CGContext, kCGInterpolationHigh);
        CGContextDrawImage(ctx.CGContext, CGRectMake(0, 0, pw, ph), cg);
        NSData* png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        NSString* out = [NSString stringWithUTF8String:r.outPath.c_str()];
        if (!png || ![png writeToFile:out atomically:YES]) {
            res.error = "The render could not be saved";
            Finish(res);
            return;
        }
        res.ok = true;
        res.path = r.outPath;
        res.pixelWidth = (int)pw;
        res.pixelHeight = (int)ph;
        res.cssHeight = shotHeight;
        res.capped = capped;
        Finish(res);
    }];
}

void AppleWebpageRenderer::Impl::Finish(WebpageRenderResult result) {
    if (!running) return;
    running = false;
    ++generation;
    auto done = std::move(current.done);
    current = Job{};
    if (done) done(result);
    ScheduleTeardown();
    Pump();
}

void AppleWebpageRenderer::Impl::ScheduleTeardown() {
    const uint64_t gen = generation;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kWarmSeconds * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if (gen != generation || running) return;
        Teardown();
    });
}

void AppleWebpageRenderer::Impl::Teardown() {
    // Its own pool: the spike's WebContent process outlived a view released
    // into the run loop's outer pool.
    @autoreleasepool {
        if (view) {
            [view stopLoading];
            view.navigationDelegate = nil;
            view.UIDelegate = nil;
            view = nil;
        }
    }
    proxy.reset();
    loadedUrl.clear();
    navigationDone = false;
}

AppleWebpageRenderer::AppleWebpageRenderer() : _impl(std::make_unique<Impl>()) {
    _impl->driver = [MagerieWebpageDriver new];
    _impl->driver.owner = _impl.get();
}

AppleWebpageRenderer::~AppleWebpageRenderer() {
    _impl->driver.owner = nullptr;
}

uint64_t AppleWebpageRenderer::Render(const WebpageRenderRequest& request,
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

void AppleWebpageRenderer::Cancel(uint64_t requestId) {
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
        [_impl->view stopLoading];
        _impl->loadedUrl.clear();
        _impl->navigationDone = false;
        WebpageRenderResult res;
        res.error = "Cancelled";
        _impl->Finish(res);
    }
}

void AppleWebpageRenderer::CancelAll() {
    std::deque<Job> queued;
    queued.swap(_impl->queue);
    for (auto& job : queued) {
        WebpageRenderResult res;
        res.error = "Cancelled";
        if (job.done) job.done(res);
    }
    if (_impl->running) {
        WebpageRenderResult res;
        res.error = "Cancelled";
        _impl->Finish(res);
    }
    ++_impl->generation;
    _impl->Teardown();
}

} // namespace magerie

@implementation MagerieWebpageDriver

- (void)webView:(WKWebView*)webView didFinishNavigation:(WKNavigation*)navigation {
    if (_owner && webView == _owner->view) _owner->Navigated();
}

- (void)webView:(WKWebView*)webView didFailProvisionalNavigation:(WKNavigation*)navigation withError:(NSError*)error {
    if (!_owner || webView != _owner->view || !_owner->running) return;
    if (error.code == NSURLErrorCancelled) return;   // a blocked navigation, already answered
    _owner->loadedUrl.clear();
    // Every failure to connect reaches the view as the proxy's; the proxy
    // knows why (the error names no URL then).
    WebpageRenderResult res;
    if (_owner->proxy) res.error = _owner->proxy->FailureFor(_owner->goingTo);
    if (!res.error.empty() && res.error != magerie::WebProxy::kPrivate && magerie::SystemUsesProxy()) res.error = magerie::WebProxy::kNeedsSystemProxy;
    if (res.error.empty()) res.error = error.localizedDescription.UTF8String ?: "The page could not be loaded";
    _owner->Finish(res);
}

- (void)webView:(WKWebView*)webView didFailNavigation:(WKNavigation*)navigation withError:(NSError*)error {
    // A page that fails after it started still drew something: render that.
    if (_owner && webView == _owner->view) _owner->Navigated();
}

- (void)webView:(WKWebView*)webView decidePolicyForNavigationAction:(WKNavigationAction*)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    // Every navigation, in every frame and through every redirect, passes the
    // same check as the top-level URL. about:blank is the test pages' base.
    NSString* abs = action.request.URL.absoluteString;
    std::string url = abs.UTF8String ?: "";
    if (_owner && webView == _owner->view && action.targetFrame.isMainFrame) _owner->goingTo = url;
    if (url == "about:blank" || url.rfind("about:srcdoc", 0) == 0) { decisionHandler(WKNavigationActionPolicyAllow); return; }
    std::string why;
    if (!magerie::IsRenderableWebUrl(url, &why)) {
        decisionHandler(WKNavigationActionPolicyCancel);
        if (_owner && webView == _owner->view && _owner->running && action.targetFrame.isMainFrame) {
            _owner->loadedUrl.clear();
            WebpageRenderResult res;
            res.error = why;
            _owner->Finish(res);
        }
        return;
    }
    decisionHandler(WKNavigationActionPolicyAllow);
}

- (void)webView:(WKWebView*)webView decidePolicyForNavigationResponse:(WKNavigationResponse*)response
    decisionHandler:(void (^)(WKNavigationResponsePolicy))decisionHandler {
    // No downloads: something the view cannot show is not a page.
    decisionHandler(response.canShowMIMEType ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
    if (!response.canShowMIMEType && response.isForMainFrame && _owner && webView == _owner->view && _owner->running) {
        _owner->loadedUrl.clear();
        WebpageRenderResult res;
        res.error = "Not a web page (a download)";
        _owner->Finish(res);
    }
}

- (WKWebView*)webView:(WKWebView*)webView createWebViewWithConfiguration:(WKWebViewConfiguration*)configuration
    forNavigationAction:(WKNavigationAction*)action windowFeatures:(WKWindowFeatures*)features {
    return nil;   // no popups
}

@end
