import fs from "node:fs/promises";
import path from "node:path";

const IGNORED_DIRS = new Set([
  "node_modules",
  ".venv",
  ".git",
  "__pycache__",
  ".local_data",
  "secrets",
  "dev-dist",
  "e2e",
]);

async function walkFiles(dirPath, predicate) {
  const results = [];
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      results.push(...(await walkFiles(full, predicate)));
    } else if (entry.isFile()) {
      if (!predicate || predicate(full, entry.name)) {
        results.push(full);
      }
    }
  }
  return results;
}

async function readIfExists(filePath) {
  try {
    return await fs.readFile(filePath, "utf-8");
  } catch {
    return null;
  }
}

async function dirExists(dirPath) {
  try {
    const st = await fs.stat(dirPath);
    return st.isDirectory();
  } catch {
    return false;
  }
}

export async function scanBrand(rootDir, { checkDist = true } = {}) {
  const targetFiles = [];
  const collect = async (relDir, exts) => {
    const files = await walkFiles(path.join(rootDir, relDir), (full, name) => {
      if (name === "package-lock.json") return false;
      if (!exts) return true;
      return exts.some((ext) => name.toLowerCase().endsWith(ext));
    });
    targetFiles.push(...files);
  };

  await collect("backend/app", [".py"]);
  await collect("backend/tests", [".py"]);
  await collect("frontend/src", [".ts", ".tsx", ".css", ".js", ".jsx"]);
  await collect("frontend/public", [".js", ".svg", ".txt", ".html"]);
  await collect("docs", [".md"]);

  for (const single of [
    "backend/.env.example",
    "frontend/.env.example",
    "frontend/index.html",
    "frontend/vite.config.ts",
    "frontend/package.json",
  ]) {
    const p = path.join(rootDir, single);
    if ((await readIfExists(p)) !== null) {
      targetFiles.push(p);
    }
  }

  if (checkDist) {
    const distDir = path.join(rootDir, "frontend/dist");
    if (await dirExists(distDir)) {
      const distHtml = path.join(distDir, "index.html");
      const distManifest = path.join(distDir, "manifest.webmanifest");
      for (const f of [distHtml, distManifest]) {
        if ((await readIfExists(f)) !== null) targetFiles.push(f);
      }
      const assetFiles = await walkFiles(path.join(distDir, "assets"), (_f, n) =>
        n.endsWith(".js") || n.endsWith(".css")
      );
      targetFiles.push(...assetFiles);
    }
  }

  const uniqueFiles = [...new Set(targetFiles)];
  const violations = [];

  for (const filePath of uniqueFiles) {
    const raw = await fs.readFile(filePath, "utf-8");
    const rel = path.relative(rootDir, filePath).replaceAll("\\", "/");
    if (/airseal/i.test(raw)) {
      violations.push({ file: rel, pattern: "airseal" });
    }
    const stripped = raw.replace(/c:[/\\]urbanair\b/gi, "");
    if (/\burbanair\b/i.test(stripped)) {
      violations.push({ file: rel, pattern: "urbanair" });
    }
  }

  const requiredAeropureFiles = [
    { rel: "frontend/index.html", pattern: /Aeropure/i },
    { rel: "frontend/vite.config.ts", pattern: /Aeropure/i },
    { rel: "frontend/package.json", pattern: /"name"\s*:\s*"[^"]*aeropure/i },
    { rel: "backend/app/config.py", pattern: /Aeropure/i },
    { rel: "backend/app/routers/notifications.py", pattern: /Aeropure/i },
    { rel: "backend/.env.example", pattern: /Aeropure/i },
    { rel: "frontend/.env.example", pattern: /Aeropure/i },
  ];

  const missingBrand = [];
  for (const req of requiredAeropureFiles) {
    const content = await readIfExists(path.join(rootDir, req.rel));
    if (content === null || !req.pattern.test(content)) {
      missingBrand.push(req.rel);
    }
  }

  return {
    scannedCount: uniqueFiles.length,
    violations,
    missingBrand,
    ok: violations.length === 0 && missingBrand.length === 0,
  };
}

