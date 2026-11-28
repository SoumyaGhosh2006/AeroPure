import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OnboardingView } from "../views/OnboardingView";

const purifierCatalogMock = vi.fn();
const saveHouseholdMock = vi.fn();
const reverseGeocodeMock = vi.fn();

vi.mock("../services/api", () => ({
  api: {
    purifierCatalog: (...args: unknown[]) => purifierCatalogMock(...args),
    saveHousehold: (...args: unknown[]) => saveHouseholdMock(...args),
    reverseGeocode: (...args: unknown[]) => reverseGeocodeMock(...args),
  },
}));

vi.mock("../services/notifications", () => ({
  registerPushNotifications: vi.fn().mockResolvedValue({ ok: false, reason: "Skipped" }),
}));

describe("OnboardingView", () => {
  beforeEach(() => {
    purifierCatalogMock.mockResolvedValue({
      purifiers: [
        {
          model_id: "coway-150",
          display_name: "Coway Airmega 150 (AP-1019C)",
          tested_cadr_m3h: 260,
          annual_filter_inr: 3500,
          notes: "True HEPA",
        },
      ],
    });
    saveHouseholdMock.mockResolvedValue({ uid: "u1", configured: true });
    reverseGeocodeMock.mockResolvedValue({ place_name: "" });
  });

  it("removes CITY_PRESETS and optional Google Sign-In, validates neighborhood, and submits live coordinates", async () => {
    const user = userEvent.setup();
    const onComplete = vi.fn();

    render(<OnboardingView liveLocation={{ lat: 12.9716, lng: 77.5946 }} onComplete={onComplete} />);

    expect(screen.getByRole("heading", { name: "Aeropure" })).toBeInTheDocument();
    expect(screen.getByText(/12\.9716, 77\.5946/)).toBeInTheDocument();

    // No hardcoded preset cities or optional sign-in
    expect(screen.queryByRole("button", { name: "New Delhi" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Gurugram" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Noida" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mumbai" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Sign in with Google/i)).not.toBeInTheDocument();

    // Requires >= 2 characters for neighborhood/city label
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText(/at least 2 characters/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText("Neighborhood or City Name"), "Indiranagar");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    // Step 2: Save & Continue
    await user.click(screen.getByRole("button", { name: "Save & Continue" }));

    expect(saveHouseholdMock).toHaveBeenCalledWith(
      expect.objectContaining({
        city: "Indiranagar",
        lat: 12.9716,
        lng: 77.5946,
        purifier_cadr_m3h: 260,
      })
    );

    // Step 3: Alarms -> Go to Today's Plan
    await user.click(await screen.findByRole("button", { name: "Go to Today's Plan" }));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });
});
