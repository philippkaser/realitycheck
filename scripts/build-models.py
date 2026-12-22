#!/usr/bin/env python3
"""Turns Poly Haven source models into the light, wind-ready meshes the game loads.

    pip install bpy numpy scipy meshoptimizer        (Python 3.13)
    python scripts/build-models.py <dir> [group ...]      <dir> is what fetch-assets.py filled

Writes public/assets/<group>.bin: a JSON header followed by meshopt-compressed vertex and index streams.
Nothing is invented here: every shape comes from the scans. What changes is how many triangles describe it.

  * trunks, branches, rocks and stumps are simplified with their UVs and normals respected
  * a modelled needle (8 triangles) becomes a tapered ribbon (2) with the same axis, width and texture
  * distant versions keep a random share of needles or twigs and widen those, so a crown never thins out
Per-vertex colour carries what the shaders need: (flex, wind phase, occlusion inside the crown, flutter).
"""
import json, os, re, struct, sys
import numpy as np
from scipy.ndimage import gaussian_filter, map_coordinates
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
import meshoptimizer as mo

SRC = sys.argv[1] if len(sys.argv) > 1 else '.'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'assets')
norm = lambda v: v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


class Mesh:
    """Triangles over unified (position, normal, uv) vertices; `isl` labels loose parts."""
    def __init__(s, p, n, uv, t, c=None):
        s.p, s.n, s.uv, s.t = p.astype(np.float32), n.astype(np.float32), uv.astype(np.float32), t.astype(np.int64)
        s.c = np.zeros((len(p), 4), np.float32) if c is None else c

    def pick(s, tri):
        used, inv = np.unique(s.t[tri], return_inverse=True)
        return Mesh(s.p[used], s.n[used], s.uv[used], inv.reshape(-1, 3), s.c[used])

    def islands(s):
        """label per vertex; vertices split only by UV or normal still count as joined"""
        _, w = np.unique(np.round(s.p * 2e4).astype(np.int64), axis=0, return_inverse=True)
        w = w.ravel(); v = w[s.t]; N = w.max() + 1
        g = coo_matrix((np.ones(len(v) * 2), (np.r_[v[:, 0], v[:, 1]], np.r_[v[:, 1], v[:, 2]])), (N, N))
        return np.unique(connected_components(g, directed=False)[1][w], return_inverse=True)[1].ravel()


def join(*ms):
    ms = [m for m in ms if m is not None and len(m.t)]
    off = np.cumsum([0] + [len(m.p) for m in ms])
    return Mesh(*[np.concatenate([getattr(m, k) for m in ms]) for k in ('p', 'n', 'uv')], np.concatenate([m.t + o for m, o in zip(ms, off)]), np.concatenate([m.c for m in ms]))


# --- reading ---------------------------------------------------------------------------------------------------------
def unify(p, n, uv, t, w=None):
    w = np.zeros(len(p), np.float32) if w is None else w
    key = np.concatenate([np.round(p * 2e4), np.round(n * 40), np.round(uv * 8192), np.round(w[:, None] * 16)], 1).astype(np.int64)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    t = inv.ravel()[t]
    t = t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 0] != t[:, 2])]
    return Mesh(p[first], n[first], uv[first], t, np.stack([w[first] * 0, w[first] * 0, w[first] * 0, w[first]], 1).astype(np.float32))


