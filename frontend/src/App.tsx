import { useCallback, useEffect, useState } from "react";
import { MotionConfig } from "motion/react";
import type { User } from "firebase/auth";
import { logOut, subscribeAuthState } from "./config/firebase";
import { api, type HouseholdResponse } from "./services/api";
import { registerPushNotifications } from "./services/notifications";
import { AeropureLoader } from "./components/ui/AeropureLoader";
import { BottomNav, type NavTab } from "./components/ui/BottomNav";
import { SheetDrawer } from "./components/ui/SheetDrawer";
import { AuthView } from "./views/AuthView";
import { LocationGateView } from "./views/LocationGateView";
import { OnboardingView } from "./views/OnboardingView";
import { TodayView } from "./views/TodayView";
import { RoomScanView } from "./views/RoomScanView";
import { CopilotView } from "./views/CopilotView";
import { NotFoundView } from "./views/NotFoundView";

export function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [liveLocation, setLiveLocation] = useState<{ lat: number; lng: number } | null>(null);

  const [householdLoading, setHouseholdLoading] = useState(false);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [householdData, setHouseholdData] = useState<HouseholdResponse | null>(null);
  const [householdError, setHouseholdError] = useState("");
  const [locationSynced, setLocationSynced] = useState(false);
  const [syncAttempt, setSyncAttempt] = useState(0);

  const [tab, setTab] = useState<NavTab>("today");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pushMsg, setPushMsg] = useState("");

  useEffect(() => {
    const unsubscribe = subscribeAuthState((nextUser) => {
      setUser((prevUser) => {
        if (prevUser?.uid !== nextUser?.uid) {
          setLiveLocation(null);
          setConfigured(null);
          setHouseholdData(null);
          setHouseholdError("");
          setLocationSynced(false);
          setSettingsOpen(false);
          setPushMsg("");
          setTab("today");
        }
        return nextUser;
      });
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!user || !liveLocation) return;

    let cancelled = false;
    setHouseholdLoading(true);
    setHouseholdError("");

    const syncHouseholdAndLocation = async () => {
      try {
        const res = await api.getHousehold();
        if (cancelled) return;
        setHouseholdData(res);
        if (res.configured) {
          await api.updateLocation({
            lat: liveLocation.lat,
            lng: liveLocation.lng,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata",
          });
          if (cancelled) return;
          setLocationSynced(true);
          setConfigured(true);
        } else {
          setLocationSynced(false);
          setConfigured(false);
        }
      } catch (err) {
        if (cancelled) return;
        setHouseholdError(
          err instanceof Error ? err.message : "Could not load your household profile. Please try again."
        );
      } finally {
        if (!cancelled) {
          setHouseholdLoading(false);
        }
      }
    };

    syncHouseholdAndLocation();
    return () => {
      cancelled = true;
    };
  }, [user, liveLocation, syncAttempt]);

  const handleSignOut = useCallback(async () => {
    await logOut();
    setUser(null);
    setLiveLocation(null);
    setConfigured(null);
    setHouseholdData(null);
    setHouseholdError("");
    setLocationSynced(false);
    setSettingsOpen(false);
    setPushMsg("");
    setTab("today");
  }, []);

  if (pathname !== "/" && pathname !== "/index.html") {
    return (
      <MotionConfig reducedMotion="user">
        <NotFoundView
          onGoHome={() => {
            window.history.replaceState({}, "", "/");
            setPathname("/");
          }}
        />
      </MotionConfig>
    );
  }

  if (!authReady) {
    return (
      <AeropureLoader
        fullScreen
        messages={[
          "Waking up Aeropure...",
          "Checking your account session...",
          "Almost ready for you...",
        ]}
      />
    );
  }

  if (!user) {
    return (
      <MotionConfig reducedMotion="user">
        <AuthView />
      </MotionConfig>
    );
  }

  if (!liveLocation) {
    return (
      <MotionConfig reducedMotion="user">
        <LocationGateView onLocationGranted={setLiveLocation} onSignOut={handleSignOut} />
      </MotionConfig>
    );
  }

  if (householdError) {
    return (
      <MotionConfig reducedMotion="user">
        <div className="min-h-screen bg-[#F6F5F0]">
          <main className="mx-auto max-w-lg px-4 py-12">
            <h1 className="font-display text-3xl font-bold text-[#17221E]">Aeropure</h1>
            <section
              role="alert"
              className="mt-5 rounded-3xl border border-[#F0C4BC] bg-[#FFFFFF] p-6 space-y-4"
            >
              <p className="text-[16px] font-semibold text-[#8F2A1B]">Unable to sync your home session</p>
              <p className="text-[15px] text-[#4C5953]">{householdError}</p>
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={() => setSyncAttempt((c) => c + 1)}
                  className="w-full min-h-12 rounded-xl bg-[#0F5C6E] px-5 py-3 text-[16px] font-semibold text-white hover:bg-[#0B4958] cursor-pointer"
                >
                  Retry
                </button>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="w-full min-h-12 rounded-xl border border-[#E4E1D8] bg-[#F6F5F0] px-5 py-3 text-[15px] font-semibold text-[#4C5953] cursor-pointer"
                >
                  Sign Out
                </button>
              </div>
            </section>
          </main>
        </div>
      </MotionConfig>
    );
  }

  if (householdLoading || configured === null || (configured && !locationSynced)) {
    return (
      <AeropureLoader
        fullScreen
        messages={[
          "Fetching your location details...",
          "Checking outdoor air around your home...",
          "Finding safe times to open windows...",
          "Setting up your daily air plan...",
        ]}
      />
    );
  }

  if (!configured) {
    return (
      <MotionConfig reducedMotion="user">
        <OnboardingView
          liveLocation={liveLocation}
          initialHousehold={householdData}
          onComplete={() => {
            setConfigured(true);
            setLocationSynced(true);
          }}
          onBack={householdData?.configured ? () => setConfigured(true) : undefined}
        />
      </MotionConfig>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen bg-[#F6F5F0] pb-24">
        <main className="mx-auto max-w-lg px-4 pt-5">
          {tab === "today" && <TodayView onOpenSettings={() => setSettingsOpen(true)} />}
          {tab === "room" && <RoomScanView />}
          {tab === "copilot" && <CopilotView />}
        </main>

        <BottomNav active={tab} onChange={setTab} />

        <SheetDrawer
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          title="Alarms & Household"
          description="Manage your daily smog alarms, home setup, or account session."
        >
          <div className="space-y-3">
            {pushMsg && (
              <div className="rounded-xl bg-[#E7F5EE] px-3.5 py-2.5 text-[14px] text-[#145B3D]">
                {pushMsg}
              </div>
            )}
            <button
              type="button"
              onClick={async () => {
                const res = await registerPushNotifications();
                setPushMsg(res.ok ? "Alarms enabled for this device." : res.reason || "Could not enable.");
              }}
              className="w-full min-h-12 rounded-xl bg-[#0F5C6E] px-4 py-3 text-[15px] font-semibold text-white cursor-pointer"
            >
              Enable Phone Alarms
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  await api.testPush();
                  setPushMsg("Test alarm dispatched!");
                } catch (err) {
                  setPushMsg(err instanceof Error ? err.message : "Could not dispatch test alarm.");
                }
              }}
              className="w-full min-h-12 rounded-xl border border-[#E4E1D8] bg-[#F6F5F0] px-4 py-3 text-[15px] font-semibold text-[#17221E] cursor-pointer"
            >
              Send Test Alarm
            </button>
            <button
              type="button"
              onClick={() => {
                setSettingsOpen(false);
                setConfigured(false);
              }}
              className="w-full min-h-12 rounded-xl border border-[#E4E1D8] bg-white px-4 py-3 text-[15px] font-semibold text-[#4C5953] cursor-pointer"
            >
              Edit Family &amp; Purifier
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="w-full min-h-12 rounded-xl border border-[#F0C4BC] bg-[#FCECE9] px-4 py-3 text-[15px] font-semibold text-[#8F2A1B] cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </SheetDrawer>
      </div>
    </MotionConfig>
  );
}

export default App;
