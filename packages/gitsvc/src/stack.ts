/* Labels describe committed source, never the chosen starter or an assumed stack. */
export function detectedStack(files: Record<string, string>): string {
  const dependencies = new Set<string>();
  let node = false;
  for (const [file, source] of Object.entries(files)) {
    if (!/(^|\/)package\.json$/.test(file)) continue;
    try {
      const pkg = JSON.parse(source) as { dependencies?: object; devDependencies?: object };
      for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) dependencies.add(name);
      node = true;
    } catch {
      /* A malformed manifest does not hide the rest of the repository. */
    }
  }
  const paths = Object.keys(files);
  const labels: string[] = [];
  const add = (label: string, present: boolean) => {
    if (present) labels.push(label);
  };
  add("Next.js", dependencies.has("next") || paths.some((p) => /(^|\/)next\.config\./.test(p)));
  add("React", dependencies.has("react"));
  add("Vue", dependencies.has("vue"));
  add("Svelte", dependencies.has("svelte"));
  add("Vite", dependencies.has("vite") || paths.some((p) => /(^|\/)vite\.config\./.test(p)));
  add("Fastify", dependencies.has("fastify"));
  add("Express", dependencies.has("express"));
  add("Postgres", dependencies.has("pg") || dependencies.has("postgres"));
  add("Node.js", node && !labels.length);
  add(
    "Python",
    paths.some((p) => /(^|\/)(pyproject\.toml|requirements\.txt)$/.test(p)),
  );
  add(
    "Rust",
    paths.some((p) => /(^|\/)Cargo\.toml$/.test(p)),
  );
  add(
    "Go",
    paths.some((p) => /(^|\/)go\.mod$/.test(p)),
  );
  add("pnpm", "pnpm-lock.yaml" in files || "pnpm-workspace.yaml" in files);
  add("Turborepo", dependencies.has("turbo") || "turbo.json" in files);
  add(
    "Docker",
    paths.some((p) => /(^|\/)(Dockerfile|compose\.ya?ml|docker-compose\.ya?ml)$/.test(p)),
  );
  if (!labels.length && paths.some((p) => /(^|\/)index\.html$/.test(p))) labels.push("HTML");
  return labels.length ? labels.join(" · ") : "Repository";
}
