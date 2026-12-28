#pragma once

// GetUpdateFeedToken — the signed-in session token the auto-updaters embed
// in update-feed URLs (option A phase A3):
//
//   https://dl.magerie.com/t/<token>/mac/appcast.xml      (Sparkle)
//   https://dl.magerie.com/t/<token>/windows/             (Velopack base)
//
// A PATH prefix rather than a query string because Velopack joins relative
// filenames from RELEASES onto the feed base URL — a query would not
// survive the join; a path prefix rides along on every request. The dl
// worker strips and (from A4) validates it. Signed out → empty string; the
// updaters then fall back to the tokenless URLs, which keep working until
// the A4 flip.

#include <string>

namespace magerie {

// Reads `authToken` from Settings, unwraps the JSON string encoding, and
// charset-checks it ([A-Za-z0-9_-]{16,128}, mirroring the dl worker's
// route pattern) so a malformed value can never produce a broken URL.
// Returns "" when signed out, settings are unavailable, or the value is
// malformed. Thread-safe (Settings locks internally).
std::string GetUpdateFeedToken();

// Where the signed-in person's updates come from, for `tail`
// ("mac/appcast.xml", "windows/"):
//
//   https://dl.magerie.com/t/<token>/paid/<tail>   regular releases
//   https://dl.magerie.com/t/<token>/edge/<tail>   bleeding edge builds, when
//                                                  Settings has them on
//
// "" when signed out: the updaters fall back to their tokenless URL.
// Thread-safe, like the token.
std::string GetUpdateFeedUrl(const std::string& tail);

// `text` with the token cut out of any feed URL in it. An updater's error can
// name the URL it asked, and errors are logged and sent along with feedback.
std::string WithoutFeedToken(std::string text);

} // namespace magerie
