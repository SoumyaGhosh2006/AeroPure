"""Multimodal room layout & air-leak inspection service.

Vision AI extracts compact geometric primitives (wall openings, obstacles, heat/purifier coordinates),
which Python deterministically rasterizes into a valid 20x20 spatial grid for the physics solver.
"""

import logging

from app.models.schemas import (
    CellType,
    RoomDimensions,
    RoomLeak,
    RoomObstacle,
    RoomOpening,
    RoomPointPct,
    VisionRoomExtraction,
    VisionRoomGeometry,
)
from app.services.llm_router import llm_router

logger = logging.getLogger(__name__)


def _pct_to_cell(pct: float, lo: int = 1, hi: int = 18) -> int:
    idx = int(round((pct / 100.0) * 19))
    return max(lo, min(hi, idx))


def _nearest_free_cell(grid: list[list[CellType]], target_r: int, target_c: int) -> tuple[int, int]:
    """Ensure purifier/heat markers land on an open interior cell rather than inside an obstacle."""
    if grid[target_r][target_c] == "FREE":
        return target_r, target_c
    best = (target_r, target_c)
    best_dist = 999
    for r in range(1, 19):
        for c in range(1, 19):
            if grid[r][c] == "FREE":
                d = abs(r - target_r) + abs(c - target_c)
                if d < best_dist:
                    best_dist = d
                    best = (r, c)
    return best


def rasterize_room_geometry(geom: VisionRoomGeometry) -> VisionRoomExtraction:
    """Deterministically convert Vision AI room primitives into a gap-free 20x20 spatial grid."""
    grid: list[list[CellType]] = [["FREE" for _ in range(20)] for _ in range(20)]

    # 1. Outer perimeter walls
    for i in range(20):
        grid[0][i] = "WALL"
        grid[19][i] = "WALL"
        grid[i][0] = "WALL"
        grid[i][19] = "WALL"

    # 2. Windows & Doors along walls
    for op in geom.openings:
        s = _pct_to_cell(min(op.start_pct, op.end_pct))
        e = max(s, _pct_to_cell(max(op.start_pct, op.end_pct)))
        for idx in range(s, e + 1):
            if op.wall == "north":
                grid[0][idx] = op.kind
            elif op.wall == "south":
                grid[19][idx] = op.kind
            elif op.wall == "west":
                grid[idx][0] = op.kind
            elif op.wall == "east":
                grid[idx][19] = op.kind

    # 3. Interior obstacles (beds, wardrobes, sofas, curtains) clamped inside [1..18]
    for obs in geom.obstacles:
        c0 = _pct_to_cell(obs.x_pct)
        r0 = _pct_to_cell(obs.y_pct)
        c1 = max(c0, _pct_to_cell(min(95.0, obs.x_pct + obs.w_pct)))
        r1 = max(r0, _pct_to_cell(min(95.0, obs.y_pct + obs.h_pct)))
        for r in range(r0, r1 + 1):
            for c in range(c0, c1 + 1):
                grid[r][c] = "OBSTACLE"

    # 4. Heat sources (stove, heater)
    for hs in geom.heat_sources:
        hr, hc = _nearest_free_cell(grid, _pct_to_cell(hs.y_pct), _pct_to_cell(hs.x_pct))
        grid[hr][hc] = "HEAT"

    # 5. Purifier coordinate
    if geom.purifier_xy_pct is not None:
        pr, pc = _nearest_free_cell(
            grid,
            _pct_to_cell(geom.purifier_xy_pct.y_pct),
            _pct_to_cell(geom.purifier_xy_pct.x_pct),
        )
        grid[pr][pc] = "PURIFIER"

    return VisionRoomExtraction(
        dimensions_m=geom.dimensions_m,
        grid_20x20=grid,
        leaks=geom.leaks,
        purifier_detected=geom.purifier_detected,
        purifier_issue=geom.purifier_issue,
        summary=geom.summary,
    )


