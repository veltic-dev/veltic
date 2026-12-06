import { decodeBinaryFile, VelticError } from "@veltic/shared";

interface Secret {
  name: string;
  value: string;
  mode: string;
}

export function assertSecretFreeReview(
  changes: Array<{ repo: string; file: string; base: string; content: string }>,
  secrets: Secret[],
) {
  for (const change of changes) {
    if (/(?:^|\/)\.env\.local$/.test(change.file))
      throw new VelticError("BAD_REQUEST", `Cannot publish ${change.repo}/${change.file}: local secrets stay private.`);
    for (const secret of secrets) {
      const marker = `[secret:${secret.name}]`;
      const decoded = [change.base, change.content].map((content) => {
        const encoded = decodeBinaryFile(content);
        return encoded === null ? content : Buffer.from(encoded, "base64").toString("utf8");
      });
      const text = `${change.repo}/${change.file}\n${decoded.join("\n")}`;
      if (!text.includes(marker) && !(secret.value && text.includes(secret.value))) continue;
      throw new VelticError(
        "BAD_REQUEST",
        `Cannot publish ${change.repo}/${change.file}: it contains secret ${secret.name}. Read the value from the environment instead.`,
      );
    }
  }
}
