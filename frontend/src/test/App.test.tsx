import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../App";

let authCallback: ((user: unknown) => void) | null = null;
const logOutMock = vi.fn();
const getHouseholdMock = vi.fn();
const updateLocationMock = vi.fn();
const getTodayRoutineMock = vi.fn();
const listAlertsMock = vi.fn();
const purifierCatalogMock = vi.fn();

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
  subscribeAuthState: (cb: (user: unknown) => void) => {
    authCallback = cb;
    return () => {
      authCallback = null;
    };
  },
  signInEmail: vi.fn(),
  signInGoogle: vi.fn(),
  logOut: () => logOutMock(),
}));

vi.mock("../services/api", () => ({
  api: {
    getHousehold: (...args: unknown[]) => getHouseholdMock(...args),
    updateLocation: (...args: unknown[]) => updateLocationMock(...args),
    getTodayRoutine: (...args: unknown[]) => getTodayRoutineMock(...args),
    listAlerts: (...args: unknown[]) => listAlertsMock(...args),
    purifierCatalog: (...args: unknown[]) => purifierCatalogMock(...args),
    saveHousehold: vi.fn(),
    testPush: vi.fn(),
  },
}));

vi.mock("../services/notifications", () => ({
  registerPushNotifications: vi.fn().mockResolvedValue({ ok: false, reason: "Skipped" }),
}));

describe("App auth -> live location gate -> household sync flow", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/");
    authCallback = null;
    logOutMock.mockReset().mockResolvedValue(undefined);
    getHouseholdMock.mockReset();
    updateLocationMock.mockReset().mockResolvedValue({ status: "ok" });
    getTodayRoutineMock.mockReset().mockResolvedValue({
      city: "Indiranagar",
      aqi_summary: {
        realtime_naqi: 120,
        current_pm25: 48,
        rolling_naqi_capped: 110,
        current_wind_kmh: 9,
        current_temp_c: 22,
        inversion_risk: false,
        calibration_note: "Moderate afternoon dispersion.",
      },
      actions: [],
      simulation_24h: [],
    });
    listAlertsMock.mockReset().mockResolvedValue({ alerts: [] });
    purifierCatalogMock.mockReset().mockResolvedValue({ purifiers: [] });
  });

  it("gates unauthenticated users to AuthView, then LocationGateView, syncs live location for returning users, and supports Sign Out", async () => {
    const user = userEvent.setup();
    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      success({ coords: { latitude: 12.9716, longitude: 77.5946 } } as GeolocationPosition);
    });
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition },
    });

    getHouseholdMock.mockResolvedValue({
      uid: "user-1",
      configured: true,
      location: { city: "Indiranagar", lat: 12.9, lng: 77.5, pincode: "", timezone: "Asia/Kolkata" },
      impact_totals: { pm25_ug_avoided: 100, filter_days_saved: 2, inr_saved: 50, co2_peaks_avoided: 1 },
    });

    render(<App />);

    // 1. Auth not resolved yet -> loading state
    expect(screen.getByText("Waking up Aeropure...")).toBeInTheDocument();

    // 2. Emit unauthenticated -> AuthView
    authCallback?.(null);
    expect(await screen.findByRole("button", { name: "Continue with Google" })).toBeInTheDocument();

    // 3. Emit authenticated user -> LocationGateView triggers geolocation and syncs PATCH /api/household/location
    authCallback?.({ uid: "user-1" });

    await waitFor(() => {
      expect(getCurrentPosition).toHaveBeenCalledTimes(1);
      expect(updateLocationMock).toHaveBeenCalledWith(
        expect.objectContaining({ lat: 12.9716, lng: 77.5946 })
      );
    });

    expect(await screen.findByRole("heading", { name: "Indiranagar Today" })).toBeInTheDocument();

    // 4. Open settings drawer and Sign Out -> resets to AuthView
    await user.click(screen.getByRole("button", { name: "Open household and alarm settings" }));
    await user.click(await screen.findByRole("button", { name: "Sign Out" }));

    expect(logOutMock).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
  });

  it("does not allow NotFoundView to bypass AuthView or LocationGateView", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/unknown-route");

    render(<App />);
    expect(screen.getByRole("heading", { name: "Page not found" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Back to Today" }));
    expect(window.location.pathname).toBe("/");

    authCallback?.(null);
    expect(await screen.findByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
  });

  it("blocks main tabs and offers Retry and Sign Out when live location sync fails", async () => {
    const user = userEvent.setup();
    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      success({ coords: { latitude: 12.9716, longitude: 77.5946 } } as GeolocationPosition);
    });
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition },
    });

    getHouseholdMock.mockResolvedValue({
      uid: "user-1",
      configured: true,
      location: { city: "Indiranagar", lat: 12.9, lng: 77.5, pincode: "", timezone: "Asia/Kolkata" },
      impact_totals: { pm25_ug_avoided: 0, filter_days_saved: 0, inr_saved: 0, co2_peaks_avoided: 0 },
    });
    updateLocationMock.mockRejectedValueOnce(new Error("Location sync failed")).mockResolvedValueOnce({ status: "ok" });

    render(<App />);
    authCallback?.({ uid: "user-1" });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Location sync failed");
    expect(screen.queryByRole("heading", { name: "Indiranagar Today" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "Indiranagar Today" })).toBeInTheDocument();
  });
});
