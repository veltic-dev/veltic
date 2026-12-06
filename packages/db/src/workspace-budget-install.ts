import { sql } from "drizzle-orm";
import type { Executor } from "./client.ts";

export const WORKSPACE_BODY_MAX_BYTES = 4 * 1024 * 1024;

/* Existing rows can be compacted during startup. Every new body, including writes
   outside the agent store, must fit before the row or its realtime event is saved. */
export async function installWorkspaceBudget(db: Executor) {
  await db.execute(sql`
    create or replace function enforce_workspace_body_budget() returns trigger language plpgsql as $$
    declare body_bytes integer;
    begin
      body_bytes := octet_length(NEW.body::text);
      if body_bytes > ${sql.raw(String(WORKSPACE_BODY_MAX_BYTES))} then
        raise exception 'Workspace body exceeds the 4 MiB budget (% bytes). Store repository bytes in Git or the sandbox.', body_bytes
          using errcode = '23514', constraint = 'agent_workspaces_body_budget';
      end if;
      return NEW;
    end $$;
    create or replace trigger agent_workspaces_body_budget before insert or update of body on agent_workspaces
      for each row execute function enforce_workspace_body_budget();
  `);
}