_open = [None]
def blend(asset, name):
    """{material: Mesh} for one object of a .blend, y up, at its own origin"""
    import bpy
    if _open[0] != asset:
        bpy.ops.wm.open_mainfile(filepath=f'{SRC}/{asset}/{asset}.blend'); _open[0] = asset
    o = bpy.data.objects[name]; me = o.data; L = len(me.loops)
    get = lambda c, k, d, w=1: (lambda a: (c.foreach_get(k, a), a)[1])(np.empty(len(c) * w, d))
    co = get(me.vertices, 'co', np.float32, 3).reshape(-1, 3); lv = get(me.loops, 'vertex_index', np.int32)
    n = get(me.corner_normals, 'vector', np.float32, 3).reshape(-1, 3)
    me.calc_loop_triangles(); t = get(me.loop_triangles, 'loops', np.int32, 3).reshape(-1, 3); m = get(me.loop_triangles, 'material_index', np.int32)
    if me.uv_layers: uv = get(me.uv_layers[0].uv, 'vector', np.float32, 2).reshape(-1, 2)
    else: uv = get(me.attributes['UVMap'].data, 'vector', np.float32, 3).reshape(-1, 3)[:, :2]
    w = np.zeros(L, np.float32)
    if 'Col' in me.attributes: # where a trunk scan hands over to tiling bark
        a = me.attributes['Col']; w = get(a.data, 'color', np.float32, 4).reshape(-1, 4)[:, 0]
        if a.domain == 'POINT': w = w[lv]
    M = np.array(o.matrix_world)[:3, :3]; y = lambda a: np.stack([a[:, 0], a[:, 2], -a[:, 1]], 1)
    full = lambda tri: (lambda u, i: unify(y(co[lv[u]] @ M.T), norm(y(n[u] @ M.T)), uv[u], i.reshape(-1, 3), w[u]))(*np.unique(tri, return_inverse=True))
    return {me.materials[k].name.replace(asset + '_', ''): full(t[m == k]) for k in np.unique(m) if (m == k).any()}


def gltf(asset, name):
    g = json.load(open(f'{SRC}/{asset}/{asset}.gltf')); buf = [open(f'{SRC}/{asset}/{b["uri"]}', 'rb').read() for b in g['buffers']]
    def acc(i):
        a = g['accessors'][i]; v = g['bufferViews'][a['bufferView']]; w = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']]
        d = {5123: np.uint16, 5125: np.uint32, 5126: np.float32, 5121: np.uint8}[a['componentType']]
        return np.frombuffer(buf[v['buffer']], d, a['count'] * w, v.get('byteOffset', 0) + a.get('byteOffset', 0)).reshape(-1, w)
    out = []
    for nd in g['nodes']:
        if nd.get('name') != name: continue
        for q in g['meshes'][nd['mesh']]['primitives']:
            A = q['attributes']; uv = acc(A['TEXCOORD_0']) * [1, -1] + [0, 1]
            out.append(unify(acc(A['POSITION']), acc(A['NORMAL']), uv, acc(q['indices']).reshape(-1, 3).astype(np.int64)))
    return join(*out)


def _simplify(out, i, p, a, w, target, err, prune):
    """meshopt_simplifyWithAttributes; the Python wrapper forgets to declare its float argument"""
    import ctypes as C
    from meshoptimizer.simplifier import lib
    f = lib.meshopt_simplifyWithAttributes; f.restype = C.c_size_t; z = C.c_size_t
    ptr = lambda x, t: np.ascontiguousarray(x).ctypes.data_as(C.POINTER(t))
    p, a = np.ascontiguousarray(p, np.float32), np.ascontiguousarray(a, np.float32)
    return f(ptr(out, C.c_uint), ptr(i, C.c_uint), z(len(i)), ptr(p, C.c_float), z(len(p)), z(12), ptr(a, C.c_float), z(a.shape[1] * 4), ptr(w, C.c_float), z(len(w)), None, z(target), C.c_float(err), C.c_uint(mo.SIMPLIFY_PRUNE if prune else 0), None)


# --- reducing --------------------------------------------------------------------------------------------------------
def simplify(m, tris, err=0.2, uvw=0.6, nw=0.35, prune=False):
    if len(m.t) <= tris: return m
    size = float(np.ptp(m.p, axis=0).max())
    i = m.t.astype(np.uint32).ravel().copy(); out = np.zeros_like(i)
    a = np.concatenate([m.n, m.uv], 1).astype(np.float32).copy()
    k = _simplify(out, i, m.p, a, np.array([nw] * 3 + [uvw] * 2, np.float32), int(tris) * 3, err / max(size, 1), prune)
    if k > tris * 3 * 1.35: # attribute seams can stop it early; let position decide
        k = mo.simplify(out, i, m.p.copy(), target_index_count=int(tris) * 3, target_error=1.0, options=mo.SIMPLIFY_PRUNE if prune else 0)
    t = out[:k].reshape(-1, 3).astype(np.int64)
    u, inv = np.unique(t, return_inverse=True)
    return Mesh(m.p[u], m.n[u], m.uv[u], inv.reshape(-1, 3), m.c[u])


