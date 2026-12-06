import { sql } from "drizzle-orm";
import { ORGANIZATION_AUDIT_ACTIONS } from "@veltic/shared";
import type { Executor } from "./client.ts";

/* Realtime: retained alongside schema migrations when parallel branches regenerate SQL.
   Notifications are wakeups only. Pending rows commit with the change; the projector assigns cursors atomically. */
export async function installRealtime(db: Executor) {
  const auditNames = (names: readonly string[]) =>
    sql.raw(names.map((name) => `'${name.replaceAll("'", "''")}'`).join(", "));
  await db.execute(sql`
    create or replace function realtime_emit(a uuid, k text, owner_id text, topic_name text, source_seq bigint default null)
    returns void language plpgsql as $$
    begin
      insert into realtime_pending (scope_key, account_id, owner_user_id, topic, source_seq)
        values (k, a, owner_id, topic_name, source_seq);
      perform pg_notify('veltic_realtime', '{"pending":true}');
    end $$;

    create or replace function realtime_flush() returns integer language plpgsql as $$
    declare r realtime_pending; next_cursor bigint; processed integer := 0;
    begin
      perform pg_advisory_xact_lock(1781093441, 1);
      for r in select * from realtime_pending order by created_at, id limit 512 for update loop
        insert into realtime_scopes (key, account_id, owner_user_id, cursor)
          values (r.scope_key, r.account_id, r.owner_user_id, 1)
          on conflict (key) do update set cursor = realtime_scopes.cursor + 1 returning cursor into next_cursor;
        insert into realtime_events (scope_key, account_id, owner_user_id, cursor, topic, source_seq)
          values (r.scope_key, r.account_id, r.owner_user_id, next_cursor, r.topic, r.source_seq);
        delete from realtime_pending where id = r.id;
        perform pg_notify('veltic_realtime', json_build_object('scope', r.scope_key, 'cursor', next_cursor::text)::text);
        processed := processed + 1;
      end loop;
      return processed;
    end $$;

    create or replace function realtime_change() returns trigger language plpgsql as $$
    declare r jsonb; a uuid; p uuid; w uuid; u text; recipient text; source_seq bigint;
      desk_parent jsonb; draft_editor text;
    begin
      if TG_TABLE_NAME = 'agent_workspaces' then
        if TG_OP = 'DELETE' then
          r := jsonb_build_object('id', OLD.id, 'account_id', OLD.account_id,
            'project_id', OLD.project_id, 'owner_user_id', OLD.owner_user_id);
        else
          r := jsonb_build_object('id', NEW.id, 'account_id', NEW.account_id,
            'project_id', NEW.project_id, 'owner_user_id', NEW.owner_user_id);
        end if;
      elsif TG_OP = 'DELETE' then r := to_jsonb(OLD); else r := to_jsonb(NEW); end if;
      a := (r->>'account_id')::uuid;
      if TG_TABLE_NAME = 'accounts' then a := (r->>'id')::uuid; end if;
      p := (r->>'project_id')::uuid;
      w := (r->>'workspace_id')::uuid;
      u := r->>'owner_user_id';
      if TG_TABLE_NAME in ('task_events', 'agent_events') then source_seq := (r->>'seq')::bigint; end if;
      if TG_TABLE_NAME = 'projects' then p := (r->>'id')::uuid; end if;
      if TG_TABLE_NAME = 'agent_workspaces' then w := (r->>'id')::uuid; end if;
      if TG_TABLE_NAME = 'agent_handoffs' then w := (r->>'to_workspace_id')::uuid; end if;
      if TG_TABLE_NAME in ('user_prefs', 'integration_account_links') then u := r->>'user_id'; end if;
      if TG_TABLE_NAME in ('integration_inbound_events', 'integration_outbound_calls') then
        select project_id into p from integration_installs where id = (r->>'install_id')::uuid and account_id = a;
      end if;
      /* Desks emit scope invalidations only, never configuration, findings or delivery content. */
      if TG_TABLE_NAME in ('notification_channels', 'desk_delivery_preferences', 'deliveries', 'desk_inbox') then
        if u is not null then perform realtime_emit(a, a || ':account:' || u, u, 'deskDelivery'); end if;
      elsif TG_TABLE_NAME = 'desk_read_states' then
        if u is not null then perform realtime_emit(a, a || ':account:' || u, u, 'desks'); end if;
      elsif TG_TABLE_NAME in ('product_agents', 'product_agent_runs', 'product_agent_memory', 'desk_versions', 'desk_memory', 'product_shots') then
        if TG_TABLE_NAME = 'product_agents' then
          desk_parent := r;
        elsif TG_TABLE_NAME = 'product_shots' then
          select to_jsonb(agent), to_jsonb(run)->>'draft_editor_user_id' into desk_parent, draft_editor
            from product_agent_runs run join product_agents agent on agent.id = run.agent_id and agent.account_id = run.account_id
            where run.id = (r->>'run_id')::uuid and run.account_id = a;
        else
          select to_jsonb(agent) into desk_parent from product_agents agent
            where agent.id = coalesce(r->>'agent_id', r->>'desk_id')::uuid and agent.account_id = a;
          if TG_TABLE_NAME = 'product_agent_runs' then draft_editor := r->>'draft_editor_user_id'; end if;
        end if;
        if draft_editor is not null then
          perform realtime_emit(a, a || ':account:' || draft_editor, draft_editor, 'desks');
        elsif desk_parent->>'scope' = 'personal' then
          u := desk_parent->>'owner_user_id';
          if u is not null then perform realtime_emit(a, a || ':account:' || u, u, 'desks'); end if;
        elsif desk_parent->>'scope' = 'organization' then
          for recipient in select user_id from account_members where account_id = a and guest = false order by user_id loop
            perform realtime_emit(a, a || ':account:' || recipient, recipient, 'desks');
          end loop;
        elsif coalesce(desk_parent->>'scope', 'project') = 'project' then
          p := (desk_parent->>'project_id')::uuid;
          if p is not null then
            perform realtime_emit(a, a || ':project:' || p, null, TG_TABLE_NAME);
            for recipient in
              select am.user_id from account_members am where am.account_id = a and (
                exists (select 1 from project_members pm where pm.account_id = a and pm.project_id = p and pm.user_id = am.user_id)
                or exists (select 1 from team_members tm join team_projects tp on tp.team_id = tm.team_id and tp.account_id = tm.account_id
                  where tm.account_id = a and tm.user_id = am.user_id and tp.project_id = p)) order by am.user_id
            loop
              perform realtime_emit(a, a || ':account:' || recipient, recipient, 'desks');
            end loop;
          end if;
        end if;
      /* collaboration area: drafts stay owner scoped; handoffs wake only their two participants. */
      elsif TG_TABLE_NAME = 'teammate_handoffs' then
        perform realtime_emit(a, a || ':account:' || (r->>'sender_user_id'), r->>'sender_user_id', TG_TABLE_NAME);
        perform realtime_emit(a, a || ':account:' || (r->>'recipient_user_id'), r->>'recipient_user_id', TG_TABLE_NAME);
      elsif TG_TABLE_NAME = 'run_summaries' then
        if w is not null then perform realtime_emit(a, a || ':workspace:' || w, u, TG_TABLE_NAME); end if;
        perform realtime_emit(a, a || ':account:' || u, u, TG_TABLE_NAME);
        if r->>'approved_at' is not null then perform realtime_emit(a, a || ':project:' || p, null, TG_TABLE_NAME); end if;
      elsif TG_TABLE_NAME = 'member_spend' then
        if exists (select 1 from accounts where id = a and settings->'showMemberSpend' is distinct from 'false'::jsonb) then
          for recipient in select user_id from account_members where account_id = a
            and guest = false and role in ('owner', 'admin', 'billing') order by user_id
          loop
            perform realtime_emit(a, a || ':account:' || recipient, recipient, 'member_spend');
          end loop;
        end if;
      elsif TG_TABLE_NAME = 'operations' then
        if TG_OP = 'DELETE' or r->>'status' <> 'done' then return null; end if;
        if TG_OP = 'UPDATE' and OLD.status = 'done' then return null; end if;
        if ((r->>'scope' = 'account' and r->>'name' in (${auditNames(ORGANIZATION_AUDIT_ACTIONS.account)}))
          or (r->>'scope' = 'project' and p is not null and r->>'name' in (${auditNames(ORGANIZATION_AUDIT_ACTIONS.project)}))) then
          for recipient in select user_id from account_members where account_id = a
            and guest = false and role in ('owner', 'admin') order by user_id
          loop
            perform realtime_emit(a, a || ':account:' || recipient, recipient, 'audit');
          end loop;
        end if;
      elsif TG_TABLE_NAME in ('agent_workspaces', 'agent_events', 'agent_handoffs', 'preview_grants', 'automations', 'automation_runs', 'targets', 'hosts', 'app_setups', 'integration_connections', 'sandbox_backups', 'sandbox_restores', 'sandbox_workspace_settings') then
        if w is not null then perform realtime_emit(a, a || ':workspace:' || w, u, TG_TABLE_NAME, source_seq); end if;
        if TG_TABLE_NAME = 'agent_handoffs' then
          perform realtime_emit(a, a || ':workspace:' || (r->>'from_workspace_id'), u, TG_TABLE_NAME);
        end if;
        if u is not null then perform realtime_emit(a, a || ':account:' || u, u, TG_TABLE_NAME); end if;
      /* Secrets publish wakeups only. Personal changes never reach a shared scope. */
      elsif TG_TABLE_NAME = 'secrets' and r->>'scope' = 'personal' then
        perform realtime_emit(a, a || ':account:' || u, u, TG_TABLE_NAME);
      elsif TG_TABLE_NAME = 'secrets' and r->>'scope' = 'organization' then
        for recipient in select user_id from account_members where account_id = a order by user_id loop
          perform realtime_emit(a, a || ':account:' || recipient, recipient, TG_TABLE_NAME);
        end loop;
      elsif TG_TABLE_NAME in ('user_prefs', 'integration_account_links') then
        perform realtime_emit(a, a || ':account:' || u, u, TG_TABLE_NAME);
      elsif TG_TABLE_NAME in ('accounts', 'sandbox_policies', 'org_invitations') then
        for recipient in select user_id from account_members where account_id = a order by user_id loop
          perform realtime_emit(a, a || ':account:' || recipient, recipient, TG_TABLE_NAME);
        end loop;
        if TG_TABLE_NAME = 'org_invitations' then
          for recipient, a in
            select am.user_id, am.account_id from account_members am join "user" u on u.id = am.user_id
            where lower(u.email) = lower(r->>'email') and u.email_verified = true
              and am.account_id <> (r->>'account_id')::uuid order by am.account_id, am.user_id
          loop
            perform realtime_emit(a, a || ':account:' || recipient, recipient, 'invitation');
          end loop;
        end if;
      elsif p is not null then
        perform realtime_emit(a, a || ':project:' || p, null, TG_TABLE_NAME, source_seq);
        for recipient in
          select am.user_id from account_members am where am.account_id = a and (
            exists (select 1 from project_members pm where pm.account_id = a and pm.project_id = p and pm.user_id = am.user_id)
            or exists (select 1 from team_members tm join team_projects tp on tp.team_id = tm.team_id and tp.account_id = tm.account_id
              where tm.account_id = a and tm.user_id = am.user_id and tp.project_id = p)) order by am.user_id
        loop
          perform realtime_emit(a, a || ':account:' || recipient, recipient, case when TG_TABLE_NAME = 'secrets' then 'secrets' else 'project' end);
        end loop;
      end if;
      return null;
    end $$;

    create or replace function realtime_access() returns trigger language plpgsql as $$
    declare r jsonb; recipient text;
    begin
      if TG_OP = 'DELETE' then r := to_jsonb(OLD); else r := to_jsonb(NEW); end if;
      perform pg_notify('veltic_realtime', json_build_object('access', r->>'account_id', 'user', r->>'user_id')::text);
      if TG_TABLE_NAME <> 'session' then
        for recipient in select user_id from account_members where account_id = (r->>'account_id')::uuid order by user_id loop
          perform realtime_emit((r->>'account_id')::uuid, (r->>'account_id') || ':account:' || recipient, recipient, 'access');
        end loop;
      end if;
      return null;
    end $$;
  `);
  const available = await db.execute<{ name: string }>(sql`
    select table_name as name from information_schema.tables where table_schema = current_schema()
  `);
  const tables = new Set(available.rows.map((row) => row.name));
  for (const table of [
    // Secrets
    "secrets",
    // People and organization administration.
    "accounts",
    "sandbox_policies",
    "org_invitations",
    "member_spend",
    "operations",
    "tasks",
    "task_events",
    "task_comments",
    "shared_changes",
    "projects",
    "repositories",
    "product_agents",
    "product_suggestions",
    "product_agent_runs",
    "product_shots",
    "product_agent_memory",
    "product_impact_checks",
    // Desks
    "desk_versions",
    "desk_memory",
    "desk_read_states",
    "notification_channels",
    "desk_delivery_preferences",
    "deliveries",
    "desk_inbox",
    "agent_workspaces",
    "agent_events",
    "agent_handoffs",
    "preview_grants",
    "automations",
    "automation_runs",
    "user_prefs",
    "targets",
    "hosts",
    "app_setups",
    "integration_connections",
    "integration_installs",
    "integration_external_refs",
    "integration_inbound_events",
    "integration_outbound_calls",
    "integration_account_links",
    "sandbox_backups",
    "sandbox_restores",
    "sandbox_workspace_settings",
    /* collaboration area */
    "run_summaries",
    "teammate_handoffs",
  ]) {
    if (!tables.has(table)) continue;
    await db.execute(
      sql.raw(`create or replace trigger realtime_change after insert or update or delete on "${table}"
      for each row execute function realtime_change()`),
    );
  }
  for (const table of [
    "account_members",
    "project_members",
    "team_members",
    "team_projects",
    "teams",
    "preview_grants",
    "session",
  ]) {
    await db.execute(
      sql.raw(`create or replace trigger realtime_access after insert or update or delete on "${table}"
      for each row execute function realtime_access()`),
    );
  }
}
