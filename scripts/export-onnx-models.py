"""Produce the Windows ONNX model artifacts for the addons registry (#355).

Writes into assets/models/ (gitignored) the three single-file artifacts that
scripts/models.config.json declares under `onnx`:

  realesrgan_x4plus_256.onnx  - exported from the official BSD-3 .pth
                                (xinntao/Real-ESRGAN v0.1.0), fixed 1x3x256x256
                                (matches the Mac .mlpackage's 256 tile; the JS
                                op reads the tile size from describeModel).
  u2net_320.onnx              - canonical U2Net ONNX (Apache-2.0), fixed 320,
                                same weights family as the Mac u2net_320
                                .mlpackage. Source: rembg's model release.
  biglama_512.onnx            - Big-LaMa 512 (Apache-2.0) exported HERE from
                                the official checkpoint (smartywu/big-lama)
                                with real ONNX DFT ops, so the whole graph
                                runs on DirectML (~63 ms/fill on an RTX 3080
                                vs ~1.5 s on CPU). See the export notes below.

All artifacts must be SINGLE self-contained files - the registry generator
(gen-model-registry.mjs) and the Windows runtime treat an external-data
sidecar as an error.

Deps: pip install torch --index-url https://download.pytorch.org/whl/cpu
      pip install onnx onnxruntime numpy huggingface_hub onnxscript
      (torch >= 2.13 for the lama export - its dynamo path lowers torch.fft to
      ONNX DFT ops and imports onnxscript; the export hard-fails on older torch)
torch >= 2.13 recommended (the Big-LaMa export relies on the dynamo
exporter's torch.fft -> ONNX DFT lowering). Runs on any OS. Windows note:
venv at a SHORT path (torch install hits MAX_PATH under deep dirs when
LongPathsEnabled=0). Fresh-Mac note: python.org Pythons may need
SSL_CERT_FILE=$(python -m certifi) for the HF downloads.

Big-LaMa export notes (#355, the content-aware-fill GPU path):
- The FFCResNetGenerator architecture (saicinpainting, Apache-2.0) is inlined
  below, specialized to the big-lama config (ngf=64, 3 downsamples, 18 blocks,
  resnet ratio 0.75, no LFU/SE, sigmoid out). load_state_dict(strict=True)
  against the official checkpoint pins it exactly.
- torch.fft.irfftn exports as the ILLEGAL DFT(inverse=1, onesided=1) combo, so
  FourierUnit computes the inverse via Hermitian completion + a full c2c ifft
  (legal DFT(inverse=1, onesided=0)); unit-checked against torch.fft.irfftn.
- The dynamo exporter stamps Reshape allowzero=1 on every view(); ORT's DML EP
  rejects the attribute at session init (80070057). Zero-free constant shapes
  make it a no-op, so it is stripped post-export.
- The exported wrapper bakes the op contract in: inputs image [0,1] +
  mask (1=hole), output [0,1] with known pixels passed through. Verified by
  an identity check before writing.
- Runtime notes: ORT_ENABLE_BASIC everywhere (WindowsOnnxRuntime.cpp); this
  DFT export is ~2x SLOWER than the old matmul-lowered one on pure CPU
  (3 s vs 1.5 s) - fine, CPU is the rare no-DML fallback and DML gets 63 ms.
"""
import argparse
import hashlib
import os
import shutil
import sys
import urllib.request
import zipfile

import numpy as np
import onnx
from onnx import TensorProto, helper

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS_DIR = os.path.join(REPO, "assets", "models")
CACHE = os.path.join(REPO, "build", "onnx-export-cache")

ESRGAN_PTH_URL = ("https://github.com/xinntao/Real-ESRGAN/releases/download/"
                  "v0.1.0/RealESRGAN_x4plus.pth")
U2NET_URL = ("https://github.com/danielgatis/rembg/releases/download/v0.0.0/"
             "u2net.onnx")
BIGLAMA_HF_REPO = "smartywu/big-lama"
BIGLAMA_HF_FILE = "big-lama.zip"


def fetch(url, dest):
    if not os.path.exists(dest):
        print(f"downloading {url}")
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        urllib.request.urlretrieve(url, dest)
    return dest


