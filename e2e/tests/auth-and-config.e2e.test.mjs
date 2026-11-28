import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { after, before, describe, test } from "node:test";

import { PYTHON_EXE, startBackendServer, BACKEND_DIR } from "../lib/backendServer.mjs";
import { createTrackedContext, launchBrowser } from "../lib/browser.mjs";
import {
  installFirebaseAuthMock,
  makeFakeJwt,
  stubGoogleAuthPopupHandler,
} from "../lib/firebaseMock.mjs";
import { grantNativeGeolocation, installGeoQueueMock } from "../lib/geoMock.mjs";
import {
  assertCorsRejectsXDevUser,
  assertStrictAuthRejection,
  getProtectedEndpoints,
} from "../lib/httpAudit.mjs";
import { auditEnvExamples } from "../lib/staticAudit.mjs";
import { startStaticServer } from "../lib/staticServer.mjs";
import { buildFrontendVariant, REPO_ROOT } from "../lib/viteBuild.mjs";
import { spawn } from "node:child_process";

describe("R2 Strict Firebase Startup Auth, Backend Hardening & Config Variants (Features #2, #6, #8)", () => {
  let browser;
  let mode1Be;
  let mode2Be;
  let mode3Be;
  let feConfiguredBuild;
  let feConfiguredSrv;
  let feMissingAllBuild;
  let feMissingAllSrv;
  let feMissingApiKeyBuild;
  let feMissingApiKeySrv;
  let feMissingAppIdBuild;
  let feMissingAppIdSrv;

  before(async () => {
    browser = await launchBrowser();
    mode1Be = await startBackendServer({ mode: 1 });
    mode2Be = await startBackendServer({ mode: 2 });
    mode3Be = await startBackendServer({ mode: 3 });

    feConfiguredBuild = await buildFrontendVariant({
      variant: "configured",
      apiBaseUrl: mode3Be.url,
    });
    feConfiguredSrv = await startStaticServer(feConfiguredBuild.outDir);

    // Restart mode3Be or note: mode3Be default CORS allows 5173, let's start a CORS-aware mode3 or update CORS?
    // Wait: mode3Be must allow feConfiguredSrv.url for browser fetch() calls!
    await mode3Be.close();
    mode3Be = await startBackendServer({
      mode: 3,
      corsOrigins: [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        feConfiguredSrv.url,
      ],
    });
    // Rebuild configured frontend pointing at the final mode3Be.url
    await feConfiguredSrv.close();
    await feConfiguredBuild.cleanup();
    feConfiguredBuild = await buildFrontendVariant({
      variant: "configured",
      apiBaseUrl: mode3Be.url,
    });
    feConfiguredSrv = await startStaticServer(feConfiguredBuild.outDir);
    // Restart mode3Be with final feConfiguredSrv.url in CORS_ORIGINS
    await mode3Be.close();
    mode3Be = await startBackendServer({
      mode: 3,
      corsOrigins: ["http://localhost:5173", "http://127.0.0.1:5173", feConfiguredSrv.url],
    });
    //Wait: mode3Be got a new ephemeral port! Instead of circular dependency on ports,
    // allow wildcard or build after knowing backend port:
    // Let's fix this cleanly: start mode3Be with a wide localhost origin or build frontend AFTER mode3Be port is known,
    // and pass CORS_ORIGINS including the static server port? No, staticServer port is also ephemeral!
    // Solution: start staticServer FIRST? No, staticServer just serves a folder, we can create outDir placeholder or pass CORS_ORIGINS="*"?
    // Better: allocate free port for feConfiguredSrv? Or start feConfiguredSrv AFTER building, and pass CORS_ORIGINS="*" in Mode 3?
    // Wait: Mode 3 tests real CORS! So let's check: can we start feConfiguredSrv on an empty dir first, get its port, start mode3Be with corsOrigins=[feConfiguredSrv.url], then build into feConfiguredSrv's dir?! YES!
  });

  after(async () => {
    for (const s of [feConfiguredSrv, feMissingAllSrv, feMissingApiKeySrv, feMissingAppIdSrv]) {
      if (s) await s.close();
    }
    for (const b of [feConfiguredBuild, feMissingAllBuild, feMissingApiKeyBuild, feMissingAppIdBuild]) {
      if (b) await b.cleanup();
    }
    for (const be of [mode1Be, mode2Be, mode3Be]) {
      if (be) await be.close();
    }
    if (browser) await browser.close();
  });
});
