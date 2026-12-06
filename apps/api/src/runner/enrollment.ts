import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface RunnerEnrollmentChange {
  revision: number;
  id: string;
}
interface Journal {
  revision: number | null;
  operationIds: string[];
  token: string;
}

/* Instance identity is deliberately separate from owner-scoped hosts and tenant tables. */
export async function runnerEnrollmentStore(directory: string, filename = "runner-enrollment") {
  await mkdir(directory, { recursive: true, mode: 0o750 });
  const file = join(directory, filename);
  const journal = `${file}.change`;
  const generate = () => `vr_${randomBytes(32).toString("base64url")}`;
  const hash = (value: string) => createHash("sha256").update(value).digest();
  try {
    await writeFile(file, `${generate()}\n`, { flag: "wx", mode: 0o640 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const read = () => readFile(file, "utf8").then((value) => value.trim());
  const replaceFile = async (target: string, value: string) => {
    const temp = join(dirname(file), `.runner-${randomBytes(8).toString("hex")}`);
    await writeFile(temp, `${value}\n`, { flag: "wx", mode: 0o640 });
    await rename(temp, target);
  };
  const replace = (value: string) => replaceFile(file, value);
  return {
    file,
    authenticate: async (token: string) =>
      /^vr_[A-Za-z0-9_-]{43}$/.test(token) && timingSafeEqual(hash(token), hash(await read())),
    revoke: () => replace("revoked"),
    active: async () => /^vr_[A-Za-z0-9_-]{43}$/.test(await read()),
    rotate: async (operation?: RunnerEnrollmentChange) => {
      let stored: Journal | undefined;
      try {
        const content = await readFile(journal, "utf8");
        if (content.length > 16384) throw new Error("Invalid runner enrollment journal.");
        stored = JSON.parse(content) as Journal;
        if (
          !stored ||
          (stored.revision !== null && (!Number.isSafeInteger(stored.revision) || stored.revision < 0)) ||
          !Array.isArray(stored.operationIds) ||
          stored.operationIds.length > 128 ||
          !stored.operationIds.every((id) => typeof id === "string" && /^[a-f0-9]{32,64}$/.test(id)) ||
          typeof stored.token !== "string" ||
          !/^vr_[A-Za-z0-9_-]{43}$/.test(stored.token)
        )
          throw new Error("Invalid runner enrollment journal.");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      const prior = operation && stored?.revision === operation.revision ? stored : undefined;
      let change = prior;
      if (!operation || !prior?.operationIds.includes(operation.id)) {
        if (prior && prior.operationIds.length >= 128)
          throw new Error("Retry a pending enrollment change before creating another.");
        change = {
          revision: operation?.revision ?? null,
          operationIds: [...(prior?.operationIds ?? []), operation?.id ?? randomBytes(16).toString("hex")],
          token: generate(),
        };
        // Record attempts before changing credentials; retries never resurrect an earlier token.
        await replaceFile(journal, JSON.stringify(change));
      }
      await replace(change!.token);
    },
  };
}
export type RunnerEnrollment = Awaited<ReturnType<typeof runnerEnrollmentStore>>;
