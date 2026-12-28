// macOS IWebVideoPlayer (core/webvideo/WebVideoPlayer.h): one WKWebView per
// live player, inside a clipping view over the window's Metal view. What the
// player spike measured (docs/proposals/webpage-video.md section 9):
//   - The page must load at the app-id base URL, or YouTube refuses the
//     embed ("Video player configuration error", Error 153).
//   - Each view is its own WebContent process, about 110 MB; the host caps
//     how many are open.
//   - A script in the player frame sees the player's state; it runs in its
//     own content world, so the page can't see it.
// Everything runs on the main thread, as WebKit requires.
#import "platform/apple/shared/AppleWebVideoPlayer.h"
#import "runtime/TestConfig.h"
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

#include <map>

static NSString* const kHandlerName = @"magerieWebVideo";
static NSString* const kWorldName = @"magerie-webvideo";

// In the player's frame only: report ready, errors, and play/pause/end.
static NSString* const kProbeScript = @"(function(){"
    "var h = location.host;"
    "if (h !== 'www.youtube-nocookie.com' && h !== 'player.vimeo.com') return;"
    "var post = function(t, m){ try { window.webkit.messageHandlers.magerieWebVideo.postMessage({ type: t, message: m || '' }) } catch (e) {} };"
    "var readySent = false, hooked = null, lastError = '';"
    "function tick(){"
    "  var err = document.querySelector('.ytp-error-content-wrap-reason, .ytp-error, .vp-error-title');"
    "  var text = err && err.innerText ? err.innerText.trim().slice(0, 200) : '';"
    "  if (text && text !== lastError) { lastError = text; post('error', text) }"
    "  var v = document.querySelector('video');"
    "  var ready = h.indexOf('youtube') >= 0 ? !!document.querySelector('.html5-video-player') : !!v;"
    "  if (ready && !readySent && !text) { readySent = true; post('ready') }"
    "  if (v && v !== hooked) { hooked = v;"
    "    v.addEventListener('playing', function(){ post('playing') });"
    "    v.addEventListener('pause', function(){ post('paused') });"
    "    v.addEventListener('ended', function(){ post('ended') }); }"
    "  setTimeout(tick, readySent && hooked ? 1000 : 100);"
    "}"
    "tick();"
    "})();";

// The caller's frameStyle, in the player host's frame only (%@: the CSS as a
// JSON string). The rules are which parts of the player are hidden; see
// js/src/webvideo/playerPage.ts.
static NSString* const kFrameStyleScript = @"(function(){"
    "var h = location.host;"
    "if (h !== 'www.youtube-nocookie.com' && h !== 'player.vimeo.com') return;"
    "var s = document.createElement('style');"
    "s.textContent = %@;"
    "(document.head || document.documentElement).appendChild(s);"
    "})();";

// Test mode only: 1.5 s after each pause, what the player's frame shows, as
// a frameReport event: each labelled control shown and whether it is on top
// at its centre (so a press reaches it), the short texts holding a time, and the small
// filled boxes in the bottom third.
static NSString* const kFrameReportScript = @"(function(){"
    "var h = location.host;"
    "if (h !== 'www.youtube-nocookie.com' && h !== 'player.vimeo.com') return;"
    "var post = function(m){ try { window.webkit.messageHandlers.magerieWebVideo.postMessage({ type: 'frameReport', message: m }) } catch (e) {} };"
    "var desc = function(e){ var c = typeof e.className === 'string' ? e.className.trim() : ''; return e.tagName.toLowerCase() + (c ? '.' + c.split(/\\s+/).join('.') : '') };"
    "var shown = function(e){ var r = e.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return null;"
    "  for (var a = e; a && a.nodeType === 1; a = a.parentElement) { var cs = getComputedStyle(a); if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return null }"
    "  return r };"
    "var onTop = function(e, r){ var t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!t && (t === e || e.contains(t)) };"
    "var report = function(){"
    "  var out = { labels: [], times: [], boxes: [] }, H = innerHeight;"
    "  document.querySelectorAll('*').forEach(function(e){"
    "    var r = shown(e); if (!r) return;"
    "    var l = e.getAttribute('aria-label') || e.getAttribute('title');"
    "    if (l) out.labels.push({ label: l, top: onTop(e, r) });"
    "    var t = (e.textContent || '').trim();"
    "    if (e.children.length <= 4 && t.length < 40 && /\\d+:\\d\\d/.test(t) && out.times.indexOf(t) < 0) out.times.push(t);"
    "    var bg = getComputedStyle(e).backgroundColor;"
    "    if (r.top > H * 0.66 && r.width < 200 && bg && bg !== 'transparent' && bg.indexOf('rgba(0, 0, 0, 0)') < 0)"
    "      out.boxes.push(desc(e) + '@' + Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));"
    "  });"
    "  post(JSON.stringify(out));"
    "};"
    "var hook = function(){ var v = document.querySelector('video'); if (!v) { setTimeout(hook, 200); return; }"
    "  v.addEventListener('pause', function(){ setTimeout(report, 1500) }); };"
    "hook();"
    "})();";