def axes(m, lab):
    """principal frame of every island: centre, axis, width direction, normal, half extents"""
    K = lab.max() + 1; cnt = np.bincount(lab, minlength=K)[:, None]
    mean = lambda a: np.stack([np.bincount(lab, a[:, i], K) for i in range(a.shape[1])], 1) / cnt
    c = mean(m.p); d = (m.p - c[lab]).astype(np.float64)
    w, e = np.linalg.eigh(mean((d[:, :, None] * d[:, None, :]).reshape(-1, 9)).reshape(-1, 3, 3))
    e1, e2, e3 = e[:, :, 2], e[:, :, 1], e[:, :, 0]
    ext = lambda ax: (lambda s: (np.minimum.reduceat(s[o], st), np.maximum.reduceat(s[o], st)))((d * ax[lab]).sum(1))
    o = np.argsort(lab, kind='stable'); st = np.r_[0, np.cumsum(cnt.ravel())[:-1]]
    return c, e1, e2, e3, ext(e1), ext(e2), d


def ribbons(m, keep=1.0, widen=1.0, seed=1):
    """every loose needle -> one tapered quad with the same axis, width and texture gradient"""
    lab = m.islands(); K = lab.max() + 1; c, e1, e2, e3, (t0, t1), (s0, s1), d = axes(m, lab)
    # affine map from (along, across) to uv, per needle
    X = np.stack([np.ones(len(d)), (d * e1[lab]).sum(1), (d * e2[lab]).sum(1)], 1)
    S = lambda a: np.bincount(lab, a, K)
    A = np.stack([S(X[:, i] * X[:, j]) for i in range(3) for j in range(3)], 1).reshape(-1, 3, 3) + np.eye(3) * 1e-9
    B = np.stack([S(X[:, i] * m.uv[:, j]) for i in range(3) for j in range(2)], 1).reshape(-1, 3, 2)
    W = np.linalg.solve(A, B)
    sel = np.random.default_rng(seed).random(K) < keep; idx = np.flatnonzero(sel); k = len(idx)
    c, e1, e2, e3, W = c[idx], e1[idx], e2[idx], e3[idx], W[idx]; t0, t1 = t0[idx], t1[idx]; hw = np.maximum((s1 - s0)[idx] / 2, 4e-4)
    # needles taper towards the end furthest from the stem: the end whose texture is nearer the tip has the larger v
    flip = (W[:, 1, 1] < 0); e1 = np.where(flip[:, None], -e1, e1); t0, t1 = np.where(flip, -t1, t0), np.where(flip, -t0, t1); W[:, 1] = np.where(flip[:, None], -W[:, 1], W[:, 1])
    P, N, U = [], [], []
    for t, s, taper in ((t0, -1, 1), (t0, 1, 1), (t1, 1, .3), (t1, -1, .3)):
        w = hw * s * taper
        P.append(c + e1 * t[:, None] + e2 * (w * widen)[:, None])
        N.append(norm(e3 * np.where(e3[:, 1:2] < 0, -1, 1) + e2 * s * .55))
        U.append(W[:, 0] + W[:, 1] * t[:, None] + W[:, 2] * w[:, None])
    v = np.arange(k * 4).reshape(4, k).T
    return Mesh(np.concatenate(P), np.concatenate(N), np.concatenate(U), np.concatenate([v[:, [0, 1, 2]], v[:, [0, 2, 3]]]))


def thin(m, keep, grow, seed=2, across=False):
    """keep a random share of loose parts and enlarge them, so covered area stays the same"""
    lab = m.islands(); K = lab.max() + 1; sel = np.random.default_rng(seed).random(K) < keep
    r = m.pick(sel[lab[m.t[:, 0]]]); lab = r.islands(); c, e1, *_ , d = axes(r, lab)
    if across: a = (d * e1[lab]).sum(1, keepdims=True) * e1[lab]; r.p = (c[lab] + a + (d - a) * grow).astype(np.float32)
    else: r.p = (c[lab] + d * grow).astype(np.float32)
    return r


