import { runSummaryContent, type RunSummaryContent } from "@veltic/shared";

export function relativeSummaryText(text: string, repos: string[]) {
  return text.replace(
    /https?:\/\/[^\s"'`<>()[\]{};|&]+|(?:file:\/\/)?(?:[A-Za-z]:[\\/]|\/)[^\s"'`<>()[\]{};|&]*/g,
    (path: string, at: number) => {
      if (/^https?:\/\//.test(path)) return path;
      const prefix = text.slice(0, at);
      const attachedFlag = /-(?:I|L|F|isystem|iquote)$/.test(prefix);
      const deviceRoot =
        /^\/(?:Users|home|private|tmp|var|Volumes|workspace|opt|usr|etc|Library|Applications|data|srv|root|mnt|run)(?:\/|$)/.test(
          path,
        );
      if (path.startsWith("/") && /[\w./-]$/.test(prefix) && !attachedFlag && !deviceRoot) return path;
      const parts = path
        .replace(/^file:\/\//, "")
        .replaceAll("\\", "/")
        .split("/");
      const repoAt = parts.findLastIndex((part) => repos.includes(part));
      return repoAt >= 0 ? parts.slice(repoAt + 1).join("/") || "." : "[local path]";
    },
  );
}

export function safeSummary(raw: unknown, repos: string[]): RunSummaryContent {
  const content = runSummaryContent.parse(raw);
  const clean = (values: string[]) => values.map((text) => relativeSummaryText(text, repos));
  return {
    ...content,
    plan: clean(content.plan),
    commands: clean(content.commands),
    decisions: clean(content.decisions),
    checks: content.checks.map((check) => ({ ...check, name: relativeSummaryText(check.name, repos) })),
  };
}

export function summaryForViewer(raw: unknown, owner: boolean) {
  const content = safeSummary(raw, []);
  return owner || content.includeCost ? content : { ...content, cost: null };
}
