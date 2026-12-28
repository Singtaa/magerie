#include "clipboard/Clipboard.h"
#include "runtime/PlatformServices.h"

namespace magerie {

IClipboard& GetClipboard() {
    return *Platform().clipboard;
}

} // namespace magerie