# --- light and wind --------------------------------------------------------------------------------------------------
class Crown:
    """Leaf area on a coarse grid. Gives each vertex its share of open sky, and which way the crown's surface faces."""
    def __init__(s, leaf, cover, cell):
        a, b, c = (leaf.p[leaf.t[:, i]] for i in range(3)); area = np.linalg.norm(np.cross(b - a, c - a), axis=1) / 2 * cover
        s.cell = cell; s.lo = leaf.p.min(0) - cell * 4; dim = np.ceil((leaf.p.max(0) + cell * 4 - s.lo) / cell).astype(int)
        q = ((a + b + c) / 3 - s.lo) / cell; g = np.zeros(dim)
        np.add.at(g, tuple(np.clip(q.astype(int), 0, dim - 1).T), area)
        g = gaussian_filter(g / cell ** 3, .7) # m2 of leaf per m3
        s.g = g; sm = gaussian_filter(g, 2.2); s.grad = [-x for x in np.gradient(sm)]
        rng = np.random.default_rng(3); th = np.arccos(1 - rng.random(28) * 1.15); ph = np.arange(28) * 2.39996
        dirs = np.stack([np.sin(th) * np.cos(ph), np.cos(th), np.sin(th) * np.sin(ph)], 1); w = np.maximum(dirs[:, 1], .0) + .25
        idx = np.stack(np.meshgrid(*[np.arange(n) for n in dim], indexing='ij'), 0).astype(float); s.sky = np.zeros(dim)
        for dr, wt in zip(dirs, w / w.sum()):
            od = sum(map_coordinates(g, idx + (dr * (k + .9))[:, None, None, None], order=1, mode='constant') for k in range(12)) * cell
            s.sky += wt * np.exp(-od * .5)
    def at(s, f, p): return map_coordinates(f, ((p - s.lo) / s.cell - .5).T, order=1, mode='nearest')
    def light(s, p): return s.at(s.sky, p)
    def out(s, p): return norm(np.stack([s.at(f, p) for f in s.grad], 1) + 1e-7)


FLEX = 1.6
def dress(m, crown, H, leafy, soft, base=0.0):
    r = np.hypot(m.p[:, 0], m.p[:, 2]); h = np.clip(m.p[:, 1] / H, 0, 1)
    flex = h ** 1.8 + (.055 * r * (.4 + h) + base if leafy is not None else 0)
    phase = np.arctan2(m.p[:, 2], m.p[:, 0]) * 2 + m.p[:, 1] * 1.3
    ao = crown.light(m.p) if crown else np.ones(len(m.p))
    m.c = np.stack([np.clip(flex / FLEX, 0, 1), (phase / 6.2832) % 1, np.clip(ao, 0, 1), m.c[:, 3] if leafy is None else np.full(len(m.p), leafy)], 1).astype(np.float32)
    if soft and crown: # light a crown as a volume, not as thousands of flat cards
        o = crown.out(m.p); n = m.n * np.sign((m.n * o).sum(1, keepdims=True) + 1e-6); m.n = norm(n * (1 - soft) + o * soft).astype(np.float32)
    return m


