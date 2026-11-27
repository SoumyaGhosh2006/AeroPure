"""Verified purifier CADR & annual filter-cost reference table (replaces marketing sq-ft hype)."""

from dataclasses import dataclass


@dataclass(frozen=True)
class PurifierSpec:
    model_id: str
    display_name: str
    tested_cadr_m3h: float
    annual_filter_inr: int
    notes: str


PURIFIER_CATALOG: list[PurifierSpec] = [
    PurifierSpec("none", "No Purifier Yet", 0.0, 0, "Baseline without mechanical filtration; relies on sealing & DIY CR box."),
    PurifierSpec("diy_cr_2", "DIY CR Box (2-Filter + Exhaust Fan)", 340.0, 1800, "High CADR budget build (~₹2,800 initial cost)."),
    PurifierSpec("diy_cr_4", "DIY CR Box (4-Filter Cube)", 520.0, 3000, "Matches ₹25k+ commercial purifiers for large living rooms."),
    PurifierSpec("coway_150", "Coway Airmega 150 (AP-1019C)", 260.0, 3200, "Strong real-world H13 HEPA & long filter life."),
    PurifierSpec("coway_250", "Coway Airmega 250", 420.0, 4800, "High CADR for master bedrooms & medium living rooms."),
    PurifierSpec("xiaomi_compact_4", "Xiaomi Smart Air Purifier 4 Compact", 230.0, 2200, "Best for small bedrooms (<150 sq ft); beware counterfeit filters."),
    PurifierSpec("xiaomi_4_lite", "Xiaomi Smart Air Purifier 4 Lite", 360.0, 2600, "Good 5 ACH coverage for ~200 sq ft Delhi bedrooms."),
    PurifierSpec("xiaomi_4", "Xiaomi Smart Air Purifier 4", 400.0, 3000, "Includes thicker activated carbon than Lite."),
    PurifierSpec("philips_1215", "Philips AC1215 / AC1217", 270.0, 3400, "Reliable bedroom unit; check official filter stock."),
    PurifierSpec("cuckoo_respure", "Cuckoo Respure", 408.0, 3500, "Fast smoke cleanup, louder on Turbo."),
    PurifierSpec("dyson_tp", "Dyson Pure Cool (TP04/TP07)", 165.0, 5500, "Lower raw CADR than box-style HEPA; built-in sensor often drifts."),
]


def resolve_purifier_cadr(model_name: str, user_cadr: float | None = None) -> float:
    """Resolve tested CADR from catalog when user picks a known model (or keep explicit CADR)."""
    norm = model_name.strip().lower()
    for spec in PURIFIER_CATALOG:
        if norm == spec.model_id or norm == spec.display_name.lower() or spec.model_id.replace("_", " ") in norm:
            # Prefer catalog tested CADR unless user entered a clearly custom non-default number
            if user_cadr is None or user_cadr == 230.0 or user_cadr <= 0:
                return spec.tested_cadr_m3h
    if "coway" in norm and "150" in norm:
        return 260.0
    if "4 lite" in norm:
        return 360.0
    if "cr box" in norm or "diy" in norm:
        return 340.0
    return float(user_cadr) if user_cadr is not None else 230.0
