#include "clipboard/ImageSourceURL.h"

#include <cctype>
#include <regex>

namespace magerie {
namespace clipboard {

namespace {

struct UrlParts {
    bool hasScheme = false, hasAuthority = false, hasQuery = false, hasFragment = false;
    std::string scheme, authority, path, query, fragment;
};

// RFC 3986 appendix B.
UrlParts SplitUrl(const std::string& url) {
    static const std::regex re(R"(^(([^:/?#]+):)?(//([^/?#]*))?([^?#]*)(\?([^#]*))?(#(.*))?$)");
    UrlParts p;
    std::smatch m;
    if (!std::regex_match(url, m, re)) {
        p.path = url;
        return p;
    }
    p.hasScheme = m[1].matched;
    p.scheme = m[2].str();
    p.hasAuthority = m[3].matched;
    p.authority = m[4].str();
    p.path = m[5].str();
    p.hasQuery = m[6].matched;
    p.query = m[7].str();
    p.hasFragment = m[8].matched;
    p.fragment = m[9].str();
    return p;
}

// RFC 3986 section 5.2.4.
std::string RemoveDotSegments(std::string in) {
    std::string out;
    while (!in.empty()) {
        if (in.rfind("../", 0) == 0) in.erase(0, 3);
        else if (in.rfind("./", 0) == 0) in.erase(0, 2);
        else if (in.rfind("/./", 0) == 0) in.erase(0, 2);
        else if (in == "/.") in = "/";
        else if (in.rfind("/../", 0) == 0 || in == "/..") {
            in = in == "/.." ? "/" : in.substr(3);
            const size_t cut = out.rfind('/');
            out.erase(cut == std::string::npos ? 0 : cut);
        } else if (in == "." || in == "..") in.clear();
        else {
            const size_t next = in.find('/', in[0] == '/' ? 1 : 0);
            out += in.substr(0, next);
            in.erase(0, next == std::string::npos ? in.size() : next);
        }
    }
    return out;
}

std::string JoinUrl(const UrlParts& p) {
    std::string out;
    if (p.hasScheme) out += p.scheme + ":";
    if (p.hasAuthority) out += "//" + p.authority;
    out += p.path;
    if (p.hasQuery) out += "?" + p.query;
    if (p.hasFragment) out += "#" + p.fragment;
    return out;
}

}  // namespace

std::string FirstImgSrc(const std::string& html) {
    static const std::regex re(R"(<img[^>]*\ssrc=["']([^"']+)["'])", std::regex::icase);
    std::smatch m;
    if (!std::regex_search(html, m, re)) return {};
    std::string src = m[1].str();
    for (size_t at = src.find("&amp;"); at != std::string::npos; at = src.find("&amp;", at + 1)) {
        src.replace(at, 5, "&");
    }
    return src;
}

std::string ResolveURLReference(const std::string& base, const std::string& ref) {
    const UrlParts r = SplitUrl(ref);
    if (r.hasScheme) {
        UrlParts t = r;
        t.path = RemoveDotSegments(r.path);
        return JoinUrl(t);
    }
    const UrlParts b = SplitUrl(base);
    if (base.empty() || !b.hasScheme) return ref;
    UrlParts t;
    t.hasScheme = true;
    t.scheme = b.scheme;
    t.hasFragment = r.hasFragment;
    t.fragment = r.fragment;
    if (r.hasAuthority) {
        t.hasAuthority = true;
        t.authority = r.authority;
        t.path = RemoveDotSegments(r.path);
        t.hasQuery = r.hasQuery;
        t.query = r.query;
        return JoinUrl(t);
    }
    t.hasAuthority = b.hasAuthority;
    t.authority = b.authority;
    if (r.path.empty()) {
        t.path = b.path;
        t.hasQuery = r.hasQuery ? true : b.hasQuery;
        t.query = r.hasQuery ? r.query : b.query;
        return JoinUrl(t);
    }
    if (r.path[0] == '/') {
        t.path = RemoveDotSegments(r.path);
    } else {
        // Section 5.2.3 merge.
        std::string merged;
        if (b.hasAuthority && b.path.empty()) merged = "/" + r.path;
        else {
            const size_t slash = b.path.rfind('/');
            merged = (slash == std::string::npos ? std::string() : b.path.substr(0, slash + 1)) + r.path;
        }
        t.path = RemoveDotSegments(merged);
    }
    t.hasQuery = r.hasQuery;
    t.query = r.query;
    return JoinUrl(t);
}

std::string ImageSourceURL(const std::string& html, const std::string& baseUrl) {
    const std::string src = FirstImgSrc(html);
    if (!src.empty()) return ResolveURLReference(baseUrl, src);
    return baseUrl;
}

}  // namespace clipboard
}  // namespace magerie
