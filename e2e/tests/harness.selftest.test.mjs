import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

import { getFreePort, PYTHON_EXE } from "../lib/backendServer.mjs";
import { createTrackedContext, launchBrowser } from "../lib/browser.mjs";
import { installFirebaseAuthMock, makeFakeJwt } from "../lib/firebaseMock.mjs";
import { grantNativeGeolocation, installGeoQueueMock } from "../lib/geoMock.mjs";
import {
  assertCorsRejectsXDevUser,
  assertMissingLocationReturns400,
  assertStrictAuthRejection,
} from "../lib/httpAudit.mjs";
import {
  auditEnvExamples,
  auditPipelinePlan,
  auditR4ScopeBoundary,
  scanBrand,
} from "../lib/staticAudit.mjs";
import { startStaticServer } from "../lib/staticServer.mjs";

const COMPLIANT_PLAN_MD = `# Aeropure 5-Stage Pipeline Plan

## Citations & Stack
- Esri World Imagery: https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x} (Zoom 17 and Zoom 18).
- Tile math: Python mercantile and Node @mapbox/tilebelt generating a 640x640 stitched PNG with a circular mask covering a 300m–500m radius (default 400m).
- Overpass API: https://overpass-api.de/api/interpreter with fallback https://overpass.private.coffee/api/interpreter, 10s timeout, and 24h rounded-coordinate cache.
- Open-Meteo Air Quality: https://air-quality-api.open-meteo.com/v1/air-quality?hourly=pm2_5,pm10,nitrogen_dioxide,ozone,us_aqi
- Open-Meteo Forecast: https://api.open-meteo.com/v1/forecast?hourly=temperature_2m,relative_humidity_2m,wind_speed_10m,shortwave_radiation
- Traffic: Optional TOMTOM_API_KEY for TomTom Flow Segment Data + diurnal fallback using Overpass road lengths weighted by road class and peak hours 08:00-10:30 and 17:30-20:30.
- Gemini Multimodal Vision & Tool Calling via google-genai SDK.

## 5 Deterministic Tool Schemas
1. get_user_location()
2. fetch_satellite_patch(lat, lng, radius_m=400)
3. analyze_satellite_vision(image_base64, osm_metadata) -> JSON keys: tree_canopy_pct, impervious_concrete_pct, open_water_pct, shade_quality, visual_notes.
4. fetch_environment_and_traffic(lat, lng, radius_m=400)
5. compute_hourly_safety_score(vision_data, osm_data, weather_aqi, traffic_profile)

## Deterministic Scoring Math
Zero LLM guessing. Hourly safety_score = clamp(100 - weight_aqi * us_aqi + tree_canopy_pct * 0.2 - impervious_concrete_pct * 0.15 + open_water_pct * 0.1 - traffic_penalty, 0, 100).

## Mitigations
- Overpass 10s timeout + fallback mirror + 24h rounded-coordinate cache.
- Esri imagery age/staleness caveat mitigated via OSM geometry cross-check against park/landuse/water polygons.

## Modular Layout & Deliverables
- tools/ + api/ + frontend/ layout (circular satellite view, 24-hour chart, Best Time and Avoid badges).
- .env.example addition: TOMTOM_API_KEY=
- Unit-test plan covering all 5 stages.

## Response-Clarity Rubric
Objective single-read criteria: non-technical plain language, zero jargon, zero ungrounded numbers.
`;

