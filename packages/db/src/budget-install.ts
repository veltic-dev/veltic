import { sql } from "drizzle-orm";
import type { Executor } from "./client.ts";

/* Regenerated migrations must retain dated project costs and the idempotent historical
   baseline. Keep this separate from the installer used by pre-budget upgrade tests. */
export async function installBudgetData(db: Executor) {
  await db.execute(sql`
    insert into member_spend (account_id, owner_user_id, project_id, product_run_id, amount, created_at, source)
    select r.account_id, coalesce(a.owner_user_id, a.service_user_id), r.project_id, r.id, r.cost_usd, r.created_at, 'baseline'
    from product_agent_runs r join product_agents a on a.id = r.agent_id
    where r.cost_usd > 0 and not exists (select 1 from member_spend s where s.product_run_id = r.id);

    create or replace function record_product_agent_spend() returns trigger language plpgsql as $$
    declare before_cost double precision := 0; amount double precision;
    begin
      if TG_OP = 'UPDATE' then before_cost := OLD.cost_usd; end if;
      amount := greatest(0, NEW.cost_usd - before_cost);
      if amount > 0 then
        perform pg_advisory_xact_lock(hashtextextended('budget:' || NEW.account_id::text, 0));
        insert into member_spend (account_id, owner_user_id, project_id, product_run_id, amount)
        select NEW.account_id, coalesce(a.owner_user_id, a.service_user_id), NEW.project_id, NEW.id, amount
        from product_agents a where a.id = NEW.agent_id and a.account_id = NEW.account_id;
      end if;
      return NEW;
    end $$;
    create or replace trigger record_product_agent_spend after insert or update of cost_usd on product_agent_runs
      for each row execute function record_product_agent_spend();
  `);
}
