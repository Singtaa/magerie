#pragma once

// The take's own PNGs (take_cursors): 8-bit RGBA, stored deflate blocks, no
// filter. Encode writes one; Decode reads one back and refuses anything else.

#include <cstdint>
#include <string>
#include <vector>

namespace magerie {

std::string EncodeStoredPng(const uint8_t* rgba, int w, int h);
// False for a PNG EncodeStoredPng did not write.
bool DecodeStoredPng(const std::string& png, std::vector<uint8_t>* rgba, int* width, int* height);

}  // namespace magerie
