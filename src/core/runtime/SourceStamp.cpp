#include "runtime/SourceStamp.h"
#include "MagerieSourceStamp.h"   // generated every build: MAGERIE_SOURCE_STAMP

namespace magerie {

// One literal with the prefix, so the runners find the stamp in the binary's
// bytes; read through a volatile pointer so no optimiser folds it away.
#define MAGERIE_SOURCE_STAMP_MARKER "MAGERIE_SOURCE_STAMP=" MAGERIE_SOURCE_STAMP
static const char* volatile g_sourceStampMarker = MAGERIE_SOURCE_STAMP_MARKER;

const char* SourceStamp() {
    return g_sourceStampMarker + sizeof("MAGERIE_SOURCE_STAMP=") - 1;
}

}  // namespace magerie