static NSString* const kResumeScript = @"(function(){ var v = document.querySelector('video'); if (v && v.paused) { var p = v.play(); if (p && p.catch) p.catch(function(){}); } })();";
static NSString* const kPauseScript = @"(function(){ var v = document.querySelector('video'); if (v && !v.paused) v.pause(); })();";

// Top-left origin, so a player's frame inside its clip is plain offsets.
@interface MagerieWebVideoClipView : NSView
@end
@implementation MagerieWebVideoClipView
- (BOOL)isFlipped { return YES; }
// Never the target itself: a press its player refuses reaches the board.
- (NSView*)hitTest:(NSPoint)point {
    NSView* hit = [super hitTest:point];
    return hit == self ? nil : hit;
}
@end

// The board keeps the keyboard, and gets every press first: the node drags
// and selects like any other, and JS hands a click on to the player
// (Click). Only the bottom control strip, while passthroughBottom > 0 (the
// node is selected), takes presses itself, so the scrub bar drags. Hover
// still reaches the player by its tracking areas, so its controls show.
@interface MagerieWebVideoView : WKWebView
@property (nonatomic) CGFloat passthroughBottom;
@end
@implementation MagerieWebVideoView
- (BOOL)acceptsFirstResponder { return NO; }
- (NSView*)hitTest:(NSPoint)point {
    if (self.passthroughBottom <= 0) return nil;
    const NSPoint local = [self convertPoint:point fromView:self.superview];
    if (!NSPointInRect(local, self.bounds)) return nil;
    const CGFloat fromBottom = self.isFlipped ? NSHeight(self.bounds) - local.y : local.y;
    return fromBottom <= self.passthroughBottom ? [super hitTest:point] : nil;
}
@end

@interface MagerieWebVideoDelegate : NSObject <WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler>
@property (nonatomic) magerie::AppleWebVideoPlayer::Impl* owner;
@property (nonatomic) int playerId;
@property (nonatomic, copy) NSString* baseUrl;
@end

namespace magerie {

struct AppleWebVideoPlayer::Impl {
    struct Player {
        MagerieWebVideoView* web = nil;
        MagerieWebVideoClipView* clip = nil;
        MagerieWebVideoDelegate* delegate = nil;
        WKFrameInfo* videoFrame = nil;
        Rect rect;
        Rect clipRect;
        bool shown = false;
        bool placed = false;
    };

    __weak NSView* parent = nil;
    WKWebsiteDataStore* store = nil;
    WKContentWorld* world = nil;
    std::map<int, Player> players;
    int nextId = 0;
    EventSink sink;

    void Emit(int id, const std::string& type, const std::string& message = "", const std::string& url = "") {
        if (!players.count(id) || !sink) return;
        WebVideoEvent e{type, message, url};
        sink(id, e);
    }

