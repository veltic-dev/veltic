import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { idempotencyKey, resetSessionCache, signOut } from "../../lib/api.ts";
import { relativeTime } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { usePrefs, useUpdatePrefs } from "../../lib/prefs.ts";
import { useMe } from "../../lib/session.ts";
import { applyTheme, ThemeIcon } from "../../shell/account-menu.tsx";
import { useDeskDeliveryPreferences, useUpdateDeskDeliveryPreferences } from "../desks/delivery-data.ts";
import { kindDefaults } from "../settings/notifications.tsx";
import { useBrowserPush } from "../settings/push.ts";
import { useRevokeSession, useSessions } from "../settings/sessions-data.ts";
import { useHomeLayout } from "./data.ts";
import { HOME_SECTIONS, type HomeSection } from "./helpers.ts";
import { useInstallPrompt } from "./install.ts";
import { fullSession } from "./shell.tsx";
import { LoadError, Section, Skeleton, Title } from "./ui.tsx";

function InstallCard({ iphone }: { iphone: boolean }) {
  const { install, clear } = useInstallPrompt();
  const [status, setStatus] = useState("");
  return (
    <Section title="Keep Veltic close">
      <div className="cp-install">
        <Icon name="phone" size={27} />
        <h3>Veltic on your Home Screen</h3>
        {iphone ? (
          <p>
            Add Veltic to your Home Screen: tap <Icon name="upload" size={17} /> Share, then Add to Home Screen.
          </p>
        ) : install ? (
          <>
            <p>A place for your work, one tap away.</p>
            <button
              className="button"
              onClick={async () => {
                await install.prompt();
                if ((await install.userChoice).outcome === "accepted") {
                  clear();
                  setStatus("Veltic was added to your apps.");
                }
              }}
            >
              Install
            </button>
          </>
        ) : (
          <p>Use your browser's menu to install Veltic or add it to your Home Screen.</p>
        )}
        {status && <p role="status">{status}</p>}
      </div>
    </Section>
  );
}
function Toggle({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
}) {
  return (
    <label className="cp-toggle">
      <span>{label}</span>
      <span className="hs-switch">
        <input type="checkbox" role="switch" checked={checked} onChange={onChange} disabled={disabled} />
        <span className="hs-switch-track" aria-hidden="true" />
      </span>
    </label>
  );
}
type Kinds = NonNullable<ReturnType<typeof useDeskDeliveryPreferences>["data"]>["kinds"];
const pushOn = (kinds: Kinds, kind: keyof typeof kindDefaults) =>
  kinds?.[kind]?.web_push ?? kindDefaults[kind]?.web_push ?? false;

