#include "updater/FeedToken.h"

#include "runtime/PlatformServices.h"
#include "settings/Settings.h"

#include <string_view>

namespace magerie {

std::string GetUpdateFeedToken() {
    // The one HasPlatform() caller (runtime/PlatformServices.h). Sparkle asks
    // the feed-URL delegate synchronously while main.mm builds the updater,
    // and the updater is one of the services main.mm then installs, so this
    // runs before install; GetSettings() would fail there (a startup crash
    // on the first Sparkle-enabled build). Tokenless is right for that early
    // window: real checks happen seconds later, when settings are up.
    if (!HasPlatform()) return {};

    Settings* settings = GetSettings();
    if (!settings) return {};

    auto raw = settings->Get("authToken");
    if (!raw) return {};

    // Settings values are JSON-encoded; authToken is a JSON string, so the
    // stored form carries surrounding quotes. Unwrap without a JSON parser:
    // real tokens are plain hex, so no escape sequences are possible, and
    // anything that would need them fails the charset gate below anyway.
    std::string token = *raw;
    if (token.size() >= 2 && token.front() == '"' && token.back() == '"') {
        token = token.substr(1, token.size() - 2);
    }

    if (token.size() < 16 || token.size() > 128) return {};
    for (char ch : token) {
        const bool ok = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
                        (ch >= '0' && ch <= '9') || ch == '_' || ch == '-';
        if (!ok) return {};
    }
    return token;
}

std::string GetUpdateFeedUrl(const std::string& tail) {
    const std::string token = GetUpdateFeedToken();
    if (token.empty()) return {};
    // A token means settings are up. JS writes a JSON boolean (AppSettings).
    const auto edge = GetSettings()->Get("bleedingEdgeBuilds");
    return "https://dl.magerie.com/t/" + token + (edge && *edge == "true" ? "/edge/" : "/paid/") + tail;
}

std::string WithoutFeedToken(std::string text) {
    static constexpr std::string_view kBefore = "dl.magerie.com/t/";
    for (size_t at = text.find(kBefore); at != std::string::npos; at = text.find(kBefore, at)) {
        at += kBefore.size();
        const size_t end = text.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-", at);
        text.replace(at, (end == std::string::npos ? text.size() : end) - at, "...");
    }
    return text;
}

} // namespace magerie
