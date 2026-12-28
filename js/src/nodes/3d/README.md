# nodes/3d/

Node definitions for the 3D domain (design: `docs/design/3d-mesh.md`). Kept
apart from the core nodes so the domain can lazy-load later.

- **mesh/**: the Mesh node, one 3D object (a polygon mesh), its one
  `Material` input and its `mesh` output port. The output carries the
  material wired in (`MeshMaterial`, docs/design/3d-pipeline.md 7.1), each
  channel with a texture reference of its own.
- **skeleton/**: the Skeleton node (docs/design/3d-skeleton-wiring.md): the
  joints and the clips, in a rig-only engine mesh by node id; the Mesh
  nodes that wear it wire into its Mesh inputs, and its Character output
  (the rig and those meshes) wires into a Scene Object input.
- **bake/**: the Bake node, a mesh in and maps of its surface in its UVs
  out (Position, Normal, Occlusion, Island, Part), computed on the GPU.
- **modify/**: the Modifiers family (docs/design/painted-textures.md): Bevel,
  Subdivide, Displace, Damage, Decimate, UV Project and Normals, each a Mesh in and
  a Mesh out through one native call.
- **terrain/**: the Terrain node, a height picture in and a landscape mesh
  out, rebuilt live on every change upstream, a Color picture draped on it.

`index.ts` registers them.
