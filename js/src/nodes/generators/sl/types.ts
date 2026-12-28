// nodes/generators/sl: the module's public types (#926 A8).

import type { FilterKernel } from "../../_kernel"
import type { SLReads } from "../../../sl"

export type SLKernelResult =
    /** `lodSlots`: the texture slots read at a mip level. The run binds the
     *  program's textures, then one mip chain per listed slot, then the
     *  history when `reads.previous`, in this order (`slMipChain`).
     *  `writesRaw`: the kernel writes the program's raw result, to be run
     *  at RGBA16F and kept as history; SL_ENCODE_KERNEL makes the picture.
     *  `writesData`: the kernel writes the raw result at all, as history or
     *  as a Data output (#1394); run it at RGBA16F. */
    | { ok: true; kernel: FilterKernel; lodSlots: number[]; reads: SLReads; writesRaw: boolean; writesData: boolean }
    | { ok: false; error: string }