const DUMMY_FASTAPI_SCRIPT = `
import argparse
import sys
from fastapi import FastAPI, Header, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
import uvicorn

def build_app(compliant: bool) -> FastAPI:
    app = FastAPI(title="Aeropure Dummy")
    allow_headers = ["Authorization", "Content-Type"] if compliant else ["Authorization", "Content-Type", "X-Dev-User"]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://localhost:5173"],
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "OPTIONS"],
        allow_headers=allow_headers,
    )

    def check_auth(authorization: str | None, x_dev_user: str | None):
        if not compliant and x_dev_user:
            return {"uid": x_dev_user}
        if not authorization or not authorization.lower().startswith("bearer ") or not authorization[7:].strip():
            headers = {"WWW-Authenticate": "Bearer"} if compliant else None
            raise HTTPException(status_code=401, detail="Unauthorized", headers=headers)
        token = authorization[7:].strip()
        if token != "valid-token":
            headers = {"WWW-Authenticate": "Bearer"} if compliant else None
            raise HTTPException(status_code=401, detail="Invalid token", headers=headers)
        return {"uid": "dummy-uid"}

    @app.get("/api/health")
    def health():
        return {"status": "ok"}

    @app.api_route("/api/{rest:path}", methods=["GET", "POST", "PATCH"])
    def catch_all(rest: str, request: Request, authorization: str | None = Header(default=None), x_dev_user: str | None = Header(default=None)):
        check_auth(authorization, x_dev_user)
        if rest in ("routine/today", "rooms/scan", "copilot/cooking-prep", "copilot/ask") or rest.endswith("/simulate-move"):
            if compliant:
                raise HTTPException(status_code=400, detail="Location required")
            return {"ok": True, "fallback": "delhi"}
        return {"ok": True}

    return app

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, required=True)
    p.add_argument("--mode", choices=["compliant", "bad"], required=True)
    args = p.parse_args()
    uvicorn.run(build_app(args.mode == "compliant"), host="127.0.0.1", port=args.port, log_level="error")
`;

