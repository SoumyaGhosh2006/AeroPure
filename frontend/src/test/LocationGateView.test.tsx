import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LocationGateView } from "../views/LocationGateView";

describe("LocationGateView", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("blocks progression initially and unlocks when geolocation succeeds", () => {
    let successCb: PositionCallback | null = null;
    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      successCb = success;
    });
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition },
    });

    const onLocationGranted = vi.fn();
    render(<LocationGateView onLocationGranted={onLocationGranted} onSignOut={vi.fn()} />);

    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(onLocationGranted).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("Waiting for browser location permission...");

    successCb!({
      coords: { latitude: 28.5355, longitude: 77.391 },
    } as GeolocationPosition);

    expect(onLocationGranted).toHaveBeenCalledWith({ lat: 28.5355, lng: 77.391 });
  });

  it("blocks progression with retry prompt on PERMISSION_DENIED and re-requests on retry", async () => {
    const user = userEvent.setup();
    const getCurrentPosition = vi.fn((_success: PositionCallback, error?: PositionErrorCallback | null) => {
      error?.({ code: 1, message: "User denied Geolocation" } as GeolocationPositionError);
    });
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition },
    });

    const onLocationGranted = vi.fn();
    render(<LocationGateView onLocationGranted={onLocationGranted} onSignOut={vi.fn()} />);

    expect(onLocationGranted).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Location access was denied");

    const retryBtn = screen.getByRole("button", { name: "Retry Location Access" });
    await user.click(retryBtn);
    expect(getCurrentPosition).toHaveBeenCalledTimes(2);
    expect(onLocationGranted).not.toHaveBeenCalled();
  });

  it("blocks progression on POSITION_UNAVAILABLE and TIMEOUT errors", () => {
    const getCurrentPosition = vi
      .fn()
      .mockImplementationOnce((_s: PositionCallback, error?: PositionErrorCallback | null) => {
        error?.({ code: 2, message: "Unavailable" } as GeolocationPositionError);
      });

    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition },
    });

    const onLocationGranted = vi.fn();
    const { rerender } = render(<LocationGateView onLocationGranted={onLocationGranted} onSignOut={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent("could not determine your current location");
    expect(onLocationGranted).not.toHaveBeenCalled();

    getCurrentPosition.mockImplementationOnce((_s: PositionCallback, error?: PositionErrorCallback | null) => {
      error?.({ code: 3, message: "Timeout" } as GeolocationPositionError);
    });
    rerender(<LocationGateView key="timeout" onLocationGranted={onLocationGranted} onSignOut={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Location request timed out");
    expect(onLocationGranted).not.toHaveBeenCalled();
  });

  it("blocks progression cleanly when navigator.geolocation is missing", () => {
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: undefined,
    });

    const onLocationGranted = vi.fn();
    render(<LocationGateView onLocationGranted={onLocationGranted} onSignOut={vi.fn()} />);

    expect(onLocationGranted).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Live location is unavailable in this browser");
  });

  it("allows users to sign out from the location gate", async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: undefined,
    });
    const onSignOut = vi.fn();
    render(<LocationGateView onLocationGranted={vi.fn()} onSignOut={onSignOut} />);

    await user.click(screen.getByRole("button", { name: "Sign Out" }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });
});
