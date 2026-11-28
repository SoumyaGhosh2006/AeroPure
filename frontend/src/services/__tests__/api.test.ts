import { describe, it, expect, vi, beforeEach } from "vitest";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const getFirebaseAuthMock = vi.fn();
let mockConfigured = true;

vi.mock("../../config/env", () => ({
  env: {
    apiBaseUrl: "http://127.0.0.1:8000",
    firebase: {
      apiKey: "k",
      authDomain: "d",
      projectId: "p",
      messagingSenderId: "m",
      appId: "a",
      vapidKey: "",
    },
  },
  get isFirebaseConfigured() {
    return mockConfigured;
  },
  missingFirebaseKeys: [],
}));

vi.mock("../../config/firebase", () => ({
  getFirebaseAuth: () => getFirebaseAuthMock(),
}));

describe("api client", () => {
  beforeEach(() => {
    mockConfigured = true;
    fetchMock.mockReset();
    getFirebaseAuthMock.mockReset();
  });

  it("throws on protected endpoints when unauthenticated without calling fetch", async () => {
    getFirebaseAuthMock.mockReturnValue({ currentUser: null });
    const { api } = await import("../api");

    await expect(api.getHousehold()).rejects.toThrow("Please sign in to continue.");
    await expect(api.updateLocation({ lat: 12.97, lng: 77.59 })).rejects.toThrow("Please sign in to continue.");
    await expect(api.getTodayRoutine()).rejects.toThrow("Please sign in to continue.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws on protected endpoints when Firebase is unconfigured", async () => {
    mockConfigured = false;
    const { api } = await import("../api");

    await expect(api.getHousehold()).rejects.toThrow("Firebase authentication is not configured.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends Authorization Bearer token and never sends X-Dev-User", async () => {
    getFirebaseAuthMock.mockReturnValue({
      currentUser: {
        getIdToken: vi.fn().mockResolvedValue("valid-id-token"),
      },
    });
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ uid: "u1", configured: true, impact_totals: { pm25_ug_avoided: 0, filter_days_saved: 0, inr_saved: 0, co2_peaks_avoided: 0 } }),
    });

    const { api } = await import("../api");
    await api.getHousehold();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.Authorization).toBe("Bearer valid-id-token");
    expect(init.headers["X-Dev-User"]).toBeUndefined();
  });

  it("calls PATCH /api/household/location with JSON payload and Bearer token", async () => {
    getFirebaseAuthMock.mockReturnValue({
      currentUser: {
        getIdToken: vi.fn().mockResolvedValue("tok-patch"),
      },
    });
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ status: "ok", location: { lat: 12.9716, lng: 77.5946, timezone: "Asia/Kolkata" } }),
    });

    const { api } = await import("../api");
    const res = await api.updateLocation({ lat: 12.9716, lng: 77.5946, timezone: "Asia/Kolkata" });

    expect(res.status).toBe("ok");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:8000/api/household/location");
    expect(init.method).toBe("PATCH");
    expect(init.headers.Authorization).toBe("Bearer tok-patch");
    expect(JSON.parse(init.body)).toEqual({
      lat: 12.9716,
      lng: 77.5946,
      timezone: "Asia/Kolkata",
    });
  });

  it("allows public health and purifierCatalog without authentication", async () => {
    getFirebaseAuthMock.mockReturnValue({ currentUser: null });
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ status: "ok", purifiers: [] }),
    });

    const { api } = await import("../api");
    await api.health();
    await api.purifierCatalog();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBeUndefined();
    expect(fetchMock.mock.calls[0][1].headers["X-Dev-User"]).toBeUndefined();
  });

  it("surfaces backend error message from JSON response", async () => {
    getFirebaseAuthMock.mockReturnValue({
      currentUser: { getIdToken: vi.fn().mockResolvedValue("tok") },
    });
    fetchMock.mockResolvedValue({
      ok: false,
      json: async () => ({ error: "Live location is required before generating routine." }),
    });

    const { api } = await import("../api");
    await expect(api.getTodayRoutine()).rejects.toThrow("Live location is required before generating routine.");
  });
});
