import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

export const VIEWPORTS = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 390, height: 844 },
};

const BROWSER_CANDIDATES = [
  process.env.E2E_BROWSER_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
].filter(Boolean);

export function resolveSystemBrowserPath() {
  for (const candidate of BROWSER_CANDIDATES) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    `No system Chrome/Edge executable found. Checked: ${BROWSER_CANDIDATES.join(", ")}`
  );
}

export async function launchBrowser(options = {}) {
  const executablePath = options.executablePath || resolveSystemBrowserPath();
  return chromium.launch({
    executablePath,
    headless: options.headless ?? true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", ...(options.args || [])],
  });
}

export async function stubExternalFonts(context) {
  await context.route("https://fonts.googleapis.com/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/css; charset=utf-8",
      body: "",
    });
  });
  await context.route("https://fonts.gstatic.com/**", async (route) => {
    await route.fulfill({
      status: 204,
      body: "",
    });
  });
}

export async function createTrackedContext(browser, options = {}) {
  const viewport =
    typeof options.viewport === "string"
      ? VIEWPORTS[options.viewport] || VIEWPORTS.desktop
      : options.viewport || VIEWPORTS.desktop;

  const context = await browser.newContext({
    viewport,
    serviceWorkers: options.serviceWorkers || "block",
  });

  if (options.permissions?.length) {
    await context.grantPermissions(
      options.permissions,
      options.origin ? { origin: options.origin } : undefined
    );
  }
  if (options.geolocation) {
    await context.setGeolocation(options.geolocation);
  }
  if (options.stubFonts !== false) {
    await stubExternalFonts(context);
  }

  const trackers = {
    pageErrors: [],
    consoleErrors: [],
    requests: [],
    apiRequests: [],
    xDevUserRequests: [],
  };

  function attachPageListeners(targetPage) {
    targetPage.on("pageerror", (err) => {
      trackers.pageErrors.push(err?.message || String(err));
    });
    targetPage.on("console", (msg) => {
      if (msg.type() === "error") {
        trackers.consoleErrors.push(msg.text());
      }
    });
    targetPage.on("request", (req) => {
      const headers = req.headers();
      const url = req.url();
      const entry = { url, method: req.method(), headers };
      trackers.requests.push(entry);
      if (url.includes("/api/")) {
        trackers.apiRequests.push(entry);
      }
      if (Object.keys(headers).some((k) => k.toLowerCase() === "x-dev-user")) {
        trackers.xDevUserRequests.push(entry);
      }
    });
  }

  const page = await context.newPage();
  attachPageListeners(page);

  function assertNoRuntimeErrors({ allowedConsolePatterns = [] } = {}) {
    assert.equal(
      trackers.pageErrors.length,
      0,
      `Expected zero uncaught pageerrors, got: ${JSON.stringify(trackers.pageErrors)}`
    );
    const unexpectedConsoleErrors = trackers.consoleErrors.filter(
      (msg) => !allowedConsolePatterns.some((re) => re.test(msg))
    );
    assert.equal(
      unexpectedConsoleErrors.length,
      0,
      `Expected zero console.error messages, got: ${JSON.stringify(unexpectedConsoleErrors)}`
    );
  }

  function assertNoXDevUser() {
    assert.equal(
      trackers.xDevUserRequests.length,
      0,
      `Expected zero X-Dev-User headers, got: ${JSON.stringify(trackers.xDevUserRequests)}`
    );
  }

  function assertApiRequestsHaveBearer(
    excludedPaths = ["/api/health", "/api/household/purifier-catalog"]
  ) {
    for (const req of trackers.apiRequests) {
      const pathname = new URL(req.url).pathname;
      if (excludedPaths.includes(pathname)) continue;
      const authHeader = req.headers.authorization || req.headers.Authorization || "";
      assert.match(
        authHeader,
        /^Bearer\s+\S+/,
        `Protected API request ${req.method} ${pathname} missing Bearer token: ${JSON.stringify(req.headers)}`
      );
    }
  }

  async function assertNoHorizontalOverflow(targetPage = page) {
    const metrics = await targetPage.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.ok(
      metrics.scrollWidth <= metrics.innerWidth,
      `Horizontal overflow detected: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`
    );
  }

  async function assertBrandIntegrity(targetPage = page, { requireAeropure = true } = {}) {
    const snapshot = await targetPage.evaluate(() => ({
      title: document.title,
      text: document.body?.innerText || "",
    }));
    if (requireAeropure) {
      assert.match(snapshot.title, /Aeropure/i, `Document title must include Aeropure, got "${snapshot.title}"`);
      assert.match(snapshot.text, /Aeropure/i, "Rendered body text must include Aeropure");
    }
    assert.doesNotMatch(snapshot.title, /airseal|urbanair/i, `Legacy brand in title: "${snapshot.title}"`);
    assert.doesNotMatch(snapshot.text, /airseal|urbanair/i, `Legacy brand in rendered DOM text`);
  }

  async function close() {
    await context.close();
  }

  return {
    context,
    page,
    trackers,
    attachPageListeners,
    assertNoRuntimeErrors,
    assertNoXDevUser,
    assertApiRequestsHaveBearer,
    assertNoHorizontalOverflow,
    assertBrandIntegrity,
    close,
  };
}
