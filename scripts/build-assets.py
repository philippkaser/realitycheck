#!/usr/bin/env python3
"""Rebuilds public/assets from the CC0 / MIT source packs.

    pip install pillow numpy scipy
    python3 scripts/build-assets.py <aframe-enviropacks dir> <ez-tree dir> [job ...]

Both arguments are unpacked npm tarballs (the folder that contains `package/`).
The rocks are one scan at three densities, made with gltfpack from asset/models/rock.glb:

    for s in 0.22:rock0 0.035:rock1 0.0055:rock2; do npx gltfpack -i rock.glb -o ${s#*:}.glb -si ${s%:*} -sa -noq; done

See public/CREDITS.md for where every source file comes from and its licence.
"""
import sys, os
from concurrent.futures import ProcessPoolExecutor
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage as nd

AF, EZ = (os.path.join(a, 'package') for a in sys.argv[1:3])
ENV = f'{AF}/asset'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'assets')
os.makedirs(OUT, exist_ok=True)
rng = np.random.default_rng(7)


def load(p, size=None, mode='RGB'):
    im = Image.open(p).convert(mode)
    if size: im = im.resize((size, size) if isinstance(size, int) else size, Image.LANCZOS)
    return np.asarray(im).astype(np.float32) / 255


def save(name, a, q=86, **kw):
    a = (np.clip(a, 0, 1) * 255 + .5).astype(np.uint8)
    Image.fromarray(a).save(f'{OUT}/{name}.webp', quality=q, method=6, **kw)
    print(f'{name:14s} {a.shape} {os.path.getsize(f"{OUT}/{name}.webp") // 1024} KB')


def lum(a): return a[..., :3] @ np.array([.2126, .7152, .0722], np.float32)
def smooth(a, b, x): t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)


def pack(name, color, normal, rough, ao=None, size=2048, ao_strength=.7):
    """<name>_c: albedo with cavity AO folded in. <name>_n: normal.xy + roughness."""
    c, n, r = load(color, size), load(normal, size), load(rough, size, 'L')
    if ao: c = c * (1 - ao_strength * (1 - load(ao, size, 'L')))[..., None]
    save(f'{name}_c', c, 84)
    save(f'{name}_n', np.dstack([n[..., 0], n[..., 1], r]), 88)


def normals(h, k):
    gx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * k
    gy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * k
    l = 1 / np.sqrt(gx * gx + gy * gy + 1)
    return np.dstack([-gx * l * .5 + .5, gy * l * .5 + .5])


# --- leaf litter: a photographed forest floor, unprojected from an 8K panorama --------------
def unproject(cx, cz, metres, n, eye=1.6):
    pano = np.asarray(Image.open(f'{ENV}/backstops/autumn_hockey.jpg').convert('RGB')).astype(np.float32) / 255
    H, W, _ = pano.shape
    t = (np.arange(n) + .5) / n * metres - metres / 2
    X, Z = np.meshgrid(t + cx, t + cz)
    el, az = np.arctan2(-eye, np.hypot(X, Z)), np.arctan2(X, -Z)
    u, v = ((az / (2 * np.pi) + .5) % 1) * W - .5, (.5 - el / np.pi) * H - .5
    return np.stack([nd.map_coordinates(pano[..., c], [v, u], order=1, mode='grid-wrap') for c in range(3)], -1)


