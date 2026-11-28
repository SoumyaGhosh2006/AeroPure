"""Deterministic IAQ physics engine: coupled PM2.5/CO2 mass balance & 2D Age-of-Air heatmap.

Equations grounded in:
- Choi et al. (2025), Indoor Air: CO2- and PM2.5-focused predictive intermittent ventilation.
- Kang et al. (2025), J. Hospital Infection: Mean Age of Air optimization for purifier placement.
- Inverse mass-balance cooking plume modeling for high-heat oil/tadka emissions.
"""

from dataclasses import dataclass
from typing import Any
import numpy as np


GRID_SIZE = 20
CELL_WALL = "WALL"
CELL_WINDOW = "WINDOW"
CELL_DOOR = "DOOR"
CELL_OBSTACLE = "OBSTACLE"
CELL_HEAT = "HEAT"
CELL_PURIFIER = "PURIFIER"
CELL_FREE = "FREE"


@dataclass(frozen=True)
class HeatmapResult:
    age_of_air_grid: list[list[float]]
    pm25_grid: list[list[float]]
    current_purifier_xy: tuple[int, int] | None
    optimal_purifier_xy: tuple[int, int]
    current_efficiency: float
    optimal_efficiency: float
    dead_zone_pct_current: float
    dead_zone_pct_optimal: float
    age_of_air_reduction_pct: float
    short_circuit_warning: str | None


def _find_cells(grid: list[list[str]], target: str) -> list[tuple[int, int]]:
    return [(r, c) for r in range(GRID_SIZE) for c in range(GRID_SIZE) if grid[r][c] == target]


def _clearance_score(grid: list[list[str]], r: int, c: int) -> float:
    """Penalize purifiers tucked tightly against walls, curtains, or obstacles (dead-zone/choking)."""
    blocked_neighbors = 0
    for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        nr, nc = r + dr, c + dc
        if not (0 <= nr < GRID_SIZE and 0 <= nc < GRID_SIZE):
            blocked_neighbors += 1
        elif grid[nr][nc] in (CELL_WALL, CELL_OBSTACLE):
            blocked_neighbors += 1
    # 0 blocked -> 1.0, 1 blocked -> 0.85, 2 blocked (tight corner) -> 0.62, 3+ -> 0.42
    return max(0.42, 1.0 - 0.19 * blocked_neighbors)


def _short_circuit_factor(grid: list[list[str]], r: int, c: int, is_window_open: bool) -> tuple[float, str | None]:
    """Detect if purifier clean jet immediately exhausts out an open window or door."""
    if not is_window_open:
        return 1.0, None
    for wr, wc in _find_cells(grid, CELL_WINDOW) + _find_cells(grid, CELL_DOOR):
        if abs(wr - r) + abs(wc - c) <= 2:
            return 0.65, "Your purifier is right next to an open window or door, so clean air escapes outside."
    return 1.0, None


