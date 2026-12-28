#pragma once

// UTF-8 std::string -> NSString that never returns nil.
//
// [NSString stringWithUTF8String:] returns nil for a byte sequence that is not
// valid UTF-8 (a prefix cut inside a multi-byte character, say), and handing
// that nil to [NSAttributedString initWithString:] throws. A throw inside a
// frame wedged the whole frame loop (field 2026-10-05: a text field showing
// "0°" had its cursor placed inside the two-byte "°"). Text paths convert
// through here: an invalid sequence becomes U+FFFD instead.

#import <Foundation/Foundation.h>
#include <string>

namespace magerie {

/** Copy of `text` with every invalid UTF-8 sequence replaced by U+FFFD. */
inline std::string SanitizeUTF8(const std::string& text) {
    std::string out;
    out.reserve(text.size());
    const auto* s = reinterpret_cast<const unsigned char*>(text.data());
    const size_t n = text.size();
    size_t i = 0;
    while (i < n) {
        const unsigned char c = s[i];
        size_t len = 0;
        uint32_t cp = 0;
        if (c < 0x80) { len = 1; cp = c; }
        else if ((c & 0xE0) == 0xC0) { len = 2; cp = c & 0x1F; }
        else if ((c & 0xF0) == 0xE0) { len = 3; cp = c & 0x0F; }
        else if ((c & 0xF8) == 0xF0) { len = 4; cp = c & 0x07; }
        bool ok = len > 0 && i + len <= n;
        for (size_t k = 1; ok && k < len; k++) {
            if ((s[i + k] & 0xC0) != 0x80) ok = false;
            else cp = (cp << 6) | (s[i + k] & 0x3F);
        }
        // Reject overlongs, surrogates and out-of-range code points too.
        if (ok && ((len == 2 && cp < 0x80) || (len == 3 && cp < 0x800) || (len == 4 && cp < 0x10000)
                   || (cp >= 0xD800 && cp <= 0xDFFF) || cp > 0x10FFFF)) ok = false;
        if (ok) {
            out.append(text, i, len);
            i += len;
        } else {
            out += "\xEF\xBF\xBD";
            i += 1;
        }
    }
    return out;
}

/** NSString for UTF-8 `text`; never nil (invalid sequences become U+FFFD). */
inline NSString* NSStringFromUTF8(const std::string& text) {
    NSString* s = [[NSString alloc] initWithBytes:text.data() length:text.size() encoding:NSUTF8StringEncoding];
    if (s) return s;
    const std::string clean = SanitizeUTF8(text);
    s = [[NSString alloc] initWithBytes:clean.data() length:clean.size() encoding:NSUTF8StringEncoding];
    return s ?: @"";
}

} // namespace magerie
