import { KNOWN_SECRET_PROVIDERS, neverBrokeredHost, secretHost, suggestSecret, type SecretMode } from "@veltic/shared";
import { useId, useRef, useState } from "react";
import { Icon } from "../../lib/icons.tsx";
import { useOpenSettings } from "../settings/open.tsx";
import { useHosts } from "../settings/host-compute.tsx";
import { SecretLimits } from "./limits.tsx";
import "./secrets.css";

export const isSecretStandIn = (value: string) => /vsec_[A-Z2-7]{24,}|\[secret:[A-Z_][A-Z0-9_]*\]/i.test(value);
export function secretSuggestion(name: string, value: string) {
  const provider =
    KNOWN_SECRET_PROVIDERS.find((p) => p.names.test(name)) ?? KNOWN_SECRET_PROVIDERS.find((p) => p.prefix?.test(value));
  const suggestion = suggestSecret(name, value);
  const publicName = /^(VITE_|NEXT_PUBLIC_|EXPO_PUBLIC_|PUBLIC_)/.test(name);
  const neverBrokered = suggestion.hosts.some(neverBrokeredHost);
  const prefix = provider?.prefix?.test(value);
  const reason = provider
    ? `${provider.name}${prefix && /^sk_live_/.test(value) ? " live key · from the sk_live_ prefix" : prefix ? " · from the value prefix" : " · from the name"}`
    : "Unknown name · visible to the app until you add a host";
  return {
    ...suggestion,
    ...(publicName || neverBrokered ? { mode: "app" as const } : {}),
    provider: provider?.name,
    reason,
    neverBrokered,
    publicName,
  };
}

export function SecretModeTag({ mode, hosts = [] }: { mode?: SecretMode; hosts?: string[] }) {
  if (!mode) return null;
  const text =
    mode === "app"
      ? `Visible to the app${hosts.length ? ` · the app may call ${hosts.join(", ")}` : ""}`
      : `Sent only to ${hosts[0] ?? "chosen hosts"}${hosts.length > 1 ? ` +${hosts.length - 1}` : ""}`;
  const title = mode === "brokered" ? `Sent only to ${hosts.join(", ")}` : text;
  return (
    <span className="product-tag secret-mode-tag" aria-label={title} title={title}>
      <Icon name={mode === "app" ? "eye" : "send"} size={12} />
      {text}
    </span>
  );
}

