import { useRef, useState } from "react";
import { AlertCircle, Eye, EyeOff, LockKeyhole } from "lucide-react";
import { isFirebaseConfigured, missingFirebaseKeys } from "../config/env";
import { signInEmail, signInGoogle } from "../config/firebase";
import { AeropureBrand } from "../components/ui/AeropureBrand";

type AuthMode = "signin" | "signup";

interface AuthViewProps {
  onAuthSuccess?: () => void;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function AuthView({ onAuthSuccess }: AuthViewProps) {
  const [mode, setMode] = useState<AuthMode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [emailError, setEmailError] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [authError, setAuthError] = useState("");
  const [busy, setBusy] = useState(false);

  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setEmailError("");
    setPasswordError("");
    setAuthError("");
  };

  const validate = (): boolean => {
    let nextEmailErr = "";
    let nextPasswordErr = "";
    const trimmedEmail = email.trim();

    if (!trimmedEmail || !EMAIL_PATTERN.test(trimmedEmail)) {
      nextEmailErr = "Please enter a valid email address.";
    }

    if (mode === "signup") {
      if (password.length < 6) {
        nextPasswordErr = "Password must be at least 6 characters.";
      }
    } else if (password.length === 0) {
      nextPasswordErr = "Please enter your password.";
    }

    setEmailError(nextEmailErr);
    setPasswordError(nextPasswordErr);

    if (nextEmailErr) {
      emailRef.current?.focus();
      return false;
    }
    if (nextPasswordErr) {
      passwordRef.current?.focus();
      return false;
    }
    return true;
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAuthError("");
    if (!isFirebaseConfigured) return;
    if (!validate()) return;

    setBusy(true);
    try {
      await signInEmail(email.trim(), password, mode === "signup");
      onAuthSuccess?.();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const handleGoogle = async () => {
    setAuthError("");
    setEmailError("");
    setPasswordError("");
    if (!isFirebaseConfigured) return;

    setBusy(true);
    try {
      await signInGoogle();
      onAuthSuccess?.();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Google sign-in failed. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const isSignUp = mode === "signup";
  const submitLabel = busy
    ? isSignUp
      ? "Creating account..."
      : "Signing in..."
    : isSignUp
      ? "Create Account"
      : "Sign In";

  return (
    <div className="min-h-screen bg-[#F6F5F0]">
      <main className="mx-auto max-w-lg px-4 pb-12 pt-10">
        <div className="mb-6">
          <AeropureBrand size="lg" />
          <p className="mt-2.5 text-[16px] text-[#4C5953]">
            Sign in or create an account to get daily outdoor smog checks, safe window-opening alarms, and room airflow plans.
          </p>
        </div>

        <section className="rounded-3xl border border-[#E4E1D8] bg-[#FFFFFF] p-6 space-y-5">
          {!isFirebaseConfigured && (
            <div
              role="alert"
              className="rounded-2xl border border-[#F0C4BC] bg-[#FCECE9] px-4 py-3 text-[15px] text-[#8F2A1B]"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
                <div>
                  <p className="font-semibold">Firebase authentication is not configured.</p>
                  <p className="mt-1 text-[14px]">
                    Add the missing environment variable{missingFirebaseKeys.length > 1 ? "s" : ""} in{" "}
                    <code className="font-mono text-[13px]">frontend/.env</code>:{" "}
                    {missingFirebaseKeys.join(", ")}.
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 rounded-2xl bg-[#F6F5F0] p-1.5" role="group" aria-label="Authentication mode">
            <button
              type="button"
              aria-pressed={!isSignUp}
              onClick={() => switchMode("signin")}
              className={`min-h-12 rounded-xl px-4 py-2 text-[15px] font-semibold transition-colors cursor-pointer ${
                !isSignUp
                  ? "bg-[#FFFFFF] text-[#0F5C6E] border border-[#E4E1D8]"
                  : "text-[#4C5953] hover:text-[#17221E]"
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              aria-pressed={isSignUp}
              onClick={() => switchMode("signup")}
              className={`min-h-12 rounded-xl px-4 py-2 text-[15px] font-semibold transition-colors cursor-pointer ${
                isSignUp
                  ? "bg-[#FFFFFF] text-[#0F5C6E] border border-[#E4E1D8]"
                  : "text-[#4C5953] hover:text-[#17221E]"
              }`}
            >
              Create Account
            </button>
          </div>

          {authError && (
            <div
              role="alert"
              className="rounded-2xl border border-[#F0C4BC] bg-[#FCECE9] px-4 py-3 text-[15px] text-[#8F2A1B]"
            >
              {authError}
            </div>
          )}

          <form noValidate onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="auth-email" className="block text-[15px] font-semibold text-[#17221E]">
                Email address
              </label>
              <input
                ref={emailRef}
                id="auth-email"
                name="email"
                type="email"
                autoComplete="username"
                spellCheck={false}
                enterKeyHint="next"
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (emailError) setEmailError("");
                }}
                aria-invalid={emailError ? "true" : "false"}
                aria-describedby={emailError ? "auth-email-error" : undefined}
                placeholder="you@example.com"
                className="mt-1.5 w-full min-h-12 rounded-xl border border-[#E4E1D8] bg-[#F6F5F0] px-3.5 py-2.5 text-[15px] text-[#17221E] placeholder:text-[#4C5953]/70"
              />
              {emailError && (
                <p id="auth-email-error" className="mt-1.5 text-[14px] text-[#8F2A1B]">
                  {emailError}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-[15px] font-semibold text-[#17221E]">
                Password
              </label>
              <div className="relative mt-1.5">
                <input
                  ref={passwordRef}
                  id="auth-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete={isSignUp ? "new-password" : "current-password"}
                  enterKeyHint="done"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (passwordError) setPasswordError("");
                  }}
                  aria-invalid={passwordError ? "true" : "false"}
                  aria-describedby={passwordError ? "auth-password-error" : undefined}
                  placeholder={isSignUp ? "At least 6 characters" : "Enter your password"}
                  className="w-full min-h-12 rounded-xl border border-[#E4E1D8] bg-[#F6F5F0] pl-3.5 pr-12 py-2.5 text-[15px] text-[#17221E] placeholder:text-[#4C5953]/70"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-lg text-[#4C5953] hover:bg-[#ECEAE2] cursor-pointer"
                >
                  {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                </button>
              </div>
              {passwordError && (
                <p id="auth-password-error" className="mt-1.5 text-[14px] text-[#8F2A1B]">
                  {passwordError}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={busy || !isFirebaseConfigured}
              className="w-full min-h-12 rounded-xl bg-[#0F5C6E] px-5 py-3 text-[16px] font-semibold text-white hover:bg-[#0B4958] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
            >
              {submitLabel}
            </button>
          </form>

          <div className="relative flex items-center py-1">
            <div className="grow border-t border-[#E4E1D8]" />
            <span className="mx-3 shrink-0 text-[13px] font-medium text-[#4C5953]">or</span>
            <div className="grow border-t border-[#E4E1D8]" />
          </div>

          <button
            type="button"
            disabled={busy || !isFirebaseConfigured}
            onClick={handleGoogle}
            className="w-full min-h-12 rounded-xl border border-[#E4E1D8] bg-[#FFFFFF] px-4 py-3 text-[15px] font-semibold text-[#17221E] hover:bg-[#F6F5F0] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            Continue with Google
          </button>

          <p className="flex items-center gap-2 text-[13px] text-[#4C5953]">
            <LockKeyhole className="h-4 w-4 shrink-0 text-[#0F5C6E]" />
            <span>Secured with Firebase Authentication. Your home plan stays private to your account.</span>
          </p>
        </section>
      </main>
    </div>
  );
}
