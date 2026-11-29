import { env, isFirebaseConfigured } from "../config/env";
import { getFirebaseAuth } from "../config/firebase";

async function authHeaders(requireAuth = true): Promise<Record<string, string>> {
  if (!requireAuth) {
    const user = isFirebaseConfigured ? getFirebaseAuth()?.currentUser : null;
    if (!user) return {};
    const token = await user.getIdToken();
    return { Authorization: `Bearer ${token}` };
  }
  if (!isFirebaseConfigured) {
    throw new Error("Firebase authentication is not configured.");
  }
  const user = getFirebaseAuth()?.currentUser;
  if (!user) {
    throw new Error("Please sign in to continue.");
  }
  const token = await user.getIdToken();
  return { Authorization: `Bearer ${token}` };
}

async function request<T>(path: string, init: RequestInit = {}, requireAuth = true): Promise<T> {
  const headers = {
    ...(await authHeaders(requireAuth)),
    ...(init.headers as Record<string, string> | undefined),
  };
  const res = await fetch(`${env.apiBaseUrl}${path}`, { ...init, headers });
  if (!res.ok) {
    let msg = "Something went wrong. Please try again.";
    try {
      const errBody = await res.json();
      if (typeof errBody?.error === "string" && errBody.error.trim()) {
        msg = errBody.error;
      } else if (typeof errBody?.detail === "string" && errBody.detail.trim()) {
        msg = errBody.detail;
      }
    } catch {
      // keep generic message
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export interface PurifierSpec {
  model_id: string;
  display_name: string;
  tested_cadr_m3h: number;
  annual_filter_inr: number;
  notes: string;
}

export interface LocationUpdatePayload {
  lat: number;
  lng: number;
  timezone?: string;
}

export interface HouseholdResponse {
  uid: string;
  configured: boolean;
  location?: { city: string; lat: number; lng: number; pincode: string; timezone: string };
  household?: {
    adults: number;
    kids: number;
    elderly: number;
    sensitivities: string[];
    purifier_model: string;
    purifier_cadr_m3h: number;
    dinner_time: string;
  };
  impact_totals: {
    pm25_ug_avoided: number;
    filter_days_saved: number;
    inr_saved: number;
    co2_peaks_avoided: number;
  };
}

export const api = {
  health: () => request<{ status: string; ai_providers_configured: string[] }>("/api/health", {}, false),
  purifierCatalog: () => request<{ purifiers: PurifierSpec[] }>("/api/household/purifier-catalog", {}, false),
  reverseGeocode: (lat: number, lng: number) =>
    request<{ place_name: string }>(`/api/household/reverse-geocode?lat=${lat}&lng=${lng}`, {}, false),
  getHousehold: () => request<HouseholdResponse>("/api/household"),
  saveHousehold: (payload: Record<string, unknown>) =>
    request<HouseholdResponse>("/api/household", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  updateLocation: (payload: LocationUpdatePayload) =>
    request<{ status: string; location?: { lat: number; lng: number; timezone?: string } }>(
      "/api/household/location",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    ),
  getTodayRoutine: (sealingApplied = true) =>
    request<any>(`/api/routine/today?sealing_applied=${sealingApplied}`),
  listRooms: () => request<{ rooms: any[] }>("/api/rooms"),
  scanRoom: (formData: FormData) =>
    request<any>("/api/rooms/scan", { method: "POST", body: formData }),
  renameRoom: (roomId: string, name: string) =>
    request<any>(`/api/rooms/${roomId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    }),
  clearRoomPhotos: (roomId: string) =>
    request<any>(`/api/rooms/${roomId}/photos`, { method: "DELETE" }),
  deleteRoom: (roomId: string) =>
    request<{ status: string; room_id: string }>(`/api/rooms/${roomId}`, { method: "DELETE" }),
  simulateMove: (roomId: string, payload: { purifier_x: number; purifier_y: number; sealing_applied: boolean; is_window_open: boolean }) =>
    request<any>(`/api/rooms/${roomId}/simulate-move`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  cookingPrep: (formData: FormData) =>
    request<any>("/api/copilot/cooking-prep", { method: "POST", body: formData }),
  askCopilot: (question: string, roomId?: string) =>
    request<any>("/api/copilot/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, room_id: roomId }),
    }),
  registerPushToken: (fcmToken: string) =>
    request<any>("/api/notifications/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fcm_token: fcmToken,
        device_type: "android_pwa",
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata",
      }),
    }),
  listAlerts: () => request<{ alerts: any[] }>("/api/notifications/alerts"),
  ackAlert: (alertId: string, action: "done" | "snooze") =>
    request<any>("/api/notifications/ack", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ alert_id: alertId, action }),
    }),
  testPush: () => request<any>("/api/notifications/test", { method: "POST" }),
};

export async function resolvePlaceNameClient(lat: number, lng: number): Promise<string> {
  try {
    const res = await fetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=en`
    );
    if (!res.ok) return "";
    const d = await res.json();
    return [d.locality || d.city, d.principalSubdivision].filter(Boolean).join(", ");
  } catch {
    return "";
  }
}
