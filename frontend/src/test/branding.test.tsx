import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import indexHtmlRaw from "../../index.html?raw";
import viteConfigRaw from "../../vite.config.ts?raw";
import packageJsonRaw from "../../package.json?raw";
import { AuthView } from "../views/AuthView";
import { LocationGateView } from "../views/LocationGateView";
import { OnboardingView } from "../views/OnboardingView";

vi.mock("../config/env", () => ({
  env: {
    apiBaseUrl: "http://127.0.0.1:8000",
    firebase: {
      apiKey: "key",
      authDomain: "app.firebaseapp.com",
      projectId: "proj",
      messagingSenderId: "123",
      appId: "1:123:web:abc",
      vapidKey: "",
    },
  },
  isFirebaseConfigured: true,
  missingFirebaseKeys: [],
}));

vi.mock("../config/firebase", () => ({
  signInEmail: vi.fn(),
  signInGoogle: vi.fn(),
}));

vi.mock("../services/api", () => ({
  api: {
    purifierCatalog: vi.fn(() => Promise.resolve({ purifiers: [] })),
    reverseGeocode: vi.fn(() => Promise.resolve({ place_name: "" })),
    saveHousehold: vi.fn(),
  },
}));

const LEGACY_BRAND_RE = new RegExp(["air", "seal"].join("") + "|" + ["urban", "air"].join(""), "i");

describe("Aeropure branding", () => {
  it("uses Aeropure across HTML, PWA manifest, and package metadata with zero old brand names", () => {
    expect(indexHtmlRaw).toContain("<title>Aeropure");
    expect(indexHtmlRaw).toContain('property="og:title" content="Aeropure');
    expect(indexHtmlRaw).not.toMatch(LEGACY_BRAND_RE);

    expect(viteConfigRaw).toContain('name: "Aeropure"');
    expect(viteConfigRaw).toContain('short_name: "Aeropure"');
    expect(viteConfigRaw).not.toMatch(LEGACY_BRAND_RE);

    const pkg = JSON.parse(packageJsonRaw);
    expect(pkg.name).toBe("aeropure-frontend");
    expect(packageJsonRaw).not.toMatch(LEGACY_BRAND_RE);
  });

  it("renders Aeropure headings in AuthView, LocationGateView, and OnboardingView without old branding", () => {
    const { container: authContainer } = render(<AuthView />);
    expect(screen.getByRole("heading", { name: "Aeropure" })).toBeInTheDocument();
    expect(authContainer.textContent).not.toMatch(LEGACY_BRAND_RE);

    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition: vi.fn() },
    });
    const { container: locContainer } = render(
      <LocationGateView onLocationGranted={vi.fn()} onSignOut={vi.fn()} />
    );
    expect(locContainer.textContent).toContain("Aeropure");
    expect(locContainer.textContent).not.toMatch(LEGACY_BRAND_RE);

    const { container: onbContainer } = render(
      <OnboardingView liveLocation={{ lat: 12.9716, lng: 77.5946 }} onComplete={vi.fn()} />
    );
    expect(onbContainer.textContent).toContain("Aeropure");
    expect(onbContainer.textContent).not.toMatch(LEGACY_BRAND_RE);
  });
});
