// MagerieDocument - NSDocument subclass for .mage files
//
// Wraps the existing MagerieWindow/App stack. Document lifecycle (save prompts,
// quit review, recent documents, window menu titles) is delegated to NSDocument.
// The actual file I/O happens in the JS layer via DocumentBindings.

#pragma once

#import <Cocoa/Cocoa.h>

@interface MagerieDocument : NSDocument

// The window now shows the file at `url` (an Open, an Open Recent: the JS
// layer opened it in place). NSDocument takes it as its own the way a revert
// does, so its record of the file it last read (the date a Save checks the
// disk against, and the file itself) is the new file's. Setting fileURL alone
// kept the old file's record: the next Save asked "changed by another
// application", then "renamed". The edited state is kept. A Save As in flight
// is skipped: its own save takes the new file. nil: the window shows an
// untitled board (File > New), so the document is untitled and File > Save
// asks for a path instead of saving onto the last file (#1072).
- (void)adoptFile:(NSURL*)url;

@end
