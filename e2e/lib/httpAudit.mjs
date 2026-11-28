import assert from "node:assert/strict";

const VALID_JPEG_B64 =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCABAAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDUooor1jzQooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD/9k=";

export function createValidJpegBuffer() {
  return Buffer.from(VALID_JPEG_B64, "base64");
}

export const CORE_PROTECTED_ENDPOINTS = [
  { method: "GET", path: "/api/household" },
  { method: "POST", path: "/api/household", json: {} },
  { method: "GET", path: "/api/routine/today" },
  { method: "POST", path: "/api/rooms/scan" },
  { method: "GET", path: "/api/rooms" },
  {
    method: "POST",
    path: "/api/rooms/r1/simulate-move",
    json: { purifier_x: 5, purifier_y: 5, sealing_applied: true, is_window_open: false },
  },
  { method: "POST", path: "/api/copilot/cooking-prep" },
  { method: "POST", path: "/api/copilot/ask", json: { question: "Can I open window?" } },
  {
    method: "POST",
    path: "/api/notifications/register",
    json: { fcm_token: "token_1234567890" },
  },
  { method: "GET", path: "/api/notifications/alerts" },
  { method: "POST", path: "/api/notifications/ack", json: { alert_id: "a1", action: "done" } },
  { method: "POST", path: "/api/notifications/test" },
];

export async function getProtectedEndpoints(baseUrl) {
  const endpoints = [...CORE_PROTECTED_ENDPOINTS];
  try {
    const res = await fetch(`${baseUrl}/openapi.json`);
    if (res.ok) {
      const spec = await res.json();
      if (spec?.paths?.["/api/household/location"]?.patch) {
        endpoints.splice(2, 0, {
          method: "PATCH",
          path: "/api/household/location",
          json: { lat: 12.9716, lng: 77.5946 },
        });
      }
    }
  } catch {
    // ignore openapi probe errors
  }
  return endpoints;
}

export async function sendEndpointRequest(baseUrl, ep, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  let body;
  if (ep.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(ep.json);
  }
  return fetch(`${baseUrl}${ep.path}`, {
    method: ep.method,
    headers,
    body,
  });
}

export async function assertStrictAuthRejection(
  baseUrl,
  {
    endpoints,
    headers = {},
    expectedStatus = 401,
    requireWwwAuthenticate = true,
    label = "auth-check",
  }
) {
  const targetEndpoints = endpoints || (await getProtectedEndpoints(baseUrl));
  for (const ep of targetEndpoints) {
    const res = await sendEndpointRequest(baseUrl, ep, headers);
    assert.equal(
      res.status,
      expectedStatus,
      `[${label}] ${ep.method} ${ep.path} expected HTTP ${expectedStatus}, got ${res.status}`
    );
    if (requireWwwAuthenticate) {
      const wwwAuth = res.headers.get("www-authenticate") || "";
      assert.match(
        wwwAuth,
        /bearer/i,
        `[${label}] ${ep.method} ${ep.path} missing WWW-Authenticate: Bearer (got "${wwwAuth}")`
      );
    }
  }
}

export async function assertCorsRejectsXDevUser(
  baseUrl,
  origin = "http://localhost:5173"
) {
  const res = await fetch(`${baseUrl}/api/household`, {
    method: "OPTIONS",
    headers: {
      Origin: origin,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "Authorization, Content-Type, X-Dev-User",
    },
  });
  assert.ok(
    res.status >= 200 && res.status < 500,
    `Unexpected CORS preflight status ${res.status}`
  );
  const allowHeaders = (res.headers.get("access-control-allow-headers") || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  assert.ok(
    !allowHeaders.includes("x-dev-user"),
    `CORS Access-Control-Allow-Headers must not include X-Dev-User, got: ${allowHeaders.join(", ")}`
  );
  return { status: res.status, allowHeaders };
}

export async function assertMissingLocationReturns400(
  baseUrl,
  { token = "valid-token", roomId = "room_no_loc_1" } = {}
) {
  const auth = { Authorization: `Bearer ${token}` };

  // 1. GET /api/routine/today
  const rRoutine = await fetch(`${baseUrl}/api/routine/today`, { headers: auth });
  assert.equal(
    rRoutine.status,
    400,
    `GET /api/routine/today without location expected 400, got ${rRoutine.status}`
  );

  // 2. POST /api/rooms/scan (with valid 64x64 JPEG so upload validation passes first)
  const scanFd = new FormData();
  scanFd.append("room_name", "Master Bedroom");
  scanFd.append("occupants_sleeping", "2");
  scanFd.append(
    "files",
    new Blob([createValidJpegBuffer()], { type: "image/jpeg" }),
    "room.jpg"
  );
  const rScan = await fetch(`${baseUrl}/api/rooms/scan`, {
    method: "POST",
    headers: auth,
    body: scanFd,
  });
  assert.equal(
    rScan.status,
    400,
    `POST /api/rooms/scan without location expected 400, got ${rScan.status}`
  );

  // 3. POST /api/rooms/{room_id}/simulate-move
  const rMove = await fetch(`${baseUrl}/api/rooms/${roomId}/simulate-move`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      purifier_x: 5,
      purifier_y: 5,
      sealing_applied: true,
      is_window_open: false,
    }),
  });
  assert.equal(
    rMove.status,
    400,
    `POST /api/rooms/${roomId}/simulate-move without location expected 400, got ${rMove.status}`
  );

  // 4. POST /api/copilot/cooking-prep
  const cookFd = new FormData();
  cookFd.append("dish_name", "Dal Tadka");
  cookFd.append("cooking_style", "tadka");
  cookFd.append("stove_type", "gas");
  const rCook = await fetch(`${baseUrl}/api/copilot/cooking-prep`, {
    method: "POST",
    headers: auth,
    body: cookFd,
  });
  assert.equal(
    rCook.status,
    400,
    `POST /api/copilot/cooking-prep without location expected 400, got ${rCook.status}`
  );

  // 5. POST /api/copilot/ask
  const rAsk = await fetch(`${baseUrl}/api/copilot/ask`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ question: "Can I open the window for 10 mins?" }),
  });
  assert.equal(
    rAsk.status,
    400,
    `POST /api/copilot/ask without location expected 400, got ${rAsk.status}`
  );
}
