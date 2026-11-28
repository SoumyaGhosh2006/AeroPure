import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { after, before, describe, test } from "node:test";

import { startBackendServer } from "../lib/backendServer.mjs";
import { createTrackedContext, launchBrowser } from "../lib/browser.mjs";
import { installFirebaseAuthMock } from "../lib/firebaseMock.mjs";
import { installGeoQueueMock } from "../lib/geoMock.mjs";
import { scanBrand } from "../lib/staticAudit.mjs";
import { startStaticServer } from "../lib/staticServer.mjs";
import { buildFrontendVariant, REPO_ROOT } from "../lib/viteBuild.mjs";

describe("R1 Aeropure Rename, PWA & Brand Integrity (Features #1, #5, #8)", () => {
  let browser;
  let feBuild;
  let feServer;
  let beServer;

  before(async () => {
    browser = await launchBrowser();
    beServer = await startBackendServer({ mode: 3 });
    feBuild = await buildFrontendVariant({
      variant: "configured",
      apiBaseUrl: beServer.url,
    });
    feServer = await startStaticServer(feBuild.outDir);
  });

  after(async () => {
    if (feServer) await feServer.close();
    if (feBuild) await feBuild.cleanup();
    if (beServer) await beServer.close();
    if (browser) await browser.close();
  });

  // ── Tier 1 ────────────────────────────────────────────────────────────────

  test("T1-A1: frontend/index.html title and og:title display Aeropure without legacy branding", async () => {
    const html = await fs.readFile(path.join(REPO_ROOT, "frontend/index.html"), "utf-8");
    const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
    assert.ok(titleMatch, "Missing <title> in frontend/index.html");
    assert.match(titleMatch[1], /Aeropure/i);
    assert.doesNotMatch(titleMatch[1], /airseal|urbanair/i);

    const ogTitle = html.match(/property=["']og:title["'][^>]*content=["']([^"']+)["']/i);
    assert.ok(ogTitle, "Missing og:title meta tag in frontend/index.html");
    assert.match(ogTitle[1], /Aeropure/i);
    assert.doesNotMatch(ogTitle[1], /airseal|urbanair/i);
  });

  test("T1-A2: vite.config.ts and built manifest.webmanifest specify Aeropure name and short_name", async () => {
    const viteCfg = await fs.readFile(path.join(REPO_ROOT, "frontend/vite.config.ts"), "utf-8");
    assert.match(viteCfg, /name:\s*["']Aeropure["']/);
    assert.match(viteCfg, /short_name:\s*["']Aeropure["']/);

    const manifestRaw = await fs.readFile(path.join(feBuild.outDir, "manifest.webmanifest"), "utf-8");
    const manifest = JSON.parse(manifestRaw);
    assert.equal(manifest.name, "Aeropure");
    assert.equal(manifest.short_name, "Aeropure");
    assert.doesNotMatch(manifestRaw, /airseal|urbanair/i);
  });

  test("T1-A3: frontend/package.json name uses Aeropure slug", async () => {
    const pkg = JSON.parse(
      await fs.readFile(path.join(REPO_ROOT, "frontend/package.json"), "utf-8")
    );
    assert.match(pkg.name, /aeropure/i);
    assert.doesNotMatch(pkg.name, /airseal|urbanair/i);
  });

  test("T1-A4: Built PWA manifest.webmanifest and sw.js serve HTTP 200 with serviceWorkers enabled", async () => {
    const resManifest = await fetch(`${feServer.url}/manifest.webmanifest`);
    assert.equal(resManifest.status, 200);
    const manifest = await resManifest.json();
    assert.equal(manifest.name, "Aeropure");

    const resSw = await fetch(`${feServer.url}/sw.js`);
    assert.equal(resSw.status, 200);
    const swText = await resSw.text();
    assert.ok(swText.length > 50, "sw.js should contain service worker script");

    const tracked = await createTrackedContext(browser, {
      viewport: "desktop",
      serviceWorkers: "allow",
    });
    try {
      await tracked.page.goto(feServer.url, { waitUntil: "networkidle" });
      await tracked.assertBrandIntegrity();
      tracked.assertNoRuntimeErrors();
      tracked.assertNoXDevUser();
    } finally {
      await tracked.close();
    }
  });

  test("T1-A5: Desktop (1280x800) AuthView DOM renders Aeropure with zero overflow or console errors", async () => {
    const tracked = await createTrackedContext(browser, { viewport: "desktop" });
    try {
      await tracked.page.goto(feServer.url, { waitUntil: "networkidle" });
      await tracked.page.getByRole("heading", { name: /Aeropure/i }).waitFor();
      await tracked.assertBrandIntegrity();
      await tracked.assertNoHorizontalOverflow();
      tracked.assertNoRuntimeErrors();
      tracked.assertNoXDevUser();
    } finally {
      await tracked.close();
    }
  });

  test("T1-A6: Mobile (390x844) AuthView DOM renders Aeropure with zero horizontal overflow", async () => {
    const tracked = await createTrackedContext(browser, { viewport: "mobile" });
    try {
      await tracked.page.goto(feServer.url, { waitUntil: "networkidle" });
      await tracked.page.getByRole("heading", { name: /Aeropure/i }).waitFor();
      await tracked.assertBrandIntegrity();
      await tracked.assertNoHorizontalOverflow();
      tracked.assertNoRuntimeErrors();
      tracked.assertNoXDevUser();
    } finally {
      await tracked.close();
    }
  });

  test("T1-A7: Rendered LocationGateView and OnboardingView preserve Aeropure branding without legacy text", async () => {
    const tracked = await createTrackedContext(browser, { viewport: "mobile" });
    try {
      await installFirebaseAuthMock(tracked.context, { uid: "brand-u1" });
      await tracked.page.route("**/api/household", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            uid: "brand-u1",
            configured: false,
            impact_totals: { pm25_ug_avoided: 0, filter_days_saved: 0, inr_saved: 0, co2_peaks_avoided: 0 },
          }),
        })
      );
      await installGeoQueueMock(tracked.page, [
        { type: "error", code: 1 },
        { type: "success", coords: { latitude: 12.9716, longitude: 77.5946 } },
      ]);
      await tracked.page.goto(feServer.url, { waitUntil: "networkidle" });

      await tracked.page.getByLabel(/Email/i).fill("brand@aeropure.example");
      await tracked.page.getByLabel(/^Password$/i).fill("Secret123!");
      await tracked.page.locator("form").getByRole("button", { name: /^Sign In$/i }).click();

      // LocationGateView
      await tracked.page.getByText(/Live location permission required/i).waitFor();
      await tracked.assertBrandIntegrity();
      await tracked.assertNoHorizontalOverflow();

      // Retry to grant -> OnboardingView
      await tracked.page.getByRole("button", { name: /Retry Location Access/i }).click();
      await tracked.page.getByText(/Confirm your home label/i).waitFor();
      await tracked.assertBrandIntegrity();
      await tracked.assertNoHorizontalOverflow();

      tracked.assertNoRuntimeErrors();
      tracked.assertNoXDevUser();
    } finally {
      await tracked.close();
    }
  });

  test("T1-A8: Backend app/config.py and app/__init__.py use Aeropure branding", async () => {
    const cfg = await fs.readFile(path.join(REPO_ROOT, "backend/app/config.py"), "utf-8");
    const initPy = await fs.readFile(path.join(REPO_ROOT, "backend/app/__init__.py"), "utf-8");
    assert.match(cfg, /Aeropure/i);
    assert.doesNotMatch(cfg, /airseal|urbanair/i);
    assert.match(initPy, /Aeropure/i);
    assert.doesNotMatch(initPy, /airseal|urbanair/i);
  });

  test("T1-A9: Backend notifications router, notifier, and physics_sim use Aeropure branding", async () => {
    const notif = await fs.readFile(
      path.join(REPO_ROOT, "backend/app/routers/notifications.py"),
      "utf-8"
    );
    const notifier = await fs.readFile(
      path.join(REPO_ROOT, "backend/app/services/notifier.py"),
      "utf-8"
    );
    const physics = await fs.readFile(
      path.join(REPO_ROOT, "backend/app/services/physics_sim.py"),
      "utf-8"
    );
    assert.match(notif, /Aeropure/);
    assert.doesNotMatch(notif, /airseal|urbanair/i);
    assert.match(notifier, /AEROPURE_ALARM|Aeropure/i);
    assert.doesNotMatch(notifier, /airseal|urbanair/i);
    assert.doesNotMatch(physics, /airseal|urbanair/i);
  });

  test("T1-A10: docs/*.md reference Aeropure cleanly while preserving c:\\UrbanAir workspace paths", async () => {
    const docsDir = path.join(REPO_ROOT, "docs");
    const entries = await fs.readdir(docsDir);
    const mdFiles = entries.filter((f) => f.endsWith(".md"));
    assert.ok(mdFiles.length >= 3, "Expected architecture markdown docs in docs/");
    for (const file of mdFiles) {
      const content = await fs.readFile(path.join(docsDir, file), "utf-8");
      assert.doesNotMatch(content, /airseal/i, `${file} still contains AirSeal`);
      const stripped = content.replace(/c:[/\\]urbanair\b/gi, "");
      assert.doesNotMatch(stripped, /\burbanair\b/i, `${file} still contains non-path UrbanAir`);
    }
  });

  // ── Tier 2 ────────────────────────────────────────────────────────────────

  test("T2-A1: Codebase brand scan detects 0 occurrences of AirSeal across backend/frontend/docs", async () => {
    const res = await scanBrand(REPO_ROOT, { checkDist: false });
    const airsealViolations = res.violations.filter((v) => v.pattern === "airseal");
    assert.deepEqual(airsealViolations, []);
  });

  test("T2-A2: Codebase brand scan detects 0 non-path occurrences of UrbanAir", async () => {
    const res = await scanBrand(REPO_ROOT, { checkDist: false });
    const urbanViolations = res.violations.filter((v) => v.pattern === "urbanair");
    assert.deepEqual(urbanViolations, []);
  });

  test("T2-A3: Built frontend bundle (HTML, manifest, JS, CSS) contains 0 AirSeal or non-path UrbanAir strings", async () => {
    const entries = await fs.readdir(path.join(feBuild.outDir, "assets"));
    const bundleFiles = [
      path.join(feBuild.outDir, "index.html"),
      path.join(feBuild.outDir, "manifest.webmanifest"),
      ...entries
        .filter((f) => f.endsWith(".js") || f.endsWith(".css"))
        .map((f) => path.join(feBuild.outDir, "assets", f)),
    ];
    for (const f of bundleFiles) {
      const content = await fs.readFile(f, "utf-8");
      assert.doesNotMatch(content, /airseal/i, `Built bundle ${path.basename(f)} contains AirSeal`);
      assert.doesNotMatch(content, /\burbanair\b/i, `Built bundle ${path.basename(f)} contains UrbanAir`);
    }
  });

  test("T2-A4: Navigating to /unknown-route renders NotFoundView without legacy branding and recovers to /", async () => {
    const tracked = await createTrackedContext(browser, { viewport: "desktop" });
    try {
      await tracked.page.goto(`${feServer.url}/unknown-route`, { waitUntil: "networkidle" });
      await tracked.page.getByRole("heading", { name: /Page not found/i }).waitFor();
      await tracked.assertBrandIntegrity(tracked.page, { requireAeropure: false });
      await tracked.page.getByRole("button", { name: /Back to Today/i }).click();
      await tracked.page.getByRole("heading", { name: /Aeropure/i }).waitFor();
      tracked.assertNoRuntimeErrors();
      tracked.assertNoXDevUser();
    } finally {
      await tracked.close();
    }
  });

  test("T2-A5: Live backend GET /openapi.json metadata exposes Aeropure title and zero legacy brands", async () => {
    const res = await fetch(`${beServer.url}/openapi.json`);
    assert.equal(res.status, 200);
    const specText = await res.text();
    const spec = JSON.parse(specText);
    assert.match(spec.info?.title || "", /Aeropure/i);
    assert.doesNotMatch(specText, /airseal|urbanair/i);
  });

  test("T2-A6: frontend/public static assets (icons, robots.txt, firebase-messaging-sw.js) contain 0 legacy brand strings", async () => {
    const pubDir = path.join(REPO_ROOT, "frontend/public");
    const files = await fs.readdir(pubDir);
    for (const file of files) {
      const content = await fs.readFile(path.join(pubDir, file), "utf-8");
      assert.doesNotMatch(content, /airseal|\burbanair\b/i, `Public asset ${file} contains legacy brand`);
    }
  });

  test("T2-A7: Mobile (390x844) NotFoundView at nested /deep/unknown/path has zero horizontal overflow", async () => {
    const tracked = await createTrackedContext(browser, { viewport: "mobile" });
    try {
      await tracked.page.goto(`${feServer.url}/deep/unknown/path`, { waitUntil: "networkidle" });
      await tracked.page.getByRole("heading", { name: /Page not found/i }).waitFor();
      await tracked.assertNoHorizontalOverflow();
      tracked.assertNoRuntimeErrors();
    } finally {
      await tracked.close();
    }
  });

  test("T2-A8: Built dist/index.html links valid manifest.webmanifest and registerSW.js assets", async () => {
    const html = await fs.readFile(path.join(feBuild.outDir, "index.html"), "utf-8");
    assert.match(html, /manifest\.webmanifest/);
    assert.match(html, /registerSW\.js/);
    const swReg = await fetch(`${feServer.url}/registerSW.js`);
    assert.equal(swReg.status, 200);
  });

  test("T2-A9: backend/tests/ contains zero legacy AirSeal brand references", async () => {
    const testDir = path.join(REPO_ROOT, "backend/tests");
    const files = await fs.readdir(testDir);
    for (const file of files.filter((f) => f.endsWith(".py"))) {
      const content = await fs.readFile(path.join(testDir, file), "utf-8");
      assert.doesNotMatch(content, /airseal/i, `backend/tests/${file} still references AirSeal`);
    }
  });

  test("T2-A10: backend/.env.example and frontend/.env.example headers use Aeropure and zero AirSeal", async () => {
    const beEnv = await fs.readFile(path.join(REPO_ROOT, "backend/.env.example"), "utf-8");
    const feEnv = await fs.readFile(path.join(REPO_ROOT, "frontend/.env.example"), "utf-8");
    assert.match(beEnv, /Aeropure/i);
    assert.match(feEnv, /Aeropure/i);
    assert.doesNotMatch(beEnv, /airseal|\burbanair\b/i);
    assert.doesNotMatch(feEnv, /airseal|\burbanair\b/i);
  });
});
