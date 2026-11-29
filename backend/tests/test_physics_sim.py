"""Unit tests for coupled PM2.5/CO2 mass balance, 2D Age-of-Air heatmap, and cooking plume math."""

from app.models.schemas import (
    RoomDimensions,
    RoomLeak,
    RoomObstacle,
    RoomOpening,
    RoomPointPct,
    VisionRoomGeometry,
)
from app.services.physics_sim import (
    compute_room_heatmap,
    simulate_24h_and_flush,
    simulate_cooking_plume,
)
from app.services.purifier_catalog import resolve_purifier_cadr
from app.services.room_vision import _build_default_room_extraction, rasterize_room_geometry


def test_2d_heatmap_optimizes_corner_purifier():
    extracted = _build_default_room_extraction("Test Bedroom")
    res = compute_room_heatmap(
        grid=extracted.grid_20x20,
        room_volume_m3=extracted.dimensions_m.volume_m3,
        cadr_m3h=230.0,
        outdoor_pm25=340.0,
        outdoor_wind_kmh=5.0,
        is_window_open=False,
    )
    assert len(res.age_of_air_grid) == 20
    assert len(res.age_of_air_grid[0]) == 20
    assert len(res.pm25_grid) == 20
    assert res.current_purifier_xy == (1, 1)
    assert res.optimal_efficiency > res.current_efficiency
    assert res.age_of_air_reduction_pct > 5.0
    assert res.short_circuit_warning is not None  # Corner warning expected


def test_2d_heatmap_flags_short_circuit_near_open_window():
    extracted = _build_default_room_extraction("Window Test")
    res = compute_room_heatmap(
        grid=extracted.grid_20x20,
        room_volume_m3=40.0,
        cadr_m3h=230.0,
        outdoor_pm25=200.0,
        outdoor_wind_kmh=10.0,
        is_window_open=True,
        override_purifier_xy=(1, 8),  # Directly adjacent to top WINDOW row (0, 6..12)
    )
    assert res.short_circuit_warning is not None
    assert "escapes outside" in res.short_circuit_warning.lower()


def test_coupled_mass_balance_finds_flush_window_and_reduces_co2_and_pm25():
    pm25_24 = [310, 325, 340, 355, 360, 350, 330, 295, 260, 220, 185, 160,
               145, 138, 132, 142, 168, 210, 255, 290, 315, 330, 335, 320]
    wind_24 = [3.2, 2.8, 2.5, 2.4, 2.6, 3.0, 3.8, 4.5, 5.5, 7.2, 9.0, 10.5,
               11.2, 11.8, 12.0, 10.4, 8.2, 5.8, 4.2, 3.6, 3.4, 3.1, 3.0, 3.1]

    sim = simulate_24h_and_flush(
        hourly_outdoor_pm25=[float(x) for x in pm25_24],
        hourly_wind_kmh=[float(x) for x in wind_24],
        room_volume_m3=36.0,
        adults=2,
        kids=1,
        elderly=0,
        cadr_m3h=240.0,
        purifier_efficiency=0.85,
        sealing_applied=True,
        dinner_hour=20,
    )
    assert 10 <= sim["optimal_flush_hour"] <= 17
    assert sim["peak_co2_plan_ppm"] < sim["peak_co2_sealed_ppm"]
    assert sim["mean_pm25_plan"] < sim["mean_pm25_unsealed"]
    assert sim["pm25_ug_avoided_daily"] > 0
    assert sim["inr_saved_monthly"] > 0
    assert len(sim["curve_24h"]) == 24


def test_cooking_plume_tadka_reduces_bedroom_exposure():
    res = simulate_cooking_plume(
        cooking_style="tadka",
        stove_type="gas",
        has_exhaust_chimney=True,
        kitchen_door_open=True,
        duration_min=25,
        outdoor_pm25=300.0,
    )
    assert res["peak_bedroom_pm25_guarded"] < res["peak_bedroom_pm25_baseline"]
    assert res["bedroom_exposure_reduction_pct"] > 50.0
    assert res["hepa_days_saved_monthly"] >= 1.0
    assert res["gas_no2_warning"] is True


def test_rasterizer_and_purifier_catalog():
    geom = VisionRoomGeometry(
        dimensions_m=RoomDimensions(length_m=4.5, width_m=3.8, height_m=3.0),
        openings=[
            RoomOpening(wall="north", kind="WINDOW", start_pct=20.0, end_pct=70.0),
            RoomOpening(wall="east", kind="DOOR", start_pct=75.0, end_pct=90.0),
        ],
        obstacles=[RoomObstacle(label="bed", x_pct=10.0, y_pct=30.0, w_pct=35.0, h_pct=35.0)],
        purifier_xy_pct=RoomPointPct(x_pct=20.0, y_pct=45.0),  # Intentionally inside bed -> should nudge to FREE
        leaks=[
            RoomLeak(
                leak_type="window_gap",
                location_desc="North window gap",
                severity="medium",
                diy_fix="Apply adhesive foam tape along sash.",
                estimated_cost_inr=120,
            )
        ],
        purifier_detected=True,
        purifier_issue="Close to bed",
        summary="Test rasterized bedroom",
    )
    ext = rasterize_room_geometry(geom)
    assert len(ext.grid_20x20) == 20
    assert "WINDOW" in ext.grid_20x20[0]
    assert any(row[19] == "DOOR" for row in ext.grid_20x20)
    assert sum(cell == "PURIFIER" for row in ext.grid_20x20 for cell in row) == 1
    assert resolve_purifier_cadr("Xiaomi Smart Air Purifier 4 Lite", 230.0) == 360.0
    assert resolve_purifier_cadr("DIY CR Box", None) == 340.0


def test_us_epa_aqi_to_pm25_calibration():
    from app.services.aqi_weather import pm25_to_indian_naqi, us_epa_aqi_to_pm25

    # US EPA AQI 150 corresponds to 55.4 ug/m3 -> Indian NAQI ~92
    pm25 = us_epa_aqi_to_pm25(150)
    assert 55.0 <= pm25 <= 56.0
    assert 85 <= pm25_to_indian_naqi(pm25) <= 100