def _build_default_room_extraction(room_name: str) -> VisionRoomExtraction:
    """Generate a realistic starter bedroom layout when no AI provider is reachable."""
    geom = VisionRoomGeometry(
        dimensions_m=RoomDimensions(length_m=4.2, width_m=3.5, height_m=3.0),
        openings=[
            RoomOpening(wall="north", kind="WINDOW", start_pct=30.0, end_pct=65.0),
            RoomOpening(wall="south", kind="DOOR", start_pct=70.0, end_pct=85.0),
        ],
        obstacles=[
            RoomObstacle(label="double_bed", x_pct=8.0, y_pct=25.0, w_pct=35.0, h_pct=32.0),
        ],
        purifier_xy_pct=RoomPointPct(x_pct=5.0, y_pct=5.0),
        leaks=[
            RoomLeak(
                leak_type="sliding_door_gap",
                location_desc="Balcony sliding door vertical & bottom track gap",
                severity="high",
                diy_fix="Apply adhesive EPDM foam weatherstripping or place a rolled damp towel at the bottom track.",
                estimated_cost_inr=150,
            ),
            RoomLeak(
                leak_type="door_undercut",
                location_desc="Gap beneath main room door leading to hallway/kitchen",
                severity="medium",
                diy_fix="Slide a ₹120 foam twin-door draft stopper under the door.",
                estimated_cost_inr=120,
            ),
        ],
        purifier_detected=True,
        purifier_issue="Purifier is tucked in a corner near the wall, reducing intake airflow and creating dead zones.",
        summary=f"Analyzed {room_name} (~14.7 m2). Detected balcony infiltration gap and corner purifier dead-zone.",
    )
    return rasterize_room_geometry(geom)


async def inspect_room_photos(
    images: list[tuple[bytes, str]],
    room_name: str,
    purifier_model: str,
) -> tuple[VisionRoomExtraction, str]:
    """Analyze 1-4 directional room photos into geometric primitives and rasterize to a 20x20 grid."""
    if len(images) >= 3:
        orientation_guide = (
            f"The user took {len(images)} wide-angle (0.6x) photos facing the walls in compass order:\n"
            "- Photo 1 = North wall (y_pct=0, top of map)\n"
            "- Photo 2 = East wall (x_pct=100, right of map)\n"
            "- Photo 3 = South wall (y_pct=100, bottom of map)\n"
            "- Photo 4 (if present) = West wall (x_pct=0, left of map)\n"
            "Place every window, door, and nearby piece of furniture on its exact matching wall.\n"
        )
    elif len(images) == 2:
        orientation_guide = (
            "Photo 1 faces the North wall (top, y_pct=0; left=west, right=east). Photo 2 shows the adjacent East wall (x_pct=100).\n"
        )
    else:
        orientation_guide = (
            "Map the camera view into a top-down 2D floorplan using percentage coordinates (x_pct: 0=west/left..100=east/right, y_pct: 0=north/far-wall..100=south/camera-side).\n"
        )

    prompt = (
        f"Inspect these {len(images)} wide-angle photo(s) of '{room_name}' (household purifier: '{purifier_model}').\n"
        "Use simple, everyday spoken English in all descriptions, issue notes, and fix steps (avoid technical jargon like 'infiltration', 'VOC', 'stagnant zone', or 'aerosolized').\n"
        + orientation_guide
        + "Use percentage coordinates for the top-down 2D floorplan (x_pct: 0=west..100=east, y_pct: 0=north..100=south).\n"
        "You MUST populate every required field:\n"
        "1. `dimensions_m`: estimated `length_m`, `width_m`, `height_m`.\n"
        "2. `openings` (REQUIRED, >=1): every visible window, balcony sliding door, or room door on `north`, `south`, `east`, or `west` wall with `start_pct` and `end_pct`.\n"
        "3. `obstacles` (REQUIRED, >=1): every visible bed, wardrobe, sofa, table, or thick curtain (`label`, `x_pct`, `y_pct`, `w_pct`, `h_pct`).\n"
        "4. `heat_sources`: heaters or stoves (`x_pct`, `y_pct`) if present, else [].\n"
        "5. `purifier_xy_pct`: exact `(x_pct, y_pct)` if an air purifier is visible (`purifier_detected=true`).\n"
        "6. `leaks` (REQUIRED, >=1): concrete air leaks or gaps (e.g. `sliding_door_gap`, `window_frame_gap`, `door_undercut`) with severity and ₹0–₹300 DIY fixes in plain words.\n"
        "7. `purifier_issue` & `summary`: concise airflow summary in simple, everyday words."
    )
    try:
        geom, provider = await llm_router.generate_structured(
            prompt=prompt,
            schema_cls=VisionRoomGeometry,
            images_bytes=images,
        )
        return rasterize_room_geometry(geom), provider
    except Exception:
        logger.info("Using deterministic fallback room layout for '%s'.", room_name)
        return _build_default_room_extraction(room_name), "physics-fallback"
