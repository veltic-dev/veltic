import { deviceAuthContracts } from "@veltic/shared";
import { useEffect, useState } from "react";
import { CopyButton } from "../../components/actions.tsx";
import { resetSessionCache } from "../../lib/api.ts";
import "./phone-code.css";

type Code = ReturnType<typeof deviceAuthContracts.code.output.parse> & { expiresAt: number };

export function PhoneCodeSignIn() {
  const [generation, setGeneration] = useState(0);
  return <PhoneCodeAttempt key={generation} retry={() => setGeneration((value) => value + 1)} />;
}

function PhoneCodeAttempt({ retry }: { retry: () => void }) {
  const [code, setCode] = useState<Code | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let interval = 5000;
    const post = (path: string, body: unknown) =>
      fetch(`/api/auth/device/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
        cache: "no-store",
      });
    const begin = async () => {
      try {
        const response = await post("code", { client_id: "veltic-pwa" });
        if (!response.ok) throw new Error("Could not get a code. Try again shortly.");
        const issued = deviceAuthContracts.code.output.parse(await response.json());
        const expiresAt = Date.now() + issued.expires_in * 1000;
        if (controller.signal.aborted) return;
        setNow(Date.now());
        setCode({ ...issued, expiresAt });
        interval = Math.max(5000, issued.interval * 1000);
        const poll = async () => {
          if (Date.now() >= expiresAt) {
            setError("This code has expired.");
            return;
          }
          try {
            const polled = await post("token", {
              grant_type: "urn:ietf:params:oauth:grant-type:device_code",
              device_code: issued.device_code,
              client_id: "veltic-pwa",
            });
            if (polled.status >= 500) throw new Error("Phone sign-in is temporarily unavailable.");
            if (polled.ok) {
              // The bearer exists only in this poll's memory, until its cookie exchange.
              const token = deviceAuthContracts.token.output.parse(await polled.json());
              const session = await post("session", { access_token: token.access_token }).catch(() => {
                throw new Error("Could not finish signing in. Get a new code.");
              });
              if (!session.ok) throw new Error("Could not finish signing in. Get a new code.");
              await resetSessionCache();
              location.replace("/m");
              return;
            }
            const body = await polled.json();
            if (body.error === "slow_down") interval += 5000;
            else if (body.error !== "authorization_pending") {
              setError(
                body.error === "access_denied" ? "Sign-in denied." : "This code has expired or has already been used.",
              );
              return;
            }
          } catch (failure) {
            if (controller.signal.aborted) return;
            if (failure instanceof Error && failure.message.startsWith("Could not finish")) {
              setError(failure.message);
              return;
            }
            interval = Math.min(60000, interval * 2);
          }
          timer = setTimeout(() => void poll(), interval);
        };
        timer = setTimeout(() => void poll(), interval);
      } catch (failure) {
        if (!controller.signal.aborted)
          setError(failure instanceof Error ? failure.message : "Could not get a code. Try again shortly.");
      }
    };
    void begin();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    const ticker = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(ticker);
  }, []);
  const expired = Boolean(code && now >= code.expiresAt);
  return (
    <section className="phone-signin" aria-label="Sign in with a code from another device">
      {error || expired ? (
        <>
          <p role="status">{error || "This code has expired."}</p>
          <button className="button primary" onClick={retry}>
            Get a new code
          </button>
        </>
      ) : code ? (
        <>
          <p className="meta">
            On a computer or phone browser where you're signed in, open <strong>{location.origin}/device</strong> and
            enter this code.
          </p>
          <p className="phone-signin-code" aria-label="Sign-in code">
            {code.user_code}
          </p>
          <div className="phone-signin-status">
            <span className="meta">Expires in {Math.max(1, Math.ceil((code.expiresAt - now) / 60000))} min</span>
            <CopyButton value={code.verification_uri_complete} label="Copy link" />
          </div>
        </>
      ) : (
        <p role="status" className="meta">
          Getting a sign-in code…
        </p>
      )}
    </section>
  );
}
