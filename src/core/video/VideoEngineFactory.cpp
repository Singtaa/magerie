#include "video/IVideoEngine.h"
#include "runtime/PlatformServices.h"

namespace magerie {

std::unique_ptr<IVideoEngine> CreateVideoEngine(IRenderer* renderer, TextureRegistry* textures) {
    return Platform().createVideoEngine(renderer, textures);
}

} // namespace magerie