    void RunInFrame(Player& p, NSString* script) {
        if (!p.web || !p.videoFrame) return;
        [p.web evaluateJavaScript:script inFrame:p.videoFrame inContentWorld:world completionHandler:nil];
    }

    // One playing at a time: a player that starts pauses the others.
    void OnPlaying(int id) {
        for (auto& [other, p] : players) {
            if (other != id) RunInFrame(p, kPauseScript);
        }
    }

    void Teardown(Player& p) {
        @autoreleasepool {
            [p.web stopLoading];
            p.web.navigationDelegate = nil;
            p.web.UIDelegate = nil;
            [p.web.configuration.userContentController removeAllScriptMessageHandlers];
            [p.clip removeFromSuperview];
            p.web = nil;
            p.clip = nil;
            p.delegate = nil;
            p.videoFrame = nil;
        }
    }
};

} // namespace magerie

@implementation MagerieWebVideoDelegate

- (void)report:(NSString*)type message:(NSString*)message url:(NSString*)url {
    if (!self.owner) return;
    self.owner->Emit(self.playerId, type.UTF8String, message ? message.UTF8String : "", url ? url.UTF8String : "");
}

- (void)userContentController:(WKUserContentController*)controller didReceiveScriptMessage:(WKScriptMessage*)message {
    if (!self.owner || ![message.body isKindOfClass:[NSDictionary class]]) return;
    NSDictionary* body = (NSDictionary*)message.body;
    NSString* type = [body[@"type"] isKindOfClass:[NSString class]] ? body[@"type"] : nil;
    NSString* text = [body[@"message"] isKindOfClass:[NSString class]] ? body[@"message"] : @"";
    if (!type) return;
    auto it = self.owner->players.find(self.playerId);
    if (it == self.owner->players.end()) return;
    it->second.videoFrame = message.frameInfo;
    if ([type isEqualToString:@"playing"]) self.owner->OnPlaying(self.playerId);
    if ([type isEqualToString:@"ready"] || [type isEqualToString:@"playing"] || [type isEqualToString:@"paused"]
        || [type isEqualToString:@"ended"] || [type isEqualToString:@"error"] || [type isEqualToString:@"frameReport"]) {
        [self report:type message:text url:nil];
    }
}

static BOOL IsPlayerHost(NSURL* url) {
    NSString* host = url.host.lowercaseString;
    return [url.scheme isEqualToString:@"https"]
        && ([host isEqualToString:@"www.youtube-nocookie.com"] || [host isEqualToString:@"player.vimeo.com"]);
}