export async function auditEnvExamples(rootDir) {
  const issues = [];

  const fePath = path.join(rootDir, "frontend/.env.example");
  const feContent = await readIfExists(fePath);
  if (feContent === null) {
    issues.push("frontend/.env.example is missing");
  } else {
    const requiredFeKeys = [
      "VITE_API_BASE_URL",
      "VITE_FIREBASE_API_KEY",
      "VITE_FIREBASE_AUTH_DOMAIN",
      "VITE_FIREBASE_PROJECT_ID",
      "VITE_FIREBASE_MESSAGING_SENDER_ID",
      "VITE_FIREBASE_APP_ID",
      "VITE_FIREBASE_VAPID_KEY",
    ];
    for (const key of requiredFeKeys) {
      if (!new RegExp(`^${key}=`, "m").test(feContent)) {
        issues.push(`frontend/.env.example missing key ${key}`);
      }
    }
    if (/VITE_DEV_USER/i.test(feContent)) {
      issues.push("frontend/.env.example must not reference VITE_DEV_USER");
    }
    if (/ALLOW_DEV_AUTH_BYPASS/i.test(feContent)) {
      issues.push("frontend/.env.example must not reference ALLOW_DEV_AUTH_BYPASS");
    }
    if (/airseal/i.test(feContent)) {
      issues.push("frontend/.env.example contains AirSeal branding");
    }
    if (
      /AIza[0-9A-Za-z_-]{20,}/.test(feContent) ||
      /gsk_[0-9A-Za-z]+/.test(feContent) ||
      /-----BEGIN/.test(feContent)
    ) {
      issues.push("frontend/.env.example contains live secret pattern");
    }
    for (const key of [
      "VITE_FIREBASE_API_KEY",
      "VITE_FIREBASE_AUTH_DOMAIN",
      "VITE_FIREBASE_PROJECT_ID",
      "VITE_FIREBASE_MESSAGING_SENDER_ID",
      "VITE_FIREBASE_APP_ID",
      "VITE_FIREBASE_VAPID_KEY",
    ]) {
      const m = feContent.match(new RegExp(`^${key}=(.+)$`, "m"));
      if (m && m[1].trim() && !m[1].trim().startsWith("<") && !m[1].trim().startsWith("your")) {
        issues.push(`frontend/.env.example ${key} must not contain a live value`);
      }
    }
  }

  const bePath = path.join(rootDir, "backend/.env.example");
  const beContent = await readIfExists(bePath);
  if (beContent === null) {
    issues.push("backend/.env.example is missing");
  } else {
    if (!/Aeropure/i.test(beContent)) {
      issues.push("backend/.env.example must mention Aeropure");
    }
    if (/ALLOW_DEV_AUTH_BYPASS/i.test(beContent)) {
      issues.push("backend/.env.example must not contain ALLOW_DEV_AUTH_BYPASS");
    }
    if (/X-Dev-User/i.test(beContent)) {
      issues.push("backend/.env.example must not contain X-Dev-User");
    }
    if (/airseal/i.test(beContent)) {
      issues.push("backend/.env.example contains AirSeal branding");
    }
    if (
      /^GROQ_API_KEY=\S+/m.test(beContent) ||
      /^GEMINI_API_KEY=\S+/m.test(beContent) ||
      /^FIREBASE_CREDENTIALS_JSON=\S+/m.test(beContent) ||
      /^TOMTOM_API_KEY=[A-Za-z0-9_-]{10,}/m.test(beContent) ||
      /-----BEGIN/.test(beContent)
    ) {
      issues.push("backend/.env.example contains live secret value");
    }
  }

  return { issues, ok: issues.length === 0 };
}

