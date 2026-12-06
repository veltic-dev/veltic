import "./access-tokens.css";
import { useEffect, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ACCESS_TOKEN_SCOPES,
  accessTokenCreate,
  type AccessTokenMetadata,
  type AccessTokenScope,
} from "@veltic/shared";
import { trpc } from "../../lib/api.ts";
import { ConfirmInline, CopyButton } from "../../components/actions.tsx";
import { relativeTime } from "../../lib/format.ts";
import { errorMessage } from "./data.ts";
import { StField, useNow } from "./parts.tsx";
import { createAccessToken, idempotencyKey, useAccessTokens, useRevokeAccessToken } from "./access-tokens-data.ts";

const date = (value: string | null) =>
  value ? new Date(value).toLocaleDateString("en-GB", { month: "short", day: "numeric" }) : "Never";
function snippets(token: string) {
  const endpoint = `${location.origin}/mcp`;
  return {
    "Claude Code": {
      hint: "Run in your terminal.",
      code: `claude mcp add --transport http veltic ${endpoint} --header "Authorization: Bearer ${token}"`,
    },
    Codex: {
      hint: "Add to ~/.codex/config.toml.",
      code: `[mcp_servers.veltic]\nurl = "${endpoint}"\nhttp_headers = { Authorization = "Bearer ${token}" }`,
    },
    Cursor: {
      hint: "Add to ~/.cursor/mcp.json.",
      code: JSON.stringify(
        { mcpServers: { veltic: { url: endpoint, headers: { Authorization: `Bearer ${token}` } } } },
        null,
        2,
      ),
    },
  };
}
type Client = keyof ReturnType<typeof snippets>;

function TokenRow({ token, onRevoked }: { token: AccessTokenMetadata; onRevoked: () => void }) {
  const revoke = useRevokeAccessToken();
  const [confirm, setConfirm] = useState(false);
  const key = useRef("");
  const now = useNow();
  const expired = token.expiresAt && new Date(token.expiresAt).getTime() <= now;
  return (
    <li className="access-token-row" aria-label={token.name}>
      <div className="access-token-heading">
        <strong>{token.name}</strong>
        {token.revokedAt ? (
          <span className="st-help">Revoked</span>
        ) : expired ? (
          <span className="st-help">Expired</span>
        ) : (
          <button
            className="button ghost danger small"
            type="button"
            onClick={() => {
              key.current = idempotencyKey();
              setConfirm(true);
            }}
          >
            Revoke
          </button>
        )}
      </div>
      <p>{token.scopes.map((scope) => ACCESS_TOKEN_SCOPES[scope]).join(" · ")}</p>
      <dl className="access-token-dates">
        <div>
          <dt>Created</dt>
          <dd>{date(token.createdAt)}</dd>
        </div>
        <div>
          <dt>Last used</dt>
          <dd>{token.lastUsedAt ? relativeTime(token.lastUsedAt, now) : "Never"}</dd>
        </div>
        <div>
          <dt>Expires</dt>
          <dd>{date(token.expiresAt)}</dd>
        </div>
      </dl>
      {confirm && !token.revokedAt && (
        <>
          <ConfirmInline
            question={`Clients using ${token.name} will lose access immediately.`}
            safeLabel="Keep token"
            confirmLabel={revoke.isPending ? "Revoking…" : "Revoke token"}
            busy={revoke.isPending}
            onCancel={() => setConfirm(false)}
            onConfirm={() => {
              void revoke
                .mutateAsync({ tokenId: token.id, expectedRevision: token.revision, idempotencyKey: key.current })
                .then(() => {
                  setConfirm(false);
                  onRevoked();
                })
                .catch(() => {});
            }}
          />
          {revoke.error && <p role="alert">{errorMessage(revoke.error)}</p>}
        </>
      )}
    </li>
  );
}

