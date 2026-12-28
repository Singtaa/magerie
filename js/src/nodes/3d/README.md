# nodes/3d/

The entry point `index.ts` registers the 3D node definitions.

- **mesh/** supplies geometry and material slots.
- **skeleton/** outputs a Skeleton with its rig and meshes, and a Mesh that combines the geometry.
- **scene/** places wired objects in one scene.
- **effect/** supplies effects for a scene.
- **part/** contains optional body part definitions. The default list in `noBodyParts.ts` is empty.
- **weapon/** defines the Weapon node.
- **bake/** produces Position, Normal, Occlusion, Island, Part, Curvature and Height maps.
- **modify/** registers Bevel, Subdivide, Displace, Damage, Decimate, UV Project, Normals and Set Material.
- **terrain/**: the Terrain node, a height picture in and a landscape mesh
  out, rebuilt live on every change upstream, a Color picture draped on it.
