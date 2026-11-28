import { describe, it, expect, vi, beforeEach } from "vitest";

const initializeAppMock = vi.fn(() => ({ name: "[DEFAULT]" }));
const getAuthMock = vi.fn(() => ({ currentUser: null }));
const signInWithEmailAndPasswordMock = vi.fn();
const createUserWithEmailAndPasswordMock = vi.fn();
const signInWithPopupMock = vi.fn();
const signOutMock = vi.fn();
const onAuthStateChangedMock = vi.fn(() => vi.fn());

vi.mock("firebase/app", () => ({
  initializeApp: initializeAppMock,
}));

vi.mock("firebase/auth", () => ({
  getAuth: getAuthMock,
  GoogleAuthProvider: vi.fn(),
  onAuthStateChanged: onAuthStateChangedMock,
  signInWithEmailAndPassword: signInWithEmailAndPasswordMock,
  createUserWithEmailAndPassword: createUserWithEmailAndPasswordMock,
  signInWithPopup: signInWithPopupMock,
  signOut: signOutMock,
}));

describe("firebase auth helpers (configured)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.doMock("../env", () => ({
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
  });

  it("does not export signInGuest and supports Email/Password, Google, and logOut", async () => {
    const fb = await import("../firebase");
    expect("signInGuest" in fb).toBe(false);

    signInWithEmailAndPasswordMock.mockResolvedValueOnce({});
    await fb.signInEmail(" user@example.com ", "secret123", false);
    expect(signInWithEmailAndPasswordMock).toHaveBeenCalledWith(expect.anything(), "user@example.com", "secret123");

    createUserWithEmailAndPasswordMock.mockResolvedValueOnce({});
    await fb.signUpWithEmail("new@example.com", "secret123");
    expect(createUserWithEmailAndPasswordMock).toHaveBeenCalledWith(expect.anything(), "new@example.com", "secret123");

    signInWithPopupMock.mockResolvedValueOnce({});
    await fb.signInGoogle();
    expect(signInWithPopupMock).toHaveBeenCalledTimes(1);

    signOutMock.mockResolvedValueOnce(undefined);
    await fb.logOut();
    expect(signOutMock).toHaveBeenCalledTimes(1);
  });

  it("maps Firebase auth error codes to user-friendly messages", async () => {
    const { mapFirebaseAuthError } = await import("../firebase");
    expect(mapFirebaseAuthError({ code: "auth/invalid-credential" }).message).toBe("Incorrect email or password.");
    expect(mapFirebaseAuthError({ code: "auth/email-already-in-use" }).message).toContain("already exists");
    expect(mapFirebaseAuthError({ code: "auth/weak-password" }).message).toContain("at least 6 characters");
    expect(mapFirebaseAuthError({ code: "auth/popup-closed-by-user" }).message).toContain("cancelled");
    expect(mapFirebaseAuthError({ code: "auth/network-request-failed" }).message).toContain("Network error");
  });
});

describe("firebase auth helpers (unconfigured)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.doMock("../env", () => ({
      env: {
        apiBaseUrl: "http://127.0.0.1:8000",
        firebase: {
          apiKey: "",
          authDomain: "",
          projectId: "",
          messagingSenderId: "",
          appId: "",
          vapidKey: "",
        },
      },
      isFirebaseConfigured: false,
      missingFirebaseKeys: ["VITE_FIREBASE_API_KEY"],
    }));
  });

  it("rejects auth calls and emits null from subscribeAuthState when unconfigured", async () => {
    const fb = await import("../firebase");
    expect(fb.getFirebaseApp()).toBeNull();
    expect(fb.getFirebaseAuth()).toBeNull();

    const cb = vi.fn();
    fb.subscribeAuthState(cb);
    expect(cb).toHaveBeenCalledWith(null);

    await expect(fb.signInEmail("a@b.com", "123456", false)).rejects.toThrow("not configured");
    await expect(fb.signInGoogle()).rejects.toThrow("not configured");
  });
});
