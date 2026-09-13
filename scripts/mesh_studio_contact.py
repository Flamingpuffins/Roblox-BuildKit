"""Bounded, advisory surface-contact checks for disconnected shells in one mesh."""
import math
from mathutils import Vector
from mathutils.geometry import intersect_ray_tri
from mathutils.bvhtree import BVHTree


def bounds(points):
    return tuple(Vector(tuple(fn(p[k] for p in points) for k in range(3))) for fn in (min, max))


def box_distance(a, b):
    return math.sqrt(sum(max(0, a[0][k]-b[1][k], b[0][k]-a[1][k])**2 for k in range(3)))


def segment_distance(p, q, r, s):
    u, v, w = q-p, s-r, p-r
    a, b, c, d, e = u.dot(u), u.dot(v), v.dot(v), u.dot(w), v.dot(w)
    if a < 1e-20 or c < 1e-20:
        return min((x-y).length for x in (p, q) for y in (r, s))
    den = a*c-b*b
    t = max(0, min(1, (b*e-c*d)/den)) if den > 1e-20 else 0
    h = (b*t+e)/c
    if h < 0: h, t = 0, max(0, min(1, -d/a))
    elif h > 1: h, t = 1, max(0, min(1, (b-d)/a))
    return (w+t*u-h*v).length