# --- writing ---------------------------------------------------------------------------------------------------------
class Pack:
    def __init__(s, group): s.group, s.head, s.data = group, {}, b''
    def add(s, name, m):
        # order for the vertex cache, then the fetch
        i = m.t.astype(np.uint32).ravel().copy(); V = len(m.p); o = np.zeros_like(i); mo.optimize_vertex_cache(o, i, len(i), V)
        first = np.full(V, -1, np.int64); u, ix = np.unique(o, return_index=True); order = u[np.argsort(ix)]; first[order] = np.arange(len(order)); o = first[o].astype(np.uint32)
        p, n, uv, c = m.p[order], m.n[order], m.uv[order], m.c[order]; V = len(p)
        lo = p.min(0); k = max(float(np.ptp(p, axis=0).max()), 1e-6) / 65535; ul = uv.min(0); uk = max(float(np.ptp(uv, axis=0).max()), 1e-6) / 65535
        v = np.zeros(V, np.dtype([('p', '<u2', 4), ('uv', '<u2', 2), ('n', 'i1', 4), ('c', 'u1', 4)]))
        v['p'][:, :3] = np.round((p - lo) / k); v['uv'] = np.round((uv - ul) / uk); v['n'][:, :3] = np.round(norm(n) * 127); v['c'] = np.round(c * 255)
        raw = np.frombuffer(v.tobytes(), np.uint8).reshape(V, 20).copy()
        ve = bytes(mo.encode_vertex_buffer(raw, V, 20)); ie = bytes(mo.encode_index_buffer(o, len(o), V))
        s.head[name] = dict(v=V, i=len(o), vo=len(s.data), vl=len(ve), io=len(s.data) + len(ve), il=len(ie), lo=[round(float(x), 5) for x in lo], k=k, ul=[round(float(x), 6) for x in ul], uk=uk)
        s.data += ve + ie
        print(f'  {s.group:12s} {name:22s} {V:7d} v {len(o) // 3:7d} t {(len(ve) + len(ie)) // 1024:5d} KB', flush=True)
    def write(s):
        h = json.dumps(s.head, separators=(',', ':')).encode(); h += b' ' * (-len(h) % 4)
        open(f'{OUT}/{s.group}.bin', 'wb').write(struct.pack('<I', len(h)) + h + s.data); print(f'{s.group}.bin {(len(h) + len(s.data)) // 1024} KB')


def tree(pk, asset, v, trunk, cones=False):
    """Three complete trees from one scan: near, middle, far."""
    A = blend(asset, f'{asset}_{v}_LOD{2 if cones else 1}'); B = blend(asset, f'{asset}_{v}_LOD2')
    def split(t): # pine cones share the twig material
        if not cones: return t, None
        lab = t.islands(); big = np.bincount(lab[t.t[:, 0]]) > 100; w = big[lab[t.t[:, 0]]]; return t.pick(~w), t.pick(w)
    (la, ca), (lb, _) = split(A['twig']), split(B['twig'])
    cr = Crown(la, .42, .3); H = float(la.p[:, 1].max())
    dead = A.get('dead_branches')
    def put(l, tr, br, dd, leaf, cone):
        pk.add(f'{v}{l}_trunk', dress(simplify(A[trunk], tr), cr, H, None, 0))
        w = [simplify(A['bark'], br, prune=l > 0)] + ([simplify(dead, dd, prune=True)] if dd else [])
        pk.add(f'{v}{l}_wood', dress(join(*w), cr, H, 0.0, 0))
        pk.add(f'{v}{l}_leaf', dress(join(leaf, cone), cr, H, .6, .5, .06))
    put(0, 14000, 11000, 2600, la, simplify(thin(ca, .8, 1), ca.t.shape[0] * .10) if cones else None)
    put(1, 3000, 3600, 700, thin(lb, .46, 1.42) if cones else lb, simplify(thin(ca, .4, 1.15), ca.t.shape[0] * .014) if cones else None)
    put(2, 420, 900, 0, thin(lb, .2 if cones else .34, 1.95 if cones else 1.55), None)


def needled(pk, name, parts, leaf, wood, levels, cell):
    """Saplings: real needles close up, fewer and broader ones further away."""
    lab = parts[leaf].islands(); n = np.bincount(lab[parts[leaf].t[:, 0]]); big = n > 30; w = big[lab[parts[leaf].t[:, 0]]]
    needles, stems = parts[leaf].pick(~w), parts[leaf].pick(w)
    base = join(*[parts[k] for k in wood if k in parts]); cr = Crown(needles, .5, cell); H = float(needles.p[:, 1].max())
    for l, (keep, wide, st, wd) in enumerate(levels):
        pk.add(f'{name}{l}_leaf', dress(join(ribbons(needles, keep, wide), simplify(stems, st, prune=True)), cr, H, .35, .3, .02))
        pk.add(f'{name}{l}_wood', dress(simplify(base, wd), cr, H, None, 0))


def solid(pk, name, m, *tris):
    for l, t in enumerate(tris): pk.add(f'{name}{l}', dress(simplify(m, t), None, 1, None, 0))


def firs():
    pk = Pack('fir')
    for v, t in (('a', 'trunk_a'), ('b', 'trunk_b'), ('c', 'trunk_c')): tree(pk, 'fir_tree_01', v, t)
    pk.write()