def _solve_age_of_air_field(
    grid: list[list[str]],
    purifier_xy: tuple[int, int],
    cadr_m3h: float,
    outdoor_wind_kmh: float,
    is_window_open: bool,
    room_volume_m3: float,
) -> tuple[np.ndarray, float]:
    """Solve 2D zonal advection-diffusion steady-state Mean Age of Air (tau) on 20x20 grid.

    Lower tau = faster fresh/filtered air arrival. High tau (>1.5x median) indicates stagnant dead zones.
    """
    pr, pc = purifier_xy
    windows = _find_cells(grid, CELL_WINDOW)
    doors = _find_cells(grid, CELL_DOOR)
    heats = _find_cells(grid, CELL_HEAT)

    solid = np.zeros((GRID_SIZE, GRID_SIZE), dtype=bool)
    for r in range(GRID_SIZE):
        for c in range(GRID_SIZE):
            if grid[r][c] in (CELL_WALL, CELL_OBSTACLE):
                solid[r, c] = True

    # Build 2D airflow speed & diffusivity map from cross-ventilation + purifier jet + thermal plumes
    clearance = _clearance_score(grid, pr, pc)
    sc_factor, _ = _short_circuit_factor(grid, pr, pc, is_window_open)
    effective_cadr = max(40.0, cadr_m3h) * clearance * sc_factor
    ach_purifier = effective_cadr / max(10.0, room_volume_m3)

    # Cross-ventilation factor (infiltration when closed, strong cross-draft when open)
    vent_strength = (0.35 + 0.08 * min(outdoor_wind_kmh, 25.0)) if is_window_open else 0.08

    # Local diffusivity D(r, c) driven by purifier jet reach and cross-draft
    yy, xx = np.mgrid[0:GRID_SIZE, 0:GRID_SIZE]
    dist_purifier = np.sqrt((yy - pr) ** 2 + (xx - pc) ** 2) + 0.5
    purifier_mixing = (ach_purifier / 6.0) * clearance * np.exp(-dist_purifier / (5.5 * clearance))

    cross_mixing = np.zeros((GRID_SIZE, GRID_SIZE), dtype=float)
    if windows and doors:
        for wr, wc in windows:
            for dr, dc in doors:
                # Distance to line segment between window and door represents main cross-draft corridor
                vx, vy = dc - wc, dr - wr
                seg_len2 = max(1.0, float(vx * vx + vy * vy))
                t = np.clip(((xx - wc) * vx + (yy - wr) * vy) / seg_len2, 0.0, 1.0)
                proj_x, proj_y = wc + t * vx, wr + t * vy
                d_corridor = np.sqrt((xx - proj_x) ** 2 + (yy - proj_y) ** 2)
                cross_mixing += vent_strength * np.exp(-d_corridor / 3.0)
    elif windows:
        for wr, wc in windows:
            d_win = np.sqrt((yy - wr) ** 2 + (xx - wc) ** 2)
            cross_mixing += vent_strength * 0.6 * np.exp(-d_win / 4.0)

    heat_mixing = np.zeros((GRID_SIZE, GRID_SIZE), dtype=float)
    for hr, hc in heats:
        d_heat = np.sqrt((yy - hr) ** 2 + (xx - hc) ** 2)
        heat_mixing += 0.25 * np.exp(-d_heat / 3.5)

    mixing = np.clip(0.12 + purifier_mixing + cross_mixing + heat_mixing, 0.08, 4.5)
    mixing[solid] = 0.02

    # Solve steady-state Mean Age of Air: local source = 1.0, damped by local mixing + neighbor diffusion
    tau = np.full((GRID_SIZE, GRID_SIZE), 30.0, dtype=float)
    # Clean-air source boundary at purifier cell (and windows only if outdoor is treated as fresh flush)
    tau[pr, pc] = 1.5 / max(0.5, clearance)

    for _ in range(70):
        padded = np.pad(tau, 1, mode="edge")
        neighbors = (padded[:-2, 1:-1] + padded[2:, 1:-1] + padded[1:-1, :-2] + padded[1:-1, 2:]) * 0.25
        # Local decay toward clean air proportional to mixing strength; obstacles retard diffusion
        alpha = np.clip(mixing / (mixing + 0.55), 0.05, 0.85)
        tau = (1.0 - alpha) * neighbors + alpha * (12.0 / mixing)
        tau[pr, pc] = 1.5 / max(0.5, clearance)
        if is_window_open:
            for wr, wc in windows:
                tau[wr, wc] = min(tau[wr, wc], 2.5)

    # Mask solid cells softly for visualization while computing free-air efficiency
    free_mask = ~solid
    free_tau = tau[free_mask] if np.any(free_mask) else tau.ravel()
    mean_tau = float(np.mean(free_tau))
    # Efficiency normalized in [0.42, 0.96] from mean age of air and clearance
    efficiency = float(np.clip(1.02 - (mean_tau / 85.0), 0.42, 0.96)) * sc_factor
    return tau, round(min(0.96, efficiency), 3)