def finish(path):
    m = onnx.load(path)
    for t in m.graph.initializer:
        if t.data_location == TensorProto.EXTERNAL:
            raise RuntimeError(f"{path}: external-data tensor {t.name} - must be self-contained")
    sha = hashlib.sha256(open(path, "rb").read()).hexdigest()
    print(f"  {os.path.basename(path)}  {os.path.getsize(path):,} bytes  sha256={sha}")


def repack_single_file(tmp, out_path):
    """The dynamo exporter may write weights to an external sidecar; repack
    into one self-contained file either way."""
    m = onnx.load(tmp, load_external_data=True)
    onnx.save_model(m, out_path, save_as_external_data=False)
    os.remove(tmp)
    if os.path.exists(tmp + ".data"):
        os.remove(tmp + ".data")


def strip_allowzero(path):
    """Reshape allowzero=1 with a zero-free constant shape is a no-op that
    ORT's DML EP rejects at session init - strip it (see module docstring)."""
    m = onnx.load(path)
    inits = {t.name: t for t in m.graph.initializer}
    fixed = 0
    for n in m.graph.node:
        if n.op_type != "Reshape":
            continue
        for a in n.attribute:
            if a.name == "allowzero" and a.i == 1:
                shape_init = inits.get(n.input[1])
                if shape_init is not None and 0 not in onnx.numpy_helper.to_array(shape_init):
                    a.i = 0
                    fixed += 1
    if fixed:
        onnx.save_model(m, path, save_as_external_data=False)
    print(f"  stripped allowzero on {fixed} constant-shape reshapes")


# ── Real-ESRGAN ──────────────────────────────────────────────────────────────

def export_esrgan(out_path):
    import torch
    import torch.nn as nn
    import torch.nn.functional as F

    # RRDBNet inlined (BSD-3, xinntao/Real-ESRGAN) to avoid the basicsr dep.
    def make_layer(block, n, **kw):
        return nn.Sequential(*[block(**kw) for _ in range(n)])

    class ResidualDenseBlock(nn.Module):
        def __init__(self, num_feat=64, num_grow_ch=32):
            super().__init__()
            self.conv1 = nn.Conv2d(num_feat, num_grow_ch, 3, 1, 1)
            self.conv2 = nn.Conv2d(num_feat + num_grow_ch, num_grow_ch, 3, 1, 1)
            self.conv3 = nn.Conv2d(num_feat + 2 * num_grow_ch, num_grow_ch, 3, 1, 1)
            self.conv4 = nn.Conv2d(num_feat + 3 * num_grow_ch, num_grow_ch, 3, 1, 1)
            self.conv5 = nn.Conv2d(num_feat + 4 * num_grow_ch, num_feat, 3, 1, 1)
            self.lrelu = nn.LeakyReLU(0.2, True)

        def forward(self, x):
            x1 = self.lrelu(self.conv1(x))
            x2 = self.lrelu(self.conv2(torch.cat((x, x1), 1)))
            x3 = self.lrelu(self.conv3(torch.cat((x, x1, x2), 1)))
            x4 = self.lrelu(self.conv4(torch.cat((x, x1, x2, x3), 1)))
            x5 = self.conv5(torch.cat((x, x1, x2, x3, x4), 1))
            return x5 * 0.2 + x

    class RRDB(nn.Module):
        def __init__(self, num_feat, num_grow_ch=32):
            super().__init__()
            self.rdb1 = ResidualDenseBlock(num_feat, num_grow_ch)
            self.rdb2 = ResidualDenseBlock(num_feat, num_grow_ch)
            self.rdb3 = ResidualDenseBlock(num_feat, num_grow_ch)

        def forward(self, x):
            return self.rdb3(self.rdb2(self.rdb1(x))) * 0.2 + x

    class RRDBNet(nn.Module):
        def __init__(self):
            super().__init__()
            num_feat = 64
            self.conv_first = nn.Conv2d(3, num_feat, 3, 1, 1)
            self.body = make_layer(RRDB, 23, num_feat=num_feat, num_grow_ch=32)
            self.conv_body = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
            self.conv_up1 = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
            self.conv_up2 = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
            self.conv_hr = nn.Conv2d(num_feat, num_feat, 3, 1, 1)
            self.conv_last = nn.Conv2d(num_feat, 3, 3, 1, 1)
            self.lrelu = nn.LeakyReLU(0.2, True)

        def forward(self, x):
            feat = self.conv_first(x)
            feat = feat + self.conv_body(self.body(feat))
            feat = self.lrelu(self.conv_up1(F.interpolate(feat, scale_factor=2, mode="nearest")))
            feat = self.lrelu(self.conv_up2(F.interpolate(feat, scale_factor=2, mode="nearest")))
            return self.conv_last(self.lrelu(self.conv_hr(feat)))

    pth = fetch(ESRGAN_PTH_URL, os.path.join(CACHE, "RealESRGAN_x4plus.pth"))
    model = RRDBNet()
    state = torch.load(pth, map_location="cpu")
    model.load_state_dict(state["params_ema" if "params_ema" in state else "params"], strict=True)
    model.eval()

    tmp = out_path + ".tmp.onnx"
    torch.onnx.export(model, torch.randn(1, 3, 256, 256), tmp,
                      input_names=["image"], output_names=["upscaled"])
    repack_single_file(tmp, out_path)
    finish(out_path)


