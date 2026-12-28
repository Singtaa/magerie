// CoreTextEngine's font registry: registering a font file for the process,
// and the user-selectable system font families (the font picker's list).

#import "platform/apple/shared/CoreTextEngine.h"
#import <CoreText/CoreText.h>
#import <Foundation/Foundation.h>
#include <algorithm>
#include <string>
#include <strings.h>
#include <vector>

namespace magerie {

bool CoreTextEngine::RegisterFont(const std::string& filePath) {
    NSString* path = [NSString stringWithUTF8String:filePath.c_str()];
    NSURL* fontURL = [NSURL fileURLWithPath:path];
    CFErrorRef error = nullptr;
    bool success = CTFontManagerRegisterFontsForURL((__bridge CFURLRef)fontURL, kCTFontManagerScopeProcess, &error);
    if (!success && error) {
        CFRelease(error);
    }
    return success;
}

std::vector<std::string> CoreTextEngine::GetAvailableSystemFonts() {
    if (_systemFontsCached) return _systemFontFamilies;

    std::vector<std::string> families;
    CFArrayRef cfFamilies = CTFontManagerCopyAvailableFontFamilyNames();
    if (cfFamilies) {
        CFIndex count = CFArrayGetCount(cfFamilies);
        families.reserve(count);
        for (CFIndex i = 0; i < count; i++) {
            CFStringRef name = (CFStringRef)CFArrayGetValueAtIndex(cfFamilies, i);
            if (!name) continue;
            // Skip the "hidden" families CoreText prefixes with a dot
            // (e.g. ".SF NS", ".AppleSystemUIFont"): they aren't
            // user-selectable and clutter the picker.
            const char* utf8 = CFStringGetCStringPtr(name, kCFStringEncodingUTF8);
            std::string family;
            if (utf8) {
                family = utf8;
            } else {
                CFIndex len = CFStringGetLength(name);
                CFIndex maxBytes = CFStringGetMaximumSizeForEncoding(len, kCFStringEncodingUTF8) + 1;
                std::vector<char> buf(maxBytes, 0);
                if (CFStringGetCString(name, buf.data(), maxBytes, kCFStringEncodingUTF8)) {
                    family = buf.data();
                }
            }
            if (family.empty() || family[0] == '.') continue;
            families.push_back(std::move(family));
        }
        CFRelease(cfFamilies);
    }

    // Sort case-insensitively and de-dupe for a stable, tidy picker list.
    std::sort(families.begin(), families.end(), [](const std::string& a, const std::string& b) {
        return strcasecmp(a.c_str(), b.c_str()) < 0;
    });
    families.erase(std::unique(families.begin(), families.end()), families.end());

    _systemFontFamilies = std::move(families);
    // Latch the cache only on success: a transient enumeration failure must
    // not empty the font picker for the whole session.
    _systemFontsCached = !_systemFontFamilies.empty();
    return _systemFontFamilies;
}

} // namespace magerie