def pines():
    pk = Pack('pine')
    for v, t in (('a', 'trunk_a'), ('b', 'trunk_b'), ('c', 'trunk_c')): tree(pk, 'pine_tree_01', v, t, True)
    t = blend('pine_tree_01', 'pine_tree_01_c_LOD1')['twig']; lab = t.islands(); cnt = np.bincount(lab[t.t[:, 0]])
    for i, k in enumerate(np.flatnonzero(cnt > 120)[[0, 9, 23]]): # cones, laid on their sides
        m = simplify(t.pick(lab[t.t[:, 0]] == k), 170); m.p -= m.p.mean(0); e = np.linalg.svd(m.p, full_matrices=False)[2]
        if np.linalg.det(e) < 0: e[2] *= -1
        m.p, m.n = m.p @ e.T, m.n @ e.T; m.p[:, 1] -= m.p[:, 1].min() * .7; pk.add(f'cone_{i}', dress(m, None, 1, 0, 0))
    pk.write()
def young():
    pk = Pack('young'); a = 'fir_sapling_medium'
    for v in 'abc':
        P = blend(a, f'{a}_{v}_LOD0'); needled(pk, f'm{v}', P, 'twigs', ('branches', 'branches_dead'), [(.75, 1.25, 9000, 2600)], .16)
        C = blend(a, f'{a}_{v}_LOD1'); cr = Crown(C['twigs'], .42, .2); H = float(C['twigs'].p[:, 1].max())
        for l, (leaf, wd) in enumerate(((C['twigs'], 2600), (thin(blend(a, f'{a}_{v}_LOD2')['twigs'], .45, 1.4), 400)), 1):
            pk.add(f'm{v}{l}_leaf', dress(leaf, cr, H, .6, .5, .05)); pk.add(f'm{v}{l}_wood', dress(simplify(join(C['branches'], C['branches_dead']), wd), cr, H, None, 0))
    pk.write()
def small():
    pk = Pack('small')
    for v in 'abc':
        a = 'fir_sapling'; needled(pk, f'fir_{v}', blend(a, f'{a}_{v}'), 'twigs', ('branches',), [(.8, 1.15, 7000, 400), (.4, 1.9, 1500, 160), (.12, 4.2, 200, 40)], .07)
    for v in 'abc':
        a = 'pine_sapling_small'; P = blend(a, f'{a}_{v}'); lab = P['twig'].islands(); w = (np.bincount(lab[P['twig'].t[:, 0]]) > 60)[lab[P['twig'].t[:, 0]]]
        nd, st = P['twig'].pick(~w), P['twig'].pick(w); cr = Crown(nd, .5, .07); H = float(nd.p[:, 1].max())
        for l, (k, g, sz) in enumerate(((.8, 1.15, 5000), (.4, 1.8, 1000), (.12, 3.8, 200))):
            r = ribbons(nd, k, g); pk.add(f'pine_{v}{l}_leaf', dress(join(r, simplify(st, sz, prune=True)), cr, H, .35, .3, .02)); pk.add(f'pine_{v}{l}_wood', dress(simplify(P['bark'], (400, 160, 40)[l]), cr, H, None, 0))
    pk.write()
def floor():
    pk = Pack('floor')
    for v in 'abcd':
        m = blend('fern_02', f'fern_02_{v}'); m = next(iter(m.values())); cr = Crown(m, .6, .09)
        for l, t in enumerate((9999, 520)): pk.add(f'fern_{v}{l}', dress(simplify(m, t), cr, .9, .3, .25))
    # grass and bilberry: the artist's two lighter versions, then one with a third of the leaves, drawn broader
    for v in ('large_b', 'large_c', 'mid_a', 'mid_b', 'mid_c', 'tall_b', 'tall_c'):
        src = [next(iter(blend('grass_medium_01', f'grass_medium_01_{v}_LOD{l}').values())) for l in (1, 2)]; cr = Crown(src[0], .7, .05)
        for l, m in enumerate((*src, thin(src[1], .36, 2.3, across=True))): pk.add(f'grass_{v}{l}', dress(m, cr, .4, .3, .35))
    for v in 'abd':
        src = [next(iter(blend('shrub_04', f'shrub_04_{v}_LOD{l}').values())) for l in (1, 2)]; cr = Crown(src[0], .7, .04)
        for l, m in enumerate((*src, thin(src[1], .3, 1.8))): pk.add(f'herb_{v}{l}', dress(m, cr, .3, .3, .3))
    for v in ('a', 'c', 'd', 'f', 'tall_a', 'tall_b'): m = next(iter(blend('moss_01', f'moss_01_{v}_LOD1').values())); pk.add(f'moss_{v}', dress(m, None, .05, 0, 0))
    pk.write()