# ── U2Net ────────────────────────────────────────────────────────────────────

def export_u2net(out_path):
    src = fetch(U2NET_URL, os.path.join(CACHE, "u2net.onnx"))
    shutil.copyfile(src, out_path)
    finish(out_path)


# ── Big-LaMa ─────────────────────────────────────────────────────────────────

def _stub_modules(prefixes):
    """The PL checkpoint pickle references classes from training-time deps
    (pytorch_lightning etc.). We only need state_dict, so fabricate permissive
    stub modules for anything under those prefixes."""
    import importlib.abc
    import importlib.machinery
    import types

    class _Anything:
        def __init__(self, *a, **k):
            pass

        def __setstate__(self, state):
            pass

    class _StubLoader(importlib.abc.Loader):
        def create_module(self, spec):
            m = types.ModuleType(spec.name)

            def _getattr(attr):
                # Dunders must fail normally or inspect/import machinery breaks.
                if attr.startswith("__") and attr.endswith("__"):
                    raise AttributeError(attr)
                return _Anything

            m.__getattr__ = _getattr
            m.__file__ = "<stub>"
            m.__path__ = []
            return m

        def exec_module(self, module):
            pass

    class _StubFinder(importlib.abc.MetaPathFinder):
        def find_spec(self, fullname, path=None, target=None):
            if any(fullname == p or fullname.startswith(p + ".") for p in prefixes):
                return importlib.machinery.ModuleSpec(fullname, _StubLoader())
            return None

    sys.meta_path.insert(0, _StubFinder())


