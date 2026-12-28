#include "webpage/PublicAddress.h"

namespace magerie {
namespace {

bool PublicIPv4(const uint8_t* a) {
    return !(a[0] == 0 || a[0] == 10 || a[0] == 127
        || (a[0] == 100 && a[1] >= 64 && a[1] <= 127)       // carrier-grade NAT
        || (a[0] == 169 && a[1] == 254)
        || (a[0] == 172 && a[1] >= 16 && a[1] <= 31)
        || (a[0] == 192 && a[1] == 168)
        || (a[0] == 192 && a[1] == 0 && a[2] == 0)          // protocol assignments
        || a[0] >= 224);                                    // multicast, reserved, broadcast
    // 198.18.0.0/15 passes: tunnel apps (Clash, Surge) answer every name with
    // one of these and connect it themselves.
}

}  // namespace

bool IsPublicAddress(const os::IpAddress& ip) {
    const uint8_t* b = ip.bytes.data();
    if (!ip.v6) return PublicIPv4(b);
    static constexpr uint8_t kNat64[12] = {0x00, 0x64, 0xff, 0x9b};   // 64:ff9b::/96
    bool nat64 = true;
    for (int i = 0; i < 12; i++) nat64 = nat64 && b[i] == kNat64[i];
    if (nat64) return PublicIPv4(b + 12);
    if ((b[0] & 0xe0) != 0x20) return false;                          // outside 2000::/3
    if (b[0] == 0x20 && b[1] == 0x02) return PublicIPv4(b + 2);       // 6to4
    if (b[0] == 0x20 && b[1] == 0x01 && b[2] == 0 && b[3] == 0) return false;   // Teredo
    return true;
}

} // namespace magerie
