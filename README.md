# Aeropure

**Hyperlocal Air Quality Intelligence, 4-Checkpoint Recalibration & 2D Room Airflow Mapping**

Aeropure helps households protect their indoor air without guesswork. Using live GPS coordinates, 14-day local air-quality history, and 4-wall room photos, Aeropure tells families **when to open or close windows**, **how to clear cooking smoke**, and **where to place a fan or air purifier**—in plain, everyday language.

---

## Why Aeropure?

- **Official AQI apps lag behind reality:** 24-hour rolling averages hide sudden morning or evening smog spikes. Aeropure computes real-time **NAQI** from live Open-Meteo PM2.5, PM10, wind, and temperature data.
- **Built for everyone—not just purifier owners:** Every room scan generates a **14-day coordinate-based window schedule**, **natural cross-ventilation / fan placement tips**, and **low-cost (₹0–₹300) air-leak fixes**.
- **Zero-token background monitoring:** Instead of polling an LLM 24/7, Aeropure checks **Open-Meteo** at 4 daily checkpoints and triggers an alert only when air quality crosses a threshold or shifts by **±50+ NAQI**.

---

## Core Features

### 1. Live GPS & Neighborhood Verification
- Compulsory live browser geolocation (`LocationGateView`) paired with OpenStreetMap Nominatim reverse-geocoding (`GET /api/household/reverse-geocode`) so users see their readable neighborhood/city name right beside their coordinates.

### 2. 4-Checkpoint Daily Plan & Sudden Spike Safeguard
- **4 India-Tuned Local Checkpoints:** Morning (`07:30`), Afternoon Fresh Air (`14:15`), Evening Seal (`17:30`), and Night Prep (`21:30`).
- **Dynamic Actions (`TodayView`):** Adapts in real time to live NAQI, wind, and dinner time—never a static checklist.
- **±50 NAQI Spike Gate:** Automatically recalibrates and dispatches **Firebase Cloud Messaging (FCM)** push alarms when outdoor air spikes or clears sharply.
- **24-Hour CO₂ vs. PM2.5 Simulation:** Visualizes why a timed 12-minute fresh-air break beats staying sealed all day.

### 3. Multi-Room 2D Airflow Heatmap (`RoomScanView`)
- **Guided 4-Wall Wide-Angle Capture:** Animated compass tutorial for **North, East, South, West** (`0.6x`) photos.
- **Persistent Multi-Room Cards:** Add, rename, delete, or retake photos for multiple rooms (`Master Bedroom`, `Living Room`, `Kitchen`, etc.) with thumbnails persisted across refreshes.
- **Smooth 2D Canvas Heatmap (`RoomHeatmapCanvas`):** Bilinear-interpolated airflow map with crisp walls, windows, doors, furniture, **Purifier (P)**, **Best Spot (★)**, and **14-day Daily Window & Room Care**.

### 4. Kitchen & Ask (`CopilotView`)
- **TadkaGuard Cooking Prep:** 3-step smoke-control plan for Dal Tadka, Deep Frying, or Stir Fry on gas or induction stoves.
- **Ask About Your Air:** Plain-English Q&A grounded in your live outdoor conditions and room setup.

---

## Architecture & Tech Stack

| Layer | Stack |
|---|---|
| **Frontend** | React 19, TypeScript, Tailwind CSS, Vite PWA, HTML5 Canvas |
| **Backend** | FastAPI, Pydantic v2, httpx, Pillow, APScheduler |
| **Auth & Storage** | Firebase Authentication (Email/Password + Google), Cloud Firestore (with local JSON dev fallback) |
| **Air & Geo Data** | **WAQI** (CPCB/WBPCB ground stations, US-EPA→µg/m³→NAQI calibrated), **OpenAQ v3**, **Open-Meteo** (weather + fallback), OpenStreetMap Nominatim |
| **AI Router** | **Groq** (`qwen/qwen3.8-27b` vision, `openai/gpt-oss-20b` text) → **Gemini** (`gemini-3.8-flash`) → **Local Ollama** (`qwen3.5:4b`) |

---

## Local Development

### 1. Backend (`backend/`)
```bash
cd backend
python -m venv .venv
.venv\Scripts\activate      # Windows
pip install -r requirements.txt
cp .env.example .env        # Add GROQ_API_KEY / GEMINI_API_KEY / Firebase credentials
uvicorn app.main:app --host 127.0.0.1 --port 8000
```

### 2. Frontend (`frontend/`)
```bash
cd frontend
npm install
cp .env.example .env        # Add VITE_FIREBASE_* keys & VITE_API_BASE_URL=http://127.0.0.1:8000
npm run dev -- --host localhost --port 5173
```

### 3. Run Tests
```bash
# Backend (53 tests)
cd backend && .venv\Scripts\python.exe -m pytest -v

# Frontend (32 tests + production build)
cd frontend && npm test -- --run && npm run build
```

---

## Deployment (Render + Vercel + Firebase)

1. **Backend on Render:** Use [render.yaml](render.yaml) (Blueprint) or create a Web Service with `Root Directory: backend`, `Build: pip install -r requirements.txt`, `Start: uvicorn app.main:app --host 0.0.0.0 --port $PORT`. Set `CORS_ORIGINS`, `FIREBASE_CREDENTIALS_JSON`, `GROQ_API_KEY`, and `GEMINI_API_KEY`.
2. **Frontend on Vercel:** Set `Root Directory: frontend`, `Build: npm run build`, `Output: dist`, and set `VITE_API_BASE_URL` to your Render URL plus your `VITE_FIREBASE_*` keys.
3. **Firebase Console:** Add your `*.vercel.app` domain under **Authentication → Settings → Authorized domains** and deploy [firestore.rules](firestore.rules).

---

## Live Reliability & Transparency

- **Ground-Station Priority & Persistent Cache:** Reads **WAQI** (CPCB/WBPCB ground stations) → **OpenAQ v3** → **Open-Meteo** → last-known **Firestore `aqi_cache`** (`20 min` grid-cell TTL), never fabricating fake smog numbers.
- **External Checkpoint Cron:** `POST /api/cron/checkpoint` (`X-Cron-Secret`) lets `cron-job.org` or GitHub Actions wake Render at `07:30`, `14:15`, `17:30`, and `21:30` IST to recalibrate and send FCM alarms.
- **Honest Status Badge & Zero-404 PWA:** Displays `Station: <name> · Live` or `Stale (Xh ago)`, with `no-cache` headers in [vercel.json](frontend/vercel.json) and Workbox cache eviction.
