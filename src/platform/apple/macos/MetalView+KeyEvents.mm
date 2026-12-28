// A key press as the app hears it, a MetalView category: the NSEvent's
// character and place on the keyboard by their KeyboardEvent names, its
// modifiers, and whether the shortcuts declined it already.

#import "platform/apple/macos/MetalView.h"
#include <Carbon/Carbon.h>
#include <string>

// KeyboardEvent.code for a Mac virtual key code.
static std::string MagerieCodeOfKey(unsigned short keyCode) {
    switch (keyCode) {
        case kVK_ANSI_A: return "KeyA";
        case kVK_ANSI_B: return "KeyB";
        case kVK_ANSI_C: return "KeyC";
        case kVK_ANSI_D: return "KeyD";
        case kVK_ANSI_E: return "KeyE";
        case kVK_ANSI_F: return "KeyF";
        case kVK_ANSI_G: return "KeyG";
        case kVK_ANSI_H: return "KeyH";
        case kVK_ANSI_I: return "KeyI";
        case kVK_ANSI_J: return "KeyJ";
        case kVK_ANSI_K: return "KeyK";
        case kVK_ANSI_L: return "KeyL";
        case kVK_ANSI_M: return "KeyM";
        case kVK_ANSI_N: return "KeyN";
        case kVK_ANSI_O: return "KeyO";
        case kVK_ANSI_P: return "KeyP";
        case kVK_ANSI_Q: return "KeyQ";
        case kVK_ANSI_R: return "KeyR";
        case kVK_ANSI_S: return "KeyS";
        case kVK_ANSI_T: return "KeyT";
        case kVK_ANSI_U: return "KeyU";
        case kVK_ANSI_V: return "KeyV";
        case kVK_ANSI_W: return "KeyW";
        case kVK_ANSI_X: return "KeyX";
        case kVK_ANSI_Y: return "KeyY";
        case kVK_ANSI_Z: return "KeyZ";
        case kVK_ANSI_0: return "Digit0";
        case kVK_ANSI_1: return "Digit1";
        case kVK_ANSI_2: return "Digit2";
        case kVK_ANSI_3: return "Digit3";
        case kVK_ANSI_4: return "Digit4";
        case kVK_ANSI_5: return "Digit5";
        case kVK_ANSI_6: return "Digit6";
        case kVK_ANSI_7: return "Digit7";
        case kVK_ANSI_8: return "Digit8";
        case kVK_ANSI_9: return "Digit9";
        case kVK_Return: return "Enter";
        case kVK_Tab: return "Tab";
        case kVK_Space: return "Space";
        case kVK_Delete: return "Backspace";
        case kVK_ForwardDelete: return "Delete";
        case kVK_Escape: return "Escape";
        case kVK_LeftArrow: return "ArrowLeft";
        case kVK_RightArrow: return "ArrowRight";
        case kVK_UpArrow: return "ArrowUp";
        case kVK_DownArrow: return "ArrowDown";
        case kVK_Home: return "Home";
        case kVK_End: return "End";
        case kVK_PageUp: return "PageUp";
        case kVK_PageDown: return "PageDown";
        case kVK_F1: return "F1";
        case kVK_F2: return "F2";
        case kVK_F3: return "F3";
        case kVK_F4: return "F4";
        case kVK_F5: return "F5";
        case kVK_F6: return "F6";
        case kVK_F7: return "F7";
        case kVK_F8: return "F8";
        case kVK_F9: return "F9";
        case kVK_F10: return "F10";
        case kVK_F11: return "F11";
        case kVK_F12: return "F12";
        case kVK_ANSI_Minus: return "Minus";
        case kVK_ANSI_Equal: return "Equal";
        case kVK_ANSI_LeftBracket: return "BracketLeft";
        case kVK_ANSI_RightBracket: return "BracketRight";
        case kVK_ANSI_Backslash: return "Backslash";
        case kVK_ANSI_Semicolon: return "Semicolon";
        case kVK_ANSI_Quote: return "Quote";
        case kVK_ANSI_Comma: return "Comma";
        case kVK_ANSI_Period: return "Period";
        case kVK_ANSI_Slash: return "Slash";
        case kVK_ANSI_Grave: return "Backquote";
        default: return "Unknown";
    }
}