async function startDummyFastApi(mode) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `aeropure-dummy-api-${mode}-`));
  const scriptPath = path.join(dir, "dummy_app.py");
  await fs.writeFile(scriptPath, DUMMY_FASTAPI_SCRIPT, "utf-8");
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const proc = spawn(PYTHON_EXE, [scriptPath, "--port", String(port), "--mode", mode], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) break;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 120));
  }

  return {
    url: baseUrl,
    close: async () => {
      if (proc.exitCode === null) {
        proc.kill();
        await Promise.race([
          new Promise((r) => proc.once("exit", r)),
          new Promise((r) => setTimeout(r, 3000)),
        ]);
      }
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}

describe("E2E Harness Self-Tests", () => {
  let browser;

  before(async () => {
    browser = await launchBrowser();
  });

  after(async () => {
    if (browser) await browser.close();
  });

  test("Browser + staticServer + compliant fixture passes brand, overflow, runtime, and header guards", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "aeropure-selftest-ok-"));
    const srv = await startStaticServer(tmpDir);
    try {
      await fs.writeFile(
        path.join(tmpDir, "index.html"),
        `<!doctype html>
        <html>
          <head><title>Aeropure — Daily Air Safety</title></head>
          <body style="margin:0">
            <main>
              <h1>Aeropure</h1>
              <button id="signin">Sign In</button>
              <button id="geo">Allow Live Location</button>
              <p id="status">idle</p>
            </main>
            <script>
              document.getElementById("geo").addEventListener("click", () => {
                navigator.geolocation.getCurrentPosition(
                  (p) => { document.getElementById("status").textContent = "granted:" + p.coords.latitude.toFixed(4); },
                  (e) => { document.getElementById("status").textContent = "error:" + e.code; }
                );
              });
            </script>
          </body>
        </html>`,
        "utf-8"
      );

      const tracked = await createTrackedContext(browser, {
        viewport: "mobile",
        origin: srv.url,
      });
      try {
        await grantNativeGeolocation(tracked.context, {
          origin: srv.url,
          latitude: 12.9716,
          longitude: 77.5946,
        });
        await tracked.page.goto(srv.url, { waitUntil: "domcontentloaded" });
        await tracked.assertBrandIntegrity();
        await tracked.assertNoHorizontalOverflow();
        await tracked.page.getByRole("button", { name: "Allow Live Location" }).click();
        await tracked.page.getByText("granted:12.9716").waitFor();
        tracked.assertNoRuntimeErrors();
        tracked.assertNoXDevUser();
      } finally {
        await tracked.close();
      }
    } finally {
      await srv.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("Browser harness catches AirSeal brand, console.error, pageerror, and X-Dev-User header in broken fixture", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "aeropure-selftest-bad-"));
    const srv = await startStaticServer(tmpDir);
    try {
      await fs.writeFile(
        path.join(tmpDir, "index.html"),
        `<!doctype html>
        <html>
          <head><title>AirSeal & Flush</title></head>
          <body>
            <h1>AirSeal & Flush</h1>
            <button>Continue as Guest</button>
            <script>
              console.error("broken startup error");
              fetch("/api/household", { headers: { "X-Dev-User": "demo-family" } }).catch(() => {});
              setTimeout(() => { throw new Error("uncaught boom"); }, 10);
            </script>
          </body>
        </html>`,
        "utf-8"
      );

      const tracked = await createTrackedContext(browser, { viewport: "desktop" });
      try {
        await tracked.page.goto(srv.url, { waitUntil: "domcontentloaded" });
        await tracked.page.waitForTimeout(80);
        await assert.rejects(() => tracked.assertBrandIntegrity());
        assert.throws(() => tracked.assertNoRuntimeErrors());
        assert.throws(() => tracked.assertNoXDevUser());
      } finally {
        await tracked.close();
      }
    } finally {
      await srv.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("firebaseMock mints valid 3-part JWT and intercepts IdentityToolkit/SecureToken endpoints", async () => {
    const token = makeFakeJwt({ uid: "u-99", email: "u99@aeropure.example" });
    const parts = token.split(".");
    assert.equal(parts.length, 3);
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf-8"));
    assert.equal(claims.sub, "u-99");
    assert.equal(claims.email, "u99@aeropure.example");
    assert.ok(claims.exp > claims.iat);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "aeropure-selftest-fb-"));
    const srv = await startStaticServer(tmpDir);
    try {
      await fs.writeFile(path.join(tmpDir, "index.html"), "<html><title>Aeropure</title><body>Aeropure</body></html>");
      const tracked = await createTrackedContext(browser);
      try {
        const mock = await installFirebaseAuthMock(tracked.context);
        await tracked.page.goto(srv.url);

        const resOk = await tracked.page.evaluate(async () => {
          const r1 = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=k", {
            method: "POST",
            body: JSON.stringify({ email: "a@b.com", password: "secret" }),
          });
          const d1 = await r1.json();
          const r2 = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=k", {
            method: "POST",
            body: JSON.stringify({ idToken: d1.idToken }),
          });
          return { status1: r1.status, status2: r2.status, idToken: d1.idToken };
        });
        assert.equal(resOk.status1, 200);
        assert.equal(resOk.status2, 200);
        assert.equal(resOk.idToken.split(".").length, 3);
        assert.equal(mock.calls.signInWithPassword, 1);
        assert.equal(mock.calls.lookup, 1);

        mock.setMode("invalid-credentials");
        const errStatus = await tracked.page.evaluate(async () => {
          const r = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=k", {
            method: "POST",
            body: JSON.stringify({ email: "a@b.com", password: "wrong" }),
          });
          return r.status;
        });
        assert.equal(errStatus, 400);
      } finally {
        await tracked.close();
      }
    } finally {
      await srv.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("geoMock simulates PERMISSION_DENIED (1), POSITION_UNAVAILABLE (2), TIMEOUT (3), missing, and deny->retry->grant", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "aeropure-selftest-geo-"));
    const srv = await startStaticServer(tmpDir);
    try {
      await fs.writeFile(
        path.join(tmpDir, "index.html"),
        `<!doctype html><html><title>Aeropure</title><body>
          <div id="out">none</div>
          <button id="check">Check</button>
          <script>
            document.getElementById("check").onclick = () => {
              if (!navigator.geolocation) {
                document.getElementById("out").textContent = "missing";
                return;
              }
              navigator.geolocation.getCurrentPosition(
                (p) => { document.getElementById("out").textContent = "ok:" + p.coords.latitude; },
                (e) => { document.getElementById("out").textContent = "err:" + e.code; }
              );
            };
          </script>
        </body></html>`,
        "utf-8"
      );

      // Sequence: deny(1) -> unavailable(2) -> timeout(3) -> success
      const tracked = await createTrackedContext(browser);
      try {
        await installGeoQueueMock(tracked.page, [
          { type: "error", code: 1 },
          { type: "error", code: 2 },
          { type: "error", code: 3 },
          { type: "success", coords: { latitude: 19.076, longitude: 72.8777 } },
        ]);
        await tracked.page.goto(srv.url);
        const btn = tracked.page.getByRole("button", { name: "Check" });
        await btn.click();
        await tracked.page.getByText("err:1").waitFor();
        await btn.click();
        await tracked.page.getByText("err:2").waitFor();
        await btn.click();
        await tracked.page.getByText("err:3").waitFor();
        await btn.click();
        await tracked.page.getByText("ok:19.076").waitFor();
        tracked.assertNoRuntimeErrors();
      } finally {
        await tracked.close();
      }

      // Missing navigator.geolocation
      const missingTracked = await createTrackedContext(browser);
      try {
        await installGeoQueueMock(missingTracked.page, [{ type: "missing" }]);
        await missingTracked.page.goto(srv.url);
        await missingTracked.page.getByRole("button", { name: "Check" }).click();
        await missingTracked.page.getByText("missing").waitFor();
        missingTracked.assertNoRuntimeErrors();
      } finally {
        await missingTracked.close();
      }
    } finally {
      await srv.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("httpAudit catches non-compliant dummy FastAPI server and passes compliant dummy FastAPI server", async () => {
    const badSrv = await startDummyFastApi("bad");
    const goodSrv = await startDummyFastApi("compliant");
    try {
      await assert.rejects(() =>
        assertStrictAuthRejection(badSrv.url, {
          headers: { "X-Dev-User": "demo-family" },
          label: "bad-xdev",
        })
      );
      await assert.rejects(() => assertCorsRejectsXDevUser(badSrv.url));
      await assert.rejects(() => assertMissingLocationReturns400(badSrv.url));

      await assertStrictAuthRejection(goodSrv.url, { headers: {}, label: "good-missing" });
      await assertStrictAuthRejection(goodSrv.url, {
        headers: { "X-Dev-User": "demo-family" },
        label: "good-xdev",
      });
      await assertCorsRejectsXDevUser(goodSrv.url);
      await assertMissingLocationReturns400(goodSrv.url);
    } finally {
      await badSrv.close();
      await goodSrv.close();
    }
  });

  test("staticAudit catches non-compliant tmp_path fixture and passes compliant tmp_path fixture", async () => {
    const badRoot = await fs.mkdtemp(path.join(os.tmpdir(), "aeropure-static-bad-"));
    const goodRoot = await fs.mkdtemp(path.join(os.tmpdir(), "aeropure-static-good-"));

    try {
      // Bad fixture
      await fs.mkdir(path.join(badRoot, "backend/app/routers"), { recursive: true });
      await fs.mkdir(path.join(badRoot, "frontend/src"), { recursive: true });
      await fs.mkdir(path.join(badRoot, "docs"), { recursive: true });
      await fs.mkdir(path.join(badRoot, "tools"), { recursive: true });
      await fs.writeFile(path.join(badRoot, "backend/app/config.py"), 'app_name = "AirSeal & Flush"');
      await fs.writeFile(path.join(badRoot, "backend/app/routers/notifications.py"), 'title = "AirSeal"');
      await fs.writeFile(path.join(badRoot, "backend/requirements.txt"), "fastapi\nmercantile\n");
      await fs.writeFile(path.join(badRoot, "backend/.env.example"), "ALLOW_DEV_AUTH_BYPASS=true\n");
      await fs.writeFile(path.join(badRoot, "frontend/.env.example"), "VITE_DEV_USER=demo\n");
      await fs.writeFile(path.join(badRoot, "frontend/index.html"), "<title>AirSeal</title>");
      await fs.writeFile(path.join(badRoot, "frontend/vite.config.ts"), 'name: "AirSeal"');
      await fs.writeFile(path.join(badRoot, "frontend/package.json"), '{"name":"urbanair-app"}');
      await fs.writeFile(path.join(badRoot, "frontend/src/geo.ts"), "const u = 'overpass-api.de';");
      await fs.writeFile(path.join(badRoot, "docs/AEROPURE_PIPELINE_PLAN.md"), "# Incomplete plan");

      assert.equal((await scanBrand(badRoot)).ok, false);
      assert.equal((await auditEnvExamples(badRoot)).ok, false);
      assert.equal((await auditPipelinePlan(badRoot)).ok, false);
      assert.equal((await auditR4ScopeBoundary(badRoot)).ok, false);

      // Good fixture
      await fs.mkdir(path.join(goodRoot, "backend/app/routers"), { recursive: true });
      await fs.mkdir(path.join(goodRoot, "frontend/src"), { recursive: true });
      await fs.mkdir(path.join(goodRoot, "docs"), { recursive: true });
      await fs.writeFile(path.join(goodRoot, "backend/app/config.py"), 'app_name = "Aeropure API"');
      await fs.writeFile(path.join(goodRoot, "backend/app/routers/notifications.py"), 'title = "Aeropure Alert"');
      await fs.writeFile(path.join(goodRoot, "backend/requirements.txt"), "fastapi\nuvicorn\n");
      await fs.writeFile(path.join(goodRoot, "backend/.env.example"), "# Aeropure\nTOMTOM_API_KEY=\n");
      await fs.writeFile(
        path.join(goodRoot, "frontend/.env.example"),
        [
          "# Aeropure",
          "VITE_API_BASE_URL=http://127.0.0.1:8000",
          "VITE_FIREBASE_API_KEY=",
          "VITE_FIREBASE_AUTH_DOMAIN=",
          "VITE_FIREBASE_PROJECT_ID=",
          "VITE_FIREBASE_MESSAGING_SENDER_ID=",
          "VITE_FIREBASE_APP_ID=",
          "VITE_FIREBASE_VAPID_KEY=",
        ].join("\n")
      );
      await fs.writeFile(path.join(goodRoot, "frontend/index.html"), "<title>Aeropure</title>");
      await fs.writeFile(path.join(goodRoot, "frontend/vite.config.ts"), 'name: "Aeropure"');
      await fs.writeFile(path.join(goodRoot, "frontend/package.json"), '{"name":"aeropure-frontend"}');
      await fs.writeFile(path.join(goodRoot, "docs/BACKEND_ARCHITECTURE.md"), "# Aeropure\nWorkspace: c:\\UrbanAir\\backend");
      await fs.writeFile(path.join(goodRoot, "docs/AEROPURE_PIPELINE_PLAN.md"), COMPLIANT_PLAN_MD);

      assert.deepEqual((await scanBrand(goodRoot)).violations, []);
      assert.equal((await scanBrand(goodRoot)).ok, true);
      assert.equal((await auditEnvExamples(goodRoot)).ok, true);
      assert.equal((await auditPipelinePlan(goodRoot)).ok, true);
      assert.equal((await auditR4ScopeBoundary(goodRoot)).ok, true);
    } finally {
      await fs.rm(badRoot, { recursive: true, force: true });
      await fs.rm(goodRoot, { recursive: true, force: true });
    }
  });
});
