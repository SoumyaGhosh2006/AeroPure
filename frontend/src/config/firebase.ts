import { initializeApp, type FirebaseApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type Auth,
  type User,
} from "firebase/auth";
import { env, isFirebaseConfigured } from "./env";

let app: FirebaseApp | null = null;
let auth: Auth | null = null;

export function getFirebaseApp(): FirebaseApp | null {
  if (!isFirebaseConfigured) return null;
  if (!app) {
    app = initializeApp({
      apiKey: env.firebase.apiKey,
      authDomain: env.firebase.authDomain,
      projectId: env.firebase.projectId,
      messagingSenderId: env.firebase.messagingSenderId,
      appId: env.firebase.appId,
    });
  }
  return app;
}

export function getFirebaseAuth(): Auth | null {
  const fbApp = getFirebaseApp();
  if (!fbApp) return null;
  if (!auth) auth = getAuth(fbApp);
  return auth;
}

export function mapFirebaseAuthError(err: unknown): Error {
  const code = typeof err === "object" && err !== null && "code" in err ? String((err as { code?: unknown }).code) : "";
  switch (code) {
    case "auth/invalid-email":
      return new Error("Please enter a valid email address.");
    case "auth/user-not-found":
    case "auth/wrong-password":
    case "auth/invalid-credential":
      return new Error("Incorrect email or password.");
    case "auth/email-already-in-use":
      return new Error("An account with this email already exists. Try signing in instead.");
    case "auth/weak-password":
      return new Error("Password must be at least 6 characters.");
    case "auth/too-many-requests":
      return new Error("Too many attempts. Please wait a moment and try again.");
    case "auth/user-disabled":
      return new Error("This account has been disabled.");
    case "auth/popup-closed-by-user":
      return new Error("Google sign-in was cancelled.");
    case "auth/popup-blocked":
      return new Error("Sign-in popup was blocked by your browser. Please allow popups and retry.");
    case "auth/cancelled-popup-request":
      return new Error("Another sign-in popup is already open.");
    case "auth/account-exists-with-different-credential":
      return new Error("An account already exists with this email using a different sign-in method.");
    case "auth/network-request-failed":
      return new Error("Network error while signing in. Check your internet connection.");
    case "auth/operation-not-allowed":
      return new Error("This sign-in method is not enabled in Firebase Authentication.");
    case "auth/unauthorized-domain":
      return new Error("This app domain is not authorized for Firebase sign-in.");
    default:
      return err instanceof Error && err.message ? err : new Error("Authentication failed. Please try again.");
  }
}

export function subscribeAuthState(callback: (user: User | null) => void): () => void {
  const fbAuth = getFirebaseAuth();
  if (!fbAuth) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(fbAuth, callback);
}

export async function signInGoogle(): Promise<void> {
  const fbAuth = getFirebaseAuth();
  if (!fbAuth) {
    throw new Error("Firebase authentication is not configured.");
  }
  try {
    await signInWithPopup(fbAuth, new GoogleAuthProvider());
  } catch (err) {
    throw mapFirebaseAuthError(err);
  }
}

export async function signInEmail(email: string, pass: string, isSignUp: boolean): Promise<void> {
  const fbAuth = getFirebaseAuth();
  if (!fbAuth) {
    throw new Error("Firebase authentication is not configured.");
  }
  const normalizedEmail = email.trim();
  try {
    if (isSignUp) {
      await createUserWithEmailAndPassword(fbAuth, normalizedEmail, pass);
    } else {
      await signInWithEmailAndPassword(fbAuth, normalizedEmail, pass);
    }
  } catch (err) {
    throw mapFirebaseAuthError(err);
  }
}

export async function signUpWithEmail(email: string, pass: string): Promise<void> {
  return signInEmail(email, pass, true);
}

export async function logOut(): Promise<void> {
  const fbAuth = getFirebaseAuth();
  if (fbAuth) await signOut(fbAuth);
}

export const signOutUser = logOut;
