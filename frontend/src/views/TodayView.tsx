import { useEffect, useState } from "react";
import { ChevronDown, Info, RefreshCw, SlidersHorizontal, Sun } from "lucide-react";
import { api } from "../services/api";
import { DualCurveChart } from "../components/DualCurveChart";
import { AeropureLoader } from "../components/ui/AeropureLoader";
import { HighlightText } from "../components/ui/HighlightText";
import { PageHeader } from "../components/ui/PageHeader";
import { SheetDrawer } from "../components/ui/SheetDrawer";
import { TactileActionButton } from "../components/ui/TactileActionButton";

interface TodayViewProps {
  onOpenSettings: () => void;
}

export function TodayView({ onOpenSettings }: TodayViewProps) {
  const [routine, setRoutine] = useState<any>(null);
  const [alerts, setAlerts] = useState<any[]>([]);
  const [doneActions, setDoneActions] = useState<Record<string, boolean>>({});
  const [impact, setImpact] = useState({ pm25_ug_avoided: 0, filter_days_saved: 0, inr_saved: 0 });
  const [showChart, setShowChart] = useState(false);
  const [showCalSheet, setShowCalSheet] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const [r, a, h] = await Promise.all([api.getTodayRoutine(true), api.listAlerts(), api.getHousehold()]);
      const isLiveBackend =
        r?.aqi_summary?.source === "waqi-station" ||
        r?.aqi_summary?.source === "openaq-station" ||
        r?.aqi_summary?.source === "open-meteo-live";
      if (!isLiveBackend && r?.location?.lat != null && r?.location?.lng != null) {
        try {
          const { lat, lng, timezone = "Asia/Kolkata" } = r.location;
          const [aqRes, wxRes] = await Promise.all([
            fetch(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lng}&hourly=pm2_5,pm10&timezone=${encodeURIComponent(timezone)}&forecast_days=1`),
            fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&hourly=temperature_2m,wind_speed_10m&timezone=${encodeURIComponent(timezone)}&forecast_days=1`),
          ]);
          if (aqRes.ok && wxRes.ok) {
            const aqJson = await aqRes.json();
            const wxJson = await wxRes.json();
            const hr = new Date().getHours();
            const pm25 = Number(aqJson?.hourly?.pm2_5?.[hr]);
            const wind = Number(wxJson?.hourly?.wind_speed_10m?.[hr]);
            const temp = Number(wxJson?.hourly?.temperature_2m?.[hr]);
            if (Number.isFinite(pm25)) {
              const naqi = pm25 <= 30 ? Math.round((pm25 / 30) * 50)
                : pm25 <= 60 ? Math.round(51 + ((pm25 - 30) / 30) * 49)
                : pm25 <= 90 ? Math.round(101 + ((pm25 - 60) / 30) * 99)
                : pm25 <= 120 ? Math.round(201 + ((pm25 - 90) / 30) * 99)
                : pm25 <= 250 ? Math.round(301 + ((pm25 - 120) / 130) * 99)
                : Math.round(401 + ((pm25 - 250) / 250) * 249);
              r.aqi_summary = {
                ...r.aqi_summary,
                current_pm25: Math.round(pm25 * 10) / 10,
                realtime_naqi: naqi,
                current_wind_kmh: Number.isFinite(wind) ? Math.round(wind * 10) / 10 : r.aqi_summary.current_wind_kmh,
                current_temp_c: Number.isFinite(temp) ? Math.round(temp * 10) / 10 : r.aqi_summary.current_temp_c,
                source: "open-meteo-live",
              };
            }
          }
        } catch {
          // Keep backend response if browser network is offline
        }
      }
      // Resolve readable city name if backend stored a generic placeholder
      const badCity = !r?.city || r.city === "Your current area" || r.city === "Live Location";
      if (badCity && r?.location?.lat != null && r?.location?.lng != null) {
        try {
          const bdc = await fetch(
            `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${r.location.lat}&longitude=${r.location.lng}&localityLanguage=en`
          );
          if (bdc.ok) {
            const d = await bdc.json();
            const resolved = [d.locality || d.city, d.principalSubdivision].filter(Boolean).join(", ");
            if (resolved) r.city = resolved;
          }
        } catch {
          // keep existing city
        }
      }
      setRoutine(r);
      const alertList = a.alerts || [];
      setAlerts(alertList);
      const nextDone: Record<string, boolean> = {};
      alertList.forEach((al: any) => {
        if (al.status === "acked" && al.type) nextDone[al.type] = true;
      });
      setDoneActions(nextDone);
      if (h.impact_totals) setImpact(h.impact_totals);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load().catch(() => setLoading(false));
  }, []);

  const handleAckAction = (actionId: string, nextChecked: boolean) => {
    // Instant optimistic toggle so the checklist reacts in 0ms
    setDoneActions((prev) => ({ ...prev, [actionId]: nextChecked }));
    if (!nextChecked) return;
    const match = alerts.find((a) => a.type === actionId || a.alert_id.includes(actionId));
    if (match) {
      api
        .ackAlert(match.alert_id, "done")
        .then(() => api.getHousehold())
        .then((h) => {
          if (h.impact_totals) setImpact(h.impact_totals);
        })
        .catch(() => {
          setDoneActions((prev) => ({ ...prev, [actionId]: false }));
        });
    }
  };

  if (loading) {
    return (
      <AeropureLoader
        intervalMs={1800}
        messages={[
          "Fetching live air quality for your area...",
          "Checking wind and outdoor conditions...",
          "Updating your 4-checkpoint plan...",
        ]}
      />
    );
  }

  if (!routine) {
    return (
      <div className="rounded-3xl border border-[#E4E1D8] bg-white p-6 text-center">
        <p className="text-[16px] text-[#4C5953]">Could not load today&apos;s air plan. Check backend connection.</p>
        <button type="button" onClick={load} className="mt-4 min-h-12 rounded-xl bg-[#0F5C6E] px-5 py-2.5 text-white font-semibold cursor-pointer">
          Retry
        </button>
      </div>
    );
  }

  const aqi = routine.aqi_summary;
  const isSevere = aqi.realtime_naqi >= 300;
  const pctBar = Math.min(100, Math.round((aqi.realtime_naqi / 500) * 100));

  return (
    <div className="space-y-5 pb-6">
      <PageHeader
        icon={<Sun className="h-5 w-5" />}
        title={routine.city}
        accent="Today"
        subtitle={
          <span className="tabular-nums">
            Saved: <HighlightText tone="safe">{impact.pm25_ug_avoided} µg</HighlightText> ·{" "}
            <HighlightText tone="neutral">₹{impact.inr_saved}</HighlightText>
          </span>
        }
        actions={
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Open household and alarm settings"
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#D8EAEF] bg-[#F4F9FA] text-[#0F5C6E] hover:bg-[#E7F2F4] cursor-pointer"
          >
            <SlidersHorizontal className="h-5 w-5" />
          </button>
        }
      />

      {/* Calibrated Outdoor Reality Card */}
      <section
        className={`rounded-3xl border p-5 ${
          isSevere ? "border-[#F0C4BC] bg-[#FCECE9]" : "border-[#E4E1D8] bg-[#FFFFFF]"
        }`}
      >
        <div className="flex items-baseline justify-between">
          <div>
            <span className="font-display text-5xl font-bold tabular-nums text-[#17221E]">
              {aqi.realtime_naqi}
            </span>
            <span className="ml-2 text-[15px] font-semibold text-[#4C5953]">
              NAQI · {aqi.current_pm25} µg/m³
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowCalSheet(true)}
            className="inline-flex min-h-10 items-center gap-1 rounded-full bg-white/80 px-3 py-1 text-[13px] font-semibold text-[#0F5C6E] cursor-pointer"
          >
            <Info className="h-4 w-4" />
            Reality Check
          </button>
        </div>

        {/* Apple-Weather-inspired range bar */}
        <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-white/70">
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{
              width: `${pctBar}%`,
              background: "linear-gradient(90deg, #1C7C54 0%, #C76713 55%, #B83B28 100%)",
            }}
          />
        </div>

        <p className="mt-3 text-[15px] text-[#17221E]">{aqi.calibration_note}</p>
      </section>

      {/* Live Checkpoint Status Strip */}
      {routine.checkpoint && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#DCE7E4] bg-[#FFFFFF] px-3.5 py-2.5 text-[13px]">
          <div className="flex items-center gap-2 text-[#17221E] min-w-0">
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                aqi.source === "waqi-station" || aqi.source === "openaq-station" || aqi.source === "open-meteo-live"
                  ? "bg-[#1C7C54]"
                  : "bg-[#C76713]"
              }`}
              aria-hidden="true"
            />
            <span className="font-semibold text-[#0F5C6E]">{routine.checkpoint.label}</span>
            <span className="text-[#4C5953] truncate">
              ·{" "}
              {aqi.station_name
                ? `Station: ${aqi.station_name} · Live`
                : aqi.source === "open-meteo-live"
                  ? "Live"
                  : aqi.source === "stale-db-cache"
                    ? `Stale (${aqi.stale_hours || 1}h ago)`
                    : "Offline Estimate"}{" "}
              · {routine.checkpoint.checked_at_time}
            </span>
          </div>
          <button
            type="button"
            onClick={load}
            className="inline-flex items-center gap-1 font-semibold text-[#0F5C6E] hover:underline cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      )}

      {routine.checkpoint?.sudden_change && (
        <div className="rounded-2xl border border-[#F0C4BC] bg-[#FCECE9] px-4 py-2.5 text-[13.5px] font-medium text-[#8F2A1B]">
          Outdoor air changed sharply ({routine.checkpoint.naqi_delta > 0 ? "+" : ""}{routine.checkpoint.naqi_delta} NAQI). Actions updated automatically.
        </div>
      )}

      {/* Dynamic Checkpoint Actions */}
      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-[#17221E]">Actions Right Now</h2>
        {routine.actions.map((act: any) => {
          const matchedAlert = alerts.find((a) => a.type === act.id || a.alert_id.includes(act.id));
          const isDone = doneActions[act.id] ?? matchedAlert?.status === "acked";
          return (
            <article
              key={act.id}
              className={`rounded-3xl border p-5 transition-colors duration-200 ${
                isDone ? "border-[#B4DFCA] bg-[#E7F5EE]/50" : "border-[#E4E1D8] bg-[#FFFFFF]"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display text-lg font-semibold text-[#17221E]">{act.title}</h3>
                <HighlightText tone={act.id === "flush" ? "safe" : "neutral"}>
                  {act.time_window}
                </HighlightText>
              </div>
              <p className="mt-2 text-[15px] text-[#4C5953]">{act.instruction}</p>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <span className="text-[14px] font-semibold text-[#1C7C54]">{act.impact}</span>
                <TactileActionButton
                  checked={isDone}
                  impactFloatText="+Impact Logged"
                  onToggle={(next) => handleAckAction(act.id, next)}
                />
              </div>
            </article>
          );
        })}
      </section>

      {/* Progressive Disclosure: 24h Dual-Curve */}
      <section className="rounded-3xl border border-[#E4E1D8] bg-[#FFFFFF] p-5">
        <button
          type="button"
          aria-expanded={showChart}
          onClick={() => setShowChart((v) => !v)}
          className="flex w-full min-h-12 items-center justify-between text-left font-display text-[17px] font-semibold text-[#0F5C6E] cursor-pointer"
        >
          <span>See why: 12-min Flush vs. Staying Sealed 24h</span>
          <ChevronDown className={`h-5 w-5 transition-transform ${showChart ? "rotate-180" : ""}`} />
        </button>
        {showChart && (
          <div className="mt-4 border-t border-[#E4E1D8] pt-4">
            <DualCurveChart data={routine.simulation_24h} />
          </div>
        )}
      </section>

      <SheetDrawer
        open={showCalSheet}
        onOpenChange={setShowCalSheet}
        title="Why Official AQI Apps Disagree"
        description="Official stations often cap readings at 500 and average over 24 hours."
      >
        <div className="space-y-3 text-[15px] text-[#17221E]">
          <p>
            Real-time exposure right now is <HighlightText tone="severe">{aqi.realtime_naqi} NAQI</HighlightText>,
            while a 24-hour capped average would show <HighlightText tone="neutral">{aqi.rolling_naqi_capped}</HighlightText>.
          </p>
          <p className="text-[#4C5953]">
            Current wind is <strong className="tabular-nums">{aqi.current_wind_kmh} km/h</strong> at{" "}
            <strong className="tabular-nums">{aqi.current_temp_c}°C</strong>.{" "}
            {aqi.inversion_risk
              ? "Cool, still air traps vehicle and cooking smoke near ground level."
              : "A light breeze helps clear away smoke and dust in the afternoon."}
          </p>
        </div>
      </SheetDrawer>
    </div>
  );
}
