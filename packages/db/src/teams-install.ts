import { sql } from "drizzle-orm";
import type { Executor } from "./client.ts";

/* Kept with migration code so regenerated branch migrations retain the data backfill and
   usage trigger. Historical cumulative usage is dated at workspace creation, its only
   available timestamp; subsequent increments carry their actual accounting timestamp. */
export async function installTeamsData(db: Executor) {
  await db.execute(sql`
    update project_members pm set role = 'admin'
    from projects p join accounts a on a.id = p.account_id
    where pm.project_id = p.id and pm.account_id = p.account_id
      and pm.user_id = coalesce(p.settings->>'createdBy', p.settings->>'creatorUserId', a.owner_user_id)
      and not exists (select 1 from project_members existing where existing.project_id = p.id and existing.role = 'admin');

    insert into member_spend (account_id, owner_user_id, project_id, workspace_id, amount, created_at, source)
    select w.account_id, w.owner_user_id, w.project_id, w.id,
      coalesce((w.body->'usage'->>'model')::double precision, 0) + coalesce((w.body->'usage'->>'compute')::double precision, 0), w.created_at, 'baseline'
    from agent_workspaces w
    where coalesce((w.body->'usage'->>'model')::double precision, 0) + coalesce((w.body->'usage'->>'compute')::double precision, 0) > 0
      and not exists (select 1 from member_spend s where s.workspace_id = w.id);

    create or replace function record_member_spend() returns trigger language plpgsql as $$
    declare before_model double precision := 0; before_compute double precision := 0; amount double precision;
    begin
      if TG_OP = 'UPDATE' then
        before_model := coalesce((OLD.body->'usage'->>'model')::double precision, 0);
        before_compute := coalesce((OLD.body->'usage'->>'compute')::double precision, 0);
      end if;
      amount := greatest(0, coalesce((NEW.body->'usage'->>'model')::double precision, 0) - before_model)
        + greatest(0, coalesce((NEW.body->'usage'->>'compute')::double precision, 0) - before_compute);
      if amount > 0 then
        perform pg_advisory_xact_lock(hashtextextended('budget:' || NEW.account_id::text, 0));
        insert into member_spend (account_id, owner_user_id, project_id, workspace_id, amount)
        values (NEW.account_id, NEW.owner_user_id, NEW.project_id, NEW.id, amount);
      end if;
      return NEW;
    end $$;
    create or replace trigger record_member_spend after insert or update of body on agent_workspaces
      for each row execute function record_member_spend();

  `);
}
