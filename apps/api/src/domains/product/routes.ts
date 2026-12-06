const routePath = (value: string) => {
  const path = value.split(/[?#]/, 1)[0];
  return path && path.startsWith("/") && !path.startsWith("//") && path.length < 120 && !/[$:*{}[\]\\]/.test(path)
    ? path
    : null;
};

function configuredRoutes(source: string): string[] {
  const tokens = [
    ...source.matchAll(
      /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[a-zA-Z_$][\w$]*|[{}:]/g,
    ),
  ]
    .map((match) => match[0])
    .filter((token) => !token.startsWith("//") && !token.startsWith("/*"));
  const stack: Array<{ path?: string | null }> = [];
  const routes: string[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token === "{") stack.push({});
    else if (token === "}") stack.pop();
    else if ((token === "path" || token === '"path"' || token === "'path'") && tokens[index + 1] === ":") {
      const literal = tokens[index + 2];
      if (!literal || !/^["']/.test(literal) || !stack.length) continue;
      const value = literal.slice(1, -1);
      const parent = [...stack].reverse().find((frame) => "path" in frame)?.path;
      const route =
        parent === null && !value.startsWith("/")
          ? null
          : routePath(value.startsWith("/") ? value : `${(parent ?? "/").replace(/\/$/, "")}/${value}`);
      stack[stack.length - 1]!.path = route;
      if (route) routes.push(route);
    }
  }
  return routes;
}

/* Concrete router declarations, Next pages and local links are evidence of routes.
   Parameterized templates need an actual linked example before they can be visited. */
export function publishedRoutes(files: Record<string, string>): string[] {
  const routes = new Set<string>();
  if (Object.keys(files).some((path) => /(^|\/)index\.html$/.test(path))) routes.add("/");
  for (const [file, text] of Object.entries(files)) {
    const app = /(?:^|\/)app\/(?:(.*)\/)?page\.[jt]sx?$/.exec(file);
    const pages = /(?:^|\/)pages\/(.*)\.[jt]sx?$/.exec(file);
    let next: string | null = null;
    if (app) {
      const segments = (app[1] ?? "").split("/").filter(Boolean);
      if (!segments.some((part) => part.startsWith("@") || part.startsWith("(.)") || part.startsWith("(..)")))
        next = "/" + segments.filter((part) => !/^\([^)]*\)$/.test(part)).join("/");
    } else if (pages && !/^(api\/|_|.*\/_)/.test(pages[1]!)) {
      next = "/" + pages[1]!.replace(/(^|\/)index$/, "");
    }
    const nextRoute = next === null ? null : routePath(next);
    if (nextRoute) routes.add(nextRoute);
    if (!/\.(tsx?|jsx?|vue|svelte|html)$/.test(file)) continue;
    for (const route of configuredRoutes(text)) routes.add(route);
    for (const match of text.matchAll(
      /(?:\bpath\s*[:=]\s*|createFileRoute\(\s*|\b(?:href|to)\s*[:=]\s*\{?\s*)["'`](\/[^"'`\s]*)["'`]/g,
    )) {
      const route = routePath(match[1]!);
      if (route) routes.add(route);
    }
  }
  return [...routes];
}