def _build_lama_export():
    """Inline FFCResNetGenerator (saicinpainting, Apache-2.0) specialized to
    big-lama, weights loaded strict from the official checkpoint, wrapped to
    the op contract. Returns (wrapper, irfft_check_fn)."""
    import torch
    import torch.nn as nn

    def irfft2_via_full_ifft(re, im):
        # torch.fft.irfftn(complex(re,im), dim=(-2,-1), norm="ortho") via
        # Hermitian completion + full c2c ifft: the direct irfftn exports as
        # the illegal DFT(inverse=1, onesided=1). X[kh, W-kw] =
        # conj(X[(H-kh)%H, kw]) for kw in 1..W/2-1.
        def hmap(t):
            return torch.roll(torch.flip(t, dims=[-2]), shifts=1, dims=-2)

        re_tail = hmap(torch.flip(re[..., 1:-1], dims=[-1]))
        im_tail = -hmap(torch.flip(im[..., 1:-1], dims=[-1]))
        full = torch.complex(torch.cat([re, re_tail], dim=-1),
                             torch.cat([im, im_tail], dim=-1))
        return torch.fft.ifftn(full, dim=(-2, -1), norm="ortho").real

    class FourierUnit(nn.Module):
        def __init__(self, in_channels, out_channels, groups=1):
            super().__init__()
            self.groups = groups
            self.conv_layer = nn.Conv2d(in_channels * 2, out_channels * 2, 1, 1, 0,
                                        groups=groups, bias=False)
            self.bn = nn.BatchNorm2d(out_channels * 2)
            self.relu = nn.ReLU(inplace=True)

        def forward(self, x):
            batch = x.shape[0]
            ffted = torch.fft.rfftn(x, dim=(-2, -1), norm="ortho")
            ffted = torch.stack((ffted.real, ffted.imag), dim=-1)
            ffted = ffted.permute(0, 1, 4, 2, 3).contiguous()
            ffted = ffted.view(batch, -1, ffted.shape[3], ffted.shape[4])
            ffted = self.conv_layer(ffted)
            ffted = self.relu(self.bn(ffted))
            ffted = ffted.view(batch, -1, 2, ffted.shape[2], ffted.shape[3])
            ffted = ffted.permute(0, 1, 3, 4, 2).contiguous()
            return irfft2_via_full_ifft(ffted[..., 0], ffted[..., 1])

    class SpectralTransform(nn.Module):
        def __init__(self, in_channels, out_channels, stride=1, groups=1, enable_lfu=False):
            super().__init__()
            assert not enable_lfu
            self.downsample = nn.AvgPool2d(kernel_size=(2, 2), stride=2) if stride == 2 else nn.Identity()
            self.conv1 = nn.Sequential(
                nn.Conv2d(in_channels, out_channels // 2, 1, groups=groups, bias=False),
                nn.BatchNorm2d(out_channels // 2),
                nn.ReLU(inplace=True))
            self.fu = FourierUnit(out_channels // 2, out_channels // 2, groups)
            self.conv2 = nn.Conv2d(out_channels // 2, out_channels, 1, groups=groups, bias=False)

        def forward(self, x):
            x = self.downsample(x)
            x = self.conv1(x)
            output = self.fu(x)
            return self.conv2(x + output)

    class FFC(nn.Module):
        def __init__(self, in_channels, out_channels, kernel_size, ratio_gin, ratio_gout,
                     stride=1, padding=0, dilation=1, groups=1, bias=False,
                     enable_lfu=False, padding_type="reflect"):
            super().__init__()
            in_cg = int(in_channels * ratio_gin)
            in_cl = in_channels - in_cg
            out_cg = int(out_channels * ratio_gout)
            out_cl = out_channels - out_cg
            self.ratio_gin = ratio_gin
            self.ratio_gout = ratio_gout

            module = nn.Identity if in_cl == 0 or out_cl == 0 else nn.Conv2d
            self.convl2l = module(in_cl, out_cl, kernel_size, stride, padding, dilation,
                                  groups, bias, padding_mode=padding_type)
            module = nn.Identity if in_cl == 0 or out_cg == 0 else nn.Conv2d
            self.convl2g = module(in_cl, out_cg, kernel_size, stride, padding, dilation,
                                  groups, bias, padding_mode=padding_type)
            module = nn.Identity if in_cg == 0 or out_cl == 0 else nn.Conv2d
            self.convg2l = module(in_cg, out_cl, kernel_size, stride, padding, dilation,
                                  groups, bias, padding_mode=padding_type)
            module = nn.Identity if in_cg == 0 or out_cg == 0 else SpectralTransform
            self.convg2g = module(in_cg, out_cg, stride,
                                  1 if groups == 1 else groups // 2, enable_lfu)

        def forward(self, x):
            x_l, x_g = x if isinstance(x, tuple) else (x, 0)
            out_xl, out_xg = 0, 0
            if self.ratio_gout != 1:
                out_xl = self.convl2l(x_l) + self.convg2l(x_g)
            if self.ratio_gout != 0:
                out_xg = self.convl2g(x_l) + self.convg2g(x_g)
            return out_xl, out_xg

    class FFC_BN_ACT(nn.Module):
        def __init__(self, in_channels, out_channels, kernel_size, ratio_gin, ratio_gout,
                     stride=1, padding=0, padding_type="reflect"):
            super().__init__()
            self.ffc = FFC(in_channels, out_channels, kernel_size, ratio_gin, ratio_gout,
                           stride, padding, padding_type=padding_type)
            global_channels = int(out_channels * ratio_gout)
            lnorm = nn.Identity if ratio_gout == 1 else nn.BatchNorm2d
            gnorm = nn.Identity if ratio_gout == 0 else nn.BatchNorm2d
            self.bn_l = lnorm(out_channels - global_channels)
            self.bn_g = gnorm(global_channels)
            lact = nn.Identity if ratio_gout == 1 else nn.ReLU
            gact = nn.Identity if ratio_gout == 0 else nn.ReLU
            self.act_l = lact(inplace=True)
            self.act_g = gact(inplace=True)

        def forward(self, x):
            x_l, x_g = self.ffc(x)
            x_l = self.act_l(self.bn_l(x_l))
            x_g = self.act_g(self.bn_g(x_g))
            return x_l, x_g

    class FFCResnetBlock(nn.Module):
        def __init__(self, dim, ratio):
            super().__init__()
            self.conv1 = FFC_BN_ACT(dim, dim, 3, ratio, ratio, padding=1)
            self.conv2 = FFC_BN_ACT(dim, dim, 3, ratio, ratio, padding=1)

        def forward(self, x):
            x_l, x_g = x
            id_l, id_g = x_l, x_g
            x_l, x_g = self.conv1((x_l, x_g))
            x_l, x_g = self.conv2((x_l, x_g))
            return id_l + x_l, id_g + x_g

    class ConcatTupleLayer(nn.Module):
        def forward(self, x):
            return torch.cat([x[0], x[1]], dim=1)

    # big-lama: input_nc=4, ngf=64, 3 downsamples, 18 blocks, resnet ratio
    # 0.75, sigmoid out, max_features 1024.
    ngf, n_down, n_blocks, max_features = 64, 3, 18, 1024
    layers = [nn.ReflectionPad2d(3),
              FFC_BN_ACT(4, ngf, kernel_size=7, ratio_gin=0, ratio_gout=0)]
    for i in range(n_down):
        mult = 2 ** i
        gout = 0.75 if i == n_down - 1 else 0
        layers += [FFC_BN_ACT(min(max_features, ngf * mult),
                              min(max_features, ngf * mult * 2),
                              kernel_size=3, stride=2, padding=1,
                              ratio_gin=0, ratio_gout=gout)]
    feats = min(max_features, ngf * 2 ** n_down)
    for _ in range(n_blocks):
        layers += [FFCResnetBlock(feats, 0.75)]
    layers += [ConcatTupleLayer()]
    for i in range(n_down):
        mult = 2 ** (n_down - i)
        layers += [nn.ConvTranspose2d(min(max_features, ngf * mult),
                                      min(max_features, int(ngf * mult / 2)),
                                      kernel_size=3, stride=2, padding=1, output_padding=1),
                   nn.BatchNorm2d(min(max_features, int(ngf * mult / 2))),
                   nn.ReLU(True)]
    layers += [nn.ReflectionPad2d(3), nn.Conv2d(ngf, 3, kernel_size=7, padding=0),
               nn.Sigmoid()]

    class Gen(nn.Module):
        def __init__(self):
            super().__init__()
            self.model = nn.Sequential(*layers)

        def forward(self, x):
            return self.model(x)

    class LamaExport(nn.Module):
        """Op contract: image [0,1], mask 1=hole, output [0,1], known pixels
        passed through."""

        def __init__(self, gen):
            super().__init__()
            self.gen = gen

        def forward(self, image, mask):
            masked = image * (1.0 - mask)
            pred = self.gen(torch.cat([masked, mask], dim=1))
            return mask * pred + (1.0 - mask) * image

    from huggingface_hub import hf_hub_download
    _stub_modules(["pytorch_lightning", "omegaconf", "kornia", "easydict"])
    zip_path = hf_hub_download(repo_id=BIGLAMA_HF_REPO, filename=BIGLAMA_HF_FILE)
    extract = os.path.join(CACHE, "big-lama-ckpt")
    ckpt_file = os.path.join(extract, "big-lama", "models", "best.ckpt")
    if not os.path.exists(ckpt_file):
        with zipfile.ZipFile(zip_path) as z:
            z.extractall(extract)
    ckpt = torch.load(ckpt_file, map_location="cpu", weights_only=False)
    gen_state = {k[len("generator."):]: v for k, v in ckpt["state_dict"].items()
                 if k.startswith("generator.")}
    gen = Gen()
    gen.load_state_dict(gen_state, strict=True)
    gen.eval()
    print(f"  loaded {len(gen_state)} generator tensors (strict)")

    def irfft_check():
        probe = torch.fft.rfftn(torch.randn(2, 3, 32, 64), dim=(-2, -1), norm="ortho")
        want = torch.fft.irfftn(probe, s=(32, 64), dim=(-2, -1), norm="ortho")
        got = irfft2_via_full_ifft(probe.real, probe.imag)
        err = float((want - got).abs().max())
        if err > 1e-5:
            raise RuntimeError(f"hermitian irfft check failed (err={err:.2e})")

    wrapper = LamaExport(gen)
    wrapper.eval()
    return wrapper, irfft_check


def _lama_identity_error(path):
    """Mean |out - in| on the unmasked area for a constant gray input. The
    wrapper composites known pixels through, so a correct artifact scores ~0;
    a wrong I/O convention scores catastrophically."""
    import onnxruntime as ort
    sess = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
    names = {i.name: i for i in sess.get_inputs()}
    img_name = next(n for n, i in names.items() if i.shape[1] == 3)
    msk_name = next(n for n, i in names.items() if i.shape[1] == 1)
    S = names[img_name].shape[2]
    img = np.full((1, 3, S, S), 0.5, dtype=np.float32)
    msk = np.zeros((1, 1, S, S), dtype=np.float32)
    msk[:, :, S // 2 - 32:S // 2 + 32, S // 2 - 32:S // 2 + 32] = 1.0
    out = sess.run(None, {img_name: img, msk_name: msk})[0]
    unmasked = np.abs(out[0, :, : S // 4, :] - 0.5)
    return float(unmasked.mean())


def export_lama(out_path):
    import torch

    wrapper, irfft_check = _build_lama_export()
    irfft_check()

    image = torch.rand(1, 3, 512, 512)
    mask = torch.zeros(1, 1, 512, 512)
    mask[:, :, 200:312, 200:312] = 1.0

    tmp = out_path + ".tmp.onnx"
    torch.onnx.export(wrapper, (image, mask), tmp,
                      input_names=["image", "mask"], output_names=["output"])
    repack_single_file(tmp, out_path)
    strip_allowzero(out_path)

    m = onnx.load(out_path, load_external_data=False)
    ops = {n.op_type for n in m.graph.node}
    if "DFT" not in ops:
        os.remove(out_path)
        raise RuntimeError("biglama export has no DFT ops - the exporter "
                           "lowered fft differently (torch too old?); the DML "
                           "GPU path would be lost. Use torch >= 2.13.")

    err = _lama_identity_error(out_path)
    print(f"  lama identity check: mean unmasked |out-in| = {err:.4f}")
    if err > 0.05:
        os.remove(out_path)
        raise RuntimeError(f"biglama_512.onnx failed the identity check (err={err:.4f})")
    finish(out_path)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--only", choices=["esrgan", "u2net", "lama"],
                   help="export a single artifact")
    args = p.parse_args()
    os.makedirs(MODELS_DIR, exist_ok=True)
    os.makedirs(CACHE, exist_ok=True)

    if args.only in (None, "u2net"):
        export_u2net(os.path.join(MODELS_DIR, "u2net_320.onnx"))
    if args.only in (None, "lama"):
        export_lama(os.path.join(MODELS_DIR, "biglama_512.onnx"))
    if args.only in (None, "esrgan"):
        export_esrgan(os.path.join(MODELS_DIR, "realesrgan_x4plus_256.onnx"))
    print("done.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