@implementation MetalView (KeyEvents)

- (magerie::KeyboardEvent)createKeyboardEvent:(NSEvent*)event type:(magerie::KeyEventType)type {
    magerie::KeyboardEvent keyEvent;
    keyEvent.type = type;
    keyEvent.timestamp = event.timestamp;  // same clock as pointer events (#767)

    // Get the key character. With Control held, characters is a control
    // character (Ctrl+M is a carriage return, Ctrl+I a tab), so the key comes
    // from the base character, as a Ctrl+letter chord names it.
    NSString* chars = (event.modifierFlags & NSEventModifierFlagControl) ? event.charactersIgnoringModifiers : event.characters;
    if (chars && chars.length > 0) {
        unichar c = [chars characterAtIndex:0];
        // Handle special keys
        switch (c) {
            case NSDeleteCharacter:  // Same as 0x7F (DEL)
                keyEvent.key = "Backspace";
                break;
            case NSDeleteFunctionKey:
                keyEvent.key = "Delete";
                break;
            case NSUpArrowFunctionKey:
                keyEvent.key = "ArrowUp";
                break;
            case NSDownArrowFunctionKey:
                keyEvent.key = "ArrowDown";
                break;
            case NSLeftArrowFunctionKey:
                keyEvent.key = "ArrowLeft";
                break;
            case NSRightArrowFunctionKey:
                keyEvent.key = "ArrowRight";
                break;
            case NSHomeFunctionKey:
                keyEvent.key = "Home";
                break;
            case NSEndFunctionKey:
                keyEvent.key = "End";
                break;
            case NSPageUpFunctionKey:
                keyEvent.key = "PageUp";
                break;
            case NSPageDownFunctionKey:
                keyEvent.key = "PageDown";
                break;
            case NSF1FunctionKey:
                keyEvent.key = "F1";
                break;
            case NSF2FunctionKey:
                keyEvent.key = "F2";
                break;
            case NSF3FunctionKey:
                keyEvent.key = "F3";
                break;
            case NSF4FunctionKey:
                keyEvent.key = "F4";
                break;
            case NSF5FunctionKey:
                keyEvent.key = "F5";
                break;
            case NSF6FunctionKey:
                keyEvent.key = "F6";
                break;
            case NSF7FunctionKey:
                keyEvent.key = "F7";
                break;
            case NSF8FunctionKey:
                keyEvent.key = "F8";
                break;
            case NSF9FunctionKey:
                keyEvent.key = "F9";
                break;
            case NSF10FunctionKey:
                keyEvent.key = "F10";
                break;
            case NSF11FunctionKey:
                keyEvent.key = "F11";
                break;
            case NSF12FunctionKey:
                keyEvent.key = "F12";
                break;
            case 27:  // Escape
                keyEvent.key = "Escape";
                break;
            case 13:  // Return
            case 3:   // Enter
                keyEvent.key = "Enter";
                break;
            case 9:   // Tab
                keyEvent.key = "Tab";
                break;
            case 32:  // Space
                keyEvent.key = " ";
                break;
            default:
                keyEvent.key = std::string([chars UTF8String]);
                break;
        }
    }

    keyEvent.code = MagerieCodeOfKey(event.keyCode);
    keyEvent.repeat = event.isARepeat;
    keyEvent.shortcutDeclined = type == magerie::KeyEventType::Down && event == self.declinedKeyEquivalent;

    // Extract modifiers
    NSEventModifierFlags flags = event.modifierFlags;
    if (flags & NSEventModifierFlagShift)   keyEvent.modifiers |= magerie::Modifier::Shift;
    if (flags & NSEventModifierFlagControl) keyEvent.modifiers |= magerie::Modifier::Ctrl;
    if (flags & NSEventModifierFlagOption)  keyEvent.modifiers |= magerie::Modifier::Alt;
    if (flags & NSEventModifierFlagCommand) keyEvent.modifiers |= magerie::Modifier::Meta;

    return keyEvent;
}

@end