def analyze(data, mesh, matrix):
    oid = data['id']
    def issue(rank, code, message, elements=(), **extra):
        return dict(rank=rank, code=code, objectId=oid, elements=list(elements)[:200],
                    elementKind='face', message=message, confidence=extra.pop('confidence','measured-advisory'), **extra)
    def incomplete(reason):
        return [issue('low', 'contact-unverified', reason+' Contact has not been certified.', confidence='unverified')]
    if data.get('reference'): return []
    if any(m.get('enabled', True) for m in data.get('modifiers', [])):
        return incomplete('Apply modifiers before shell contact checking.')
    if len(mesh.loop_triangles) > 5000:
        return incomplete('Shell contact check exceeds the 5,000-triangle advisory budget.')
    points = [matrix @ v.co for v in mesh.vertices]
    if not points: return []
    parent = list(range(len(points)))
    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]; i = parent[i]
        return i
    for edge in mesh.edges: parent[find(edge.vertices[0])] = find(edge.vertices[1])
    shells = {}
    attr = mesh.attributes.get('bk_face')
    for tri in mesh.loop_triangles:
        key = find(tri.vertices[0])
        shell = shells.setdefault(key, dict(ids=set(), faces=set(), triangles=[]))
        shell['ids'].update(tri.vertices)
        shell['faces'].add(attr.data[tri.polygon_index].value if attr else 0)
        shell['triangles'].append(tuple(points[i] for i in tri.vertices))
    shells = list(shells.values())
    if len(shells) > 64: return incomplete('Shell contact check exceeds the 64-shell advisory budget.')
    vertex_ids = mesh.attributes.get('bk_vertex')
    groups = {name: set(ids) for name, ids in data.get('groups', {}).items()}
    exceptions = {item['group']: item['reason'] for item in data.get('contactExceptions', [])}
    used_exceptions, issues = set(), []
    for i, shell in enumerate(shells):
        ids = {vertex_ids.data[k].value for k in shell['ids']} if vertex_ids else set()
        shell['names'] = sorted(name for name, group in groups.items() if group == ids and ids)
        shell['label'] = ', '.join(shell['names']) or 'shell '+str(i+1)
        shell['exempt'] = [name for name in shell['names'] if name in exceptions]
        used_exceptions.update(shell['exempt'])
        for name in shell['exempt']:
            issues.append(issue('low','contact-exception','Contact exception '+name+': '+exceptions[name],sorted(shell['faces']),advisory=True))
        shell['bounds'] = bounds([points[k] for k in shell['ids']])
        coords = [v for t in shell['triangles'] for v in t]
        shell['tree'] = BVHTree.FromPolygons(coords, [(j,j+1,j+2) for j in range(0,len(coords),3)], all_triangles=True)
        shell['triangleBounds'] = [bounds(t) for t in shell['triangles']]
    for name in exceptions.keys()-used_exceptions:
        issues.append(issue('medium', 'contact-exception-stale', 'Exception '+name+' must identify exactly one complete shell; it was not applied.'))
    if len(shells) < 2: return issues
    diagonal = (bounds(points)[1]-bounds(points)[0]).length
    tolerance = max(1e-5, min(.001, diagonal*1e-5))
    checked, cache, narrow = 0, {}, []
    def distance(i, j):
        nonlocal checked
        key = tuple(sorted((i,j)))
        if key in cache: return cache[key]
        a, b = shells[i], shells[j]
        overlaps = a['tree'].overlap(b['tree'])
        checked += len(overlaps)
        if checked > 250000: raise OverflowError()
        hits = []
        for ia, ib in overlaps:
            ta, tb = a['triangles'][ia], b['triangles'][ib]
            for source, target in ((ta,tb),(tb,ta)):
                for k in range(3):
                    start, end = source[k], source[(k+1)%3]
                    direction = end-start
                    hit = intersect_ray_tri(*target,direction,start,True)
                    if hit is not None and (hit-start).length <= direction.length+1e-7: hits.append(hit)
        if hits:
            extent = (bounds(hits)[1]-bounds(hits)[0]).length
            small = min((a['bounds'][1]-a['bounds'][0]).length,(b['bounds'][1]-b['bounds'][0]).length)
            if small and extent < small*.3:
                narrow.append((i,j,extent,extent/small))
            cache[key] = 0; return 0
        best = min(b['tree'].find_nearest(points[k])[3] for k in a['ids'])
        best = min(best, min(a['tree'].find_nearest(points[k])[3] for k in b['ids']))
        for ta, ba in zip(a['triangles'], a['triangleBounds']):
            for tb, bb in zip(b['triangles'], b['triangleBounds']):
                checked += 1
                if checked > 250000: raise OverflowError()
                if box_distance(ba, bb) >= best: continue
                best = min(best, *(segment_distance(ta[k],ta[(k+1)%3],tb[l],tb[(l+1)%3]) for k in range(3) for l in range(3)))
        cache[key] = best
        return best
    # ponytail: bounded pair scan for small props; use a BVH pair traversal if larger assets need full coverage.
    links = [set([i]) for i in range(len(shells))]
    try:
        for i in range(len(shells)):
            for j in range(i):
                if box_distance(shells[i]['bounds'],shells[j]['bounds']) <= tolerance and distance(i,j) <= tolerance:
                    links[i].add(j); links[j].add(i)
        for i,j,extent,ratio in narrow:
            a,b=shells[i],shells[j]
            if a['exempt'] or b['exempt']: continue
            issues.append(issue('high' if ratio<.05 else 'medium' if ratio<.2 else 'low',
                                'contact-narrow', f'Narrow contact: {a["label"]} / {b["label"]}; contact span {extent:.6g} studs ({ratio:.1%} of the smaller shell). Review support area.',
                                sorted(a['faces']|b['faces']), contactSpan=extent, contactRatio=ratio, components=[a['label'],b['label']],advisory=True,confidence='heuristic'))
        islands, unseen = [], set(range(len(shells)))
        while unseen:
            island, stack = set(), [min(unseen)]
            while stack:
                i = stack.pop()
                if i in island: continue
                island.add(i); stack.extend(links[i]-island)
            unseen -= island; islands.append(island)
        main = max(islands, key=lambda island: sum(len(shells[i]['triangles']) for i in island))
        for island in islands:
            if island == main: continue
            pairs = sorted((box_distance(shells[i]['bounds'],shells[j]['bounds']),i,j) for i in island for j in range(len(shells)) if j not in island)
            best, nearest = float('inf'), None
            for lower, i, j in pairs:
                if lower >= best: break
                d = distance(i,j)
                if d < best: best, nearest = d, j
            labels = [shells[i]['label'] for i in sorted(island)]
            faces = sorted({f for i in island for f in shells[i]['faces'] if f})
            exempt = all(shells[i]['exempt'] for i in island)
            rank = 'low' if exempt or best <= diagonal*.001 else 'medium' if best <= diagonal*.01 else 'high'
            # Fully nested shells may be intentional internal geometry; surface separation alone is ambiguous.
            nested = any(all(shells[j]['bounds'][0][k] <= shells[i]['bounds'][0][k] and shells[j]['bounds'][1][k] >= shells[i]['bounds'][1][k] for k in range(3)) for i in island for j in main)
            if nested and not exempt: rank = 'low'
            text = ('Intentional separation' if exempt else 'Possible internal shell' if nested else 'Possible floating assembly')+': '+', '.join(labels)+f'; nearest surface gap {best:.6g} studs (tolerance {tolerance:.3g}).'
            issues.append(issue(rank, 'contact-exempt' if exempt else 'contact-gap', text, faces,
                                gap=best, tolerance=tolerance, components=labels, nearest=shells[nearest]['label'],
                                reasons=[exceptions[n] for i in island for n in shells[i]['exempt']], advisory=True))
    except OverflowError:
        return issues+incomplete('Shell contact triangle-pair budget exhausted.')
    return issues