- (void)webView:(WKWebView*)webView decidePolicyForNavigationAction:(WKNavigationAction*)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    NSURL* url = action.request.URL;
    const BOOL main = action.targetFrame == nil || action.targetFrame.isMainFrame;
    // A link the person follows leaves the player: the system browser.
    if (action.navigationType == WKNavigationTypeLinkActivated) {
        if (url) [self report:@"openExternal" message:nil url:url.absoluteString];
        decisionHandler(WKNavigationActionPolicyCancel);
        return;
    }
    if (main) {
        // Only the page it was given, at its base URL.
        const BOOL ours = [url.absoluteString isEqualToString:self.baseUrl] || [url.scheme isEqualToString:@"about"];
        decisionHandler(ours ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
        return;
    }
    // Frames: the players and what they load inside themselves.
    const BOOL ok = IsPlayerHost(url) || [url.scheme isEqualToString:@"about"] || [url.scheme isEqualToString:@"https"];
    decisionHandler(ok ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

// target=_blank ("Watch on YouTube"): never a new view.
- (WKWebView*)webView:(WKWebView*)webView createWebViewWithConfiguration:(WKWebViewConfiguration*)configuration
    forNavigationAction:(WKNavigationAction*)action windowFeatures:(WKWindowFeatures*)features {
    if (action.request.URL) [self report:@"openExternal" message:nil url:action.request.URL.absoluteString];
    return nil;
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView*)webView {
    [self report:@"error" message:@"The player stopped." url:nil];
}

@end

namespace magerie {

AppleWebVideoPlayer::AppleWebVideoPlayer(void* parentView) : _impl(std::make_unique<Impl>()) {
    _impl->parent = (__bridge NSView*)parentView;
    _impl->store = [WKWebsiteDataStore nonPersistentDataStore];
    _impl->world = [WKContentWorld worldWithName:kWorldName];
}

AppleWebVideoPlayer::~AppleWebVideoPlayer() {
    for (auto& [id, p] : _impl->players) _impl->Teardown(p);
    _impl->players.clear();
}

void AppleWebVideoPlayer::SetEventSink(EventSink sink) {
    _impl->sink = std::move(sink);
}

int AppleWebVideoPlayer::Open(const std::string& html, const std::string& baseUrl, const std::string& frameStyle) {
    NSView* parent = _impl->parent;
    NSURL* base = [NSURL URLWithString:[NSString stringWithUTF8String:baseUrl.c_str()]];
    NSString* page = [NSString stringWithUTF8String:html.c_str()];
    if (!parent || !base || !page) return 0;

    const int id = ++_impl->nextId;
    Impl::Player p;
    p.delegate = [MagerieWebVideoDelegate new];
    p.delegate.owner = _impl.get();
    p.delegate.playerId = id;
    p.delegate.baseUrl = base.absoluteString;

    WKWebViewConfiguration* cfg = [WKWebViewConfiguration new];
    cfg.websiteDataStore = _impl->store;
    // Loaded with the board: it plays only when the person presses play.
    cfg.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeAll;
    if (@available(macOS 12.3, *)) cfg.preferences.elementFullscreenEnabled = YES;
    WKUserContentController* uc = [WKUserContentController new];
    [uc addUserScript:[[WKUserScript alloc] initWithSource:kProbeScript
                                             injectionTime:WKUserScriptInjectionTimeAtDocumentEnd
                                          forMainFrameOnly:NO
                                            inContentWorld:_impl->world]];
    if (!frameStyle.empty()) {
        // The CSS as a JSON string literal, so nothing in it can end the script.
        NSString* css = [NSString stringWithUTF8String:frameStyle.c_str()] ?: @"";
        NSData* json = [NSJSONSerialization dataWithJSONObject:@[ css ] options:0 error:nil];
        NSString* array = json ? [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding] : nil;
        if (array.length > 2) {
            NSString* literal = [array substringWithRange:NSMakeRange(1, array.length - 2)];
            [uc addUserScript:[[WKUserScript alloc] initWithSource:[NSString stringWithFormat:kFrameStyleScript, literal]
                                                     injectionTime:WKUserScriptInjectionTimeAtDocumentEnd
                                                  forMainFrameOnly:NO
                                                    inContentWorld:_impl->world]];
        }
    }
    if (g_testConfig.testMode) {
        [uc addUserScript:[[WKUserScript alloc] initWithSource:kFrameReportScript
                                                 injectionTime:WKUserScriptInjectionTimeAtDocumentEnd
                                              forMainFrameOnly:NO
                                                inContentWorld:_impl->world]];
    }
    [uc addScriptMessageHandler:p.delegate contentWorld:_impl->world name:kHandlerName];
    cfg.userContentController = uc;

    p.clip = [[MagerieWebVideoClipView alloc] initWithFrame:NSZeroRect];
    p.clip.wantsLayer = YES;
    p.clip.layer.masksToBounds = YES;
    p.clip.hidden = YES;
    p.web = [[MagerieWebVideoView alloc] initWithFrame:NSZeroRect configuration:cfg];
    p.web.navigationDelegate = p.delegate;
    p.web.UIDelegate = p.delegate;
    [p.clip addSubview:p.web];
    [parent addSubview:p.clip];
    [p.web loadHTMLString:page baseURL:base];

    _impl->players[id] = p;
    return id;
}

void AppleWebVideoPlayer::Place(int id, const Rect& rect, const Rect& clip, bool shown) {
    auto it = _impl->players.find(id);
    if (it == _impl->players.end()) return;
    Impl::Player& p = it->second;
    NSView* parent = _impl->parent;
    const bool visible = shown && parent && clip.width >= 1 && clip.height >= 1;
    const bool same = p.placed && visible == p.shown && rect.x == p.rect.x && rect.y == p.rect.y
        && rect.width == p.rect.width && rect.height == p.rect.height && clip.x == p.clipRect.x
        && clip.y == p.clipRect.y && clip.width == p.clipRect.width && clip.height == p.clipRect.height;
    if (same) return;
    if (!visible && p.shown) _impl->RunInFrame(p, kPauseScript);
    p.placed = true;
    p.rect = rect;
    p.clipRect = clip;
    p.shown = visible;
    if (!visible) {
        p.clip.hidden = YES;
        return;
    }
    // Window points, top-left origin -> the parent's (bottom-left unless flipped).
    const CGFloat h = parent.bounds.size.height;
    const CGFloat y = parent.isFlipped ? clip.y : h - clip.y - clip.height;
    p.clip.frame = NSMakeRect(clip.x, y, clip.width, clip.height);
    p.web.frame = NSMakeRect(rect.x - clip.x, rect.y - clip.y, rect.width, rect.height);
    p.clip.hidden = NO;
}

void AppleWebVideoPlayer::Pause(int id) {
    auto it = _impl->players.find(id);
    if (it != _impl->players.end()) _impl->RunInFrame(it->second, kPauseScript);
}

void AppleWebVideoPlayer::Resume(int id) {
    auto it = _impl->players.find(id);
    if (it != _impl->players.end()) _impl->RunInFrame(it->second, kResumeScript);
}

void AppleWebVideoPlayer::SetPassthroughBottom(int id, float points) {
    auto it = _impl->players.find(id);
    if (it != _impl->players.end()) it->second.web.passthroughBottom = points > 0 ? points : 0;
}

bool AppleWebVideoPlayer::Click(int id, float x, float y, int clickCount) {
    auto it = _impl->players.find(id);
    if (it == _impl->players.end()) return false;
    MagerieWebVideoView* web = it->second.web;
    if (!it->second.shown || !web.window) return false;
    const NSPoint local = NSMakePoint(x, web.isFlipped ? y : NSHeight(web.bounds) - y);
    const NSPoint at = [web convertPoint:local toView:nil];
    const NSTimeInterval now = [NSProcessInfo processInfo].systemUptime;
    const NSInteger window = web.window.windowNumber;
    const NSInteger count = clickCount > 0 ? clickCount : 1;
    NSEvent* down = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDown location:at modifierFlags:0 timestamp:now
                                   windowNumber:window context:nil eventNumber:0 clickCount:count pressure:1.0f];
    NSEvent* up = [NSEvent mouseEventWithType:NSEventTypeLeftMouseUp location:at modifierFlags:0 timestamp:now
                                 windowNumber:window context:nil eventNumber:0 clickCount:count pressure:0.0f];
    if (!down || !up) return false;
    [web mouseDown:down];
    [web mouseUp:up];
    return true;
}

bool AppleWebVideoPlayer::TakesPressAtForTests(float x, float y) {
    NSView* parent = _impl->parent;
    NSView* content = parent.window.contentView;
    if (!content) return false;
    const NSPoint inWindow = NSMakePoint(x, NSHeight(content.bounds) - y);
    NSView* hit = [content hitTest:content.superview ? [content.superview convertPoint:inWindow fromView:nil] : inWindow];
    for (NSView* v = hit; v; v = v.superview) {
        if ([v isKindOfClass:[MagerieWebVideoView class]]) return true;
    }
    return false;
}

void AppleWebVideoPlayer::Close(int id) {
    auto it = _impl->players.find(id);
    if (it == _impl->players.end()) return;
    _impl->Teardown(it->second);
    _impl->players.erase(it);
}

} // namespace magerie
