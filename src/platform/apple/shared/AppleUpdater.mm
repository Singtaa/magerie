#import "platform/apple/shared/AppleUpdater.h"

#import <Cocoa/Cocoa.h>
#import <Sparkle/Sparkle.h>
#import <Sparkle/SUErrors.h>

#include "updater/FeedToken.h"
#include "platform/apple/shared/AppleAppIdentity.h"

#include <string>
#include <vector>

// Forward declaration so the Obj-C delegate can call back into C++.
namespace magerie { class AppleUpdater; }

// Private Obj-C delegate that translates Sparkle's `SPUUpdaterDelegate`
// callbacks into AppleUpdater state-machine entries. Lives one-to-one
// with an `AppleUpdater`; the C++ side owns it via a strong pointer.
//
// The unsafe-unretained `updater` is fine because AppleUpdater outlives
// this delegate by construction — the delegate is freed in
// AppleUpdater's destructor.
@interface MagerieSparkleDelegate : NSObject <SPUUpdaterDelegate>
@property (nonatomic, unsafe_unretained) magerie::AppleUpdater* updater;
@end

@implementation MagerieSparkleDelegate

// A3/#615: dynamic feed URL. When an account is linked (Settings, Account),
// the appcast is fetched via the token-prefixed path so the dl worker can
// authenticate the feed: paid/ (or edge/, bleeding edge builds) needs an
// entitled session (#615). Signed
// out returns nil, which falls back to the static `SUFeedURL` in Info.plist
// - the same paid/ path without a token, which the worker refuses (403). Sparkle stays quiet on a failed background check; the
// user-initiated path is redirected to sign-in on the JS side before it
// reaches Sparkle. Sparkle calls this per check, so a mid-session sign-in
// is picked up on the next check.
- (nullable NSString*)feedURLStringForUpdater:(SPUUpdater*)updater {
    const std::string url = magerie::GetUpdateFeedUrl("mac/appcast.xml");
    return url.empty() ? nil : [NSString stringWithUTF8String:url.c_str()];
}

- (void)updater:(SPUUpdater*)updater didFindValidUpdate:(SUAppcastItem*)item {
    if (self.updater) self.updater->OnUpdateFound();
}

// Unpacked, checked and waiting for a quit: only now can Restart install it.
// didDownloadUpdate is too early (#1515): Sparkle still unpacks for a second or
// more, and a checkForUpdates: in that time does nothing. YES keeps the block,
// which Sparkle takes again after a quit the person cancelled; a plain quit
// installs all the same.
- (BOOL)updater:(SPUUpdater*)updater willInstallUpdateOnQuit:(SUAppcastItem*)item
    immediateInstallationBlock:(void (^)(void))immediateInstallHandler {
    if (!self.updater) return NO;
    void (^install)(void) = [immediateInstallHandler copy];
    self.updater->OnReadyToInstall([install] { install(); });
    return YES;
}

// A check the person started ends in Sparkle's own windows, whatever they chose there.
- (void)updater:(SPUUpdater*)updater didFinishUpdateCycleForUpdateCheck:(SPUUpdateCheck)check error:(nullable NSError*)error {
    if (self.updater) self.updater->OnCycleFinished();
}

- (void)updaterDidNotFindUpdate:(SPUUpdater*)updater {
    if (self.updater) self.updater->OnNoUpdate();
}

- (void)updater:(SPUUpdater*)updater didAbortWithError:(NSError*)error {
    if (self.updater) self.updater->OnAborted();
    if ([self magerie_isAppManagementPermissionError:error]) {
        [self magerie_showAppManagementPermissionAlert];
    }
}

// App Management TCC recovery (Sequoia 15+)
// Moved here from AppDelegate so all updater-related Sparkle delegate
// methods live next to the state machine they drive.

- (BOOL)magerie_isAppManagementPermissionError:(NSError*)error {
    NSError* current = error;
    while (current) {
        if ([current.domain isEqualToString:SUSparkleErrorDomain] &&
            current.code == SUInstallationWriteNoPermissionError) {
            return YES;
        }
        if ([current.domain isEqualToString:NSCocoaErrorDomain] &&
            current.code == NSFileWriteNoPermissionError) {
            return YES;
        }
        if ([current.domain isEqualToString:NSPOSIXErrorDomain] &&
            (current.code == EPERM || current.code == EACCES)) {
            return YES;
        }
        current = current.userInfo[NSUnderlyingErrorKey];
    }
    return NO;
}