def bedded(m):
    """Rocks were scanned where they lay and closed underneath by hand. Sink each until that made-up underside is hidden."""
    a, b, c = (m.p[m.t[:, i]] for i in range(3)); n = np.cross(b - a, c - a); area = np.linalg.norm(n, axis=1); under = n[:, 1] < -.35 * area
    y, w = ((a + b + c) / 3)[under, 1], area[under]; o = np.argsort(y); y, w = y[o], np.cumsum(w[o]) / w.sum()
    cut = float(y[np.searchsorted(w, .8)]); m.p[:, 1] -= cut; print(f'    underside up to {cut:.2f}, leaves {m.p[:, 1].max():.2f} showing'); return m


def stone():
    pk = Pack('stone')
    for i in range(1, 7): solid(pk, f's1_{i}_', bedded(gltf('rock_moss_set_01', f'rock_moss_set_01_rock{i:02d}')), 9000, 1800, 320)
    for i in range(7, 14): solid(pk, f's2_{i}_', bedded(gltf('rock_moss_set_02', f'rock_moss_set_02_rock{i:02d}')), 7000, 1400, 240)
    pk.write()
def wood():
    pk = Pack('wood')
    for a, n, t in (('tree_stump_01', 'stump1_', (16000, 3000, 500)), ('tree_stump_02', 'stump2_', (18000, 3000, 500)), ('dead_tree_trunk', 'log1_', (16000, 3000, 400)), ('dead_tree_trunk_02', 'log2_', (18000, 3500, 500))): solid(pk, n, gltf(a, a), *t)
    for v in 'ab': solid(pk, f'roots_{v}_', gltf('pine_roots', f'pine_roots_{v}'), 15000, 2600)
    for v in 'abc': solid(pk, f'branch_{v}_', gltf('dry_branches_medium_01', f'dry_branches_medium_01_{v}'), 2600, 420)
    for v in 'adeghj': # small dead branches, laid flat
        m = next(iter(blend('fir_tree_01', f'fir_tree_01_dead_branch_{v}').values())); m.p -= m.p.mean(0); e = np.linalg.svd(m.p, full_matrices=False)[2]; e = np.stack([e[0], e[2], e[1]])
        if np.linalg.det(e) < 0: e[1] *= -1
        m.p, m.n = m.p @ e.T, m.n @ e.T; m.p[:, 1] -= np.percentile(m.p[:, 1], 12); print('   ', v, np.ptp(m.p, axis=0).round(2)); pk.add(f'twig_{v}', dress(m, None, 1, 0, 0))
    pk.write()


def props():
    pk = Pack('props')
    pk.add('chair', dress(gltf('painted_wooden_chair_01', 'painted_wooden_chair_01'), None, 1, None, 0))
    m = gltf('ornate_mirror_01', 'ornate_mirror_01'); m.p[:, 1] -= m.p[:, 1].min(); a, b, c = (m.p[m.t[:, i]] for i in range(3)); n = norm(np.cross(b - a, c - a)); uv = m.uv[m.t].mean(1)
    glass = (n[:, 2] > .97) & (uv[:, 0] > .5) & (uv[:, 1] < .77); g = m.pick(glass); print('    glass', g.p.min(0).round(3), g.p.max(0).round(3), len(g.t))
    pk.add('mirror_frame', dress(m.pick(~glass), None, 1, None, 0)); pk.add('mirror_glass', dress(simplify(g, 60), None, 1, None, 0)); pk.write()


JOBS = dict(fir=firs, pine=pines, young=young, small=small, floor=floor, stone=stone, wood=wood, props=props)
if __name__ == '__main__':
    for j in sys.argv[2:] or JOBS: JOBS[j]()
