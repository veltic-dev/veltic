import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  INTERNAL_MODELS,
  isInternalModelProvider,
  SOURCE_DEFAULT_MODELS,
  type ModelKeyProvider,
} from "@veltic/shared";
import { signIn } from "../../lib/api.ts";
import { Icon } from "../../lib/icons.tsx";
import { applyFavicon } from "../../shell/identity.tsx";
import { SavedSecret, ValueField } from "../secrets/fields.tsx";
import { call, errorMessage } from "../settings/data.ts";
import { EmailConfiguration } from "../settings/instance.tsx";
import { useProviderKeys } from "../settings/provider-keys.tsx";
import { useClaimSetup, useCompleteSetup, useSetupStatus, useVerifySetupCode } from "./data.ts";
import "./setup.css";

type Panel = "code" | "owner" | "models" | "optional";
const providers: [ModelKeyProvider, string][] = [
  ["anthropic", "Anthropic"],
  ["openai", "OpenAI"],
  ["openrouter", "OpenRouter"],
  ["fireworks", "Fireworks"],
  ["google", "Google"],
];
const PROVIDER_SOURCES: Record<ModelKeyProvider, string> = {
  anthropic: "anthropic",
  openai: "openai",
  openrouter: "openrouter",
  fireworks: "veltic",
  google: "google",
};
/* What the key will run, so the choice here is the one New project, Ask and Desks use. */
export function providerUse(provider: ModelKeyProvider) {
  const agents = SOURCE_DEFAULT_MODELS[PROVIDER_SOURCES[provider]];
  if (!isInternalModelProvider(provider))
    return `New agents start on ${agents}. Ask and Desks need an Anthropic, OpenAI, OpenRouter or Fireworks key.`;
  const own = INTERNAL_MODELS[provider].model;
  return own === agents
    ? `New agents, Ask and Desks use ${agents}.`
    : `New agents start on ${agents}. Ask and Desks use ${own}.`;
}
export function Setup() {
  const state = useSetupStatus();
  const [panel, setPanel] = useState<Panel>(() => (state.data?.step === "models" ? "models" : "code"));
  const [code, setCode] = useState("");
  const [officialClisOnly, setOfficialClisOnly] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const complete = useCompleteSetup();
  const [error, setError] = useState("");
  useEffect(() => {
    document.title = "Set up Veltic";
    applyFavicon(undefined);
  }, []);
  useEffect(() => {
    if (panel) heading.current?.focus();
  }, [panel]);
  const finish = async () => {
    setError("");
    try {
      await complete.mutateAsync({ officialClisOnly });
      location.assign("/");
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };
  return (
    <main className="sign-in setup-page" id="main">
      <div className="sign-in-card">
        <div className="brand">
          <a href="/setup">
            <img src="/favicon.svg" alt="" />
            Veltic
          </a>
        </div>
        <ol className="setup-progress" aria-label="Setup progress">
          <li aria-current={panel === "code" || panel === "owner" ? "step" : undefined}>1. Owner</li>
          <li aria-current={panel === "models" ? "step" : undefined}>2. Models</li>
          <li aria-current={panel === "optional" ? "step" : undefined}>3. Connections</li>
        </ol>
        <h1 ref={heading} tabIndex={-1}>
          {panel === "code"
            ? "Set up Veltic"
            : panel === "owner"
              ? "Create your owner account"
              : panel === "models"
                ? "Choose how agents sign in"
                : "Connect your tools"}
        </h1>
        {panel === "code" ? (
          <CodeStep code={code} setCode={setCode} onDone={() => setPanel("owner")} />
        ) : panel === "owner" ? (
          <OwnerStep
            code={code}
            onDone={() => {
              setCode("");
              setPanel("models");
            }}
          />
        ) : panel === "models" ? (
          <ModelsStep
            onDone={(officialOnly) => {
              setOfficialClisOnly(officialOnly);
              setPanel("optional");
            }}
          />
        ) : (
          <>
            <p className="meta">These are optional. You can add them later in Organization settings.</p>
            {officialClisOnly && (
              <p className="setup-help" role="note">
                New agents start with Claude Code, which you sign in to inside each agent's workspace. Ask and Desks
                stay off until you add a model key in Organization → Models, because Veltic cannot use an official
                CLI sign-in for its own assistant.
              </p>
            )}
            <section className="setup-connection" aria-label="GitHub connection">
              <h2>GitHub</h2>
              <p className="setup-help">Create a GitHub App to import and sync repositories.</p>
              <a className="button" href="/settings/organization/github" target="_blank" rel="noopener">
                Connect GitHub
                <Icon name="external" size={14} />
              </a>
            </section>
            <section className="setup-connection" aria-label="Email connection">
              <h2>Email</h2>
              <EmailConfiguration compact />
            </section>
            <Failure>{error}</Failure>
            <div className="setup-actions">
              <button type="button" className="button" disabled={complete.isPending} onClick={() => setPanel("models")}>
                Back
              </button>
              <button
                type="button"
                className="button primary"
                disabled={complete.isPending}
                onClick={() => void finish()}
              >
                {complete.isPending ? "Finishing…" : "Done"}
              </button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
function Failure({ children }: { children: ReactNode }) {
  return children ? (
    <p role="alert" className="form-error">
      {children}
    </p>
  ) : null;
}
function CodeStep({ code, setCode, onDone }: { code: string; setCode: (value: string) => void; onDone: () => void }) {
  const verify = useVerifySetupCode();
  const [error, setError] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    try {
      await verify.mutateAsync({ code });
      onDone();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };
  return (
    <>
      <p className="meta">Enter the setup code printed in your server logs.</p>
      <form onSubmit={(event) => void submit(event)}>
        <fieldset disabled={verify.isPending}>
          <label className="field">
            <span>Setup code</span>
            <input
              className="setup-code"
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              placeholder="XXXX-XXXX"
              autoComplete="one-time-code"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={9}
              required
              aria-describedby="setup-code-help"
            />
          </label>
          <p className="setup-help" id="setup-code-help">
            The code changes each time the server starts until an owner is created.
          </p>
          <Failure>{error}</Failure>
          <button className="button primary" type="submit">
            {verify.isPending ? "Checking…" : "Continue"}
          </button>
        </fieldset>
      </form>
    </>
  );
}
function OwnerStep({ code, onDone }: { code: string; onDone: () => void }) {
  const claim = useClaimSetup();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    const email = String(data.get("email"));
    const password = String(data.get("password"));
    try {
      await claim.mutateAsync({
        code,
        name: String(data.get("name")),
        email,
        password,
        organization: String(data.get("organization")),
      });
      setCreated(true);
      await signIn(email, password);
      onDone();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  if (created)
    return (
      <>
        <p className="meta">Your owner account is ready.</p>
        {busy ? (
          <p role="status" className="setup-help">
            Signing you in…
          </p>
        ) : (
          <>
            <Failure>{error}</Failure>
            <a className="button primary" href="/sign-in?returnTo=%2Fsetup">
              Sign in to continue setup
            </a>
          </>
        )}
      </>
    );
  return (
    <>
      <p className="meta">You will manage this instance and its first organization.</p>
      <form onSubmit={(event) => void submit(event)}>
        <fieldset disabled={busy}>
          <label className="field">
            <span>Your name</span>
            <input name="name" required autoComplete="name" maxLength={100} />
          </label>
          <label className="field">
            <span>Email</span>
            <input name="email" type="email" required autoComplete="username" />
          </label>
          <label className="field">
            <span>Password</span>
            <input
              name="password"
              type="password"
              required
              autoComplete="new-password"
              minLength={12}
              maxLength={128}
              aria-describedby="setup-password-help"
            />
          </label>
          <p id="setup-password-help" className="setup-help">
            At least 12 characters. Avoid common passwords.
          </p>
          <label className="field">
            <span>Organization name</span>
            <input name="organization" required autoComplete="organization" maxLength={100} />
          </label>
          <Failure>{error}</Failure>
          {error && (
            <a className="signin-text-button" href="/sign-in?returnTo=%2Fsetup">
              Already created your account? Sign in to continue
            </a>
          )}
          <button className="button primary" type="submit">
            {busy ? "Creating account…" : "Create owner account"}
          </button>
        </fieldset>
      </form>
    </>
  );
}
function ModelsStep({ onDone }: { onDone: (officialOnly: boolean) => void }) {
  const keys = useProviderKeys();
  const [provider, setProvider] = useState<ModelKeyProvider>("anthropic");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [savedProvider, setSavedProvider] = useState<ModelKeyProvider>("anthropic");
  const current = keys.data?.organization.find((item) => item.provider === provider);
  const usable = keys.data?.organization.filter((item) => item.enabled && item.checkStatus === "ok") ?? [];
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result =
        current?.enabled && !key.trim()
          ? current
          : await call("saveProviderKey", {
              provider,
              scope: "organization",
              ...(key.trim() ? { key } : {}),
              enabled: true,
              expectedRevision: current?.revision ?? 0,
              expectedKeyId: current?.id ?? null,
            });
      setKey("");
      const checked = await call("checkProviderKey", {
        provider,
        scope: "organization",
        expectedRevision: result.revision,
        expectedKeyId: result.id,
      });
      if (checked.checkStatus !== "ok")
        throw new Error(checked.checkMessage ?? "The provider could not verify this key. Check the key and try again.");
      setSaved(providers.find(([id]) => id === provider)![1]);
      setSavedProvider(provider);
    } catch (cause) {
      setError(errorMessage(cause));
      await keys.refetch();
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p className="meta">
        Add a provider key for Veltic's agents, or use official coding tools with their own sign-in.
      </p>
      {saved ? (
        <>
          <p className="setup-model-result" role="status">
            <Icon name="check" size={16} />
            {saved} key works
          </p>
          <p className="setup-help">{providerUse(savedProvider)}</p>
          <p className="setup-help">
            Your key is encrypted. Usage goes through Veltic's metered gateway and counts toward your spending limits.
          </p>
          <button className="button primary" type="button" onClick={() => onDone(false)}>
            Continue
          </button>
        </>
      ) : (
        <>
          {usable.length > 0 && (
            <>
              <p className="setup-model-result">
                {usable.map((item) => providers.find(([id]) => id === item.provider)?.[1]).join(", ")} key ready
              </p>
              <button type="button" className="button primary" onClick={() => onDone(false)}>
                Continue with saved key
              </button>
            </>
          )}
          <form onSubmit={(event) => void submit(event)}>
            <fieldset disabled={busy}>
              <label className="field">
                <span>Model provider</span>
                <select
                  value={provider}
                  onChange={(event) => {
                    setProvider(event.target.value as ModelKeyProvider);
                    setError("");
                  }}
                >
                  {providers.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <p className="setup-help">{providerUse(provider)}</p>
              {current ? (
                <SavedSecret label="API key" value={key} onChange={setKey} hint={current.keyHint} />
              ) : (
                <ValueField
                  label="API key"
                  value={key}
                  onChange={setKey}
                  allowFile={false}
                  provider={providers.find(([id]) => id === provider)![1]}
                />
              )}
              <p className="setup-help">
                Your provider bills you. Members' agents may use this key. It stays encrypted and out of workspace
                files.
              </p>
              <Failure>{error}</Failure>
              <button type="submit" className="button primary" disabled={busy || (!key.trim() && !current)}>
                {busy ? "Saving and checking…" : current && !key.trim() ? "Check saved key" : "Save and check key"}
              </button>
            </fieldset>
          </form>
        </>
      )}
      <button type="button" className="signin-text-button setup-skip" disabled={busy} onClick={() => onDone(true)}>
        Use official CLIs only
        <small>Claude Code, Codex and others sign in per agent. Ask and Desks stay off until you add a key.</small>
      </button>
    </>
  );
}
