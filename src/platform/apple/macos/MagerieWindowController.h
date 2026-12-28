// MagerieWindowController - Bridges NSDocument lifecycle with MagerieWindow
//
// Creates and owns a MagerieWindow, wires up the document callbacks
// (dirty state, file path, save requests) between NSDocument and the App layer.

#pragma once

#import <Cocoa/Cocoa.h>

@class MagerieDocument;

@interface MagerieWindowController : NSWindowController

- (instancetype)initWithDocument:(MagerieDocument*)document;

// Called by MagerieDocument when native needs JS to save at the given path.
// The completion block is called with YES/NO when the save finishes.
- (void)requestSaveWithCompletion:(void (^)(BOOL success))completion savePath:(NSString*)savePath;

@end