export function AccessTokensSettings() {
  const query = useAccessTokens();
  const cache = useQueryClient();
  const scopeId = useId();
  const [client, setClient] = useState<Client>("Claude Code");
  const [showForm, setShowForm] = useState(false);
  const [value, setValue] = useState("");
  const [revealedId, setRevealedId] = useState("");
  const [name, setName] = useState("");
  const [expiry, setExpiry] = useState<"30" | "90" | "none">("30");
  const [scopes, setScopes] = useState<AccessTokenScope[]>(["read"]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [errorField, setErrorField] = useState("");
  const createKey = useRef("");
  const nameInput = useRef<HTMLInputElement>(null);
  const scopeInput = useRef<HTMLInputElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const onceBlock = useRef<HTMLElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (value) {
      onceBlock.current?.scrollIntoView({ block: "nearest" });
      copyButton.current?.focus();
    } else if (!showForm && returnFocus.current) {
      createButton.current?.focus();
      returnFocus.current = false;
    }
  }, [value, showForm]);
  const snippet = snippets(value || "<token>")[client];
  const clear = () => {
    returnFocus.current = true;
    setValue("");
    setRevealedId("");
  };
  return (
    <div className="access-tokens">
      <p className="st-intro">
        Personal tokens let coding tools act as you, within the scopes you choose. Your projects and private agents keep
        the same access rules.
      </p>
      <section className="st-group" aria-labelledby={`${scopeId}-connect`}>
        <h3 id={`${scopeId}-connect`}>Connect Claude Code, Codex or Cursor</h3>
        <StField label="Client">
          <select value={client} onChange={(event) => setClient(event.target.value as Client)}>
            <option>Claude Code</option>
            <option>Codex</option>
            <option>Cursor</option>
          </select>
        </StField>
        <p className="st-help">{snippet.hint}</p>
        <div className="access-token-snippet">
          <pre aria-label={`${client} configuration`}>
            <code>{snippet.code}</code>
          </pre>
          <CopyButton value={snippet.code} aria-label={`Copy ${client} configuration`} />
        </div>
        {!value && <p className="st-help">Create a token below, then replace &lt;token&gt; with its value.</p>}
      </section>
      {value && (
        <section ref={onceBlock} className="access-token-once" aria-label="New access token">
          <p role="status">Token created.</p>
          <h3>Copy it now. Veltic shows it once.</h3>
          <p>The connection snippets include this token until you leave this section or dismiss it.</p>
          <div>
            <code aria-label="Token value">{value}</code>
            <CopyButton ref={copyButton} value={value} aria-label="Copy token" />
          </div>
          <button type="button" className="button small ghost" onClick={clear}>
            I've copied it
          </button>
        </section>
      )}
      <section className="st-group" aria-labelledby={`${scopeId}-tokens`}>
        <div className="access-token-heading">
          <h3 id={`${scopeId}-tokens`}>Your access tokens</h3>
          {!showForm && (
            <button
              ref={createButton}
              type="button"
              className="button small primary"
              onClick={() => {
                clear();
                setError("");
                setErrorField("");
                setName("");
                setExpiry("30");
                setScopes(["read"]);
                returnFocus.current = false;
                createKey.current = idempotencyKey();
                setShowForm(true);
              }}
            >
              Create token
            </button>
          )}
        </div>
        {showForm && (
          <form
            className="access-token-form"
            onSubmit={(event) => {
              event.preventDefault();
              const parsed = accessTokenCreate.safeParse({ name, expiry, scopes });
              if (!parsed.success) {
                setError(parsed.error.issues[0]?.message ?? "Check the token details.");
                const field = String(parsed.error.issues[0]?.path[0] ?? "");
                setErrorField(field);
                if (field === "name") nameInput.current?.focus();
                if (field === "scopes") scopeInput.current?.focus();
                return;
              }
              setPending(true);
              setError("");
              setErrorField("");
              void createAccessToken({ ...parsed.data, idempotencyKey: createKey.current })
                .then((result) => {
                  setValue(result.token ?? "");
                  setRevealedId(result.metadata.id);
                  setShowForm(false);
                  setName("");
                  if (!result.token) {
                    returnFocus.current = true;
                    setError(
                      "This token was already created. Its value is no longer available. Revoke it and create another.",
                    );
                  }
                  void cache.invalidateQueries({ queryKey: trpc.accessTokens.pathKey() });
                })
                .catch((reason: unknown) => setError(errorMessage(reason)))
                .finally(() => setPending(false));
            }}
          >
            <fieldset disabled={pending}>
              <StField label="Name">
                <input
                  ref={nameInput}
                  autoFocus
                  aria-invalid={errorField === "name" || undefined}
                  aria-describedby={errorField === "name" ? `${scopeId}-error` : undefined}
                  value={name}
                  required
                  maxLength={80}
                  autoComplete="off"
                  placeholder="My laptop"
                  onChange={(event) => {
                    setName(event.target.value);
                    createKey.current = idempotencyKey();
                  }}
                />
              </StField>
              <StField label="Expiry">
                <select
                  value={expiry}
                  onChange={(event) => {
                    setExpiry(event.target.value as typeof expiry);
                    createKey.current = idempotencyKey();
                  }}
                >
                  <option value="30">30 days</option>
                  <option value="90">90 days</option>
                  <option value="none">None</option>
                </select>
              </StField>
              <fieldset
                className="access-token-scopes"
                aria-describedby={errorField === "scopes" ? `${scopeId}-error` : undefined}
              >
                <legend>Scopes</legend>
                {(Object.keys(ACCESS_TOKEN_SCOPES) as AccessTokenScope[]).map((scope) => (
                  <label key={scope}>
                    <input
                      ref={scope === "read" ? scopeInput : undefined}
                      type="checkbox"
                      aria-invalid={errorField === "scopes" || undefined}
                      checked={scopes.includes(scope)}
                      onChange={(event) => {
                        setScopes((current) =>
                          event.target.checked ? [...current, scope] : current.filter((item) => item !== scope),
                        );
                        createKey.current = idempotencyKey();
                      }}
                    />
                    <span>{ACCESS_TOKEN_SCOPES[scope]}</span>
                  </label>
                ))}
              </fieldset>
              <p className="st-help">
                Tokens work with the board and your agents. They cannot change settings or read secrets.
              </p>
              <div className="actions">
                <button
                  type="button"
                  className="button small"
                  onClick={() => {
                    returnFocus.current = true;
                    setShowForm(false);
                  }}
                >
                  Cancel
                </button>
                <button type="submit" className="button small primary">
                  {pending ? "Creating…" : "Create access token"}
                </button>
              </div>
            </fieldset>
          </form>
        )}
        {error && (
          <p id={`${scopeId}-error`} role="alert" className="access-token-error">
            {error}
          </p>
        )}
        {query.isPending ? (
          <p className="st-help" role="status">
            Loading tokens…
          </p>
        ) : query.isError ? (
          <div role="alert">
            <p>{errorMessage(query.error)}</p>
            <button type="button" className="button small" onClick={() => void query.refetch()}>
              Try again
            </button>
          </div>
        ) : query.data.length ? (
          <ul className="access-token-list">
            {query.data.map((token) => (
              <TokenRow
                key={token.id}
                token={token}
                onRevoked={() => {
                  if (revealedId === token.id) clear();
                }}
              />
            ))}
          </ul>
        ) : (
          <p className="st-help">No access tokens yet. Create one to connect your coding tools.</p>
        )}
      </section>
    </div>
  );
}