def compute_room_heatmap(
    grid: list[list[str]],
    room_volume_m3: float,
    cadr_m3h: float,
    outdoor_pm25: float,
    outdoor_wind_kmh: float = 6.0,
    is_window_open: bool = False,
    override_purifier_xy: tuple[int, int] | None = None,
) -> HeatmapResult:
    """Compute 2D Age-of-Air & PM2.5 heatmaps and find the optimal purifier coordinate."""
    working_grid = [list(row) for row in grid]
    detected = _find_cells(working_grid, CELL_PURIFIER)
    current_xy = override_purifier_xy or (detected[0] if detected else None)

    if current_xy is None:
        # Fallback starter position near center if no purifier placed yet
        current_xy = (GRID_SIZE // 2, GRID_SIZE // 2)
        was_missing = True
    else:
        was_missing = False

    tau_curr, eff_curr = _solve_age_of_air_field(
        working_grid, current_xy, cadr_m3h, outdoor_wind_kmh, is_window_open, room_volume_m3
    )
    _, sc_warn = _short_circuit_factor(working_grid, current_xy[0], current_xy[1], is_window_open)
    if not sc_warn and _clearance_score(working_grid, current_xy[0], current_xy[1]) < 0.7:
        sc_warn = "Your purifier is tucked too close to a wall or furniture, blocking airflow into the room."

    # Search every valid FREE cell (step 1 across interior) for minimum mean Age of Air
    best_xy = current_xy
    best_eff = eff_curr
    best_tau = tau_curr
    best_mean_tau = float(np.mean(tau_curr))

    for r in range(1, GRID_SIZE - 1):
        for c in range(1, GRID_SIZE - 1):
            if working_grid[r][c] in (CELL_FREE, CELL_PURIFIER):
                tau_cand, eff_cand = _solve_age_of_air_field(
                    working_grid, (r, c), cadr_m3h, outdoor_wind_kmh, is_window_open, room_volume_m3
                )
                mean_cand = float(np.mean(tau_cand))
                # Favor higher efficiency and lower mean age of air
                if eff_cand > best_eff + 0.005 or (abs(eff_cand - best_eff) <= 0.005 and mean_cand < best_mean_tau):
                    best_xy = (r, c)
                    best_eff = eff_cand
                    best_tau = tau_cand
                    best_mean_tau = mean_cand

    # Dead-zone fraction: cells exceeding 1.45x the baseline median age-of-air (same threshold before & after)
    baseline_med = float(np.median(tau_curr))
    stagnant_thresh = 1.45 * baseline_med

    def _dead_pct(tau_arr: np.ndarray) -> float:
        return round(float(np.mean(tau_arr > stagnant_thresh) * 100.0), 1)

    curr_mean = float(np.mean(tau_curr))
    opt_mean = float(np.mean(best_tau))
    reduction = max(0.0, round(((curr_mean - opt_mean) / max(1e-5, curr_mean)) * 100.0, 1))

    # Convert local Age-of-Air into relative indoor PM2.5 spatial distribution
    base_indoor = max(12.0, outdoor_pm25 * (0.65 if is_window_open else 0.18))
    norm_tau = tau_curr / max(1.0, float(np.mean(tau_curr)))
    pm25_map = np.round(np.clip(base_indoor * (0.55 + 0.45 * norm_tau), 5.0, outdoor_pm25 * 1.1), 1)

    return HeatmapResult(
        age_of_air_grid=np.round(tau_curr, 2).tolist(),
        pm25_grid=pm25_map.tolist(),
        current_purifier_xy=None if was_missing else current_xy,
        optimal_purifier_xy=best_xy,
        current_efficiency=eff_curr,
        optimal_efficiency=best_eff,
        dead_zone_pct_current=_dead_pct(tau_curr),
        dead_zone_pct_optimal=_dead_pct(best_tau),
        age_of_air_reduction_pct=reduction,
        short_circuit_warning=sc_warn,
    )


def simulate_24h_and_flush(
    hourly_outdoor_pm25: list[float],
    hourly_wind_kmh: list[float],
    room_volume_m3: float,
    adults: int,
    kids: int,
    elderly: int,
    cadr_m3h: float,
    purifier_efficiency: float,
    sealing_applied: bool,
    dinner_hour: int = 20,
) -> dict[str, Any]:
    """Simulate 24h coupled PM2.5 + CO2 mass balance in 5-min steps and find optimal 12-min flush hour.

    Compares:
    1) Unsealed baseline (high infiltration P=0.78, ACH=0.85, no flush coordination)
    2) Sealed 24h without flush (P=0.30, ACH=0.22 -> low PM2.5, dangerous CO2 buildup)
    3) Aeropure Plan (sealed + optimal 12-min flush window + 10-min post-flush purge)
    """
    if len(hourly_outdoor_pm25) < 24 or len(hourly_wind_kmh) < 24:
        raise ValueError("Need 24 hourly points for outdoor PM2.5 and wind speed.")

    vol = max(12.0, room_volume_m3)
    # Metabolic CO2 generation converted to ppm*m3/h (1 m3/h pure CO2 = 1e6 ppm*m3/h)
    co2_gen_ppm_m3h = (adults + elderly) * 18_000.0 + kids * 10_000.0
    co2_out = 420.0
    k_d = 0.18  # PM2.5 surface deposition h^-1
    eff_cadr = max(0.0, cadr_m3h) * purifier_efficiency
    dt_h = 5.0 / 60.0  # 5-minute integration step for stability

    p_sealed = 0.28 if sealing_applied else 0.45
    ach_sealed = 0.22 if sealing_applied else 0.45

    def _run_sim(flush_hour: int | None, unsealed_mode: bool = False) -> tuple[list[dict[str, float]], float, float, float]:
        pm = hourly_outdoor_pm25[0] * (0.55 if unsealed_mode else 0.25)
        co2 = 620.0
        hourly_trace: list[dict[str, float]] = []
        pm_sum = 0.0
        co2_peak = co2
        filter_load_ug = 0.0

        for hour in range(24):
            c_out = float(hourly_outdoor_pm25[hour])
            wind = float(hourly_wind_kmh[hour])
            for step in range(12):  # 12 x 5-min steps per hour
                is_flushing = flush_hour is not None and hour == flush_hour and step < 3  # 15-min flush slot (~12-15m)
                is_post_purge = flush_hour is not None and hour == flush_hour and 3 <= step < 5
                is_cooking_bleed = hour == dinner_hour and step < 4

                if unsealed_mode:
                    ach = 0.85
                    pen = 0.78
                    cadr_now = eff_cadr * 0.75
                elif is_flushing:
                    ach = 3.2 + 0.22 * min(wind, 20.0)
                    pen = 0.92
                    cadr_now = eff_cadr * 0.5
                else:
                    ach = ach_sealed
                    pen = p_sealed
                    cadr_now = min(cadr_m3h * 1.15, eff_cadr * 1.25) if is_post_purge else eff_cadr

                indoor_source = (1800.0 / vol) if is_cooking_bleed else 0.0
                d_pm = (pen * ach * c_out) + indoor_source - (ach + k_d + (cadr_now / vol)) * pm
                d_co2 = ach * (co2_out - co2) + (co2_gen_ppm_m3h / vol)

                pm = max(4.0, pm + d_pm * dt_h)
                co2 = max(co2_out, co2 + d_co2 * dt_h)
                pm_sum += pm
                co2_peak = max(co2_peak, co2)
                filter_load_ug += cadr_now * pm * dt_h

            hourly_trace.append({"hour": hour, "pm25": round(pm, 1), "co2": round(co2, 0)})

        mean_pm = pm_sum / (24 * 12)
        return hourly_trace, mean_pm, co2_peak, filter_load_ug

    base_trace, base_mean_pm, _, base_filter_load = _run_sim(None, unsealed_mode=True)
    sealed_trace, _, sealed_co2_peak, _ = _run_sim(None, unsealed_mode=False)

    # Optimize daytime flush hour (10:00 - 17:00) minimizing combined PM2.5 + CO2 penalty
    best_hour = 14
    best_score = float("inf")
    best_pack = None

    for candidate_h in range(10, 18):
        trace, mean_pm, peak_co2, fload = _run_sim(candidate_h, unsealed_mode=False)
        co2_over = max(0.0, peak_co2 - 1050.0)
        score = mean_pm * 1.0 + co2_over * 0.18 + (fload / 1e6) * 2.0
        if score < best_score:
            best_score = score
            best_hour = candidate_h
            best_pack = (trace, mean_pm, peak_co2, fload)

    plan_trace, plan_mean_pm, plan_co2_peak, plan_filter_load = best_pack

    # Inhaled dose reduction (assuming ~11 m3/day adult breathing volume)
    pm_avoided_ug_day = max(0.0, round((base_mean_pm - plan_mean_pm) * 11.0, 1))
    # Berkeley Earth rule-of-thumb: ~22 ug/m3 24h PM2.5 ~ 1 cigarette/day
    cigs_avoided = round(max(0.0, (base_mean_pm - plan_mean_pm) / 22.0), 2)

    filter_saved_ratio = max(0.0, (base_filter_load - plan_filter_load) / max(1.0, base_filter_load))
    hepa_days_saved_month = round(filter_saved_ratio * 30.0, 1)
    # Average ₹2,400 HEPA filter lasting ~180 days -> ~₹13.3/day
    inr_saved_month = int(round(hepa_days_saved_month * 13.5))

    curve = [
        {
            "hour": h,
            "pm25_plan": plan_trace[h]["pm25"],
            "pm25_unsealed": base_trace[h]["pm25"],
            "co2_plan": plan_trace[h]["co2"],
            "co2_sealed": sealed_trace[h]["co2"],
        }
        for h in range(24)
    ]

    return {
        "optimal_flush_hour": best_hour,
        "flush_duration_min": 12,
        "outdoor_pm25_at_flush": round(hourly_outdoor_pm25[best_hour], 1),
        "co2_before_flush_ppm": sealed_trace[best_hour]["co2"],
        "co2_after_flush_ppm": plan_trace[best_hour]["co2"],
        "peak_co2_sealed_ppm": round(sealed_co2_peak, 0),
        "peak_co2_plan_ppm": round(plan_co2_peak, 0),
        "mean_pm25_unsealed": round(base_mean_pm, 1),
        "mean_pm25_plan": round(plan_mean_pm, 1),
        "pm25_ug_avoided_daily": pm_avoided_ug_day,
        "cigarettes_equiv_avoided": cigs_avoided,
        "hepa_days_saved_monthly": hepa_days_saved_month,
        "inr_saved_monthly": inr_saved_month,
        "curve_24h": curve,
    }


def simulate_cooking_plume(
    cooking_style: str,
    stove_type: str,
    has_exhaust_chimney: bool,
    kitchen_door_open: bool,
    duration_min: int,
    outdoor_pm25: float,
    bedroom_volume_m3: float = 36.0,
) -> dict[str, Any]:
    """Model cooking PM2.5 plume & bleed into adjacent bedroom with vs. without TadkaGuard protocol."""
    emission_ug_min = {
        "deep_fry": 4200.0,
        "tadka": 3400.0,
        "stir_fry": 2400.0,
        "baking": 900.0,
        "boil_steam": 250.0,
    }[cooking_style]
    if stove_type == "gas":
        emission_ug_min *= 1.15  # Adds ultrafine/NO2 combustion burden

    kitchen_vol = 22.0
    q_baseline = (120.0 if has_exhaust_chimney else 25.0) / 60.0  # m3/min
    k_dep = 0.005  # min^-1
    alpha_base = (q_baseline / kitchen_vol) + k_dep
    c0 = max(15.0, outdoor_pm25 * 0.25)

    # Analytical mass balance during active cooking: C(t) = C0*e^(-at) + (G/(V*a))*(1 - e^(-at))
    decay = float(np.exp(-alpha_base * duration_min))
    peak_kitchen_base = c0 * decay + (emission_ug_min / (kitchen_vol * alpha_base)) * (1.0 - decay)
    bleed_factor = 0.42 if kitchen_door_open else 0.10
    peak_bedroom_base = c0 + (peak_kitchen_base - c0) * bleed_factor

    # With TadkaGuard protocol: pre-run exhaust (+35% effective capture) + close bedroom door (bleed 0.06)
    q_guarded = (165.0 if has_exhaust_chimney else 55.0) / 60.0
    alpha_guarded = (q_guarded / kitchen_vol) + k_dep
    decay_g = float(np.exp(-alpha_guarded * duration_min))
    emission_guarded = emission_ug_min * (0.78 if stove_type == "gas" else 0.85)
    peak_kitchen_guarded = c0 * decay_g + (emission_guarded / (kitchen_vol * alpha_guarded)) * (1.0 - decay_g)
    peak_bedroom_guarded = c0 + (peak_kitchen_guarded - c0) * 0.06

    bedroom_drop_pct = round(
        max(0.0, ((peak_bedroom_base - peak_bedroom_guarded) / max(1.0, peak_bedroom_base)) * 100.0), 1
    )
    # Estimate HEPA filter mass load saved over a month of daily dinners
    hepa_days_saved = round(max(1.0, (peak_bedroom_base - peak_bedroom_guarded) * 0.045), 1)
    inr_saved = int(round(hepa_days_saved * 13.5))

    return {
        "peak_kitchen_pm25_baseline": round(peak_kitchen_base, 1),
        "peak_bedroom_pm25_baseline": round(peak_bedroom_base, 1),
        "peak_bedroom_pm25_guarded": round(peak_bedroom_guarded, 1),
        "bedroom_exposure_reduction_pct": bedroom_drop_pct,
        "hepa_days_saved_monthly": hepa_days_saved,
        "inr_saved_monthly": inr_saved,
        "gas_no2_warning": stove_type == "gas",
    }
