#include "webpage/WebpageRenderer.h"
#include "runtime/PlatformServices.h"
#include "webpage/PublicAddress.h"

#include <algorithm>
#include <cctype>

namespace magerie {

IWebpageRenderer& GetWebpageRenderer() {
    return *Platform().webpage;
}

namespace {

std::string Lower(std::string s) {
    std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return (char)std::tolower(c); });
    return s;
}

constexpr const char* kPrivate = "Blocked: a local or private address";

}  // namespace

bool IsRenderableWebUrl(const std::string& url, std::string* why) {
    auto refuse = [&](const char* reason) {
        if (why) *why = reason;
        return false;
    };
    const std::string lower = Lower(url);
    size_t schemeEnd = lower.find("://");
    if (schemeEnd == std::string::npos) return refuse("Not a web address");
    const std::string scheme = lower.substr(0, schemeEnd);
    if (scheme != "http" && scheme != "https") return refuse("Only http and https pages render");
    size_t hostStart = schemeEnd + 3;
    size_t hostEnd = lower.find_first_of("/?#", hostStart);
    std::string authority = lower.substr(hostStart, hostEnd == std::string::npos ? std::string::npos : hostEnd - hostStart);
    if (authority.find('@') != std::string::npos) return refuse("Addresses with a login in them do not render");
    std::string host = authority;
    if (!host.empty() && host[0] == '[') {
        size_t close = host.find(']');
        if (close == std::string::npos) return refuse("Not a web address");
        os::IpAddress ip;
        if (!os::ParseIp(host.substr(1, close - 1), &ip) || !IsPublicAddress(ip)) return refuse(kPrivate);
        return true;
    }
    size_t colon = host.rfind(':');
    if (colon != std::string::npos) host = host.substr(0, colon);
    while (!host.empty() && host.back() == '.') host.pop_back();
    if (host.empty()) return refuse("Not a web address");
    if (host == "localhost" || (host.size() > 10 && host.compare(host.size() - 10, 10, ".localhost") == 0)
        || (host.size() > 6 && host.compare(host.size() - 6, 6, ".local") == 0))
        return refuse(kPrivate);
    // An address written as numbers: only plain dotted decimal to a public
    // address passes. Hex, octal (a leading 0) and short forms (0x7f.1,
    // 0177.0.0.1) name loopback as often as not, so they never do.
    bool numeric = true;
    for (size_t i = 0; i < host.size() && numeric; i++) {
        const char c = host[i];
        numeric = std::isdigit((unsigned char)c) || c == '.' || c == 'x' || (c >= 'a' && c <= 'f');
    }
    numeric = numeric && std::isdigit((unsigned char)host.back());
    if (numeric) {
        os::IpAddress ip;
        bool leadingZero = false;
        for (size_t i = 0; i + 1 < host.size(); i++)
            if (host[i] == '0' && (i == 0 || host[i - 1] == '.') && host[i + 1] != '.') leadingZero = true;
        if (!os::ParseIp(host, &ip) || leadingZero || !IsPublicAddress(ip)) return refuse(kPrivate);
    }
    // A host with no dot is a machine on the local network ("router", "nas"),
    // or loopback written as one number (http://2130706433/).
    if (host.find('.') == std::string::npos) return refuse(kPrivate);
    return true;
}

std::string WebUrlHost(const std::string& url) {
    const size_t schemeEnd = url.find("://");
    if (schemeEnd == std::string::npos) return "";
    const size_t start = schemeEnd + 3;
    const size_t end = std::min(url.find_first_of("/?#", start), url.size());
    std::string host = Lower(url.substr(start, end - start));
    host.erase(0, host.rfind('@') + 1);
    if (!host.empty() && host[0] == '[') return host.substr(1, std::min(host.find(']'), host.size()) - 1);
    return host.substr(0, host.find(':'));
}

} // namespace magerie
