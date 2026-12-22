#!/usr/bin/env python3
"""Packs Poly Haven scan textures into the pairs the shaders read.

    pip install pillow numpy scipy
    python scripts/build-textures.py <dir>/tex <dir> [name ...]      <dir> is what fetch-assets.py filled

<name>_c.webp  albedo with cavity occlusion folded in, plus a cut-out in alpha where there is one
<name>_n.webp  normal.xy, and in blue: roughness, or height for ground, or translucency for needles
"""
import os, sys
from concurrent.futures import ProcessPoolExecutor
from glob import glob
import numpy as np
from PIL import Image
from scipy import ndimage as nd

G, M = sys.argv[1:3]
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'assets')


def load(path, size, mode='RGB'):
    im = Image.open(path)
    if im.mode.startswith('I'): a = np.asarray(im).astype(np.float32); im = Image.fromarray(np.clip(a / 256, 0, 255).astype(np.uint8))
    im = im.convert(mode)
    if im.size[0] != size: im = im.resize((size, size), Image.LANCZOS)
    return np.asarray(im).astype(np.float32) / 255


def find(asset, m):
    f = [p for r in ('2k', '1k') for p in glob(f'{G}/{asset}_{m}_{r}.*') + glob(f'{M}/*/textures/{asset}_{m}_{r}.*')]
    return f[0] if f else None


def save(name, a, q):
    im = Image.fromarray((np.clip(a, 0, 1) * 255 + .5).astype(np.uint8)); p = f'{OUT}/{name}.webp'
    im.save(p, quality=q, method=6, alpha_quality=80, exact=True); return f'{name}:{os.path.getsize(p) // 1024}KB'


def job(j):
    name, asset, d, n, blue, alpha, size, nsize, q = j
    c = load(find(asset, d), size)
    ao = find(asset, 'AO') or find(asset, 'arm')
    if ao:
        a = Image.open(ao); k = load(ao, size)[..., 0] if a.mode == 'RGB' else load(ao, size, 'L')
        c = c * (1 - .75 * (1 - k))[..., None]
    if alpha: c = np.dstack([c, load(find(asset, alpha), size, 'L')])
    nr = load(find(asset, n), nsize)
    b = load(find(asset, blue), nsize) if blue == 'arm' else load(find(asset, blue), nsize, 'L')
    if blue == 'arm': b = b[..., 1]
    if blue == 'Displacement': lo, hi = np.percentile(b, (.5, 99.5)); b = np.clip((b - lo) / (hi - lo), 0, 1)
    return save(f'{name}_c', c, q) + ' ' + save(f'{name}_n', np.dstack([nr[..., 0], nr[..., 1], b]), q + 2)


def read_hdr(p):
    f = open(p, 'rb')
    while f.readline().strip(): pass
    r = f.readline().split(); h, w = int(r[1]), int(r[3]); d = f.read(); o = np.zeros((h, w, 4), np.uint8); i = 0
    for y in range(h):
        i += 4
        for c in range(4):
            x = 0
            while x < w:
                n = d[i]; i += 1
                if n > 128: o[y, x:x + n - 128, c] = d[i]; i += 1; x += n - 128
                else: o[y, x:x + n, c] = np.frombuffer(d[i:i + n], np.uint8); i += n; x += n
    return o[..., :3].astype(np.float32) * np.ldexp(1., o[..., 3].astype(int) - 136)[..., None].astype(np.float32)


