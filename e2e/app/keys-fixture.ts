import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import pg from "pg";
import { DATABASE, DATABASE_URL } from "./env.ts";
import { signIn, workspaceId } from "./helpers.ts";

const projects: string[] = [];
export const names = ["RESEND_API_KEY", "NEXT_PUBLIC_SUPABASE_URL", "STRIPE_SECRET_KEY"];
export const requests = [
  {
    name: names[0],
    why: "Send sign-in emails and account invitations.",
    hosts: ["api.resend.com"],
    foundIn: [
      { path: ".env.example", line: 4 },
      { path: "src/auth/email.ts", line: 12 },
    ],
  },
  {
    name: names[1],
    why: "Connect the browser app to your Supabase project.",
    mode: "app",
    foundIn: [{ path: ".env.example", line: 7 }],
  },
  {
    name: names[2],
    why: "Enable checkout. The app can run without payments.",
    hosts: ["api.stripe.com"],
    optional: true,
    foundIn: [{ path: "src/billing.ts", line: 8 }],
  },
];
export async function database<T>(run: (client: pg.Client) => Promise<T>) {
  if (!DATABASE.startsWith("veltic_e2e_")) throw new Error("Keys tests require the isolated browser database");
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}
export async function keysFixture(
  page: Page,
  who: "Pawel" | "Sarah" = "Pawel",
  options: { requests?: typeof requests; conversationMessages?: number } = {},
) {
  const keyRequests = options.requests ?? requests;
  const question = `Asked for ${keyRequests.length} keys`;
  await signIn(page, who);
  const seedId = await workspaceId(page, who === "Pawel" ? "email-signin" : "sarah-webhooks");
  const id = randomUUID();
  const projectId = randomUUID();
  projects.push(projectId);
  await database(async (client) => {
    const {
      rows: [seed],
    } = await client.query("select * from agent_workspaces where id=$1", [seedId]);
    await client.query(
      "insert into projects (id,account_id,slug,key,name,mark,color) values ($1,$2,$3,$4,'Siftly','S','amber')",
      [projectId, seed.account_id, `siftly-${projectId}`, `K${projectId.slice(0, 6)}`],
    );
    await client.query("insert into project_members (account_id,project_id,user_id,role) values ($1,$2,$3,$4)", [
      seed.account_id,
      projectId,
      seed.owner_user_id,
      who === "Pawel" ? "admin" : "member",
    ]);
    const body = {
      ...seed.body,
      product: undefined,
      answered: {},
      question,
      progress: "Installing dependencies while waiting for keys",
      engine: "mock",
      hostName: undefined,
      computeTarget: { kind: "managed", id: "managed" },
    };
    await client.query(
      "insert into agent_workspaces (id,account_id,project_id,owner_user_id,slug,name,status,model,body) values ($1,$2,$3,$4,$5,'Get it running','waiting',$6,$7)",
      [id, seed.account_id, projectId, seed.owner_user_id, `keys-${id}`, seed.model, body],
    );
    await client.query(
      "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) values ($1,$2,$3,1,'question',$5,$4)",
      [
        seed.account_id,
        id,
        seed.owner_user_id,
        { kind: "secret", secrets: keyRequests, requestRevision: 1, questionId: `${id}:1`, options: [] },
        question,
      ],
    );
  });
  const messageCount = options.conversationMessages ?? 0;
  if (messageCount) {
    await database(async (client) => {
      const plan = Array.from({ length: messageCount }, (_, i) => ({
        id: `setup-${i}`,
        text: `Check repository configuration ${i + 1}`,
        status: "done",
      }));
      await client.query(
        "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) select account_id,id,owner_user_id,2,'plan','Setup plan',$2 from agent_workspaces where id=$1",
        [id, { plan }],
      );
      for (let i = 0; i < messageCount; i++) {
        const final = i === messageCount - 1;
        await client.query(
          "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) select account_id,id,owner_user_id,$2,'agent',$3,$4 from agent_workspaces where id=$1",
          [
            id,
            i + 3,
            `Setup update ${i + 1}. ` +
              "The repository setup continues while the requested configuration is waiting. ".repeat(8) +
              (final ? "\n\n**Running now**" : ""),
            {
              stepId: `setup-${i}`,
              ...(final
                ? {
                    runningNow: {
                      checkedAt: new Date().toISOString(),
                      missingKeys: [],
                      services: [
                        {
                          repo: "lumen-web",
                          name: "Web",
                          port: 3000,
                          status: "running",
                          previewUrl: null,
                          recommended: false,
                        },
                      ],
                    },
                  }
                : {}),
            },
          ],
        );
      }
    });
  }
  return { id, projectId };
}
export async function removeKeysFixtures() {
  await database(async (client) => {
    for (const id of projects.splice(0)) await client.query("delete from projects where id=$1", [id]);
  });
}
