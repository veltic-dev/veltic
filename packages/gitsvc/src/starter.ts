import type { SetupProfileId } from "@veltic/shared";

/* Sample source for a new repository's optional app setup (environment.js envStarterFiles).
   Illustrative files only; nothing is installed. */
export function starterFiles(name: string, profile: SetupProfileId): Record<string, string> {
  const api = profile === "starter";
  return {
    "README.md": `# ${name}\n\nLocal Veltic starter fixture.\nStart frontend: pnpm dev\n${api ? "Start API: pnpm api\nPrepare database: pnpm db:seed\n" : ""}This is illustrative source, not an installed production application.\n`,
    "package.json": JSON.stringify(
      {
        name,
        private: true,
        scripts: {
          dev: "vite --host 0.0.0.0",
          build: "vite build",
          ...(api ? { api: "tsx watch src/server.ts", "db:seed": "tsx src/seed.ts" } : {}),
        },
      },
      null,
      2,
    ),
    "src/app.tsx":
      "export default function App() {\n  return <main><h1>Your app is running.</h1><p>Ready for your first feature.</p></main>;\n}\n",
    ...(api
      ? {
          "src/server.ts":
            "import Fastify from 'fastify';\nconst app = Fastify();\napp.get('/health', async () => ({ status: 'ok' }));\nawait app.listen({ port: 4000 });\n",
          "src/seed.ts": "// Sample seed fixture\nexport const customers = [{ name: 'Demo customer' }];\n",
        }
      : {}),
  };
}
