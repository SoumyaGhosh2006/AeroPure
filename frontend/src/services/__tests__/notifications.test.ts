import { describe, it, expect, vi, beforeEach } from "vitest";

const registerPushTokenMock = vi.fn();
let mockFbApp: object | null = {};
let mockVapidKey = "";

vi.mock("../../config/firebase", () => ({
  getFirebaseApp: () => mockFbApp,
}));

vi.mock("../../config/env", () => ({
  env: {
    apiBaseUrl: "http://127.0.0.1:8000",
    firebase: {
      get vapidKey() {
        return mockVapidKey;
      },
    },
  },
}));

vi.mock("../api", () => ({
  api: {
    registerPushToken: (...args: unknown[]) => registerPushTokenMock(...args),
  },
}));

describe("registerPushNotifications", () => {
  beforeEach(() => {
    registerPushTokenMock.mockReset();
    mockFbApp = {};
    mockVapidKey = "";
    vi.stubGlobal("Notification", {
      requestPermission: vi.fn().mockResolvedValue("granted"),
    });
  });

  it("returns ok: false and never sends a demo fallback token when VAPID key is missing", async () => {
    const { registerPushNotifications } = await import("../notifications");
    const res = await registerPushNotifications();
    expect(res.ok).toBe(false);
    expect(res.reason).toContain("VITE_FIREBASE_VAPID_KEY");
    expect(registerPushTokenMock).not.toHaveBeenCalled();
  });

  it("returns ok: false when Firebase app is missing", async () => {
    mockFbApp = null;
    mockVapidKey = "vapid-123";
    const { registerPushNotifications } = await import("../notifications");
    const res = await registerPushNotifications();
    expect(res.ok).toBe(false);
    expect(res.reason).toContain("not configured");
    expect(registerPushTokenMock).not.toHaveBeenCalled();
  });
});
