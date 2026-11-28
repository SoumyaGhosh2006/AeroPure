import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AuthView } from "../views/AuthView";

let mockConfigured = true;
let mockMissingKeys: string[] = [];
const signInEmailMock = vi.fn();
const signInGoogleMock = vi.fn();

vi.mock("../config/env", () => ({
  get isFirebaseConfigured() {
    return mockConfigured;
  },
  get missingFirebaseKeys() {
    return mockMissingKeys;
  },
}));

vi.mock("../config/firebase", () => ({
  signInEmail: (...args: unknown[]) => signInEmailMock(...args),
  signInGoogle: (...args: unknown[]) => signInGoogleMock(...args),
}));

describe("AuthView", () => {
  beforeEach(() => {
    mockConfigured = true;
    mockMissingKeys = [];
    signInEmailMock.mockReset();
    signInGoogleMock.mockReset();
  });

  it("renders Email/Password and Google Sign-In strictly with zero guest or dev-bypass options", () => {
    render(<AuthView />);

    expect(screen.getByRole("heading", { name: "Aeropure" })).toBeInTheDocument();
    const emailInput = screen.getByLabelText("Email address");
    const passwordInput = screen.getByLabelText("Password");

    expect(emailInput).toHaveAttribute("type", "email");
    expect(emailInput).toHaveAttribute("autocomplete", "username");
    expect(passwordInput).toHaveAttribute("type", "password");
    expect(passwordInput).toHaveAttribute("autocomplete", "current-password");
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();

    expect(screen.queryByText(/guest|skip|anonymous|demo-family/i)).not.toBeInTheDocument();
  });

  it("submits Sign-In and Create Account flows via Firebase Email/Password and Google", async () => {
    const user = userEvent.setup();
    signInEmailMock.mockResolvedValue(undefined);
    signInGoogleMock.mockResolvedValue(undefined);

    render(<AuthView />);

    await user.type(screen.getByLabelText("Email address"), "family@example.com");
    await user.type(screen.getByLabelText("Password"), "secret123");
    const signInButtons = screen.getAllByRole("button", { name: "Sign In" });
    await user.click(signInButtons[1]);

    expect(signInEmailMock).toHaveBeenCalledWith("family@example.com", "secret123", false);

    // Toggle to Create Account mode
    await user.click(screen.getByRole("button", { name: "Create Account" }));
    expect(screen.getByLabelText("Password")).toHaveAttribute("autocomplete", "new-password");
    const createButtons = screen.getAllByRole("button", { name: "Create Account" });
    await user.click(createButtons[1]);

    expect(signInEmailMock).toHaveBeenCalledWith("family@example.com", "secret123", true);

    await user.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(signInGoogleMock).toHaveBeenCalledTimes(1);
  });

  it("toggles password visibility without breaking input semantics", async () => {
    const user = userEvent.setup();
    render(<AuthView />);

    const passwordInput = screen.getByLabelText("Password");
    expect(passwordInput).toHaveAttribute("type", "password");

    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(passwordInput).toHaveAttribute("type", "text");

    await user.click(screen.getByRole("button", { name: "Hide password" }));
    expect(passwordInput).toHaveAttribute("type", "password");
  });

  it("validates invalid email and short password on Create Account without calling Firebase", async () => {
    const user = userEvent.setup();
    render(<AuthView />);

    await user.click(screen.getByRole("button", { name: "Create Account" }));
    await user.type(screen.getByLabelText("Email address"), "not-an-email");
    await user.type(screen.getByLabelText("Password"), "123");

    const createButtons = screen.getAllByRole("button", { name: "Create Account" });
    await user.click(createButtons[1]);

    expect(screen.getByLabelText("Email address")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Please enter a valid email address.")).toBeInTheDocument();
    expect(signInEmailMock).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText("Email address"));
    await user.type(screen.getByLabelText("Email address"), "valid@example.com");
    await user.click(createButtons[1]);

    expect(screen.getByLabelText("Password")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Password must be at least 6 characters.")).toBeInTheDocument();
    expect(signInEmailMock).not.toHaveBeenCalled();
  });

  it("displays Firebase authentication errors in role=alert", async () => {
    const user = userEvent.setup();
    signInEmailMock.mockRejectedValueOnce(new Error("Incorrect email or password."));

    render(<AuthView />);
    await user.type(screen.getByLabelText("Email address"), "family@example.com");
    await user.type(screen.getByLabelText("Password"), "wrongpass");
    const signInButtons = screen.getAllByRole("button", { name: "Sign In" });
    await user.click(signInButtons[1]);

    expect(await screen.findByRole("alert")).toHaveTextContent("Incorrect email or password.");
  });

  it("shows missing VITE_FIREBASE_* banner and disables auth buttons when unconfigured", () => {
    mockConfigured = false;
    mockMissingKeys = ["VITE_FIREBASE_API_KEY", "VITE_FIREBASE_PROJECT_ID"];

    render(<AuthView />);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Firebase authentication is not configured.");
    expect(alert).toHaveTextContent("VITE_FIREBASE_API_KEY");
    expect(alert).toHaveTextContent("VITE_FIREBASE_PROJECT_ID");

    const signInButtons = screen.getAllByRole("button", { name: "Sign In" });
    expect(signInButtons[1]).toBeDisabled();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeDisabled();
  });
});