export function ValueField({
  value,
  onChange,
  editingHint,
  autoFocus = false,
  label = "Value",
  provider,
  error,
  allowFile = true,
  preserveWhitespace = false,
}: {
  value: string;
  onChange: (value: string) => void;
  editingHint?: string | null;
  autoFocus?: boolean;
  label?: string;
  provider?: string;
  error?: string;
  allowFile?: boolean;
  preserveWhitespace?: boolean;
}) {
  const id = useId();
  const file = useRef<HTMLInputElement>(null);
  const [show, setShow] = useState(false);
  const [trimmed, setTrimmed] = useState(false);
  const [fileError, setFileError] = useState("");
  const [fromFile, setFromFile] = useState(false);
  const multi = Boolean(value) && (fromFile || value.includes("\n") || value.includes("\r"));
  const standIn = isSecretStandIn(value);
  const change = (text: string) => {
    const next = preserveWhitespace ? text : text.trim();
    setTrimmed(next !== text);
    setFileError("");
    onChange(next);
  };
  return (
    <div className="field secret-value-field">
      <label htmlFor={id}>{label}</label>
      {multi ? (
        <div className="secret-value-summary">
          <Icon name="lock" size={16} />
          <span>
            {value.includes("PRIVATE KEY")
              ? "Private key"
              : value.trimStart().startsWith("{")
                ? "JSON"
                : "Multi-line value"}{" "}
            · {value.split(/\r?\n/).length} lines · {(new Blob([value]).size / 1024).toFixed(1)} KB
          </span>
          <button
            className="button ghost small"
            type="button"
            onClick={() => {
              onChange("");
              setShow(false);
              setFromFile(false);
            }}
          >
            Clear
          </button>
        </div>
      ) : (
        <div className="secret-password">
          <input
            id={id}
            name="value"
            className="secret-mono"
            type={show ? "text" : "password"}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onBlur={() => {
              if (!preserveWhitespace && value.trim() !== value) change(value);
            }}
            onPaste={(e) => {
              e.preventDefault();
              change(e.clipboardData.getData("text"));
            }}
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="off"
            data-autofocus={autoFocus || undefined}
            autoFocus={autoFocus}
            aria-invalid={standIn || Boolean(error) || undefined}
            aria-describedby={`${id}-help`}
            placeholder={editingHint !== undefined ? "Leave empty to keep the current value" : undefined}
          />
          <button
            className="button ghost small"
            type="button"
            aria-label="Show value"
            aria-pressed={show}
            onClick={() => setShow(!show)}
          >
            <Icon name="eye" size={14} />
            {show ? "Hide" : "Show"}
          </button>
        </div>
      )}
      <div id={`${id}-help`} className="secret-value-help">
        {editingHint !== undefined && (
          <p className="st-help">
            {editingHint ? `The saved value ends ${editingHint}. ` : ""}Veltic never shows a saved value.
          </p>
        )}
        {trimmed && <p className="st-help">Removed spaces around the value</p>}
        {standIn && (
          <p className="secret-error" role="alert">
            This is a Veltic stand-in, not the real value. Paste the key from {provider ?? "its provider"}.
          </p>
        )}
        {fileError && (
          <p className="secret-error" role="alert">
            {fileError}
          </p>
        )}
        {error && (
          <p className="secret-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <input
        ref={file}
        type="file"
        accept=".pem,.p8,.json"
        hidden
        onChange={(e) => {
          const chosen = e.target.files?.[0];
          if (!chosen) return;
          if (chosen.size > 65536) {
            setFileError("Choose a file up to 64 KB.");
            return;
          }
          if (!/\.(pem|p8|json)$/i.test(chosen.name)) {
            setFileError("Choose a .pem, .p8 or .json file.");
            return;
          }
          void chosen
            .text()
            .then((text) => {
              setFromFile(true);
              change(text);
            })
            .catch(() => setFileError("The file could not be read. Try again."));
          e.target.value = "";
        }}
      />
      {allowFile && (
        <button type="button" className="button ghost small secret-choose-file" onClick={() => file.current?.click()}>
          <Icon name="file" size={13} />
          Choose file
        </button>
      )}
    </div>
  );
}

export function SavedSecret({
  value,
  onChange,
  hint,
  label = "Value",
  onCancel,
  onReplace,
  replacing: controlledReplacing,
  preserveWhitespace = false,
}: {
  value: string;
  onChange: (value: string) => void;
  hint?: string | null;
  label?: string;
  onCancel?: () => void;
  onReplace?: () => void;
  replacing?: boolean;
  preserveWhitespace?: boolean;
}) {
  const [localReplacing, setReplacing] = useState(false);
  const replacing = controlledReplacing ?? localReplacing;
  return replacing ? (
    <div className="saved-secret">
      <ValueField
        label={label}
        value={value}
        onChange={onChange}
        allowFile={false}
        autoFocus
        preserveWhitespace={preserveWhitespace}
      />
      <button
        type="button"
        className="button ghost small"
        onClick={() => {
          onChange("");
          onCancel?.();
          setReplacing(false);
        }}
      >
        Cancel
      </button>
    </div>
  ) : (
    <div className="saved-secret">
      <span className="st-help">
        <Icon name="lock" size={14} /> Saved{hint ? ` · ends ${hint.slice(-4)}` : ""}
      </span>
      <button
        type="button"
        className="button ghost small"
        aria-label={`Replace ${label}`}
        onClick={() => {
          onReplace?.();
          setReplacing(true);
        }}
      >
        Replace
      </button>
    </div>
  );
}

export function HostField({
  hosts,
  onChange,
  suggestions = [],
  provider,
  compact = false,
  label = "Sent only to",
  onMakeVisible,
  allowModelHosts = false,
}: {
  hosts: string[];
  onChange: (hosts: string[]) => void;
  suggestions?: string[];
  provider?: string;
  compact?: boolean;
  label?: string;
  onMakeVisible?: () => void;
  allowModelHosts?: boolean;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [refused, setRefused] = useState("");
  const add = (raw: string) => {
    const parts = raw
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean);
    let next = hosts;
    for (const part of parts) {
      let host = part.toLowerCase();
      if (host.includes("://")) {
        try {
          host = new URL(host).hostname;
          setMessage("Kept only the host");
        } catch {
          setError("Use a hostname, optionally starting with *.");
          return;
        }
      }
      if (!secretHost.safeParse(host).success) {
        setError("Use a hostname, optionally starting with *.");
        return;
      }
      if (!allowModelHosts && neverBrokeredHost(host)) {
        setRefused(host);
        setError("");
        return;
      }
      if (next.includes(host)) continue;
      if (next.length >= 20) {
        setError("Add up to 20 hosts.");
        return;
      }
      next = [...next, host];
      setMessage(part.includes("://") ? "Kept only the host" : `Added ${host}`);
    }
    setError("");
    setRefused("");
    setText("");
    onChange(next);
  };
  return (
    <div className={`secret-host-field${compact ? " compact" : ""}`}>
      <label htmlFor={id}>{label}</label>
      <div className="secret-host-chips">
        {hosts.map((host) => (
          <span className="secret-host-chip" key={host}>
            <span title={host}>{host}</span>
            <button
              type="button"
              aria-label={`Remove ${host}`}
              onClick={() => {
                onChange(hosts.filter((h) => h !== host));
                setMessage(`Removed ${host}`);
              }}
            >
              <Icon name="close" size={12} />
            </button>
          </span>
        ))}
        <input
          id={id}
          name="hosts"
          value={text}
          placeholder="api.example.com"
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="off"
          aria-describedby={`${id}-help`}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            if (text.trim()) add(text);
          }}
          onPaste={(e) => {
            e.preventDefault();
            add(e.clipboardData.getData("text"));
          }}
          onKeyDown={(e) => {
            if (["Enter", ",", " ", "Tab"].includes(e.key) && text.trim()) {
              if (e.key !== "Tab") e.preventDefault();
              add(text);
            }
            if (e.key === "Backspace" && !text && hosts.length) {
              const last = hosts.at(-1)!;
              onChange(hosts.slice(0, -1));
              setMessage(`Removed ${last}`);
            }
          }}
        />
      </div>
      <div id={`${id}-help`}>
        <small className="st-help">Hostnames only. Start with *. for subdomains. Up to 20 hosts.</small>
        {error && (
          <p className="secret-error" role="alert">
            {error}
          </p>
        )}
        {refused && (
          <div className="secret-error" role="alert">
            <p>
              Veltic never puts secrets into requests to {refused}. Coding tools reach their models there directly and
              Veltic doesn't intercept that traffic, so this secret can only be visible to the app.
            </p>
            {onMakeVisible && (
              <button type="button" className="link-button" onClick={onMakeVisible}>
                Make it visible to the app
              </button>
            )}
          </div>
        )}
      </div>
      <span className="st-help" role="status" aria-live="polite">
        {message}
      </span>
      {suggestions.some((host) => !hosts.includes(host) && (allowModelHosts || !neverBrokeredHost(host))) && (
        <div className="secret-host-suggestions">
          <small className="st-help">Suggested{provider ? ` for ${provider}` : " hosts"}</small>
          {suggestions
            .filter((host) => !hosts.includes(host) && (allowModelHosts || !neverBrokeredHost(host)))
            .map((host) => (
              <button className="secret-suggestion" type="button" key={host} onClick={() => add(host)}>
                + {host}
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

export function ModeFields({
  name,
  value,
  mode,
  hosts,
  onMode,
  onHosts,
}: {
  name: string;
  value: string;
  mode: SecretMode;
  hosts: string[];
  onMode: (mode: SecretMode) => void;
  onHosts: (hosts: string[]) => void;
}) {
  const suggestion = secretSuggestion(name, value);
  const settings = useOpenSettings();
  const devices = useHosts().data ?? [];
  const id = useId();
  return (
    <div className="secret-mode-fields">
      <fieldset className="secret-mode-options">
        <legend>How agents use it</legend>
        <div className="secret-mode-grid">
          <label className="check-option">
            <input
              type="radio"
              name={id}
              checked={mode === "brokered"}
              disabled={suggestion.neverBrokered}
              onChange={() => onMode("brokered")}
            />
            <span>
              <strong>
                Sent only to chosen hosts{" "}
                {suggestion.mode === "brokered" && !suggestion.neverBrokered && (
                  <span className="product-tag">Recommended</span>
                )}
              </strong>
              <small>
                Your code and the agent see a stand-in. Veltic puts the real value only into HTTPS requests to the hosts
                you list.
              </small>
            </span>
          </label>
          <label className="check-option">
            <input type="radio" name={id} checked={mode === "app"} onChange={() => onMode("app")} />
            <span>
              <strong>Visible to the app</strong>
              <small>
                The real value is in the workspace, so your app, the agent and anything it runs can read it. For
                database URLs, signing keys and anything not sent to an API.
              </small>
            </span>
          </label>
        </div>
      </fieldset>
      {suggestion.neverBrokered && (
        <p className="st-help">
          Not for model provider keys. Coding tools like Claude Code call their provider directly, and Veltic never
          intercepts that traffic.
        </p>
      )}
      {["Anthropic", "OpenAI", "Google AI Studio", "xAI", "OpenRouter"].includes(suggestion.provider ?? "") && (
        <p className="st-help">
          For Veltic's agents to use your {suggestion.provider} account, add it under{" "}
          <button
            className="link-button"
            type="button"
            onClick={() => settings({ scope: "personal", section: "keys" })}
          >
            API keys
          </button>
          . This secret is for your app's code.
        </p>
      )}
      {suggestion.publicName && (
        <p className="secret-warning">
          This name is built into the browser app, so the browser would get the stand-in. Use Visible to the app.
        </p>
      )}
      <details className="rv-disclosure">
        <summary>What this means</summary>
        <SecretLimits mode={mode} />
      </details>
      <>
        <HostField
          hosts={hosts}
          label={mode === "app" ? "The app may call" : "Sent only to"}
          allowModelHosts={mode === "app"}
          onChange={onHosts}
          suggestions={suggestion.hosts}
          provider={suggestion.provider}
          onMakeVisible={() => onMode("app")}
        />
        {mode === "brokered" && hosts.some(neverBrokeredHost) && (
          <p role="alert" className="secret-error">
            This host is used by coding tools.{" "}
            <button type="button" className="link-button" onClick={() => onMode("app")}>
              Make it visible to the app
            </button>
          </p>
        )}
        {mode === "brokered" && devices.length > 0 && (
          <p className="st-help">
            Not on your devices yet. Agents on {devices.map((d) => d.name).join(", ")} get only secrets visible to the
            app.
          </p>
        )}
      </>
    </div>
  );
}
