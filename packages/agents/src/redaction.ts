import { redactSecretData, resolveRedactionSecrets, type Executor } from "@veltic/db";

export interface SecretWorkspace {
  id?: string;
  accountId: string;
  projectId: string;
  ownerUserId: string;
}

/* Sandbox data is sanitized before any durable or browser-visible representation. */
export async function redactWorkspaceData<T>(db: Executor, workspace: SecretWorkspace, value: T): Promise<T> {
  return redactSecretData(value, await resolveRedactionSecrets(db, { ...workspace, workspaceId: workspace.id }));
}

/* The last characters of a live snapshot may be the beginning of a secret whose remaining
   characters arrive later. Keep that suffix private until it can be classified. */
function pendingPrefix(text: string, value: string) {
  const failure = new Uint32Array(value.length);
  for (let index = 1, matched = 0; index < value.length; index += 1) {
    while (matched && value[index] !== value[matched]) matched = failure[matched - 1]!;
    if (value[index] === value[matched]) matched += 1;
    failure[index] = matched;
  }
  let matched = 0;
  for (let index = Math.max(0, text.length - value.length + 1); index < text.length; index += 1) {
    while (matched && text[index] !== value[matched]) matched = failure[matched - 1]!;
    if (text[index] === value[matched]) matched += 1;
  }
  return matched;
}

export async function redactWorkspaceOutput(
  db: Executor,
  workspace: SecretWorkspace,
  text: string,
  partial = false,
): Promise<string> {
  const secrets = await resolveRedactionSecrets(db, { ...workspace, workspaceId: workspace.id });
  if (!partial) return redactSecretData(text, secrets);
  const values = secrets.flatMap((secret) => {
    if (!secret.value || redactSecretData(secret.value, [secret]) === secret.value) return [];
    const fragments = secret.value.includes("\n") ? secret.value.split(/\r?\n/).filter((line) => line.length >= 8) : [];
    return [...new Set([secret.value, JSON.stringify(secret.value).slice(1, -1), ...fragments])];
  });
  const withheld = Math.max(0, ...values.map((value) => pendingPrefix(text, value)));
  let boundary = text.length - withheld;
  let previous;
  do {
    previous = boundary;
    for (const value of values) {
      const start = text.lastIndexOf(value, boundary - 1);
      if (start >= 0 && start < boundary && start + value.length > boundary) boundary = start;
    }
  } while (boundary !== previous);
  return redactSecretData(text.slice(0, boundary), secrets);
}
