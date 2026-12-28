#import "platform/apple/macos/MagerieDocument.h"
#import "platform/apple/macos/MagerieWindowController.h"
#include "platform/apple/shared/AppleForeignWindowWatch.h"
#include "runtime/TestConfig.h"
#include "storage/BlobStore.h"

// NSDocument keeps the file's modification date from its last read or save,
// and File > Save puts up "changed by another application" when the file on
// disk is newer, then writes nothing until it is answered. This app writes
// the open .mage between saves too: a Render's video, a dropped picture, a
// timelapse, all through BlobStore. So every write a store reports moves the
// date of the document whose file it wrote. A store open on another file (a
// working copy on a share, a backup) matches no document and changes nothing.
static NSDate* FileModificationDate(NSString* path) {
    return [[[NSFileManager defaultManager] attributesOfItemAtPath:path error:nil] fileModificationDate];
}

static void StoreWroteFile(const std::string& path) {
    NSString* written = [[NSURL fileURLWithPath:[NSString stringWithUTF8String:path.c_str()]]
                             URLByResolvingSymlinksInPath].path;
    if (!written) return;
    // On the main thread, which owns NSDocument; the write has returned, so
    // the date read there is the written file's.
    dispatch_async(dispatch_get_main_queue(), ^{
        for (NSDocument* doc in [NSDocumentController sharedDocumentController].documents) {
            if (![doc isKindOfClass:[MagerieDocument class]] || !doc.fileURL) continue;
            if (![doc.fileURL.URLByResolvingSymlinksInPath.path isEqualToString:written]) continue;
            if (NSDate* date = FileModificationDate(written)) doc.fileModificationDate = date;
        }
    });
}

@implementation MagerieDocument {
    BOOL _saveInFlight;
    // A Save As ended on this file, and takeFile: has not run yet.
    NSURL* _fileToTake;
    // The running save's file.
    NSURL* _savingTo;
    // The window went to another file (nil: an untitled board) while a save ran.
    BOOL _windowMoved;
    NSURL* _windowFile;
    // File > Saves asked for while a save ran: each starts when that one ends
    // (YES), or is told NO when the window has left the board it was for.
    NSMutableArray<void (^)(BOOL)>* _waitingSaves;
}

+ (void)initialize {
    if (self == [MagerieDocument class]) magerie::BlobStore::SetWrittenObserver(&StoreWroteFile);
}

- (void)adoptFile:(NSURL*)url {
    if (_saveInFlight) {
        // The running Save As's own file is taken when it ends; any other is
        // the window moving on, taken then too.
        // Both resolved here: a file not written yet resolves no link.
        _windowMoved = ![url.URLByResolvingSymlinksInPath.path isEqualToString:_savingTo.URLByResolvingSymlinksInPath.path];
        _windowFile = url;
        return;
    }
    // The window has moved on to another file: a Save As before it takes
    // nothing, and a Save still waiting was for the board that is gone.
    _fileToTake = nil;
    [self endWaitingSaves:NO];
    if (!url) {
        // Untitled: there is no file to read, and File > Save asks for a path.
        self.fileURL = nil;
        self.fileModificationDate = nil;
        return;
    }
    [self takeFile:url];
}

// NSDocument takes `url` as its own file, as a revert does: the date a Save
// checks and its record of which file it holds. Setting fileURL alone leaves
// that record on the file before, and the next File > Save asks "This document
// has been renamed" and writes nothing until answered (#1071, #1127).
- (void)takeFile:(NSURL*)url {
    const BOOL edited = self.documentEdited;
    self.fileURL = url;
    // readFromURL: reads nothing (the JS layer has), so a revert only resets
    // NSDocument's baseline. It also clears the change count: put back what
    // the JS layer last said, which may have landed before this.
    NSString* type = self.fileType ?: [NSDocumentController sharedDocumentController].defaultType;
    NSError* error = nil;
    if (![self revertToContentsOfURL:url ofType:type error:&error]) {
        self.fileModificationDate = FileModificationDate(url.path);
    }
    if (edited) [self updateChangeCount:NSChangeDone];
}

// Once no save runs: the file the window went to meanwhile, else the Save As's.
- (void)takeFileAfterSave {
    if (_saveInFlight) return;
    if (_windowMoved) {
        NSURL* url = _windowFile;
        _windowMoved = NO;
        _windowFile = nil;
        [self adoptFile:url];
    } else if (NSURL* url = _fileToTake) {
        _fileToTake = nil;
        [self takeFile:url];
    }
}

- (void)endWaitingSaves:(BOOL)run {
    NSArray<void (^)(BOOL)>* waiting = _waitingSaves;
    _waitingSaves = nil;
    for (void (^save)(BOOL) in waiting) save(run);
}

// A turn after a save ends: its file is the document's, then the saves that
// waited for it run.
- (void)afterSave {
    [self takeFileAfterSave];
    [self endWaitingSaves:YES];
}

// File > Save, and the close prompt's Save. NSDocument reads its file at the
// press, so one pressed while a Save As runs, or before the turn that takes the
// new file, went into the file the person had left, and the board read as saved
// (#1237). It waits for the running save, then saves to the file that is the
// document's by then.
- (void)saveDocumentWithDelegate:(id)delegate didSaveSelector:(SEL)didSaveSelector contextInfo:(void*)contextInfo {
    if (_saveInFlight) {
        if (!_waitingSaves) _waitingSaves = [NSMutableArray array];
        [_waitingSaves addObject:^(BOOL run) {
            if (run) {
                [self saveDocumentWithDelegate:delegate didSaveSelector:didSaveSelector contextInfo:contextInfo];
            } else if (delegate && didSaveSelector) {
                using DidSave = void (*)(id, SEL, NSDocument*, BOOL, void*);
                auto reply = reinterpret_cast<DidSave>([delegate methodForSelector:didSaveSelector]);
                reply(delegate, didSaveSelector, self, NO, contextInfo);
            }
        }];
        return;
    }
    [self takeFileAfterSave];
    [super saveDocumentWithDelegate:delegate didSaveSelector:didSaveSelector contextInfo:contextInfo];
}