def tileable(p):
    """Hide each axis' seam under a half-tile-shifted copy, cutting along leaf edges."""
    n = p.shape[0]
    low = nd.gaussian_filter(p[::8, ::8], (n / 56, n / 56, 0), mode='reflect').repeat(8, 0).repeat(8, 1)
    p = p * (.35 + .65 * p.mean((0, 1)) / low)
    t = np.abs((np.arange(n) + .5) / n * 2 - 1)
    for axis in (0, 1):
        rolled = np.roll(p, n // 2, axis)
        wob = nd.gaussian_filter(rng.standard_normal((n // 8, n // 8)), n / 720, mode='wrap').repeat(8, 0).repeat(8, 1)
        bias = lum(nd.uniform_filter(p - rolled, (13, 13, 0), mode='nearest'))
        edge = t[:, None] if axis == 0 else t[None, :]
        m = 1 - smooth(.76, .80, edge + wob / wob.std() * .03 - bias * .3)
        m = (nd.uniform_filter(m, 3, mode='nearest') * smooth(1, .94, edge))[..., None]
        p = p * m + rolled * (1 - m)
    return np.clip(p, 0, 1)


def litter(name, cx, cz):
    c = tileable(unproject(cx, cz, 2.6, 2048))
    l = lum(c); l = l / l.mean()
    h = nd.gaussian_filter(l, 2, mode='wrap') * .6 + nd.gaussian_filter(l, 7, mode='wrap') * 1.6
    save(f'{name}_c', np.clip(c * 1.12, 0, 1), 86)
    save(f'{name}_n', np.dstack([normals(h, 2.2), np.clip(.62 + .2 * (l - 1), .45, .9)]), 86)


# --- scanned PBR sets ------------------------------------------------------------------------
P = lambda n, k: f'{ENV}/{n}_2k_jpg/{n}_{k}_2k.jpg'
B = lambda n, k: f'{EZ}/src/lib/assets/bark/{n}_{k}_1k.jpg'


def scan(name, src, size=2048, ao='ao'): pack(name, P(src, 'diff'), P(src, 'nor'), P(src, 'rough'), P(src, ao), size)
def bark(n): pack(f'{n}bark', B(n, 'color'), B(n, 'normal'), B(n, 'roughness'), B(n, 'ao'), 1024)


# --- foliage cards: colour is bled into the transparent area so mips never go grey -----------
def bleed(rgba, bg=None):
    a = rgba[..., 3]
    idx = nd.distance_transform_edt(a < .6, return_distances=False, return_indices=True)
    rgb = rgba[..., :3][idx[0], idx[1]]
    mean = (rgba[..., :3] * a[..., None]).sum((0, 1)) / a.sum() if bg is None else np.array(bg)
    far = smooth(4, 60, nd.distance_transform_edt(a < .3))[..., None]
    return np.dstack([rgb * (1 - far) + mean * far, a])


def save_rgba(name, a, q=88): save(name, a, q, exact=True, alpha_quality=95)


def hue_shift(rgb, target, keep):
    l = lum(rgb)[..., None]
    return np.clip(l / max(l.mean(), 1e-3) * np.array(target) * (1 - keep) + rgb * keep, 0, 1)


def twig(k): return load(f'{EZ}/src/lib/assets/leaves/{k}_color.png', 1024, 'RGBA')


def leaves_aspen(): save_rgba('leaf_aspen', bleed(twig('aspen')))
def leaves_pine(): t = twig('pine'); save_rgba('leaf_pine', bleed(np.dstack([t[..., :3] * [.80, .86, .92], t[..., 3]])))
def leaves_ash(): t = twig('ash'); save_rgba('leaf_ash', bleed(np.dstack([hue_shift(t[..., :3], (.36, .36, .07), .45), t[..., 3]])))


def leaves_oak():  # late October: russet, with some green-gold surviving
    oak = twig('oak'); m = nd.gaussian_filter(rng.standard_normal((1024, 1024)), 40); m = smooth(-1, 1.2, m / m.std())[..., None]
    rus = hue_shift(oak[..., :3], (.46, .235, .075), .12); yel = hue_shift(oak[..., :3], (.52, .36, .09), .25)
    save_rgba('leaf_oak', bleed(np.dstack([rus * m + yel * (1 - m), oak[..., 3]])))


# single fallen leaves, traced by hand on the aspen scan
OUTLINES = [
    [(338, 517), (350, 493), (372, 476), (400, 469), (430, 470), (441, 485), (437, 505), (421, 518), (408, 533), (397, 526), (370, 528), (343, 527)],
    [(673, 440), (676, 424), (695, 414), (716, 418), (737, 431), (754, 455), (759, 472), (746, 493), (720, 502), (700, 494), (682, 471)],
    [(573, 738), (580, 707), (600, 690), (626, 688), (647, 707), (662, 727), (672, 740), (651, 761), (641, 779), (615, 787), (596, 773), (581, 756)],
    [(512, 650), (524, 624), (550, 611), (586, 610), (612, 624), (617, 640), (601, 661), (581, 676), (565, 692), (551, 682), (526, 676)],
    [(650, 345), (656, 324), (676, 313), (691, 324), (707, 341), (709, 358), (693, 376), (671, 378), (654, 363)],
    [(690, 395), (704, 374), (725, 371), (746, 379), (759, 399), (764, 426), (740, 422), (714, 420), (699, 409)],
    [(372, 320), (378, 294), (391, 278), (420, 276), (441, 286), (450, 305), (442, 331), (421, 346), (410, 369), (397, 353), (380, 341)],
    [(376, 165), (380, 144), (399, 130), (421, 123), (434, 139), (443, 155), (431, 176), (410, 187), (389, 186)],
]
TINTS = [None, (.50, .27, .08), (.42, .20, .06), (.62, .42, .09), None, (.33, .16, .07), (.56, .33, .08), (.40, .30, .09)]


def leaves_fallen():
    a = twig('aspen'); sheet = np.zeros((512, 1024, 4), np.float32)
    for i, poly in enumerate(OUTLINES):
        m = Image.new('L', (1024, 1024)); ImageDraw.Draw(m).polygon(poly, fill=255)
        m = np.asarray(m.filter(ImageFilter.GaussianBlur(2))).astype(np.float32) / 255
        xs, ys = np.array(poly).T; x0, x1, y0, y1 = xs.min() - 6, xs.max() + 6, ys.min() - 6, ys.max() + 6
        crop = a[y0:y1, x0:x1].copy(); crop[..., 3] *= smooth(.3, .7, m[y0:y1, x0:x1])
        crop = np.clip(bleed(crop), 0, 1)
        if TINTS[i]: crop[..., :3] = hue_shift(crop[..., :3], TINTS[i], .3)
        im = Image.fromarray((crop * 255).astype(np.uint8)); s = 240 / max(im.size)
        im = np.asarray(im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)).astype(np.float32) / 255
        cell = np.zeros((256, 256, 4), np.float32); oy, ox = (256 - im.shape[0]) // 2, (256 - im.shape[1]) // 2
        cell[oy:oy + im.shape[0], ox:ox + im.shape[1]] = im
        sheet[(i // 4) * 256:(i // 4 + 1) * 256, (i % 4) * 256:(i % 4 + 1) * 256] = bleed(cell)
    save_rgba('leaf_fallen', sheet)


# --- bracken frond, drawn (no scan available), 4x supersampled --------------------------------
def fern():
    S = 4; W, H = 512 * S, 1024 * S
    col, al = Image.new('RGB', (W, H), (84, 74, 30)), Image.new('L', (W, H), 0)
    dc, da = ImageDraw.Draw(col), ImageDraw.Draw(al)
    rach = lambda t: (W / 2 + np.sin(t * 2.4) * 16 * S, H * (.985 - .965 * t))
    ink = lambda c: tuple(np.clip(c, 0, 255).astype(int))
    g, y_, b = np.array([62, 78, 26.]), np.array([128, 104, 36.]), np.array([98, 60, 28.])
    N = 23
    for k in range(N, -1, -1):
        t = .13 + .86 * (k / N) ** .9
        base = 240 * S * np.sin(np.pi * min(1, (1 - t) * .60 + .03)) ** .9
        for side in (-1, 1):
            L_ = base * rng.uniform(.88, 1.06); x0, y0 = rach(min(1, t + (.008 if side > 0 else 0)))
            droop, up, age = rng.uniform(.08, .26), .30 + .42 * t + rng.uniform(-.08, .08), np.clip(rng.normal(.32, .22), 0, 1)
            at = lambda s: (x0 + side * L_ * s * np.cos(up), y0 - L_ * s * np.sin(up) + L_ * droop * s * s)
            m = max(6, int(L_ / (13.5 * S)))
            for j in range(m, -1, -1):
                s = (j + .4) / (m + .4); px, py = at(s)
                r = (L_ * .150 * (1 - s) ** .8 + 3 * S) * rng.uniform(.85, 1.1)
                tip = np.clip(age * .8 + s * .45 + rng.uniform(-.08, .08), 0, 1)
                c = g + (y_ - g) * smooth(.15, .7, tip); c = c + (b - c) * smooth(.7, 1.1, tip)
                for d in (-1, 1):
                    a0 = -(up - 2 * droop * s) * .8 + d * rng.uniform(.98, 1.22); dx, dy = np.cos(a0) * side, np.sin(a0)
                    nx, ny = -dy, dx; w = r * .235 + .8 * S; q = []
                    for u, ww in ((0, .5), (.2, 1), (.55, .95), (.82, .6), (1, 0), (.82, -.6), (.55, -.95), (.2, -1), (0, -.5)):
                        q.append((px + dx * r * u + nx * w * ww, py + dy * r * u + ny * w * ww))
                    shade = rng.uniform(.93, 1.05) * (1.05 if d < 0 else .93)
                    dc.polygon(q, fill=ink(c * shade)); da.polygon(q, fill=255)
                    dc.polygon(q[:5] + [q[0]], fill=ink(c * shade * 1.07))
                    dc.line([(px, py), (px + dx * r * .9, py + dy * r * .9)], fill=ink(c * shade * .80), width=S)
            e = [at(s) for s in np.linspace(0, 1, 14)]
            dc.line(e, fill=(100, 84, 42), width=int(2.6 * S)); da.line(e, fill=255, width=int(2.4 * S))
    for i in range(60):
        p, q = rach(i / 60), rach((i + 1) / 60); w = int((8 - 6 * i / 60) * S)
        dc.line([p, q], fill=(106, 80, 46), width=w); da.line([p, q], fill=255, width=w)
    fr = np.dstack([np.asarray(col), np.asarray(al)]).astype(np.float32) / 255
    fr = fr.reshape(H // S, S, W // S, S, 4); aw = fr[..., 3:4]
    rgb = (fr[..., :3] * aw).sum((1, 3)) / np.maximum(aw.sum((1, 3)), 1e-4)
    lo = nd.gaussian_filter(rng.standard_normal((H // S, W // S)), 30); lo = 1 + lo / lo.std() * .07
    save_rgba('fern', bleed(np.dstack([rgb * lo[..., None], aw.mean((1, 3))[..., 0]])))


# --- sky: 8K LDR detail + low-res HDR for the clipped part ------------------------------------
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


def sky():
    hdr = read_hdr(f'{ENV}/hdris/winter_lake_01_2k.hdr')
    ldr = Image.open(f'{ENV}/backstops/winter_lake_01.jpg').convert('RGB')
    lo = (np.asarray(ldr.resize((2048, 1024), Image.BOX)) / 255.) ** 2.2
    ok = (lo.max(-1) < .8) & (lo.min(-1) > .05); ok[512:] = False
    print('sky ldr/hdr ratio', np.median(lo[ok] / hdr[ok], 0), 'spread', np.std(np.log(lo[ok] / hdr[ok])))
    up = np.asarray(ldr.crop((0, 0, 8192, 2048)).resize((6144, 1536), Image.LANCZOS)) / 255.
    save('sky', up, 90)
    # gain map: sqrt-encoded HDR/LDR ratio, range 0..16
    g = hdr[:512] / np.maximum(lo[:512], .02)
    g = nd.gaussian_filter(g, (2, 2, 0), mode=('nearest', 'wrap', 'nearest')).reshape(128, 4, 512, 4, 3).mean((1, 3))
    print('gain max', g.max((0, 1)), 'median', np.median(g, (0, 1)))
    Image.fromarray((np.sqrt(np.clip(g / 32, 0, 1)) * 255 + .5).astype(np.uint8)).save(f'{OUT}/sky_gain.png')


JOBS = {
    'litter': (litter, 'litter', -.8, -1.45), 'maple': (litter, 'maple', .95, 1.55),
    'needles': (scan, 'needles', 'forrest_ground_03', 2048, 'AO'), 'moss': (scan, 'moss', 'aerial_grass_rock'),
    'rock': (scan, 'rock', 'mossy_rock'), 'oakbark': (scan, 'oakbark', 'bark_brown_02', 1024), 'planks': (scan, 'planks', 'brown_planks_04'),
    'birch': (bark, 'birch'), 'pine': (bark, 'pine'),
    'aspen': (leaves_aspen,), 'pineleaf': (leaves_pine,), 'ash': (leaves_ash,), 'oak': (leaves_oak,), 'fallen': (leaves_fallen,),
    'fern': (fern,), 'sky': (sky,),
}


def run(k):
    global rng
    rng = np.random.default_rng(7)  # per job, so the result does not depend on which worker ran what before
    f, *a = JOBS[k]; f(*a)


if __name__ == '__main__':
    with ProcessPoolExecutor(4) as ex: list(ex.map(run, sys.argv[3:] or JOBS))
