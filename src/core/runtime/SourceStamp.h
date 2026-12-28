#pragma once

namespace magerie {

// The content hash of the native sources this binary was built from (#922
// M18): scripts/source-stamp.mjs writes it into a generated header every
// build, and SourceStamp.cpp, that header's one includer, compiles it in with
// a "MAGERIE_SOURCE_STAMP=" prefix. test.ps1 -NoBuild / test.sh --no-build
// read it back off the binary and refuse a stamp that is not the tree's; JS
// reads it as magerie.sourceStamp.
const char* SourceStamp();

}  // namespace magerie