- (void)magerie_showAppManagementPermissionAlert {
    dispatch_async(dispatch_get_main_queue(), ^{
        NSAlert* alert = [[NSAlert alloc] init];
        alert.alertStyle = NSAlertStyleWarning;
        alert.messageText = [NSString stringWithFormat:@"%@ needs permission to install updates", magerie::AppDisplayName()];
        alert.informativeText = [NSString stringWithFormat:
            @"macOS blocks app modifications without permission. To install:\n\n"
            @"  1. System Settings → Privacy & Security → App Management\n"
            @"  2. Turn on %@\n"
            @"  3. Click Check for Updates in About %@ again\n\n"
            @"One-time grant. Future updates install silently.", magerie::AppDisplayName(), magerie::AppDisplayName()];
        [alert addButtonWithTitle:@"Open Privacy & Security"];
        [alert addButtonWithTitle:@"Later"];

        NSModalResponse response = [alert runModal];
        if (response == NSAlertFirstButtonReturn) {
            NSURL* url = [NSURL URLWithString:
                @"x-apple.systempreferences:com.apple.preference.security?Privacy_AppManagement"];
            [[NSWorkspace sharedWorkspace] openURL:url];
        }
    });
}

@end

namespace magerie {

AppleUpdater::AppleUpdater() {
    _delegate = [[MagerieSparkleDelegate alloc] init];
    _delegate.updater = this;

    // startingUpdater:YES kicks the periodic appcast check immediately.
    // The delegate is what drives our state machine via the methods above.
    _controller = [[SPUStandardUpdaterController alloc]
        initWithStartingUpdater:YES
        updaterDelegate:_delegate
        userDriverDelegate:nil];
}

AppleUpdater::~AppleUpdater() {
    // Nil out the back-pointer first so any in-flight Sparkle callback
    // sees a dead handle and bails. Then drop the strong refs.
    if (_delegate) {
        _delegate.updater = nullptr;
        _delegate = nil;
    }
    _controller = nil;
}

void AppleUpdater::CheckForUpdates() {
    if (!_controller) return;
    // An update waits already, and Sparkle checks no further while it does:
    // the answer to the check is its card, up again if it was closed.
    if (_install) {
        SetState(UpdaterState::Idle);
        SetState(UpdaterState::Ready);
        return;
    }
    [_controller checkForUpdates:nil];
}

UpdaterState AppleUpdater::GetState() const {
    std::lock_guard<std::mutex> lk(_mu);
    return _state;
}

void AppleUpdater::InstallPendingUpdate() {
    // Quits, installs and starts again. Each window with unsaved work asks
    // first; a Cancel there leaves the block and Ready, so the card stays and a
    // second press asks again.
    if (_install) _install();
}

uint64_t AppleUpdater::Subscribe(StateCallback callback) {
    std::lock_guard<std::mutex> lk(_mu);
    uint64_t id = _nextSubId++;
    _subscribers[id] = std::move(callback);
    return id;
}

void AppleUpdater::Unsubscribe(uint64_t id) {
    std::lock_guard<std::mutex> lk(_mu);
    _subscribers.erase(id);
}

// State-transition entries called by the Obj-C delegate

void AppleUpdater::OnUpdateFound()      { SetState(UpdaterState::Downloading); }
void AppleUpdater::OnNoUpdate()         { SetState(UpdaterState::Idle); }
void AppleUpdater::OnCycleFinished()    { if (!_install) SetState(UpdaterState::Idle); }

void AppleUpdater::OnReadyToInstall(std::function<void()> install) {
    _install = std::move(install);
    SetState(UpdaterState::Ready);
}

void AppleUpdater::OnAborted() {
    _install = nullptr;
    SetState(UpdaterState::Idle);
}

void AppleUpdater::SetState(UpdaterState s) {
    // Snapshot subscribers under the lock, invoke without. The snapshot
    // approach lets a subscriber unsubscribe / re-subscribe inside its
    // callback without deadlocking; the trade-off is that a subscriber
    // unsubscribed mid-notify still gets the in-flight call.
    std::vector<StateCallback> snapshot;
    {
        std::lock_guard<std::mutex> lk(_mu);
        if (_state == s) return;
        _state = s;
        snapshot.reserve(_subscribers.size());
        for (auto& kv : _subscribers) snapshot.push_back(kv.second);
    }
    for (auto& cb : snapshot) cb(s);
}

} // namespace magerie