def sky(_):
    """The photograph supplies the detail; the HDR supplies only how much brighter the clipped parts really were."""
    hdr = read_hdr(f'{G}/winter_lake_01_2k.hdr')
    ldr = Image.open(f'{G}/winter_lake_01.jpg').convert('RGB')
    lo = (np.asarray(ldr.resize((2048, 1024), Image.BOX)) / 255.) ** 2.2
    up = np.asarray(ldr.crop((0, 0, 8192, 2048)).resize((6144, 1536), Image.LANCZOS)) / 255.
    # The photograph was taken in a town: tower blocks and street trees fill its lowest eight degrees. Continue the sky down instead.
    y0 = 1392; n = len(up) - y0; low = up[y0 - n:y0][::-1].copy(); t = np.linspace(0, 1, n)[:, None, None]
    wide = lambda sx: nd.gaussian_filter(low, (34, sx, 0), mode=('nearest', 'wrap', 'nearest'))
    ext = wide(70) * (1 - t) + wide(260) * t; k = np.clip(np.arange(-24, n) / 24. + 1, 0, 1)[:, None, None]
    up[y0 - 24:] = up[y0 - 24:] * (1 - k) + np.concatenate([np.repeat(ext[:1], 24, 0), ext]) * k
    r = save('sky', up, 90)
    # gain map: sqrt-encoded HDR/LDR ratio, range 0..16
    g = hdr[:512] / np.maximum(lo[:512], .02)
    g = nd.gaussian_filter(g, (2, 2, 0), mode=('nearest', 'wrap', 'nearest')).reshape(128, 4, 512, 4, 3).mean((1, 3))
    Image.fromarray((np.sqrt(np.clip(g / 32, 0, 1)) * 255 + .5).astype(np.uint8)).save(f'{OUT}/sky_gain.png'); return r


F, P = 'fir_tree_01', 'pine_tree_01'
tree = lambda name, asset, part, blue='rough', alpha=None, size=2048, q=80: (name, asset, f'{part}_diff', f'{part}_nor_gl', f'{part}_{blue}', alpha and f'{part}_{alpha}', size, size, q)
ground = lambda name, asset: (name, asset, 'Diffuse', 'nor_gl', 'Displacement', None, 2048, 2048, 80)
surface = lambda name, asset: (name, asset, 'Diffuse', 'nor_gl', 'Rough', None, 1024, 1024, 82)
model = lambda name, asset, blue, size, nsize, q=78: (name, asset, 'diff', 'nor_gl', blue, None, size, nsize, q)
plant = lambda name, asset, size: (name, asset, 'Diffuse', 'nor_gl', 'Rough', 'Alpha', size, 1024, 82)
JOBS = [
    tree('fir_twig', F, 'twig', 'mask', 'alpha', q=84), tree('pine_twig', P, 'twig', 'mask', 'alpha', q=84),
    tree('trunk_a', F, 'trunk_a'), tree('trunk_b', F, 'trunk_b'), tree('trunk_c', F, 'trunk_c'),
    tree('fir_bark', F, 'bark', size=1024, q=82), tree('pine_bark', P, 'bark', size=1024, q=82),
    ground('litter', 'forest_leaves_04'), ground('mossy', 'forest_leaves_02'), ground('trail', 'mud_forest'), ground('shore', 'forest_ground_04'),
    model('rocks1', 'rock_moss_set_01', 'rough', 2048, 2048), model('rocks2', 'rock_moss_set_02', 'rough', 2048, 2048),
    model('stump1', 'tree_stump_01', 'arm', 2048, 1024), model('stump2', 'tree_stump_02', 'arm', 2048, 1024),
    model('log1', 'dead_tree_trunk', 'arm', 2048, 1024), model('log2', 'dead_tree_trunk_02', 'arm', 2048, 1024),
    model('roots_a', 'pine_roots_a', 'arm', 2048, 1024), model('roots_b', 'pine_roots_b', 'arm', 2048, 1024),
    model('branches', 'dry_branches_medium_01', 'arm', 1024, 1024),
    model('chair', 'painted_wooden_chair_01', 'arm', 1024, 1024, 84), model('gilt', 'ornate_mirror_01', 'arm', 1024, 1024, 84),
    ('planks', 'brown_planks_04', 'Diffuse', 'nor_gl', 'Rough', None, 2048, 1024, 82), surface('siding', 'old_planks_02'), surface('stonewall', 'mossy_stone_wall'),
    plant('fern', 'fern_02', 1024), plant('grass', 'grass_medium_01', 1024), plant('herb', 'shrub_04', 1024), plant('strand', 'moss_01', 512),
]
if __name__ == '__main__':
    want = sys.argv[3:]
    with ProcessPoolExecutor(4) as ex:
        if not want or 'sky' in want: print(ex.submit(sky, 0).result())
        for r in ex.map(job, [j for j in JOBS if not want or j[0] in want]): print(r, flush=True)
