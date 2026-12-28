// IWebpageRenderer - a web page rendered once to an image (#1089).
//
// The Webpage node's engine: navigate an offscreen OS web view to a URL at a
// CSS size, let the page settle, snapshot it to a PNG file, and report. It is
// read-only by design: no input reaches the page, and no API reaches into it
// (docs/proposals/webpage-node.md section 4, "Security"). One of the platform
// services (runtime/PlatformServices.h): AppleWebpageRenderer (WKWebView) on
// macOS, WindowsWebpageRenderer (WebView2) on Windows.
#pragma once

#include <cstdint>
#include <functional>
#include <string>

namespace magerie {

struct WebpageRenderRequest {
    std::string url;
    /** CSS size of the page's viewport: the node's size. */
    int cssWidth = 0;
    int cssHeight = 0;
    /** Device pixels per CSS pixel of the image (the display's backing scale). */
    float scale = 2.0f;
    /** The hard cap: render whatever is there by then (section 5: a real
     *  page may never finish loading). */
    int timeoutMs = 15000;
    /** The whole page: the height grows to the document's, capped so the
     *  image stays inside a texture (16384 device px). */
    bool fullPage = false;
    /** Where the PNG goes. */
    std::string outPath;
    /** Test mode only: render this markup instead of fetching `url`. */
    std::string html;
};

struct WebpageRenderResult {
    bool ok = false;
    /** Why not, when !ok; user-facing ("Blocked: a local address"). */
    std::string error;
    std::string path;
    int pixelWidth = 0;
    int pixelHeight = 0;
    /** After redirects. */
    std::string finalUrl;
    std::string title;
    /** The cap was hit: rendered, but the page was still loading. */
    bool timedOut = false;
    /** The CSS height drawn: the asked one, or the page's with fullPage. */
    int cssHeight = 0;
    /** fullPage stopped at the cap; the page goes on below. */
    bool capped = false;
};

class IWebpageRenderer {
public:
    virtual ~IWebpageRenderer() = default;

    /** Queue a render; one runs at a time. `done` runs on the main thread,
     *  exactly once (also on cancel, with !ok). Returns the request id. */
    virtual uint64_t Render(const WebpageRenderRequest& request,
                            std::function<void(const WebpageRenderResult&)> done) = 0;

    /** Drop a queued or running render; its `done` reports "Cancelled". */
    virtual void Cancel(uint64_t requestId) = 0;

    /** Drop everything and release the web view (App shutdown, reload). */
    virtual void CancelAll() = 0;
};

/** The process's renderer: PlatformServices' webpage field. */
IWebpageRenderer& GetWebpageRenderer();

/** Whether a URL may be navigated to, as a top-level page or a subresource:
 *  http(s) only, and no host that names this machine or a private network
 *  (localhost, *.local, an address IsPublicAddress refuses). `why` gets the
 *  user-facing reason on a refusal. By name only: what a name resolves to is
 *  checked where the connection is made (WebProxy.h). */
bool IsRenderableWebUrl(const std::string& url, std::string* why);

/** The host of a URL, lower case, without port or brackets; empty when it
 *  has none. */
std::string WebUrlHost(const std::string& url);

} // namespace magerie
