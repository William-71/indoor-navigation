#!/usr/bin/env python3
"""Add OpenStreetMap indoor footways and stairs inside New Town Plaza Phase 1.

Only ways with one OSM level, inside the Phase 1 building outline, are used.
A stair is added only when both ends meet a leveled footway. Ways with no level
are left off the floor map. The Lands Phase 3 paths stay separate.
"""

import json
import math
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VENUE_PATH = ROOT / "public" / "data" / "new-town-plaza.json"
PHASE1_WAY = "1467369753"
BBOX = "114.1858,22.3794,114.1912,22.3840"
UA = {"User-Agent": "indoor-nav-research/1.0"}
FLOOR = {"1": ("1", "1樓"), "2": ("2", "2樓"), "3": ("3", "3樓")}


def fetch_map():
    req = urllib.request.Request(f"https://api.openstreetmap.org/api/0.6/map?bbox={BBOX}", headers=UA)
    with urllib.request.urlopen(req, timeout=90) as resp:
        root = ET.fromstring(resp.read())
    nodes, ways = {}, []
    for el in root:
        tags = {tag.get("k"): tag.get("v") for tag in el.findall("tag")}
        if el.tag == "node":
            nodes[el.get("id")] = (float(el.get("lon")), float(el.get("lat")))
        elif el.tag == "way":
            ways.append((el.get("id"), tags, [nd.get("ref") for nd in el.findall("nd")]))
    return nodes, ways


def inside(lon, lat, ring):
    hit = False
    for i, (x1, y1) in enumerate(ring):
        x2, y2 = ring[i - 1]
        if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / ((y2 - y1) or 1e-15) + x1:
            hit = not hit
    return hit


def local(venue, lon, lat):
    geo = venue["geo"]
    return (
        round((lon - geo["lon0"]) * geo["metersPerDegLon"], 2),
        round((lat - geo["lat0"]) * geo["metersPerDegLat"], 2),
    )


def buffer_line(points, width=1.6):
    if len(points) < 2:
        points = [points[0], (points[0][0] + 0.8, points[0][1])]
    left, right = [], []
    for i, (x, y) in enumerate(points):
        if i == 0:
            dx, dy = points[1][0] - x, points[1][1] - y
        elif i == len(points) - 1:
            dx, dy = x - points[i - 1][0], y - points[i - 1][1]
        else:
            dx, dy = points[i + 1][0] - points[i - 1][0], points[i + 1][1] - points[i - 1][1]
        length = math.hypot(dx, dy) or 1
        nx, ny = -dy / length * width, dx / length * width
        left.append((round(x + nx, 2), round(y + ny, 2)))
        right.append((round(x - nx, 2), round(y - ny, 2)))
    return left + list(reversed(right))


def add_path_ends(venue, node_index):
    """Name the far ends of each connected OSM path so a walk on that path can be asked for."""
    osm_nodes = [node for node in venue["nodes"] if str(node["id"]).startswith("n-osm-")]
    by_id = {node["id"]: node for node in osm_nodes}
    adj = {node["id"]: [] for node in osm_nodes}
    for edge in venue["edges"]:
        if edge["from"] in adj and edge["to"] in adj:
            adj[edge["from"]].append(edge["to"])
            adj[edge["to"]].append(edge["from"])
    ref_of = {nid: ref for (_floor, ref), nid in node_index.items()}
    seen = set()
    components = []
    for node in osm_nodes:
        if node["id"] in seen:
            continue
        stack = [node["id"]]
        seen.add(node["id"])
        ids = []
        while stack:
            nid = stack.pop()
            ids.append(nid)
            for nxt in adj[nid]:
                if nxt not in seen:
                    seen.add(nxt)
                    stack.append(nxt)
        components.append(ids)
    components.sort(key=lambda ids: (-len(ids), min(ids)))
    for index, ids in enumerate(components, start=1):
        nodes = [by_id[nid] for nid in ids]
        best = None
        for i, a in enumerate(nodes):
            for b in nodes[i + 1 :]:
                gap = math.hypot(a["x"] - b["x"], a["y"] - b["y"])
                if not best or gap > best[0]:
                    best = (gap, a, b)
        if not best or best[0] < 2:
            continue
        for end_name, node in (("這端", best[1]), ("那端", best[2])):
            floor_label = FLOOR[node["floorId"]][1]
            osm_ref = ref_of.get(node["id"], "")
            label = f"{floor_label} 一期路徑 {index} {end_name}"
            venue["places"].append(
                {
                    "id": f"osm-path-{index}-{end_name}",
                    "kind": "landmark",
                    "label": label,
                    "floorId": node["floorId"],
                    "nodeId": node["id"],
                    "unitId": node["unitId"],
                    "x": node["x"],
                    "y": node["y"],
                    "aliases": [label, f"一期路徑 {index} {end_name}", f"一期路徑{index}{end_name}"],
                    "source": "openstreetmap",
                    "note": f"這端來自 OpenStreetMap 節點 {osm_ref}。路徑編號是按連通路徑編的，不是現場指示牌。",
                }
            )


