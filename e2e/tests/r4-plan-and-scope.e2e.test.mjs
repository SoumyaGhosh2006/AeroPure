import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, test } from "node:test";

import {
  auditEnvExamples,
  auditPipelinePlan,
  auditR4ScopeBoundary,
  scanBrand,
} from "../lib/staticAudit.mjs";
import { REPO_ROOT } from "../lib/viteBuild.mjs";

async function readPlan() {
  return fs.readFile(path.join(REPO_ROOT, "docs/AEROPURE_PIPELINE_PLAN.md"), "utf-8");
}

describe("R4 Pre-Code Architecture Plan & Zero-Pipeline Scope Boundary (Feature #9, T4-S7)", () => {
  // ── Tier 1: R4 Plan Completeness ──────────────────────────────────────────

  test("T1-E1: docs/AEROPURE_PIPELINE_PLAN.md exists and is non-empty Markdown", async () => {
    const content = await readPlan();
    assert.ok(content.trim().length > 500, "Plan document appears empty or stubbed");
    assert.match(content, /^#\s+/m);
  });

  test("T1-E2: Plan cites Esri World Imagery REST tile URL and Zoom 17/18 specifications", async () => {
    const content = await readPlan();
    assert.match(
      content,
      /server\.arcgisonline\.com\/ArcGIS\/rest\/services\/World_Imagery\/MapServer\/tile/i
    );
    assert.match(content, /\b17\b/);
    assert.match(content, /\b18\b/);
  });

  test("T1-E3: Plan cites Python mercantile, Node @mapbox/tilebelt, 640x640 stitched PNG, circular mask, and 300m-500m (default 400m) radius", async () => {
    const content = await readPlan();
    assert.match(content, /\bmercantile\b/i);
    assert.match(content, /tilebelt/i);
    assert.match(content, /640\s*[x×]\s*640/i);
    assert.match(content, /circular\s+mask/i);
    assert.match(content, /\b300\s*m?\b/);
    assert.match(content, /\b500\s*m?\b/);
    assert.match(content, /\b400\s*m?\b/);
  });

  test("T1-E4: Plan cites Overpass API primary and fallback interpreter URLs", async () => {
    const content = await readPlan();
    assert.match(content, /overpass-api\.de\/api\/interpreter/i);
    assert.match(content, /overpass\.private\.coffee\/api\/interpreter/i);
  });

  test("T1-E5: Plan cites Open-Meteo Air Quality and Forecast endpoints with all required hourly parameters", async () => {
    const content = await readPlan();
    assert.match(content, /air-quality-api\.open-meteo\.com\/v1\/air-quality/i);
    for (const p of ["pm2_5", "pm10", "nitrogen_dioxide", "ozone", "us_aqi"]) {
      assert.match(content, new RegExp(`\\b${p}\\b`), `Missing AQ parameter ${p}`);
    }
    assert.match(content, /api\.open-meteo\.com\/v1\/forecast/i);
    for (const p of [
      "temperature_2m",
      "relative_humidity_2m",
      "wind_speed_10m",
      "shortwave_radiation",
    ]) {
      assert.match(content, new RegExp(`\\b${p}\\b`), `Missing Weather parameter ${p}`);
    }
  });

  test("T1-E6: Plan cites optional TOMTOM_API_KEY, diurnal peak-hour road-class fallback (08:00-10:30, 17:30-20:30), and Gemini Vision/Tool Calling", async () => {
    const content = await readPlan();
    assert.match(content, /TOMTOM_API_KEY/);
    assert.match(content, /TomTom/i);
    assert.match(content, /0?8:00\s*[–-]\s*10:30/);
    assert.match(content, /17:30\s*[–-]\s*20:30/);
    assert.match(content, /gemini|google-genai/i);
  });

  test("T1-E7: Plan defines all 5 deterministic tool schemas and structured vision JSON output fields", async () => {
    const content = await readPlan();
    for (const fn of [
      "get_user_location",
      "fetch_satellite_patch",
      "analyze_satellite_vision",
      "fetch_environment_and_traffic",
      "compute_hourly_safety_score",
    ]) {
      assert.match(content, new RegExp(`\\b${fn}\\b`), `Missing tool schema ${fn}`);
    }
    for (const key of [
      "tree_canopy_pct",
      "impervious_concrete_pct",
      "open_water_pct",
      "shade_quality",
      "visual_notes",
    ]) {
      assert.match(content, new RegExp(`\\b${key}\\b`), `Missing vision JSON key ${key}`);
    }
  });

  test("T1-E8: Plan specifies deterministic hourly safety scoring math combining regional AQI and hyperlocal modifiers", async () => {
    const content = await readPlan();
    assert.match(content, /(score|safety_score|hourly).*(=|clamp|min|max|weight)/i);
    assert.match(content, /(zero|no)\s+(llm|ai)\s+(guess|hallucinat|estimat)/i);
  });

  test("T1-E9: Plan documents Overpass (10s timeout, fallback, 24h cache) and Esri imagery age + OSM cross-check mitigations", async () => {
    const content = await readPlan();
    assert.match(content, /\b10\s*(s|sec|seconds)\b/i);
    assert.match(content, /\b24\s*(h|hr|hrs|hour|hours)\b|24-hour/i);
    assert.match(content, /(esri|imagery|satellite).{0,150}(age|staleness|outdated|old)/is);
    assert.match(content, /(cross[- ]?check|osm).{0,150}(geometry|vision|landuse|park|water)/is);
  });

  test("T1-E10: Plan specifies modular tools/+api/+frontend/ layout, UI elements, .env.example additions, and 5-stage unit-test plan", async () => {
    const content = await readPlan();
    assert.match(content, /\btools\//);
    assert.match(content, /\bapi\//);
    assert.match(content, /\bfrontend\//);
    assert.match(content, /circular.*satellite|satellite.*circular/is);
    assert.match(content, /24[- ]?hour|hourly\s+chart/i);
    assert.match(content, /best\s*time/i);
    assert.match(content, /avoid/i);
    assert.match(content, /unit[- ]?test/i);
  });

  test("T1-E11: Plan contains an explicit objective Response-Clarity Rubric (single-read, non-technical, zero ungrounded numbers)", async () => {
    const content = await readPlan();
    assert.match(content, /clarity\s+rubric/i);
    assert.match(content, /single[- ]?read|one\s+read/i);
    assert.match(content, /non-technical|plain\s+language|jargon/i);
  });

  // ── Tier 2: R4 Scope Boundary Enforcement ─────────────────────────────────

  test("T2-E1: backend/requirements.txt and frontend/package.json omit mercantile and tilebelt", async () => {
    const reqTxt = await fs.readFile(path.join(REPO_ROOT, "backend/requirements.txt"), "utf-8");
    const fePkg = await fs.readFile(path.join(REPO_ROOT, "frontend/package.json"), "utf-8");
    assert.doesNotMatch(reqTxt, /\bmercantile\b/i);
    assert.doesNotMatch(fePkg, /tilebelt/i);
  });

  test("T2-E2: backend/ and frontend/ contain zero Esri, Overpass, or TomTom URLs/keys", async () => {
    const audit = await auditR4ScopeBoundary(REPO_ROOT);
    const urlIssues = audit.issues.filter((i) =>
      /arcgisonline|World_Imagery|overpass|tomtom|TOMTOM_API_KEY/i.test(i)
    );
    assert.deepEqual(urlIssues, []);
  });

  test("T2-E3: backend/ and frontend/ contain zero 5-stage pipeline function names", async () => {
    const audit = await auditR4ScopeBoundary(REPO_ROOT);
    const fnIssues = audit.issues.filter((i) =>
      /fetch_satellite_patch|analyze_satellite_vision|fetch_environment_and_traffic|compute_hourly_safety_score/.test(
        i
      )
    );
    assert.deepEqual(fnIssues, []);
  });

  test("T2-E4: backend/app/services/aqi_weather.py contains only Phase 1 Open-Meteo fields (no us_aqi, shortwave_radiation, ozone)", async () => {
    const aqiPy = await fs.readFile(
      path.join(REPO_ROOT, "backend/app/services/aqi_weather.py"),
      "utf-8"
    );
    assert.doesNotMatch(aqiPy, /\bus_aqi\b|\bshortwave_radiation\b|\bozone\b/);
  });

  test("T2-E5: Forbidden pipeline implementation directories (tools/, api/, backend/app/tools/) do not exist", async () => {
    for (const rel of ["tools", "api", "backend/app/tools"]) {
      let exists = true;
      try {
        await fs.stat(path.join(REPO_ROOT, rel));
      } catch {
        exists = false;
      }
      assert.equal(exists, false, `Forbidden R4 directory exists: ${rel}`);
    }
  });

  test("T2-E6: docs/AEROPURE_PIPELINE_PLAN.md uses Aeropure branding and contains zero AirSeal/non-path UrbanAir strings", async () => {
    const content = await readPlan();
    assert.match(content, /Aeropure/i);
    assert.doesNotMatch(content, /airseal/i);
    const stripped = content.replace(/c:[/\\]urbanair\b/gi, "");
    assert.doesNotMatch(stripped, /\burbanair\b/i);
  });

  test("T2-E7: Full automated R4 scope boundary audit passes with zero violations", async () => {
    const audit = await auditR4ScopeBoundary(REPO_ROOT);
    assert.deepEqual(audit.issues, []);
    assert.equal(audit.ok, true);
  });

  // ── Tier 4: Scenario T4-S7 ────────────────────────────────────────────────

  test("T4-S7: Integrated R1 Brand, .env.example Hygiene, R4 Plan Completeness & Scope-Boundary Gate", async () => {
    const brand = await scanBrand(REPO_ROOT, { checkDist: false });
    assert.deepEqual(brand.violations, []);
    assert.deepEqual(brand.missingBrand, []);
    assert.equal(brand.ok, true);

    const envAudit = await auditEnvExamples(REPO_ROOT);
    assert.deepEqual(envAudit.issues, []);
    assert.equal(envAudit.ok, true);

    const planAudit = await auditPipelinePlan(REPO_ROOT);
    assert.deepEqual(planAudit.missingChecks, []);
    assert.equal(planAudit.ok, true);

    const scopeAudit = await auditR4ScopeBoundary(REPO_ROOT);
    assert.deepEqual(scopeAudit.issues, []);
    assert.equal(scopeAudit.ok, true);
  });
});
