// Which IP addresses the Webpage node may connect to: public ones only. The
// one list behind the name check (WebpageRenderer.h, literal addresses) and
// the proxy (WebProxy.h, what a name resolves to).
#pragma once

#include "os/Socket.h"

namespace magerie {

/** False for this machine, private and carrier networks, link-local,
 *  multicast, reserved and unspecified addresses, and for IPv6 forms that
 *  carry such an IPv4 address (mapped, NAT64, 6to4). IPv6 is a list of what
 *  passes: global unicast without Teredo, and NAT64 around a public IPv4. */
bool IsPublicAddress(const os::IpAddress& ip);

} // namespace magerie
