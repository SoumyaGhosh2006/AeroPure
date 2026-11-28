function readEnvString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export const env = {
  apiBaseUrl: readEnvString(import.meta.env.VITE_API_BASE_URL).replace(/\/$/, "") || "http://127.0.0.1:8000",
  firebase: {
    apiKey: readEnvString(import.meta.env.VITE_FIREBASE_API_KEY),
    authDomain: readEnvString(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN),
    projectId: readEnvString(import.meta.env.VITE_FIREBASE_PROJECT_ID),
    messagingSenderId: readEnvString(import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID),
    appId: readEnvString(import.meta.env.VITE_FIREBASE_APP_ID),
    vapidKey: readEnvString(import.meta.env.VITE_FIREBASE_VAPID_KEY),
  },
};

export const REQUIRED_FIREBASE_KEYS = [
  ["apiKey", "VITE_FIREBASE_API_KEY"],
  ["authDomain", "VITE_FIREBASE_AUTH_DOMAIN"],
  ["projectId", "VITE_FIREBASE_PROJECT_ID"],
  ["messagingSenderId", "VITE_FIREBASE_MESSAGING_SENDER_ID"],
  ["appId", "VITE_FIREBASE_APP_ID"],
] as const;

export const REQUIRED_FIREBASE_ENV_KEYS = REQUIRED_FIREBASE_KEYS.map(([, envKey]) => envKey);

export type FirebaseCoreConfig = Pick<
  typeof env.firebase,
  "apiKey" | "authDomain" | "projectId" | "messagingSenderId" | "appId"
>;

export function getMissingFirebaseKeys(firebaseConfig: FirebaseCoreConfig): string[] {
  return REQUIRED_FIREBASE_KEYS.filter(([field]) => !firebaseConfig[field]?.trim()).map(([, envKey]) => envKey);
}

export const missingFirebaseKeys = getMissingFirebaseKeys(env.firebase);

export const isFirebaseConfigured = missingFirebaseKeys.length === 0;