def strip_osm(venue):
    venue["nodes"] = [node for node in venue["nodes"] if not str(node["id"]).startswith("n-osm-")]
    venue["edges"] = [
        edge
        for edge in venue["edges"]
        if not str(edge["from"]).startswith("n-osm-") and not str(edge["to"]).startswith("n-osm-")
    ]
    venue["units"] = [unit for unit in venue["units"] if not str(unit["id"]).startswith("u-osm-")]
    venue["places"] = [place for place in venue["places"] if not str(place["id"]).startswith("osm-")]
    venue["connectors"] = [item for item in venue["connectors"] if not str(item["id"]).startswith("osm-stairs-")]


def main():
    venue = json.loads(VENUE_PATH.read_text(encoding="utf-8"))
    strip_osm(venue)
    lands_bounds = dict(venue["bounds"])

    osm_nodes, ways = fetch_map()
    phase = next(refs for wid, tags, refs in ways if wid == PHASE1_WAY)
    ring = [osm_nodes[ref] for ref in phase if ref in osm_nodes]

    footways = []
    stairs = []
    skipped_unleveled = 0
    for wid, tags, refs in ways:
        if tags.get("highway") not in ("footway", "steps") or tags.get("indoor") == "no":
            continue
        pts = [osm_nodes[ref] for ref in refs if ref in osm_nodes]
        if len(pts) < 2 or not inside(pts[len(pts) // 2][0], pts[len(pts) // 2][1], ring):
            continue
        level = (tags.get("level") or "").strip()
        if tags["highway"] == "footway":
            if level not in FLOOR:
                skipped_unleveled += 1
                continue
            footways.append({"id": wid, "refs": refs, "level": level})
        else:
            stairs.append({"id": wid, "refs": refs, "level": level})

    node_index = {}
    serial = 0

    def add_node(floor_id, ref, label, category, unit_id):
        nonlocal serial
        key = (floor_id, ref)
        if key in node_index:
            return node_index[key]
        x, y = local(venue, *osm_nodes[ref])
        nid = f"n-osm-{floor_id}-{serial}"
        serial += 1
        node_index[key] = nid
        venue["nodes"].append(
            {"id": nid, "floorId": floor_id, "x": x, "y": y, "label": label, "category": category, "unitId": unit_id}
        )
        return nid

    def node_by_id(nid):
        return next(node for node in venue["nodes"] if node["id"] == nid)

    footway_levels = {}
    for way in footways:
        floor_id = FLOOR[way["level"]][0]
        unit_id = f"u-osm-{way['id']}-{floor_id}"
        pts = [local(venue, *osm_nodes[ref]) for ref in way["refs"] if ref in osm_nodes]
        venue["units"].append(
            {
                "id": unit_id,
                "floorId": floor_id,
                "category": "walkway",
                "nameZh": "一期室內路徑",
                "label": None,
                "unitNumber": None,
                "walkable": True,
                "rings": [{"exterior": buffer_line(pts), "holes": []}],
            }
        )
        prev = None
        for ref in way["refs"]:
            if ref not in osm_nodes:
                continue
            footway_levels.setdefault(ref, set()).add(floor_id)
            nid = add_node(floor_id, ref, "一期室內路徑", "walkway", unit_id)
            if prev and prev != nid:
                a, b = node_by_id(prev), node_by_id(nid)
                meters = round(math.hypot(a["x"] - b["x"], a["y"] - b["y"]), 2)
                venue["edges"].append({"from": prev, "to": nid, "kind": "walk", "meters": max(meters, 0.4)})
            prev = nid

    stair_no = 0
    skipped_stairs = 0
    for way in stairs:
        refs = [ref for ref in way["refs"] if ref in osm_nodes]
        if len(refs) < 2:
            skipped_stairs += 1
            continue
        ends = []
        for ref in (refs[0], refs[-1]):
            floors = sorted(footway_levels.get(ref) or [])
            ends.append((ref, floors))
        if len(ends[0][1]) != 1 or len(ends[1][1]) != 1 or ends[0][1][0] == ends[1][1][0]:
            skipped_stairs += 1
            continue
        stair_no += 1
        code = f"S{stair_no}"
        unit_ids = []
        landing = {}
        for ref, floors in ends:
            floor_id = floors[0]
            unit_id = f"u-osm-{way['id']}-{floor_id}"
            unit_ids.append(unit_id)
            pt = local(venue, *osm_nodes[ref])
            venue["units"].append(
                {
                    "id": unit_id,
                    "floorId": floor_id,
                    "category": "stairs",
                    "nameZh": f"一期樓梯 {code}",
                    "label": None,
                    "unitNumber": None,
                    "walkable": True,
                    "rings": [{"exterior": buffer_line([pt]), "holes": []}],
                }
            )
            nid = add_node(floor_id, ref, f"一期樓梯 {code}", "stairs", unit_id)
            landing[floor_id] = nid
        floors_used = sorted(landing, key=lambda floor: int(floor))
        a, b = node_by_id(landing[floors_used[0]]), node_by_id(landing[floors_used[-1]])
        connector_id = f"osm-stairs-{code}"
        venue["connectors"].append(
            {
                "id": connector_id,
                "kind": "stairs",
                "nameZh": f"一期樓梯 {code}",
                "code": code,
                "floors": floors_used,
                "x": a["x"],
                "y": a["y"],
                "unitIds": unit_ids,
            }
        )
        venue["edges"].append(
            {
                "from": a["id"],
                "to": b["id"],
                "kind": "stairs",
                "meters": round(max(4.0, math.hypot(a["x"] - b["x"], a["y"] - b["y"])), 2),
                "connectorId": connector_id,
            }
        )
        for floor_id, nid in landing.items():
            node = node_by_id(nid)
            label_floor = FLOOR[floor_id][1]
            venue["places"].append(
                {
                    "id": f"osm-stairs-{code}-{floor_id}",
                    "kind": "connector",
                    "label": f"{label_floor} 一期樓梯 {code}",
                    "floorId": floor_id,
                    "nodeId": nid,
                    "unitId": node["unitId"],
                    "connectorCode": code,
                    "x": node["x"],
                    "y": node["y"],
                    "aliases": [f"一期樓梯 {code}", f"一期樓梯{code}", f"{label_floor} 一期樓梯 {code}"],
                    "source": "openstreetmap",
                    "note": "樓梯來自 OpenStreetMap 一期室內路徑。編號是按路徑位置編的，不是現場指示牌。",
                }
            )

    osm_local = [node for node in venue["nodes"] if str(node["id"]).startswith("n-osm-")]
    existing = {(edge["from"], edge["to"]) for edge in venue["edges"]}
    existing |= {(edge["to"], edge["from"]) for edge in venue["edges"]}
    for i, a in enumerate(osm_local):
        for b in osm_local[i + 1 :]:
            if a["floorId"] != b["floorId"]:
                continue
            gap = math.hypot(a["x"] - b["x"], a["y"] - b["y"])
            if 0 < gap <= 1.8 and (a["id"], b["id"]) not in existing:
                venue["edges"].append({"from": a["id"], "to": b["id"], "kind": "walk", "meters": round(gap, 2)})
                existing.add((a["id"], b["id"]))

    add_path_ends(venue, node_index)

    lands_nodes = [node for node in venue["nodes"] if not str(node["id"]).startswith("n-osm-")]
    gap = min(
        math.hypot(a["x"] - b["x"], a["y"] - b["y"])
        for a in osm_local
        for b in lands_nodes
    )
    xs = [node["x"] for node in venue["nodes"]]
    ys = [node["y"] for node in venue["nodes"]]
    venue["bounds"] = {
        "minX": min(lands_bounds["minX"], min(xs) - 8),
        "minY": min(lands_bounds["minY"], min(ys) - 8),
        "maxX": max(lands_bounds["maxX"], max(xs) + 8),
        "maxY": max(lands_bounds["maxY"], max(ys) + 8),
    }
    venue["venue"]["source"] = "地政總署三維行人道路網的第三期室內線段，以及 OpenStreetMap 的一期室內路徑"
    venue["venue"]["attribution"] = "第三期路徑來自地政總署三維行人道路網。一期路徑來自 OpenStreetMap。"
    venue["venue"]["graphNote"] = (
        "圖上畫的是公開行人路徑，不是商舖單位輪廓，也不是官方平面圖描出來的舖位。"
        "第三期路徑來自地政總署行人道路網，樓層是1樓至3樓。"
        "一期主樓畫了 OpenStreetMap 上有樓層標記的室內路徑，樓層是1樓至3樓。"
        "2樓和3樓之間有樓梯線段，兩端都接到有樓層的路徑。"
        "1樓路徑和2樓路徑共用節點，但沒有樓梯、扶手電梯或升降機線段把它們接上。"
        "1樓樓梯的另一端接到沒有樓層標記的室內路徑，所以沒有畫成上下樓。"
        f"沒有樓層標記的室內線段沒有畫上，共{skipped_unleveled}條。"
        f"一期和第三期的路徑最近相距約{gap:.0f}米，來源沒有把它們接上。"
        "一期3樓的三段路徑沒有接到一起。"
        "一期沒有 OpenStreetMap 商店或設施同時有一個樓層、而且距離已畫路徑 12 米內。有樓層的麥當勞距離路徑約28米，所以沒有放到圖上。其餘商戶點沒有樓層。頁面繼續用路徑上的位置來查路線。"
        "4樓及以上沒有可走的室內路徑。沒有即時狀態。"
    )
    VENUE_PATH.write_text(json.dumps(venue, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(
        f"phase1 footways={len(footways)} stairs={stair_no} skipped_stairs={skipped_stairs} "
        f"skipped_unleveled={skipped_unleveled} gap={gap:.1f} nodes={len(venue['nodes'])}"
    )


if __name__ == "__main__":
    main()
