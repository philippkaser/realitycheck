#!/usr/bin/env python3
"""Downloads every Poly Haven source the build scripts need (CC0, about 1.5 GB) and checks each file's md5.

    python scripts/fetch-assets.py <dir>

    <dir>/<asset>/<asset>.blend | .gltf    models, with their own files beside them
    <dir>/tex/<asset>_<Map>_<res>.jpg|png  textures and the sky
"""
import hashlib, json, os, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor

DIR = sys.argv[1]
API = 'https://api.polyhaven.com/files/'
BLEND = 'fir_tree_01 pine_tree_01 fir_sapling_medium fir_sapling pine_sapling_small fern_02 grass_medium_01 shrub_04 moss_01'.split()
GLTF = dict.fromkeys('rock_moss_set_01 rock_moss_set_02 tree_stump_01 tree_stump_02 dead_tree_trunk dead_tree_trunk_02 dry_branches_medium_01 pine_roots'.split(), '2k') | dict.fromkeys(['painted_wooden_chair_01', 'ornate_mirror_01'], '1k')
PBR, CUT = ['Diffuse', 'nor_gl', 'Rough', 'AO', 'Displacement'], ['Diffuse', 'nor_gl', 'Rough', 'Alpha']
part = lambda *names: [f'{n}_{m}' for n in names for m in ('diff', 'nor_gl', 'rough')]
TEX = dict.fromkeys(['forest_leaves_04', 'forest_leaves_02', 'mud_forest', 'forest_ground_04'], PBR) | dict.fromkeys(['old_planks_02', 'mossy_stone_wall', 'brown_planks_04'], PBR[:4]) | dict.fromkeys(['fern_02', 'grass_medium_01', 'shrub_04', 'moss_01'], CUT) | {
    'fir_tree_01': part('twig', 'trunk_a', 'trunk_b', 'trunk_c', 'bark') + ['twig_alpha', 'twig_mask'],
    'pine_tree_01': part('twig', 'bark') + ['twig_alpha', 'twig_mask'],
}


def get(url):
    for k in range(4):
        try: return urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'asset-build-script'}), timeout=120).read()
        except Exception as e: err = e
    raise err


def save(f, path):
    if not os.path.exists(path):
        data = get(f['url']); assert hashlib.md5(data).hexdigest() == f['md5'], path
        os.makedirs(os.path.dirname(path), exist_ok=True); open(path, 'wb').write(data)


def inside(base, rel):
    p = os.path.normpath(os.path.join(base, rel)); assert p.startswith(os.path.normpath(base) + os.sep), rel; return p


jobs = []
def model(name, kind, res):
    f = json.loads(get(API + name))[kind][res][kind]; base = f'{DIR}/{name}'
    jobs.append((f, f'{base}/{name}.{kind}'))
    if kind == 'gltf': jobs.extend((v, inside(base, k)) for k, v in f.get('include', {}).items())
def texture(name, maps):
    d = json.loads(get(API + name))
    for m in maps:
        q = d[m]['2k']; e = 'png' if m == 'Displacement' else 'jpg'; jobs.append((q[e], f'{DIR}/tex/{name}_{m}_2k.{e}'))
def sky(name):
    d = json.loads(get(API + name)); jobs.append((d['hdri']['2k']['hdr'], f'{DIR}/tex/{name}_2k.hdr')); jobs.append((d['tonemapped'], f'{DIR}/tex/{name}.jpg'))


with ThreadPoolExecutor(8) as ex:
    list(ex.map(lambda n: model(n, 'blend', '1k'), BLEND)); list(ex.map(lambda n: model(n, 'gltf', GLTF[n]), GLTF)); list(ex.map(lambda n: texture(n, TEX[n]), TEX)); sky('winter_lake_01')
    list(ex.map(lambda j: save(*j), jobs))
print(len(jobs), 'files in', DIR)