const rules = [
  ["answers", "An agent needs an answer"],
  ["blockers", "Work is blocked"],
  ["reviews", "A shared review is ready"],
  ["completion", "Work completes"],
] as const;
function Notifications() {
  const push = useBrowserPush();
  const preferences = useDeskDeliveryPreferences();
  const save = useUpdateDeskDeliveryPreferences();
  return (
    <Section title="Notifications">
      <div className="cp-group">
        <div className="cp-push">
          <p>Know when a small decision can move work forward.</p>
          <button
            className="button"
            disabled={push.pending || !push.supported || (push.iphone && !push.homeScreen)}
            onClick={() => void push.subscribe()}
          >
            {push.pending ? "Turning on…" : "Turn on notifications"}
          </button>
          {push.iphone && !push.homeScreen && (
            <p className="cp-help">On iPhone, notifications work after you add Veltic to your Home Screen.</p>
          )}
          {!push.supported && !(push.iphone && !push.homeScreen) && (
            <p className="cp-help">This browser doesn't support Web Push. Try a current browser over HTTPS.</p>
          )}
          {push.status && (
            <p role="status" className="cp-help">
              {push.status}
            </p>
          )}
        </div>
        {preferences.isPending ? (
          <Skeleton />
        ) : preferences.error ? (
          <LoadError retry={() => void preferences.refetch()} />
        ) : (
          rules.map(([kind, label]) => (
            <Toggle
              key={kind}
              label={label}
              checked={pushOn(preferences.data?.kinds, kind)}
              disabled={save.isPending}
              onChange={() => {
                if (!preferences.data) return;
                const { revision, ...settings } = preferences.data;
                save.mutate({
                  expectedRevision: revision,
                  idempotencyKey: idempotencyKey(),
                  settings: {
                    ...settings,
                    kinds: {
                      ...settings.kinds,
                      [kind]: {
                        ...kindDefaults[kind],
                        ...settings.kinds?.[kind],
                        web_push: !pushOn(settings.kinds, kind),
                      },
                    },
                  },
                });
              }}
            />
          ))
        )}
      </div>
      {save.error && (
        <p role="alert" className="form-error">
          {save.error.message}
        </p>
      )}
      <ComputerSettings label="Change on a computer" />
    </Section>
  );
}
function ComputerSettings({ label }: { label: string }) {
  const me = useMe().data;
  return fullSession(me) ? (
    <a className="cp-handoff" href="/settings/personal/notifications" target="_blank" rel="noreferrer">
      {label}
      <Icon name="external" size={14} />
    </a>
  ) : (
    <p className="cp-help">{label}. Open Veltic on a computer for this.</p>
  );
}
function Sessions() {
  const sessions = useSessions();
  const revoke = useRevokeSession();
  return (
    <Section title="Signed-in devices">
      {sessions.isPending ? (
        <Skeleton />
      ) : sessions.error ? (
        <LoadError retry={() => void sessions.refetch()} />
      ) : (
        <div className="cp-group">
          {sessions.data
            ?.toSorted((a, b) => Number(b.current) - Number(a.current))
            .map((session) => (
              <div className="cp-list-row cp-session" key={session.id}>
                <Icon name="phone" size={20} />
                <div className="cp-list-copy">
                  <strong>{session.name}</strong>
                  <small>
                    {session.current ? "This device · " : ""}Active {relativeTime(session.lastActiveAt)}
                  </small>
                </div>
                <button
                  className="button small"
                  aria-label={`Sign out ${session.name}`}
                  disabled={revoke.isPending}
                  onClick={() =>
                    revoke.mutate(
                      { sessionId: session.id, expectedRevision: session.revision, idempotencyKey: idempotencyKey() },
                      {
                        onSuccess: () => {
                          if (session.current) void resetSessionCache().then(() => location.assign("/sign-in"));
                        },
                      },
                    )
                  }
                >
                  Sign out
                </button>
              </div>
            ))}
        </div>
      )}
      {revoke.error && (
        <p role="alert" className="form-error">
          {revoke.error.message}
        </p>
      )}
    </Section>
  );
}
export function You() {
  const me = useMe().data;
  const prefs = usePrefs();
  const update = useUpdatePrefs();
  const { hidden, toggle } = useHomeLayout();
  const sessions = useSessions();
  const [standalone, setStandalone] = useState(() => matchMedia("(display-mode: standalone)").matches);
  const iphone =
    /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);
  useEffect(() => {
    const media = matchMedia("(display-mode: standalone)");
    const changed = () => setStandalone(media.matches);
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, []);
  return (
    <>
      <Title title="You" />
      {!standalone && fullSession(me) && (
        <Link className="cp-handoff" to="/">
          Open full app
          <Icon name="external" size={15} />
        </Link>
      )}
      <Section title="Account">
        <div className="cp-group">
          <div className="cp-list-row">
            <span className="cp-person" aria-hidden="true">
              {me?.name.slice(0, 1)}
            </span>
            <div className="cp-list-copy">
              <strong>{me?.name}</strong>
              <small>{me?.accountName}</small>
              <small>{sessions.data?.find((session) => session.current)?.name ?? "This browser"}</small>
            </div>
          </div>
        </div>
      </Section>
      <Notifications />
      <Section title="Home layout">
        <div className="cp-group">
          <div className="cp-list-row">
            <div className="cp-list-copy">
              <strong>Needs you</strong>
              <small>Always shown</small>
            </div>
            <Icon name="lock" size={17} />
          </div>
          {(Object.keys(HOME_SECTIONS) as HomeSection[]).map((id) => (
            <Toggle key={id} label={HOME_SECTIONS[id]} checked={!hidden.includes(id)} onChange={() => toggle(id)} />
          ))}
        </div>
      </Section>
      <Section title="Theme">
        <div className="cp-theme" role="group" aria-label="Theme">
          {(["system", "light", "dark"] as const).map((theme) => (
            <button
              key={theme}
              aria-pressed={(prefs.appearance?.theme ?? "dark") === theme}
              disabled={update.isPending}
              onClick={() => {
                applyTheme(theme);
                update.mutate(
                  { appearance: { ...prefs.appearance, theme } },
                  { onError: () => applyTheme((prefs.appearance?.theme ?? "dark") as "system" | "light" | "dark") },
                );
              }}
            >
              <ThemeIcon theme={theme} />
              {theme[0]!.toUpperCase() + theme.slice(1)}
            </button>
          ))}
        </div>
        {update.error && (
          <p role="alert" className="form-error">
            Theme could not save. Try again.
          </p>
        )}
      </Section>
      {!standalone && <InstallCard iphone={iphone} />}
      <Section title="What works on the phone">
        <div className="cp-build">
          <p>
            Answer questions, follow progress, send messages, start and pause agents, see changes and previews, and move
            tasks on your shared boards.
          </p>
          <p>
            <strong>Not yet:</strong> phone review, merging, terminals, keys.
          </p>
          <p>Raise spending limits, share or discard changes, and manage projects on a computer.</p>
        </div>
      </Section>
      <Sessions />
      <button
        className="button cp-signout"
        disabled={signingOut}
        onClick={async () => {
          setSigningOut(true);
          try {
            await signOut();
            await navigate({ to: "/sign-in" });
          } finally {
            setSigningOut(false);
          }
        }}
      >
        {signingOut ? "Signing out…" : "Sign out"}
      </button>
      <p className="cp-version">Veltic · {import.meta.env.VITE_BUILD_ID || "development"}</p>
    </>
  );
}
