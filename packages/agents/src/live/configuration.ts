import type { Agentd } from "@veltic/sandbox";
import { detectRepoConfiguration } from "@veltic/shared";

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
export async function detectWorkspaceConfiguration(
  agentd: Pick<Agentd, "exec">,
  repository: string,
  existingNames: Iterable<string> = [],
) {
  const script = `const {collectRepoConfiguration}=await import(process.argv[1]); const files=await collectRepoConfiguration(process.argv[2],process.argv[3]); process.stdout.write(JSON.stringify(files));`;
  const health = "workspaceHealth" in agentd ? await (agentd as Agentd).workspaceHealth() : null;
  const root = health?.root ?? "/workspace";
  const agentdDir = health?.agentdDir ?? "/opt/veltic";
  const output = await agentd.exec(
    `node --input-type=module -e ${quote(script)} ${quote(`${agentdDir}/configuration.mjs`)} ${quote(root)} ${quote(repository)}`,
    { timeoutMs: 30_000 },
  );
  if (output.code !== 0 || output.timedOut)
    throw new Error("Repository configuration could not be read. Check the repository directory.");
  return detectRepoConfiguration(JSON.parse(output.stdout) as Record<string, string>, { existingNames, repository });
}
