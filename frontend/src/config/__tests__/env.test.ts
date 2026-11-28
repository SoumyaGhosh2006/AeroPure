import { describe, it, expect } from "vitest";
import {
  env,
  getMissingFirebaseKeys,
  REQUIRED_FIREBASE_ENV_KEYS,
} from "../env";

describe("env configuration", () => {
  it("does not expose devUser", () => {
    expect("devUser" in env).toBe(false);
  });

  it("requires all 5 core Firebase Web SDK env keys", () => {
    expect(REQUIRED_FIREBASE_ENV_KEYS).toEqual([
      "VITE_FIREBASE_API_KEY",
      "VITE_FIREBASE_AUTH_DOMAIN",
      "VITE_FIREBASE_PROJECT_ID",
      "VITE_FIREBASE_MESSAGING_SENDER_ID",
      "VITE_FIREBASE_APP_ID",
    ]);
  });

  it("returns empty array when all 5 core keys are non-empty (vapidKey optional)", () => {
    const missing = getMissingFirebaseKeys({
      apiKey: "key-1",
      authDomain: "app.firebaseapp.com",
      projectId: "proj-1",
      messagingSenderId: "123456",
      appId: "1:123:web:abc",
    });
    expect(missing).toEqual([]);
  });

  it("reports missing or whitespace-only Firebase keys accurately", () => {
    const missing = getMissingFirebaseKeys({
      apiKey: "   ",
      authDomain: "app.firebaseapp.com",
      projectId: "",
      messagingSenderId: "123456",
      appId: "   ",
    });
    expect(missing).toEqual([
      "VITE_FIREBASE_API_KEY",
      "VITE_FIREBASE_PROJECT_ID",
      "VITE_FIREBASE_APP_ID",
    ]);
  });
});
