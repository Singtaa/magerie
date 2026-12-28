#pragma once

#import <Foundation/Foundation.h>

// The app with no window (docs/design/headless.md): the same App, renderer
// and text engine a MagerieWindow builds, with the board drawn into a texture
// the renderer owns, and the frame pump MetalView runs on its timer clock
// (no display, so no vsync). One per process, one document: `magerie start`
// launches the binary with --headless outside --test (TestConfig::HeadlessApp).
// Nothing is ever on screen: main.mm sets the activation policy to
// Prohibited (no Dock icon, no menu bar, never active).
@interface HeadlessHost : NSObject

// Builds the App and starts the pump. `documentPath` empty = an untitled board.
- (instancetype)initWithDocumentPath:(NSString*)documentPath
                               width:(int)width
                              height:(int)height
                               scale:(float)scale;

// A clean exit: the App shut down (the agent server closed, the runtime file
// removed), then the process terminated. `delay` lets a reply already handed
// to the agent server reach its client first. Idempotent.
- (void)quitAfter:(double)delay;

@end
