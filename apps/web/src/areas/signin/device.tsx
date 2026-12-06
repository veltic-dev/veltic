import { createRoute, redirect } from "@tanstack/react-router";
import { deviceUserCode, formatDeviceCode } from "@veltic/shared";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { isCode, queryClient, trpc } from "../../lib/api.ts";
import { rootRoute } from "../../shell/routes.tsx";
import { applyFavicon } from "../../shell/identity.tsx";
import { useNow } from "../settings/parts.tsx";
import { useDeviceDecision, useDeviceRequest } from "./device-data.ts";
import "./device.css";

function DevicePage() {
  const search = deviceRoute.useSearch();
  const [code, setCode] = useState(() => formatDeviceCode(search.user_code ?? ""));
  const [error, setError] = useState(() =>
    window.self !== window.top ? "Open this page directly in Veltic to approve a sign-in." : "",
  );
  const [matches, setMatches] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const result = useRef<HTMLParagraphElement>(null);
  const decision = useDeviceDecision();
  const request = useDeviceRequest(code);
  const now = useNow();
  const phone = request.data?.clientId === "veltic-pwa";
  const device = phone ? "phone" : "iPhone";
  useEffect(() => {
    document.title = `Sign in on your ${device} · Veltic`;
    applyFavicon(undefined);
  }, [device]);
  useEffect(() => {
    if (decision.isSuccess) result.current?.focus();
  }, [decision.isSuccess]);
  const submit = async (choice: "approve" | "deny", gesture = false) => {
    if (window.self !== window.top) {
      setError("Open this page directly in Veltic to approve a sign-in.");
      return;
    }
    if (choice === "approve" && (!gesture || !navigator.userActivation.isActive)) {
      setError("Press Approve yourself to confirm this sign-in.");
      return;
    }
    if (decision.isPending) return;
    if (choice === "approve" && (!matches || !request.isSuccess)) return;
    const parsed = deviceUserCode.safeParse(code);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Enter your code.");
      field.current?.focus();
      return;
    }
    setError("");
    decision.mutate({ userCode: parsed.data, decision: choice });
  };
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submit("approve", event.nativeEvent.isTrusted);
  };
  return (
    <main className="sign-in device-page" id="main">
      <div className="sign-in-card">
        <div className="brand">
          <a href="/">
            <img src="/favicon.svg" alt="" />
            Veltic
          </a>
        </div>
        <h1>Sign in on your {device}</h1>
        {decision.isSuccess ? (
          <>
            <p ref={result} tabIndex={-1} role="status" className="device-result">
              {decision.data === "approve"
                ? `Your ${device} is signed in. You can go back to the app.`
                : `Sign-in denied. Your ${device} wasn't signed in.`}
            </p>
            <div className="device-actions">
              <a className="button primary" href="/">
                Back to Veltic
              </a>
              <a className="button" href="/device">
                Enter another code
              </a>
            </div>
          </>
        ) : (
          <>
            <p className="meta">Only approve a code you requested on your own {device} just now.</p>
            <form onSubmit={onSubmit}>
              <fieldset disabled={decision.isPending}>
                <div className="field">
                  <label htmlFor="device-code">Code from your {device}</label>
                  <p id="device-code-help" className="meta">
                    Enter the code shown {phone ? "on your phone" : "in the iPhone app"}.
                  </p>

                  <input
                    ref={field}
                    id="device-code"
                    className="device-code"
                    value={code}
                    placeholder="XXXX-XXXX"
                    autoComplete="one-time-code"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={9}
                    aria-describedby="device-code-help device-match-help"
                    aria-invalid={Boolean(error || decision.isError)}
                    autoFocus
                    onChange={(e) => {
                      setCode(formatDeviceCode(e.target.value));
                      setMatches(false);
                      setError("");
                      decision.reset();
                    }}
                  />
                </div>
                <p id="device-match-help" className="meta">
                  Does your {device} show this code?
                </p>
                {request.data?.requestedAt && (
                  <p className="meta">
                    Requested{" "}
                    {Math.max(0, Math.floor((now - Date.parse(request.data.requestedAt)) / 60_000)) || "less than 1"}{" "}
                    minute{now - Date.parse(request.data.requestedAt) >= 120_000 ? "s" : ""} ago from{" "}
                    {request.data.requestedIp ?? "an unknown address"}
                  </p>
                )}
                <label className="device-confirm">
                  <input
                    type="checkbox"
                    checked={matches}
                    disabled={!request.isSuccess}
                    onChange={(event) => setMatches(event.target.checked)}
                  />
                  <span>{phone ? "My phone shows this code" : "My iPhone shows this code."}</span>
                </label>
                {(error || decision.isError || request.isError) && (
                  <p role="alert" className="form-error">
                    {error || decision.error?.message || request.error?.message}
                  </p>
                )}
                <p className="meta">
                  {phone ? "Veltic on your phone" : "Veltic for iPhone"} will see what you can see and act as you.
                </p>
                <div className="device-actions">
                  <button
                    type="submit"
                    className="button primary"
                    disabled={decision.isPending || !matches || !request.isSuccess}
                  >
                    {decision.isPending && decision.variables?.decision === "approve" ? "Approving…" : "Approve"}
                  </button>
                  <button
                    type="button"
                    className="button"
                    disabled={decision.isPending}
                    onClick={() => void submit("deny")}
                  >
                    {decision.isPending && decision.variables?.decision === "deny" ? "Denying…" : "Deny"}
                  </button>
                </div>
              </fieldset>
            </form>
          </>
        )}
      </div>
    </main>
  );
}
export const deviceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/device",
  validateSearch: (input: Record<string, unknown>): { user_code?: string } =>
    typeof input.user_code === "string" ? { user_code: formatDeviceCode(input.user_code) } : {},
  beforeLoad: async ({ location }) => {
    try {
      await queryClient.fetchQuery(trpc.account.me.queryOptions({}));
    } catch (error) {
      if (isCode(error, "UNAUTHORIZED")) throw redirect({ to: "/sign-in", search: { returnTo: location.href } });
      throw error;
    }
  },
  component: DevicePage,
});
