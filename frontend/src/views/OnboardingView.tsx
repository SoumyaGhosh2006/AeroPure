import { useEffect, useState } from "react";
import { BellRing, MapPin, ShieldCheck } from "lucide-react";
import { api, type HouseholdResponse, type PurifierSpec } from "../services/api";
import { registerPushNotifications } from "../services/notifications";
import { AeropureBrand } from "../components/ui/AeropureBrand";

interface OnboardingViewProps {
  liveLocation: { lat: number; lng: number };
  initialHousehold?: HouseholdResponse | null;
  onComplete: () => void;
  onBack?: () => void;
}

export function OnboardingView({ liveLocation, initialHousehold, onComplete, onBack }: OnboardingViewProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [city, setCity] = useState(initialHousehold?.location?.city || "");
  const [placeName, setPlaceName] = useState("");
  const [cityError, setCityError] = useState("");
  const [adults, setAdults] = useState(initialHousehold?.household?.adults ?? 2);
  const [kids, setKids] = useState(initialHousehold?.household?.kids ?? 1);
  const [elderly, setElderly] = useState(initialHousehold?.household?.elderly ?? 0);
  const [purifiers, setPurifiers] = useState<PurifierSpec[]>([]);
  const [selectedPurifier, setSelectedPurifier] = useState(
    initialHousehold?.household?.purifier_model || "Coway Airmega 150 (AP-1019C)"
  );
  const [dinnerTime, setDinnerTime] = useState(initialHousehold?.household?.dinner_time || "20:00");
  const [alarmStatus, setAlarmStatus] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api
      .purifierCatalog()
      .then((res) => setPurifiers(res.purifiers))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let active = true;
    const applyName = (name: string) => {
      if (!active || !name || name === "Your current area") return;
      setPlaceName(name);
      setCity((prev) => (!prev.trim() || prev === "Your current area" ? name : prev));
    };
    api
      .reverseGeocode(liveLocation.lat, liveLocation.lng)
      .then(async (res) => {
        if (res.place_name && res.place_name !== "Your current area") {
          applyName(res.place_name);
          return;
        }
        const bdc = await fetch(
          `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${liveLocation.lat}&longitude=${liveLocation.lng}&localityLanguage=en`
        );
        if (bdc.ok) {
          const d = await bdc.json();
          const name = [d.locality || d.city, d.principalSubdivision].filter(Boolean).join(", ");
          applyName(name);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [liveLocation.lat, liveLocation.lng]);

  const handleContinueFromLocation = () => {
    const trimmed = city.trim();
    if (trimmed.length < 2) {
      setCityError("Please enter your neighborhood or city name (at least 2 characters).");
      return;
    }
    setCityError("");
    setStep(2);
  };

  const handleSaveHousehold = async () => {
    const trimmedCity = city.trim();
    if (trimmedCity.length < 2) {
      setStep(1);
      setCityError("Please enter your neighborhood or city name (at least 2 characters).");
      return;
    }

    setSaving(true);
    setError("");
    try {
      const matchedPurifier = purifiers.find((p) => p.display_name === selectedPurifier);
      const purifierCadr = matchedPurifier?.tested_cadr_m3h ?? initialHousehold?.household?.purifier_cadr_m3h ?? 260;

      await api.saveHousehold({
        city: trimmedCity,
        lat: liveLocation.lat,
        lng: liveLocation.lng,
        pincode: initialHousehold?.location?.pincode || "",
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata",
        adults,
        kids,
        elderly,
        sensitivities: [...(kids > 0 ? ["child"] : []), ...(elderly > 0 ? ["elderly"] : [])],
        purifier_model: selectedPurifier,
        purifier_cadr_m3h: purifierCadr,
        dinner_time: dinnerTime,
      });
      setStep(3);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save profile.");
    } finally {
      setSaving(false);
    }
  };

  const handleEnableAlarms = async () => {
    const res = await registerPushNotifications();
    setAlarmStatus(res.ok ? "Alarms enabled! You'll get timed Flush & TadkaGuard reminders." : res.reason || "Skipped");
  };

  return (
    <div className="min-h-screen bg-[#F6F5F0]">
      <main className="mx-auto max-w-lg px-4 pb-12 pt-8">
        <div className="mb-6">
          <AeropureBrand size="lg" />
          <p className="mt-2.5 text-[16px] text-[#4C5953]">
            Simple daily alarms and room airflow guidance to protect your family during winter smog.
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-4 rounded-2xl border border-[#F0C4BC] bg-[#FCECE9] px-4 py-3 text-[15px] text-[#8F2A1B]"
          >
            {error}
          </div>
        )}

        {step === 1 && (
          <section className="rounded-3xl border border-[#E4E1D8] bg-[#FFFFFF] p-6 space-y-4">
            <div className="flex items-center gap-2.5 text-[#0F5C6E]">
              <MapPin className="h-5 w-5" />
              <h2 className="font-display text-xl font-semibold text-[#17221E]">Confirm your home label</h2>
            </div>
            <p className="text-[15px] text-[#4C5953]">
              Your live GPS coordinates are verified for hourly outdoor air changes and safe window-opening times.
            </p>

            <div className="rounded-2xl border border-[#B4DFCA] bg-[#E7F5EE] px-4 py-3 text-[14px] font-medium text-[#145B3D] tabular-nums">
              Verified GPS: {liveLocation.lat.toFixed(4)}, {liveLocation.lng.toFixed(4)}
              {placeName ? ` (${placeName})` : ""}
            </div>

            <div>
              <label htmlFor="onboarding-city" className="block text-[15px] font-semibold text-[#17221E]">
                Neighborhood or City Name
              </label>
              <input
                id="onboarding-city"
                type="text"
                required
                minLength={2}
                maxLength={80}
                value={city}
                onChange={(e) => {
                  setCity(e.target.value);
                  if (cityError) setCityError("");
                }}
                aria-invalid={cityError ? "true" : "false"}
                aria-describedby={cityError ? "onboarding-city-error" : undefined}
                placeholder="e.g., Indiranagar, Bengaluru"
                className="mt-1.5 w-full min-h-12 rounded-xl border border-[#E4E1D8] bg-[#F6F5F0] px-3.5 py-2.5 text-[15px] text-[#17221E] placeholder:text-[#4C5953]/70"
              />
              {cityError && (
                <p id="onboarding-city-error" className="mt-1.5 text-[14px] text-[#8F2A1B]">
                  {cityError}
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={handleContinueFromLocation}
              className="w-full min-h-12 rounded-xl bg-[#0F5C6E] px-5 py-3 text-[16px] font-semibold text-white hover:bg-[#0B4958] cursor-pointer"
            >
              Continue
            </button>

            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className="w-full min-h-12 rounded-xl border border-[#E4E1D8] bg-[#F6F5F0] px-5 py-3 text-[15px] font-semibold text-[#4C5953] hover:text-[#17221E] cursor-pointer"
              >
                Back to Today&apos;s Plan
              </button>
            )}
          </section>
        )}

        {step === 2 && (
          <section className="rounded-3xl border border-[#E4E1D8] bg-[#FFFFFF] p-6 space-y-5">
            <div className="flex items-center gap-2.5 text-[#0F5C6E]">
              <ShieldCheck className="h-5 w-5" />
              <h2 className="font-display text-xl font-semibold text-[#17221E]">Family &amp; Purifier</h2>
            </div>

            <div className="space-y-3">
              {[
                { label: "Adults", val: adults, set: setAdults, min: 1 },
                { label: "Children", val: kids, set: setKids, min: 0 },
                { label: "Elderly", val: elderly, set: setElderly, min: 0 },
              ].map((row) => (
                <div key={row.label} className="flex items-center justify-between rounded-2xl bg-[#F6F5F0] px-4 py-2.5">
                  <span className="text-[16px] font-medium text-[#17221E]">{row.label}</span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      aria-label={`Decrease ${row.label}`}
                      onClick={() => row.set(Math.max(row.min, row.val - 1))}
                      className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#E4E1D8] bg-white text-lg font-bold cursor-pointer"
                    >
                      −
                    </button>
                    <span className="w-6 text-center font-bold tabular-nums">{row.val}</span>
                    <button
                      type="button"
                      aria-label={`Increase ${row.label}`}
                      onClick={() => row.set(Math.min(12, row.val + 1))}
                      className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#E4E1D8] bg-white text-lg font-bold cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div>
              <label htmlFor="purifier-model" className="block text-[15px] font-semibold text-[#17221E]">
                Air Purifier Model
              </label>
              <select
                id="purifier-model"
                value={selectedPurifier}
                onChange={(e) => setSelectedPurifier(e.target.value)}
                className="mt-1.5 w-full min-h-12 rounded-xl border border-[#E4E1D8] bg-[#F6F5F0] px-3 py-2.5 text-[15px] text-[#17221E]"
              >
                {purifiers.length ? (
                  purifiers.map((p) => (
                    <option key={p.model_id} value={p.display_name}>
                      {p.display_name} ({p.tested_cadr_m3h} m³/h)
                    </option>
                  ))
                ) : (
                  <option value="Coway Airmega 150 (AP-1019C)">Coway Airmega 150 (260 m³/h)</option>
                )}
              </select>
            </div>

            <div>
              <label htmlFor="dinner-time" className="block text-[15px] font-semibold text-[#17221E]">
                Usual Dinner Cooking Time
              </label>
              <input
                id="dinner-time"
                type="time"
                value={dinnerTime}
                onChange={(e) => setDinnerTime(e.target.value)}
                className="mt-1.5 w-full min-h-12 rounded-xl border border-[#E4E1D8] bg-[#F6F5F0] px-3 py-2.5 text-[15px] text-[#17221E]"
              />
            </div>

            <button
              type="button"
              disabled={saving}
              onClick={handleSaveHousehold}
              className="w-full min-h-12 rounded-xl bg-[#0F5C6E] px-5 py-3 text-[16px] font-semibold text-white hover:bg-[#0B4958] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
            >
              {saving ? "Saving..." : "Save & Continue"}
            </button>
          </section>
        )}

        {step === 3 && (
          <section className="rounded-3xl border border-[#E4E1D8] bg-[#FFFFFF] p-6">
            <div className="flex items-center gap-2.5 text-[#0F5C6E]">
              <BellRing className="h-5 w-5" />
              <h2 className="font-display text-xl font-semibold text-[#17221E]">Turn on Smart Smog Alarms</h2>
            </div>
            <p className="mt-2 text-[15px] text-[#4C5953]">
              You don&apos;t need to remember to open this app. We&apos;ll send timed phone alarms when to open windows for 12 minutes, when to re-seal, and before evening cooking.
            </p>

            {alarmStatus && (
              <div className="mt-4 rounded-2xl bg-[#E7F5EE] px-4 py-3 text-[14px] font-medium text-[#145B3D]">
                {alarmStatus}
              </div>
            )}

            <div className="mt-5 space-y-3">
              <button
                type="button"
                onClick={handleEnableAlarms}
                className="w-full min-h-12 rounded-xl bg-[#0F5C6E] px-5 py-3 text-[16px] font-semibold text-white hover:bg-[#0B4958] cursor-pointer"
              >
                Enable Alarm Notifications
              </button>
              <button
                type="button"
                onClick={onComplete}
                className="w-full min-h-12 rounded-xl border border-[#E4E1D8] bg-[#F6F5F0] px-5 py-3 text-[15px] font-semibold text-[#17221E] cursor-pointer"
              >
                Go to Today&apos;s Plan
              </button>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
