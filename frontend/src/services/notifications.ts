import { getMessaging, getToken, isSupported } from "firebase/messaging";
import { env } from "../config/env";
import { getFirebaseApp } from "../config/firebase";
import { api } from "./api";

/**
 * Isolated push registration helper (Web FCM today; easily extendable with Capacitor native push later).
 */
export async function registerPushNotifications(): Promise<{ ok: boolean; reason?: string }> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return { ok: false, reason: "Notifications are not supported in this browser." };
  }

  const fbApp = getFirebaseApp();
  if (!fbApp) {
    return { ok: false, reason: "Firebase is not configured for notifications." };
  }
  if (!env.firebase.vapidKey) {
    return { ok: false, reason: "Push notifications are not configured (missing VITE_FIREBASE_VAPID_KEY)." };
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return { ok: false, reason: "Notification permission was declined." };
  }

  const supported = await isSupported();
  if (!supported) {
    return { ok: false, reason: "FCM Web Push is not supported on this browser." };
  }

  try {
    const swReg = await navigator.serviceWorker.register("/firebase-messaging-sw.js");
    const messaging = getMessaging(fbApp);
    const token = await getToken(messaging, {
      vapidKey: env.firebase.vapidKey,
      serviceWorkerRegistration: swReg,
    });
    if (!token) {
      return { ok: false, reason: "Could not obtain push token." };
    }
    await api.registerPushToken(token);
    return { ok: true };
  } catch {
    return { ok: false, reason: "Push setup failed. Check your Firebase VAPID config." };
  }
}
