// The one switch for the Creature body parts (src/core/mesh/parts/README.md):
// MAGERIE_BODY_PARTS=1 in the environment. CMakeLists.txt reads the
// same one for the native half, and passes it on for the app's bundle.
//
// Three names stand for three folders. js/tsconfig.json's paths give each its
// empty stand-in, which every tool reads; with the switch on, build.js gives
// each the folder. So a build with the switch off never opens the folders,
// and needs none of them.
export const bodyParts = process.env.MAGERIE_BODY_PARTS === '1';

const FOLDERS = {
  'magerie-body-parts': './src/nodes/3d/body/index.ts',
  'magerie-body-fixtures': './src/fixtures/body-parts/index.ts',
  'magerie-body-tests': './tests/body-parts/index.ts',
};

export const bodyPartsAlias = bodyParts ? FOLDERS : {};
