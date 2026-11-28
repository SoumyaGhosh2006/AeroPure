import { useCallback, useEffect, useRef, useState } from "react";
import { MapPin, RefreshCw } from "lucide-react";
import { AeropureBrand } from "../components/ui/AeropureBrand";

interface LocationGateViewProps {
  onLocationGranted: (coords: { lat: number; lng: number }) => void;
  onSignOut: () => Promise<void> | void;
}

type GateStatus = "idle" | "requesting" | "error";

function mapGeolocationError(err: GeolocationPositionError): string {
  switch (err.code) {
    case 1:
      return "Location access was denied. Aeropure requires your live location to check outdoor air quality and safe window-opening times. Please allow location permission in your browser settings and try again.";
    case 2:
      return "Your device could not determine your current location. Check GPS or network location settings and try again.";
    case 3:
      return "Location request timed out. Move near a window or check your GPS signal and try again.";
    default:
      return "Could not verify your live location. Please try again.";
  }
}

export function LocationGateView({ onLocationGranted, onSignOut }: LocationGateViewProps) {
  const [status, setStatus] = useState<GateStatus>("idle");
  const [errorMessage, setErrorMessage] = useState("");
  const mountedRef = useRef(true);
  const onGrantedRef = useRef(onLocationGranted);
  onGrantedRef.current = onLocationGranted;

  const requestLocation = useCallback(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setStatus("error");
      setErrorMessage(
        "Live location is unavailable in this browser. Enable location services or use a supported browser to continue."
      );
      return;
    }

    setStatus("requesting");
    setErrorMessage("");

    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (!mountedRef.current) return;
        const { latitude, longitude } = position.coords;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
          setStatus("error");
          setErrorMessage("Received invalid GPS coordinates from your device. Please try again.");
          return;
        }
        onGrantedRef.current({ lat: latitude, lng: longitude });
      },
      (geoErr) => {
        if (!mountedRef.current) return;
        setStatus("error");
        setErrorMessage(mapGeolocationError(geoErr));
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 0,
      }
    );
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    requestLocation();
    return () => {
      mountedRef.current = false;
    };
  }, [requestLocation]);

  return (
    <div className="min-h-screen bg-[#F6F5F0]">
      <main className="mx-auto max-w-lg px-4 pb-12 pt-10">
        <div className="mb-6">
          <AeropureBrand size="lg" />
          <p className="mt-2.5 text-[16px] text-[#4C5953]">
            Verify your live location before viewing outdoor air quality and safe ventilation windows.
          </p>
        </div>

        <section className="rounded-3xl border border-[#E4E1D8] bg-[#FFFFFF] p-6 space-y-5">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#E7F2F4] text-[#0F5C6E]">
              <MapPin className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-display text-xl font-semibold text-[#17221E]">
                Live location permission required
              </h2>
              <p className="mt-1.5 text-[15px] text-[#4C5953]">
                Aeropure uses your exact browser GPS position to check local particulate levels, wind dispersion, and safe window-opening times. We never guess or fall back to a default city.
              </p>
            </div>
          </div>

          {status === "requesting" && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-2xl border border-[#E4E1D8] bg-[#F6F5F0] px-4 py-3 text-[15px] text-[#17221E]"
            >
              Waiting for browser location permission...
            </div>
          )}

          {status === "error" && errorMessage && (
            <div
              role="alert"
              className="rounded-2xl border border-[#F0C4BC] bg-[#FCECE9] px-4 py-3 text-[15px] text-[#8F2A1B]"
            >
              {errorMessage}
            </div>
          )}

          <div className="space-y-3">
            <button
              type="button"
              disabled={status === "requesting"}
              onClick={requestLocation}
              className="inline-flex w-full min-h-12 items-center justify-center gap-2 rounded-xl bg-[#0F5C6E] px-5 py-3 text-[16px] font-semibold text-white hover:bg-[#0B4958] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`h-4 w-4 ${status === "requesting" ? "animate-spin" : ""}`} />
              <span>
                {status === "requesting"
                  ? "Checking live location..."
                  : status === "error"
                    ? "Retry Location Access"
                    : "Allow Live Location"}
              </span>
            </button>

            <button
              type="button"
              onClick={onSignOut}
              className="w-full min-h-12 rounded-xl border border-[#E4E1D8] bg-[#F6F5F0] px-5 py-3 text-[15px] font-semibold text-[#4C5953] hover:text-[#17221E] cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}
