import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { signIn } from "../lib/api.ts";
import { applyFavicon } from "./identity.tsx";
import { useRequestSignin, useVerifySignin } from "../areas/signin/data.ts";
import { PhoneCodeSignIn } from "../areas/signin/phone-code.tsx";
import { isStandalone } from "../lib/phone-routes.ts";
import { useSetupStatus } from "../areas/setup/data.ts";

const DEV_USERS = [
  ["Pawel", "pawel@example.com"],
  ["Sarah", "sarah@example.com"],
] as const;
const SIGNIN_TOKEN = "veltic.signin-token";
const hashToken = () => new URLSearchParams(location.hash.slice(1)).get("token");
function storedToken() {
  try {
    return sessionStorage.getItem(SIGNIN_TOKEN);
  } catch {
    return null;
  }
}
function clearToken(token: string | null) {
  try {
    if (storedToken() === token) sessionStorage.removeItem(SIGNIN_TOKEN);
  } catch {
    // The URL remains the fallback when browser storage is unavailable.
  }
}
export function SignIn() {
  const instance = useSetupStatus();
  const passwordEnabled = instance.data?.passwordSignin ?? true;
  const navigate = useNavigate();
  const { returnTo } = useSearch({ from: "/sign-in" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [emailMode, setEmailMode] = useState(false);
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [resendAt, setResendAt] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [linkToken, setLinkToken] = useState(() => hashToken() ?? storedToken());
  const [phoneMode, setPhoneMode] = useState(() => isStandalone() && !hashToken() && !storedToken());
  const requestKey = useRef<string | undefined>(undefined);
  const requestSignin = useRequestSignin();
  const verifySignin = useVerifySignin();
  useEffect(() => {
    document.title = "Sign in · Veltic";
    applyFavicon(undefined);
    const captureToken = () => {
      const token = hashToken();
      if (!token) return;
      setLinkToken(token);
      setPhoneMode(false);
      setSentTo("");
      setCode("");
      setError("");
      try {
        sessionStorage.setItem(SIGNIN_TOKEN, token);
        history.replaceState(history.state, "", `${location.pathname}${location.search}`);
      } catch {
        // Keep the token in the URL so reload still works without session storage.
      }
    };
    captureToken();
    window.addEventListener("hashchange", captureToken);
    return () => window.removeEventListener("hashchange", captureToken);
  }, []);
  useEffect(() => {
    if (!seconds) return;
    const timer = setTimeout(() => setSeconds(Math.max(0, Math.ceil((resendAt - Date.now()) / 1000))), 1000);
    return () => clearTimeout(timer);
  }, [resendAt, seconds]);
  const passwordSignin = async (address: string, password: string) => {
    setBusy(true);
    setError("");
    try {
      await signIn(address, password);
      if (returnTo) location.assign(returnTo);
      else await navigate({ to: "/" });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Sign-in failed. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const sendEmail = async (address: string) => {
    setBusy(true);
    setError("");
    requestKey.current ??= crypto.randomUUID();
    try {
      await requestSignin.mutateAsync({ email: address, idempotencyKey: requestKey.current });
      requestKey.current = undefined;
      setSentTo(address);
      setCode("");
      setSeconds(30);
      setResendAt(Date.now() + 30000);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not send the email. Try again shortly.");
    } finally {
      setBusy(false);
    }
  };
  const verifyCode = async (value = code) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await verifySignin.mutateAsync(linkToken ? { token: linkToken } : { email: sentTo, code: value });
      clearToken(linkToken);
      if (hashToken() === linkToken) history.replaceState(history.state, "", `${location.pathname}${location.search}`);
      if (returnTo) location.assign(returnTo);
      else await navigate({ to: "/", search: result.createdAccount ? { newProject: true } : {} });
    } catch (failure) {
      clearToken(linkToken);
      if (hashToken() === linkToken) history.replaceState(history.state, "", `${location.pathname}${location.search}`);
      setError(
        failure instanceof Error
          ? failure.message
          : "This sign-in link or code is invalid or expired. Request a new email.",
      );
    } finally {
      setBusy(false);
    }
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (passwordEnabled && !emailMode && !linkToken) {
      void passwordSignin(email, String(new FormData(event.currentTarget).get("password")));
      return;
    }
    if (!linkToken && !sentTo) {
      void sendEmail(email.trim().toLowerCase());
      return;
    }
    void verifyCode();
  };
  return (
    <main className="sign-in" id="main">
      <div className="sign-in-card">
        <div className="brand">
          <a href="/">
            <img src="/favicon.svg" alt="" />
            Veltic
          </a>
        </div>
        <h1>Sign in</h1>
        {phoneMode ? (
          <>
            <PhoneCodeSignIn />
            <div className="phone-signin-alternatives">
              <button
                type="button"
                className="signin-text-button"
                onClick={() => {
                  setPhoneMode(false);
                  setEmailMode(true);
                }}
              >
                Email me a link or code
              </button>
              {passwordEnabled && (
                <button type="button" className="signin-text-button" onClick={() => setPhoneMode(false)}>
                  Use a password
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <p className="meta">
              {linkToken
                ? "Continue to sign in with your email link."
                : sentTo
                  ? "Check your email. The link signs you in, or type the code."
                  : passwordEnabled
                    ? "Use your password or request an email to sign in."
                    : "Request an email link or code to sign in."}
            </p>
            <form onSubmit={onSubmit}>
              <fieldset disabled={busy}>
                {!linkToken && !sentTo && (
                  <label className="field">
                    <span>Email</span>
                    <input
                      name="email"
                      type="email"
                      required
                      autoComplete="username"
                      value={email}
                      onChange={(event) => {
                        requestKey.current = undefined;
                        setEmail(event.target.value);
                      }}
                    />
                  </label>
                )}
                {passwordEnabled && !emailMode && !linkToken && (
                  <label className="field">
                    <span>Password</span>
                    <input name="password" type="password" required autoComplete="current-password" />
                  </label>
                )}
                {sentTo && (
                  <>
                    <p className="signin-sent">
                      Sent to <strong>{sentTo}</strong> ·{" "}
                      <button
                        type="button"
                        className="signin-text-button"
                        onClick={() => {
                          setSentTo("");
                          setCode("");
                          setError("");
                          requestKey.current = undefined;
                        }}
                      >
                        Change
                      </button>
                    </p>
                    <CodeInput value={code} onChange={setCode} onComplete={(value) => void verifyCode(value)} />
                  </>
                )}
                {error && (
                  <p role="alert" className="form-error">
                    {error}
                  </p>
                )}
                <button
                  type="submit"
                  className="button primary"
                  disabled={busy || (Boolean(sentTo) && !/^\d{6}$/.test(code))}
                >
                  {busy
                    ? "Please wait…"
                    : (emailMode || !passwordEnabled) && !sentTo && !linkToken
                      ? "Send"
                      : "Sign in"}
                </button>
                {sentTo && (
                  <button
                    className="button ghost"
                    type="button"
                    disabled={busy || seconds > 0}
                    onClick={() => void sendEmail(sentTo)}
                  >
                    {seconds > 0 ? `Resend in ${seconds} s` : "Resend"}
                  </button>
                )}
                <div className="signin-alternatives">
                  {(passwordEnabled || linkToken) && (
                    <button
                      type="button"
                      className="signin-text-button"
                      onClick={() => {
                        clearToken(linkToken);
                        if (hashToken())
                          history.replaceState(history.state, "", `${location.pathname}${location.search}`);
                        setLinkToken(null);
                        setEmailMode(linkToken ? true : !emailMode);
                        setSentTo("");
                        setCode("");
                        setError("");
                        requestKey.current = undefined;
                      }}
                    >
                      {linkToken ? "Request a new email" : emailMode ? "Use a password" : "Email me a link or code"}
                    </button>
                  )}
                  {(passwordEnabled || linkToken) && <span aria-hidden="true">·</span>}
                  <Link to="/join">Use an invitation code</Link>
                </div>
              </fieldset>
            </form>
            <button type="button" className="signin-text-button" onClick={() => setPhoneMode(true)}>
              Sign in with a code from another device
            </button>
          </>
        )}
        {import.meta.env.DEV && (
          <div className="sign-in-dev">
            <span className="meta">Seeded:</span>
            {DEV_USERS.map(([name, address]) => (
              <button
                key={address}
                type="button"
                className="button ghost small"
                disabled={busy}
                onClick={() => void passwordSignin(address, "veltic-dev-password")}
              >
                Sign in as {name}
              </button>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
function CodeInput({
  value,
  onChange,
  onComplete,
}: {
  value: string;
  onChange: (value: string) => void;
  onComplete: (value: string) => void;
}) {
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  const digits = Array.from({ length: 6 }, (_, index) => value[index]?.trim() ?? "");
  return (
    <fieldset className="signin-code">
      <legend>6-digit code</legend>
      <div>
        {digits.map((digit, index) => (
          <input
            key={index}
            ref={(element) => {
              inputs.current[index] = element;
            }}
            aria-label={`Digit ${index + 1}`}
            type="text"
            inputMode="numeric"
            autoComplete={index === 0 ? "one-time-code" : "off"}
            pattern="[0-9]"
            required
            maxLength={6}
            value={digit}
            autoFocus={index === 0}
            onChange={(event) => {
              const text = event.target.value.replace(/\D/g, "");
              if (text.length >= 6) {
                onChange(text.slice(0, 6));
                inputs.current[5]?.focus();
                onComplete(text.slice(0, 6));
                return;
              }
              const next = [...digits];
              next[index] = text.slice(-1);
              onChange(
                next
                  .map((item) => item || " ")
                  .join("")
                  .trimEnd(),
              );
              if (text) inputs.current[Math.min(index + 1, 5)]?.focus();
            }}
            onPaste={(event) => {
              const text = event.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
              if (!text) return;
              event.preventDefault();
              onChange(text);
              inputs.current[Math.min(text.length, 5)]?.focus();
              if (text.length === 6) onComplete(text);
            }}
            onKeyDown={(event) => {
              if (event.key === "Backspace" && !digit && index > 0) {
                event.preventDefault();
                inputs.current[index - 1]?.focus();
              }
              if (event.key === "ArrowLeft") inputs.current[Math.max(0, index - 1)]?.focus();
              if (event.key === "ArrowRight") inputs.current[Math.min(5, index + 1)]?.focus();
            }}
          />
        ))}
      </div>
    </fieldset>
  );
}
