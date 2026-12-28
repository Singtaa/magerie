// Where a browser-copied image came from; one rule for both platforms' readers.
// <img src> is the image; URL flavours usually hold the PAGE address
// (field logs), so they are only the base, or the fallback.
#pragma once

#include "clipboard/CfHtml.h"

#include <string>

namespace magerie {
namespace clipboard {

std::string FirstImgSrc(const std::string& html);

// RFC 3986 5.2. No usable base, or `ref` has a scheme: `ref` as is.
std::string ResolveURLReference(const std::string& base, const std::string& ref);

// First <img src> resolved against `baseUrl`, else `baseUrl`.
std::string ImageSourceURL(const std::string& html, const std::string& baseUrl);

}  // namespace clipboard
}  // namespace magerie