// Don't autosave — .mage files are ZIP archives that need careful atomic writes.
// We may enable this later with proper atomic-write support.
+ (BOOL)autosavesInPlace {
    return NO;
}

// NSDocument calls this to create the window(s) for the document.
- (void)makeWindowControllers {
    MagerieWindowController* wc = [[MagerieWindowController alloc] initWithDocument:self];
    [self addWindowController:wc];
}

// Called when opening an existing file. We just store the URL —
// the JS layer reads the data on init via magerie.document.getInitialFilePath().
- (BOOL)readFromURL:(NSURL*)url ofType:(NSString*)typeName error:(NSError**)outError {
    // URL is already stored on self.fileURL by NSDocument before calling this.
    // No need to parse the file here — JS handles all .mage reading.
    return YES;
}

- (BOOL)prepareSavePanel:(NSSavePanel*)panel {
    if (!magerie::g_testConfig.WindowlessMacTest()) return [super prepareSavePanel:panel];
    // NSDocument's Save panel can attach via AppKit's remote-panel path.
    magerie::RecordSuppressedForeignWindow(panel, "panel");
    return NO;
}

- (void)canCloseDocumentWithDelegate:(id)delegate
                 shouldCloseSelector:(SEL)selector
                         contextInfo:(void*)contextInfo {
    if (!magerie::g_testConfig.WindowlessMacTest() || !self.documentEdited) {
        [super canCloseDocumentWithDelegate:delegate shouldCloseSelector:selector contextInfo:contextInfo];
        return;
    }
    // NSDocument can order the board before it attaches the close prompt.
    magerie::RecordSuppressedForeignWindow(self.windowForSheet, "close prompt");
    if (delegate && selector) {
        using CloseReply = void (*)(id, SEL, NSDocument*, BOOL, void*);
        auto reply = reinterpret_cast<CloseReply>([delegate methodForSelector:selector]);
        reply(delegate, selector, self, NO, contextInfo);
    }
}

// Called by NSDocument when the user clicks "Save" in the close sheet or File > Save.
// We delegate to JS via the App's save request callback, then call the completion handler.
- (void)saveToURL:(NSURL*)url
           ofType:(NSString*)typeName
 forSaveOperation:(NSSaveOperationType)saveOperation
completionHandler:(void (^)(NSError* _Nullable))completionHandler {
    // Find our window controller to access the App
    MagerieWindowController* wc = nil;
    for (NSWindowController* controller in self.windowControllers) {
        if ([controller isKindOfClass:[MagerieWindowController class]]) {
            wc = (MagerieWindowController*)controller;
            break;
        }
    }

    if (!wc) {
        if (completionHandler) {
            completionHandler([NSError errorWithDomain:NSCocoaErrorDomain
                                                  code:NSFileWriteUnknownError
                                              userInfo:@{NSLocalizedDescriptionKey: @"No window controller"}]);
        }
        return;
    }

    // Tell the JS layer to save at the target URL. It will call completeSave(bool) when done.
    _saveInFlight = YES;
    _savingTo = [NSURL fileURLWithPath:url.path];
    NSString* before = self.fileURL.URLByResolvingSymlinksInPath.path;
    [wc requestSaveWithCompletion:^(BOOL success) {
        self->_saveInFlight = NO;
        dispatch_async(dispatch_get_main_queue(), ^{ [self afterSave]; });
        if (success) {
            NSURL* saved = [NSURL fileURLWithPath:url.path];
            if (![saved.URLByResolvingSymlinksInPath.path isEqualToString:before]) {
                // A Save As: the board's file is now this one. The window's
                // switch to it came while the save was in flight, which
                // adoptFile: skips, so the document takes it in afterSave, a
                // turn after the save ends: a revert inside the save's own file
                // access would wait on it (#1127).
                self->_fileToTake = saved;
                if (completionHandler) completionHandler(nil);
                return;
            }
            // A fresh URL after every save, not only a Save As: on a share the
            // copy-back renames a new file over the document
            // (docs/working-copy-design.md), and NSDocument, which did not
            // write it, otherwise reads the replacement as the document having
            // moved: its next File > Save puts up "The document has been
            // moved" and saves nothing until answered.
            self.fileURL = [NSURL fileURLWithPath:url.path];
            // NSDocument's own saveToURL: records the written file's date;
            // the JS layer wrote this one. The save's commit already moved it
            // (StoreWroteFile), but a working copy's copy-back renames a file
            // over the document, which no store writes (#884).
            NSDate* written = FileModificationDate(url.path);
            if (written) self.fileModificationDate = written;
            if (completionHandler) completionHandler(nil);
        } else {
            if (completionHandler) {
                completionHandler([NSError errorWithDomain:NSCocoaErrorDomain
                                                      code:NSFileWriteUnknownError
                                                  userInfo:@{NSLocalizedDescriptionKey: @"Save failed"}]);
            }
        }
    } savePath:url.path];
}

@end