export async function auditPipelinePlan(rootDir) {
  const planPath = path.join(rootDir, "docs/AEROPURE_PIPELINE_PLAN.md");
  const content = await readIfExists(planPath);
  if (content === null) {
    return {
      exists: false,
      missingChecks: ["docs/AEROPURE_PIPELINE_PLAN.md does not exist"],
      ok: false,
    };
  }

  const checks = [
    // Citations
    { name: "esri_world_imagery_url", re: /server\.arcgisonline\.com\/ArcGIS\/rest\/services\/World_Imagery\/MapServer\/tile/i },
    { name: "esri_zoom_17", re: /\b17\b/ },
    { name: "esri_zoom_18", re: /\b18\b/ },
    { name: "tile_math_mercantile", re: /mercantile/i },
    { name: "tile_math_mapbox_tilebelt", re: /tilebelt/i },
    { name: "stitched_640", re: /640\s*[x×]\s*640|\b640\b/i },
    { name: "circular_mask", re: /circular\s+mask/i },
    { name: "radius_300_500_400", re: /\b300\s*m?\b.*\b500\s*m?\b|\b400\s*m?\b/is },
    { name: "overpass_primary_url", re: /overpass-api\.de\/api\/interpreter/i },
    { name: "overpass_fallback_url", re: /overpass\.private\.coffee\/api\/interpreter/i },
    { name: "open_meteo_aq_url", re: /air-quality-api\.open-meteo\.com\/v1\/air-quality/i },
    { name: "open_meteo_aq_pm25", re: /\bpm2_5\b/ },
    { name: "open_meteo_aq_pm10", re: /\bpm10\b/ },
    { name: "open_meteo_aq_no2", re: /\bnitrogen_dioxide\b/ },
    { name: "open_meteo_aq_ozone", re: /\bozone\b/ },
    { name: "open_meteo_aq_us_aqi", re: /\bus_aqi\b/ },
    { name: "open_meteo_wx_url", re: /api\.open-meteo\.com\/v1\/forecast/i },
    { name: "open_meteo_wx_temp", re: /\btemperature_2m\b/ },
    { name: "open_meteo_wx_hum", re: /\brelative_humidity_2m\b/ },
    { name: "open_meteo_wx_wind", re: /\bwind_speed_10m\b/ },
    { name: "open_meteo_wx_rad", re: /\bshortwave_radiation\b/ },
    { name: "tomtom_api_key_optional", re: /TOMTOM_API_KEY/ },
    { name: "diurnal_morning_peak", re: /0?8:00\s*[–-]\s*10:30/ },
    { name: "diurnal_evening_peak", re: /17:30\s*[–-]\s*20:30/ },
    { name: "gemini_vision_tool_calling", re: /gemini|google-genai/i },

    // 5 Tool Schemas
    { name: "tool_get_user_location", re: /get_user_location/ },
    { name: "tool_fetch_satellite_patch", re: /fetch_satellite_patch/ },
    { name: "tool_analyze_satellite_vision", re: /analyze_satellite_vision/ },
    { name: "vision_tree_canopy_pct", re: /\btree_canopy_pct\b/ },
    { name: "vision_impervious_concrete_pct", re: /\bimpervious_concrete_pct\b/ },
    { name: "vision_open_water_pct", re: /\bopen_water_pct\b/ },
    { name: "vision_shade_quality", re: /\bshade_quality\b/ },
    { name: "vision_visual_notes", re: /\bvisual_notes\b/ },
    { name: "tool_fetch_environment_and_traffic", re: /fetch_environment_and_traffic/ },
    { name: "tool_compute_hourly_safety_score", re: /compute_hourly_safety_score/ },

    // Deterministic Math
    { name: "deterministic_scoring_math", re: /(score|safety_score|hourly).*(=|clamp|min|max|weight)/i },
    { name: "zero_llm_guessing", re: /(zero|no)\s+(llm|ai)\s+(guess|hallucinat|estimat)/i },

    // Mitigations
    { name: "overpass_timeout_10s", re: /\b10\s*(s|sec|seconds)\b/i },
    { name: "overpass_cache_24h", re: /\b24\s*(h|hr|hrs|hour|hours)\b|24-hour/i },
    { name: "esri_imagery_age_mitigation", re: /(esri|imagery|satellite).{0,120}(age|staleness|outdated|old)/is },
    { name: "osm_cross_check", re: /(cross[- ]?check|osm).{0,120}(geometry|vision|landuse|park|water)/is },

    // Modular Layout, Env & Unit Test Plan
    { name: "modular_tools_dir", re: /\btools\// },
    { name: "modular_api_dir", re: /\bapi\// },
    { name: "modular_frontend_dir", re: /\bfrontend\// },
    { name: "frontend_circular_satellite_view", re: /circular.*satellite|satellite.*circular/is },
    { name: "frontend_24h_chart", re: /24[- ]?hour|hourly\s+chart/i },
    { name: "frontend_best_avoid_badges", re: /best\s*time/i },
    { name: "frontend_avoid_badge", re: /avoid/i },
    { name: "unit_test_plan", re: /unit[- ]?test/i },

    // Explicit Objective Response-Clarity Rubric
    { name: "clarity_rubric_section", re: /clarity\s+rubric/i },
    { name: "clarity_rubric_single_read", re: /single[- ]?read|one\s+read/i },
    { name: "clarity_rubric_non_technical", re: /non-technical|plain\s+language|jargon/i },
  ];

  const missingChecks = [];
  for (const chk of checks) {
    if (!chk.re.test(content)) {
      missingChecks.push(chk.name);
    }
  }

  return {
    exists: true,
    checkedCount: checks.length,
    missingChecks,
    ok: missingChecks.length === 0,
  };
}

const FORBIDDEN_R4_TERMS = [
  "arcgisonline.com",
  "World_Imagery",
  "mercantile",
  "tilebelt",
  "overpass-api.de",
  "overpass.private.coffee",
  "api.tomtom.com",
  "TOMTOM_API_KEY",
  "fetch_satellite_patch",
  "analyze_satellite_vision",
  "fetch_environment_and_traffic",
  "compute_hourly_safety_score",
  "shortwave_radiation",
  "us_aqi",
];

export async function auditR4ScopeBoundary(rootDir) {
  const issues = [];

  for (const forbiddenDir of ["tools", "api", "backend/app/tools"]) {
    if (await dirExists(path.join(rootDir, forbiddenDir))) {
      issues.push(`Forbidden R4 implementation directory exists: ${forbiddenDir}`);
    }
  }

  const reqTxt = await readIfExists(path.join(rootDir, "backend/requirements.txt"));
  if (reqTxt !== null && /\bmercantile\b/i.test(reqTxt)) {
    issues.push("backend/requirements.txt must not include mercantile");
  }

  const fePkg = await readIfExists(path.join(rootDir, "frontend/package.json"));
  if (fePkg !== null && /tilebelt/i.test(fePkg)) {
    issues.push("frontend/package.json must not include tilebelt");
  }

  const scanDirs = [
    "backend/app",
    "backend/tests",
    "frontend/src",
    "frontend/public",
  ];

  for (const relDir of scanDirs) {
    const files = await walkFiles(path.join(rootDir, relDir), (_full, name) =>
      /\.(py|ts|tsx|js|jsx|json|css|html)$/i.test(name)
    );
    for (const filePath of files) {
      const content = await fs.readFile(filePath, "utf-8");
      const rel = path.relative(rootDir, filePath).replaceAll("\\", "/");
      for (const term of FORBIDDEN_R4_TERMS) {
        if (content.includes(term)) {
          issues.push(`Forbidden R4 term '${term}' found in ${rel}`);
        }
      }
    }
  }

  return { issues, ok: issues.length === 0 };
}
