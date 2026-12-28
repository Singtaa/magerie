// The app's user-visible NAME, read from the bundle at runtime (#604).
//
// ONE accessor, so renaming the product is a CMake edit and nothing else.
// It feeds six user-visible sites: the About and Quit menu items, two window
// titles, and two lines of the update-permission alert.
//
// WHY THE BUNDLE AND NOT A COMPILE DEFINE. CMake writes MAGERIE_APP_NAME into
// CFBundleName and CFBundleDisplayName at configure time, and run.sh and
// test.sh read CFBundleName back off the built artifact as their identity
// check. So the bundle IS the Mac source of truth, and reading it costs
// nothing at build time.
//
// NOT for internal identifiers. The bundle id is not derived from the name
// (CMakeLists.txt: com.magerie.app, <id>.dev for a dev build), the
// window-autosave key stays MagerieWindow-N (changing it would
// discard every user's saved window positions), the video-proxy cache path
// stays ~/…/Magerie/VideoProxies, the user's data stays ~/.magerie (a dev
// launch's ~/.magerie-dev: runtime/AppDataDir.h), and TERM_PROGRAM stays Magerie.
// Those are identity for the machine, not for the reader.

#pragma once

#ifdef __OBJC__
#import <Foundation/Foundation.h>

namespace magerie {

/// The product name to show a user. Falls back to "Magerie" if the bundle
/// carries no name, which only happens outside a real .app (a bare unit-test
/// binary), never in a shipped build.
inline NSString* AppDisplayName() {
    NSBundle* bundle = [NSBundle mainBundle];
    NSString* name = [bundle objectForInfoDictionaryKey:@"CFBundleDisplayName"];
    if (name.length == 0) name = [bundle objectForInfoDictionaryKey:@"CFBundleName"];
    return name.length > 0 ? name : @"Magerie";
}

}  // namespace magerie
#endif  // __OBJC__
