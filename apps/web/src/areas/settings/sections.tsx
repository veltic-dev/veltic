import { DeleteProjectZone } from "./delete-project.tsx";
import { LimitInput } from "../../lib/limit-input.tsx";
/* integrations area */
import { IntegrationTools } from "../integrations/settings.tsx";
import { SandboxRuntime } from "./sandbox-runtime.tsx";
import {
  DEFAULT_PREVIEW,
  FIREWORKS_BACKUP_MODELS,
  idleLabel,
  MODELS,
  SOURCES,
  WORK_MODES,
  allowedModelCount,
  modelInfo,
  type AgentDefaults,
  type ComputeKind,
  type OrganizationSettings,
  type Project,
} from "@veltic/shared";
import { useDialog } from "../../lib/dialog.tsx";
import { money } from "../../lib/format.ts";
import { CommitSha } from "../../lib/ui.tsx";
import { usePeople } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import {
  useConfigureApp,
  useConnections,
  useExportCode,
  useGithubSync,
  useIdlePolicy,
  useUsage,
} from "../repos/open.tsx";
import { usePlaceholder } from "../../lib/placeholder.tsx";
import { IdleSetting } from "../repos/idle-field.tsx";
import { ReviewMirrorSettings } from "../repos/review-mirror.tsx";
import { ComputeFields } from "./compute.tsx";
import {
  call,
  errorMessage,
  renameRepo,
  setIdlePolicy,
  useAgentSettings,
  useIdlePolicyState,
  useOrg,
  useProjectSettings,
  useRepoSettings,
} from "./data.ts";
import { IdField, type Identity } from "./identity.tsx";
import { InfrastructureRow, openTargetDetails } from "./infrastructure.tsx";
import { useEffectiveInstructions } from "./memory.tsx";
import { ModelField, ModelPolicyFields } from "./models.tsx";
import { openSettingsAt } from "./nav.ts";
import { Options, StButton, StField, StRow, useStForm } from "./parts.tsx";
import { setStatus, type SettingsScope } from "./store.ts";
// People and organization reporting.
import { MemberSpend, SpendNotice } from "../teams/organization.tsx";
import { OrganizationUsageSummary } from "./org-usage.tsx";

/* Organization, project, repository, private agent and profile sections
   (mockups-mvp/settings.js stOrganizationContent and friends). */
export const ST_MODES = WORK_MODES;
const VELTIC_MODELS = SOURCES.veltic?.models ?? [];
const labName = (m: string) => {
  const lab = modelInfo(m).lab;
  return lab
    ? MODELS.find((x) => x.lab === lab)
      ? lab === "anthropic"
        ? "Anthropic"
        : companyName(lab)
      : "Models"
    : "Models";
};
import { company } from "./ai.ts";
const companyName = (lab: string) => company(lab).name;
/* Veltic AI models grouped by lab (settings.js stModelSelect). */
function ModelOptions({ models, inherit }: { models: string[]; inherit?: boolean }) {
  const groups = [...new Set(models.map(labName))];
  return (
    <>
      {inherit && <option value="">Inherit from organization</option>}
      {groups.map((g) => (
        <optgroup key={g} label={g}>
          {models
            .filter((m) => labName(m) === g)
            .map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
        </optgroup>
      ))}
    </>
  );
}
export interface SectionProps {
  formKey: string;
  onSaved: () => void;
  go: (section: string) => void;
}
const saveError = (notify: ReturnType<typeof useNotify>) => (error: unknown) =>
  notify(errorMessage(error), { tone: "warn" });

/* ---------- Organization ---------- */
type Defaults = { model: string; limit: string; mode: string; idle: string };
function DefaultsFields({
  scope,
  values,
  org,
  onChange,
  projectName,
  onInherit,
}: {
  scope: "organization" | "project";
  values: Defaults;
  org: AgentDefaults;
  onChange: (patch: Partial<Defaults>) => void;
  projectName?: string;
  onInherit?: () => void;
}) {
  const project = scope === "project";
  const inherited = (text: string) =>
    project ? <small className="st-inherited-value">Organization: {text}</small> : undefined;
  return (
    <>
      <p className="st-intro">
        {project
          ? `New agents in ${projectName} inherit organization defaults unless you override them here.`
          : "Starting values for new agents across your projects. Each project can override them."}{" "}
        Existing agents keep their current settings.
      </p>
      <div className="st-form-grid">
        <StField label="Default model" after={inherited(org.model)}>
          <select name="model" value={values.model} onChange={(e) => onChange({ model: e.target.value })}>
            <ModelOptions models={VELTIC_MODELS} inherit={project} />
          </select>
        </StField>
        <StField label="Default spending limit" after={inherited(money(org.limit))}>
          <LimitInput
            value={values.limit}
            onChange={(limit) => onChange({ limit })}
            label="Default spending limit"
            emptyLabel={project ? "Inherit from organization" : undefined}
          />
        </StField>
        <StField label="Default work mode" after={inherited(ST_MODES[org.mode] ?? org.mode)}>
          <select name="mode" value={values.mode} onChange={(e) => onChange({ mode: e.target.value })}>
            {project && <option value="">Inherit from organization</option>}
            <Options options={ST_MODES} />
          </select>
        </StField>
        <IdleSetting
          label="Default idle policy"
          value={values.idle}
          onChange={(idle) => onChange({ idle })}
          inherit={project ? "Inherit from organization" : undefined}
          after={inherited(idleLabel(org.idle))}
        />
      </div>
      <p className="st-help">
        A spending limit pauses model work. Idle policies control workspace compute; app data and kept tester versions
        have separate costs.
      </p>
      {project && (
        <button type="button" className="st-reset" onClick={onInherit}>
          Use organization defaults for all
        </button>
      )}
    </>
  );
}
const toDefaults = (d: Partial<AgentDefaults>): Defaults => ({
  model: d.model ?? "",
  limit: d.limit ? String(d.limit) : "",
  mode: d.mode ?? "",
  idle: d.idle ?? "",
});

function OrgForm({
  children,
  readonly,
  onSubmit,
  section,
}: {
  children: React.ReactNode;
  readonly: boolean;
  onSubmit: () => void;
  section: string;
}) {
  return (
    <form
      id="st-form"
      data-scope="organization"
      data-section={section}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <fieldset disabled={readonly}>{children}</fieldset>
    </form>
  );
}
export function OrganizationGeneral({ org, formKey, onSaved, go }: SectionProps & { org: OrganizationSettings }) {
  const notify = useNotify();
  const form = useStForm(formKey, {
    name: org.name,
    slug: org.slug,
    color: org.color,
    icon: org.icon,
    image: org.image,
  });
  if (!form.values) return null;
  const v = form.values;
  const submit = () =>
    call("updateOrgSettings", {
      patch: { name: v.name.trim(), slug: v.slug, color: v.color, icon: v.icon, image: v.image },
      expectedRevision: org.revision,
    })
      .then(() => (form.saved(), onSaved()))
      .catch(saveError(notify));
  return (
    <>
      <OrgForm readonly={!org.isOwner} onSubmit={() => void submit()} section="general">
        <p className="st-intro">The home for shared projects, membership and billing.</p>
        <IdField
          kind="org"
          label="Logo and colour"
          value={{ color: v.color, icon: v.icon, image: v.image, name: v.name }}
          onChange={(next: Identity) =>
            form.update({ color: next.color as typeof v.color, icon: next.icon, image: next.image })
          }
        />
        <div className="st-form-grid">
          <StField label="Organization name">
            <input
              name="name"
              value={v.name}
              required
              maxLength={60}
              onChange={(e) => form.update({ name: e.target.value })}
            />
          </StField>
          <StField
            label="Organization URL"
            after={
              <small className="st-inherited-value">Lowercase letters, numbers and hyphens, 2 to 39 characters</small>
            }
          >
            <input
              name="slug"
              value={v.slug}
              required
              pattern="[a-z0-9][a-z0-9\-]{1,38}"
              maxLength={39}
              onChange={(e) => form.update({ slug: e.target.value })}
            />
          </StField>
        </div>
        <div className="st-related">
          <StRow
            title="Agent defaults"
            description="Choose the starting model, spending limit, work mode and idle policy."
            action={<StButton onClick={() => go("defaults")}>Edit defaults</StButton>}
          />
          <StRow
            title="Membership"
            description={`${org.members.length} members. Each project has its own access list.`}
            action={<StButton onClick={() => go("people")}>Manage members</StButton>}
          />
        </div>
        <p className="st-help">Organization administration never opens someone else’s private agent workspace.</p>
      </OrgForm>
      {!org.isOwner && (
        <p className="st-help">
          The organization owner can change these settings. You can override agent defaults in your projects.
        </p>
      )}
      <InfrastructureRow />
    </>
  );
}
export function OrganizationDefaults({ org, formKey, onSaved }: SectionProps & { org: OrganizationSettings }) {
  const notify = useNotify();
  const form = useStForm(formKey, toDefaults(org.defaults));
  if (!form.values) return null;
  const v = form.values;
  const submit = () =>
    call("updateOrgSettings", {
      patch: {
        defaults: {
          model: v.model,
          limit: Number(v.limit),
          mode: v.mode as AgentDefaults["mode"],
          idle: v.idle as AgentDefaults["idle"],
        },
      },
      expectedRevision: org.revision,
    })
      .then(() => (form.saved(), onSaved()))
      .catch(saveError(notify));
  return (
    <>
      <OrgForm readonly={!org.isOwner} onSubmit={() => void submit()} section="defaults">
        <DefaultsFields scope="organization" values={v} org={org.defaults} onChange={(patch) => form.update(patch)} />
      </OrgForm>
      {!org.isOwner && (
        <p className="st-help">
          The organization owner can change these settings. You can override agent defaults in your projects.
        </p>
      )}
    </>
  );
}
export function OrganizationModels({ org, formKey, onSaved }: SectionProps & { org: OrganizationSettings }) {
  const notify = useNotify();
  const form = useStForm(formKey, { models: org.models, modelBackup: org.modelBackup });
  if (!form.values) return null;
  const submit = () => {
    if (!org.isOwner) return;
    if (!allowedModelCount(form.values!.models).allowed)
      return notify("Allow at least one way to reach a model and one lab.", { tone: "warn" });
    return call("updateOrgSettings", { patch: form.values!, expectedRevision: org.revision })
      .then(() => (form.saved(), onSaved()))
      .catch(saveError(notify));
  };
  return (
    <OrgForm readonly={false} onSubmit={() => void submit()} section="models">
      <ModelPolicyFields
        policy={form.values.models}
        owner={org.isOwner}
        orgName={org.name}
        onChange={(next) => form.update({ models: next })}
      />
      <div className="st-related">
        <fieldset disabled={!org.isOwner}>
          <label className="cu-toggle">
            <span>
              <strong>When Veltic AI is degraded, continue on a backup model</strong>
              <small>Used only when every deployment of the selected model is unavailable.</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label="When Veltic AI is degraded, continue on a backup model"
              checked={form.values.modelBackup.enabled}
              onChange={(event) =>
                form.update({ modelBackup: { ...form.values!.modelBackup, enabled: event.target.checked } })
              }
            />
          </label>
          <fieldset disabled={!form.values.modelBackup.enabled}>
            <ModelField
              source="veltic"
              model={form.values.modelBackup.model}
              label="Backup model"
              allowedModels={FIREWORKS_BACKUP_MODELS.map((model) => model.id)}
              onChange={(_, model) => form.update({ modelBackup: { ...form.values!.modelBackup, model } })}
            />
          </fieldset>
        </fieldset>
        <p className="st-help">
          Prices per million tokens, input · output. Veltic AI charges for the model that answers. With backup off,
          agents wait for their selected model to recover.
          {!org.isOwner && " Only the organization owner can change the backup model."}
        </p>
      </div>
    </OrgForm>
  );
}
export function OrganizationCompute({ org, formKey, onSaved }: SectionProps & { org: OrganizationSettings }) {
  const notify = useNotify();
  const dialog = useDialog();
  const form = useStForm<{ allowed: ComputeKind[] }>(formKey, { allowed: org.compute.allowed });
  if (!form.values) return null;
  const submit = () => {
    if (!org.isOwner) return;
    if (!form.values!.allowed.length) return notify("Allow at least one place for agents to run.", { tone: "warn" });
    return call("updateOrgSettings", {
      patch: { compute: { allowed: form.values!.allowed } },
      expectedRevision: org.revision,
    })
      .then(() => (form.saved(), onSaved()))
      .catch(saveError(notify));
  };
  return (
    <OrgForm readonly={false} onSubmit={() => void submit()} section="compute">
      <ComputeFields
        allowed={form.values.allowed}
        owner={org.isOwner}
        orgName={org.name}
        onChange={(allowed) => form.update({ allowed })}
        onDetails={(id) => openTargetDetails(dialog, id)}
      />
    </OrgForm>
  );
}
export function OrganizationBilling({ org, formKey, onSaved }: SectionProps & { org: OrganizationSettings }) {
  const notify = useNotify();
  const usage = useUsage();
  const { me } = usePeople();
  const billing = org.billing;
  const form = useStForm(formKey, billing ? { billingEmail: billing.email } : undefined);
  if (!billing)
    return (
      <>
        <form id="st-form" data-scope="organization" data-section="billing" onSubmit={(e) => e.preventDefault()}>
          <fieldset>
            <p className="st-intro">Billing is managed by the organization Owner and Billing role.</p>
            <StRow
              title="Your usage"
              description="Your own workspaces, model usage and ongoing hosting estimates."
              action={<StButton onClick={usage}>View your usage</StButton>}
            />
          </fieldset>
        </form>
        <MemberSpend />
      </>
    );
  if (!form.values) return null;
  const v = form.values;
  const submit = () =>
    call("updateOrgSettings", {
      patch: { billingEmail: v.billingEmail.trim() },
      expectedRevision: org.revision,
    })
      .then(() => (form.saved(), onSaved()))
      .catch(saveError(notify));
  return (
    <>
      <OrgForm readonly={!org.isOwner && me?.role !== "billing"} onSubmit={() => void submit()} section="billing">
        <p className="st-intro">
          Organization billing information. Private agent names, conversations and activity stay with their owners.
        </p>
        <OrganizationUsageSummary />
        <StField label="Billing email">
          <input
            name="billingEmail"
            type="email"
            value={v.billingEmail}
            required
            maxLength={160}
            onChange={(e) => form.update({ billingEmail: e.target.value })}
          />
        </StField>
        <p className="st-help">Billing email is saved for invoices; email delivery and paid billing aren&apos;t connected.</p>
      </OrgForm>
      <MemberSpend />
    </>
  );
}

/* ---------- Project ---------- */
function ProjectForm({
  section,
  onSubmit,
  children,
}: {
  section: string;
  onSubmit: () => void;
  children: React.ReactNode;
}) {
  return (
    <form
      id="st-form"
      data-scope="project"
      data-section={section}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <fieldset>{children}</fieldset>
    </form>
  );
}
export function ProjectGeneral({
  project,
  formKey,
  onSaved,
  go,
  ruleCount,
}: SectionProps & { project: Project; ruleCount: number }) {
  const settings = useProjectSettings(project.id).data;
  const notify = useNotify();
  const configure = useConfigureApp();
  const connections = useConnections();
  const exportCode = useExportCode();
  const form = useStForm(
    formKey,
    settings
      ? {
          name: settings.name,
          description: settings.description,
          key: settings.key,
          color: settings.color,
          icon: settings.icon,
          image: settings.image,
        }
      : undefined,
  );
  if (!form.values || !settings) return null;
  const v = form.values;
  const key = v.key.toUpperCase() || settings.key;
  const submit = () =>
    call("updateProjectSettings", {
      projectId: project.id,
      patch: {
        name: v.name.trim(),
        description: v.description.trim(),
        key: v.key,
        color: v.color,
        icon: v.icon,
        image: v.image,
      },
      expectedRevision: settings.revision,
    })
      .then((next) => (form.saved({ ...v, key: next.key }), onSaved()))
      .catch(saveError(notify));
  return (
    <>
      <ProjectForm section="general" onSubmit={() => void submit()}>
        <p className="st-intro">Shared settings for {settings.name}. Your teammates see changes saved here.</p>
        <IdField
          value={{ color: v.color, icon: v.icon, image: v.image, name: v.name }}
          onChange={(next: Identity) =>
            form.update({ color: next.color as typeof v.color, icon: next.icon, image: next.image })
          }
        />
        <StField label="Project name">
          <input
            name="name"
            value={v.name}
            required
            maxLength={60}
            onChange={(e) => form.update({ name: e.target.value })}
          />
        </StField>
        <div className="st-form-grid">
          <StField label="Description">
            <input
              name="description"
              value={v.description}
              maxLength={200}
              onChange={(e) => form.update({ description: e.target.value })}
            />
          </StField>
          <StField
            label="Task prefix"
            after={
              <small className="st-inherited-value" id="st-key-help">
                New tasks are numbered {key}-1, {key}-2…
              </small>
            }
          >
            <input
              name="key"
              value={v.key}
              required
              pattern="[A-Za-z]{2,5}"
              maxLength={5}
              autoCapitalize="characters"
              aria-describedby="st-key-help"
              onChange={(e) => form.update({ key: e.target.value })}
            />
          </StField>
        </div>
        <div className="st-related">
          <StRow
            title="Instructions"
            description={`${ruleCount} shared rules that every agent in ${settings.name} receives.`}
            action={<StButton onClick={() => go("instructions")}>Edit instructions</StButton>}
          />
          <StRow
            title="Your app setup"
            description="Private services, startup commands and sample configuration."
            action={<StButton onClick={() => configure({ projectId: project.id })}>Configure app</StButton>}
          />
          <StRow
            title="Your connections"
            description="Your own Linear, Jira and Notion access in this project, private to you."
            action={<StButton onClick={() => connections(project.id)}>Manage connections</StButton>}
          />
          <StRow
            title="Published code"
            description="Download a published repository revision."
            action={<StButton onClick={() => exportCode({ projectId: project.id })}>Export code</StButton>}
          />
        </div>
      </ProjectForm>
      <InfrastructureRow projectId={project.id} />
      <DeleteProjectZone project={project} revision={settings.revision} />
    </>
  );
}
export function ProjectDefaults({ project, formKey, onSaved }: SectionProps & { project: Project }) {
  const settings = useProjectSettings(project.id).data;
  const notify = useNotify();
  const form = useStForm(formKey, settings ? toDefaults(settings.agentDefaults) : undefined);
  if (!form.values || !settings) return null;
  const v = form.values;
  const submit = () =>
    call("updateProjectSettings", {
      projectId: project.id,
      patch: {
        agentDefaults: {
          ...(v.model ? { model: v.model } : {}),
          ...(v.limit ? { limit: Number(v.limit) } : {}),
          ...(v.mode ? { mode: v.mode as AgentDefaults["mode"] } : {}),
          ...(v.idle ? { idle: v.idle as AgentDefaults["idle"] } : {}),
        },
      },
      expectedRevision: settings.revision,
    })
      .then(() => (form.saved(), onSaved()))
      .catch(saveError(notify));
  return (
    <>
      <ProjectForm section="defaults" onSubmit={() => void submit()}>
        <DefaultsFields
          scope="project"
          projectName={settings.name}
          values={v}
          org={settings.orgDefaults}
          onChange={(patch) => form.update(patch)}
          onInherit={() =>
            form.update({ model: "", limit: "", mode: "", idle: "" }, "Save to inherit organization defaults")
          }
        />
      </ProjectForm>
      <InfrastructureRow projectId={project.id} />
    </>
  );
}
export function ProjectSharing({ project, formKey, onSaved }: SectionProps & { project: Project }) {
  const settings = useProjectSettings(project.id).data;
  const notify = useNotify();
  const form = useStForm(formKey, settings ? { ...DEFAULT_PREVIEW, ...settings.previewDefaults } : undefined);
  if (!form.values || !settings) return null;
  const v = form.values;
  const submit = () =>
    call("updateProjectSettings", {
      projectId: project.id,
      patch: { previewDefaults: v },
      expectedRevision: settings.revision,
    })
      .then(() => (form.saved(), onSaved()))
      .catch(saveError(notify));
  return (
    <ProjectForm section="sharing" onSubmit={() => void submit()}>
      <p className="st-intro">
        Starting values for new app links in {settings.name}. Owners still choose the audience when sharing. Existing
        links keep their audience and expiry.
      </p>
      <StField label="Default preview audience">
        <select
          name="audience"
          value={v.audience}
          onChange={(e) => form.update({ audience: e.target.value as typeof v.audience })}
        >
          <Options options={{ project: "Project members", public: "Anyone with the link" }} />
        </select>
      </StField>
      <StField label="Default link expiry">
        <select
          name="expiry"
          value={v.expiry}
          onChange={(e) => form.update({ expiry: e.target.value as typeof v.expiry })}
        >
          <Options options={{ "24": "After 24 hours", "168": "After 7 days", "720": "After 30 days" }} />
        </select>
      </StField>
      <p className="st-help">
        Sharing an app grants access only to its declared app services. Repositories, private agents and terminals stay
        separate.
      </p>
    </ProjectForm>
  );
}
/* ---------- Repository ---------- */
export function RepositoryGeneral({ repoId, formKey, onSaved }: SectionProps & { repoId: string }) {
  const repo = useRepoSettings(repoId).data;
  const notify = useNotify();
  const exportCode = useExportCode();
  const form = useStForm(formKey, repo ? { name: repo.name, description: repo.description } : undefined);
  if (!form.values || !repo) return null;
  const v = form.values;
  const submit = () =>
    renameRepo({
      repoId,
      name: v.name.trim(),
      description: v.description.trim(),
      expectedRevision: repo.revision,
    })
      .then(() => (form.saved(), onSaved()))
      .catch(saveError(notify));
  return (
    <form
      id="st-form"
      data-scope="repository"
      data-section="general"
      onSubmit={(e) => (e.preventDefault(), void submit())}
    >
      <fieldset>
        <p className="st-intro">
          Shared repository metadata. Published branch: <code>{repo.branch}</code>.
        </p>
        <StField label="Repository name">
          <input
            name="name"
            value={v.name}
            required
            pattern="[a-zA-Z0-9_.\-]+"
            maxLength={60}
            onChange={(e) => form.update({ name: e.target.value })}
          />
        </StField>
        <StField label="Description">
          <input
            name="description"
            value={v.description}
            maxLength={200}
            onChange={(e) => form.update({ description: e.target.value })}
          />
        </StField>
        <StRow
          title="Source archive"
          description={
            <>
              Published revision <CommitSha sha={repo.sha} />.
            </>
          }
          action={<StButton onClick={() => exportCode({ repoId })}>Export code</StButton>}
        />
      </fieldset>
    </form>
  );
}
export function RepositoryRuntime({ repoId }: { repoId: string }) {
  const repo = useRepoSettings(repoId).data;
  const configure = useConfigureApp();
  if (!repo) return null;
  return (
    <form id="st-form" data-scope="repository" data-section="runtime" onSubmit={(e) => e.preventDefault()}>
      <fieldset>
        <p className="st-intro">App setup is private to you. It applies to your services for {repo.name}.</p>
        <StRow
          title="Services and configuration"
          description="Inspect frontend/API startup commands, sample secrets and database setup."
          action={<StButton onClick={() => configure({ repoId })}>Configure app</StButton>}
        />
        <p className="st-help">
          Shared repository files are published explicitly through review. Changing your app setup does not change a
          teammate’s running services.
        </p>
      </fieldset>
    </form>
  );
}
export function RepositorySync({ repoId }: { repoId: string }) {
  const repo = useRepoSettings(repoId).data;
  const sync = useGithubSync();
  if (!repo) return null;
  return (
    <form id="st-form" data-scope="repository" data-section="sync" onSubmit={(e) => e.preventDefault()}>
      <fieldset>
        <p className="st-intro">
          Veltic hosts the authoritative repository. GitHub import and sync are optional for this repository.
        </p>
        <StRow
          title="GitHub connection"
          description={repo.github ?? "No GitHub account connected for this repository."}
          action={
            <StButton onClick={() => sync(repoId)}>{repo.github ? "Manage GitHub sync" : "Connect GitHub"}</StButton>
          }
        />
        <p className="st-help">
          Only explicitly published branches are synchronized. Private working branches stay in Veltic.
        </p>
        {repo.github && <ReviewMirrorSettings repoId={repoId} />}
      </fieldset>
    </form>
  );
}

/* ---------- Private agent ---------- */
export function AgentGeneral({ agentId, formKey, onSaved }: SectionProps & { agentId: string }) {
  const agent = useAgentSettings(agentId).data;
  const notify = useNotify();
  const idle = useIdlePolicy();
  const placeholder = usePlaceholder();
  const form = useStForm(
    formKey,
    agent ? { name: agent.name, model: agent.model, limit: String(agent.limit), mode: agent.mode } : undefined,
  );
  if (!form.values || !agent) return null;
  const v = form.values;
  const d = agent.projectDefaults;
  const submit = () => {
    if (!agent.sourceModels.includes(v.model))
      return notify("Choose a model supported by this AI source.", { tone: "warn" });
    return call("updateAgentSettings", {
      workspaceId: agentId,
      patch: { name: v.name.trim(), model: v.model, limit: Number(v.limit), mode: v.mode as AgentDefaults["mode"] },
      expectedRevision: agent.revision,
    })
      .then(() => (form.saved(), onSaved()))
      .catch(saveError(notify));
  };
  const models = agent.sourceModels.length < 6 ? null : agent.sourceModels;
  return (
    <>
      <form
        id="st-form"
        data-scope="agent"
        data-section="general"
        onSubmit={(e) => (e.preventDefault(), void submit())}
      >
        <fieldset>
          <p className="st-intro">
            Private to you. Model and work-mode changes apply to future instructions; the current operation and running
            app stay in place.
          </p>
          <StField label="Agent name">
            <input
              name="name"
              value={v.name}
              required
              maxLength={70}
              onChange={(e) => form.update({ name: e.target.value })}
            />
          </StField>
          <div className="st-form-grid">
            <StField label="Model">
              <select name="model" value={v.model} onChange={(e) => form.update({ model: e.target.value })}>
                {models ? (
                  <ModelOptions models={models} />
                ) : (
                  agent.sourceModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))
                )}
              </select>
            </StField>
            <StField label="Spending limit">
              <LimitInput value={v.limit} onChange={(limit) => form.update({ limit })} max={1000} />
            </StField>
            <StField label="Work mode">
              <select
                name="mode"
                value={v.mode}
                onChange={(e) => form.update({ mode: e.target.value as AgentDefaults["mode"] })}
              >
                <Options options={ST_MODES} />
              </select>
            </StField>
          </div>
          <p className="st-help">
            Project defaults: {d.model}, {money(d.limit)}, {ST_MODES[d.mode]}. This workspace has its own saved values.
          </p>
          <button
            type="button"
            className="st-reset"
            onClick={() => {
              const model = agent.sourceModels.includes(d.model) ? d.model : v.model;
              form.update({ model, limit: String(d.limit), mode: d.mode }, "Save to apply current defaults");
            }}
          >
            Use current project model, limit and mode
          </button>
          <div className="st-related">
            <StRow
              title="Runtime"
              description="App services, retained data and idle behavior."
              action={<StButton onClick={() => idle(agentId)}>Idle policy</StButton>}
            />
          </div>
          <StRow
            title="AI access"
            description="Use a signed-in coding tool, your API account or Veltic AI."
            action={<StButton onClick={() => placeholder("AI access & billing")}>AI access & billing</StButton>}
          />
          <StRow
            title="Continuity"
            description="Catch up on this workspace and keep private project decisions."
            action={<StButton onClick={() => placeholder("Catch up")}>Catch up</StButton>}
          />
        </fieldset>
      </form>
      <SandboxRuntime workspaceId={agentId} />
      <InfrastructureRow agentId={agentId} />
    </>
  );
}
export function AgentContext({
  agentId,
  formKey,
  onSaved,
  edit,
}: SectionProps & { agentId: string; edit: (scope: SettingsScope, id: string, section: string) => void }) {
  const agent = useAgentSettings(agentId).data;
  const notify = useNotify();
  const effective = useEffectiveInstructions();
  const placeholder = usePlaceholder();
  const form = useStForm(formKey, agent ? { instructions: agent.instructions } : undefined);
  if (!form.values || !agent) return null;
  const submit = () =>
    call("updateAgentSettings", {
      workspaceId: agentId,
      patch: { instructions: form.values!.instructions.trim() },
      expectedRevision: agent.revision,
    })
      .then(() => (form.saved(), onSaved()))
      .catch(saveError(notify));
  return (
    <form id="st-form" data-scope="agent" data-section="context" onSubmit={(e) => (e.preventDefault(), void submit())}>
      <fieldset>
        <p className="st-intro">Private instructions for {agent.name}. They are captured with your next instruction.</p>
        <StField label="Personal instructions">
          <textarea
            name="instructions"
            rows={5}
            maxLength={3000}
            value={form.values.instructions}
            onChange={(e) => form.update({ instructions: e.target.value })}
          />
        </StField>
        <StRow
          title="References and attachments"
          description="Choose files, screenshots and notes to include as context."
          action={<StButton onClick={() => placeholder("Context and checkpoints")}>Manage context</StButton>}
        />
        <StRow
          title="Effective instructions"
          description="Everything this agent receives, from your organization down to these lines, and what wins."
          action={<StButton onClick={() => effective(agentId, agent.name, edit)}>View instructions</StButton>}
        />
        <p className="st-help">
          Project instructions are shared. These instructions, attachments and the agent conversation are visible only
          to you.
        </p>
        <IntegrationTools workspaceId={agentId} projectId={agent.projectId} />
        <StRow
          title="Delegation & context"
          description="Model handoffs, context limits and cost examples."
          action={<StButton onClick={() => placeholder("Delegation & context")}>Explore delegation</StButton>}
        />
      </fieldset>
    </form>
  );
}
export function AgentRuntime({ agentId, formKey, onSaved }: SectionProps & { agentId: string }) {
  const agent = useAgentSettings(agentId).data;
  const policy = useIdlePolicyState(agentId).data;
  const notify = useNotify();
  const idle = useIdlePolicy();
  const configure = useConfigureApp();
  const form = useStForm(formKey, policy ? { idle: policy.policy } : undefined);
  if (!form.values || !agent || !policy) return null;
  const submit = () =>
    setIdlePolicy({ workspaceId: agentId, policy: form.values!.idle, expectedRevision: policy.policyRevision })
      .then(() => (form.saved(), onSaved()))
      .catch(saveError(notify));
  return (
    <>
      <form
        id="st-form"
        data-scope="agent"
        data-section="runtime"
        onSubmit={(e) => (e.preventDefault(), void submit())}
      >
        <fieldset>
          <p className="st-intro">Control what keeps running when agent work pauses.</p>
          <IdleSetting
            value={form.values.idle}
            onChange={(next) => form.update({ idle: next })}
            runningHourly={policy.runningHourly}
          />
          <p className="st-help">
            Working or starting agents prevent idle shutdown. Stopped compute retains files and app data. Live links go
            offline; kept tester versions have separate hosting.
          </p>
          <div className="st-related">
            <StRow
              title="Compute and storage"
              description="Inspect estimates and try the idle timeout."
              action={<StButton onClick={() => idle(agentId)}>Idle policy</StButton>}
            />
            <StRow
              title="App services"
              description="Your repository setup, commands and sample configuration."
              action={<StButton onClick={() => configure({ projectId: agent.projectId })}>Configure app</StButton>}
            />
          </div>
        </fieldset>
      </form>
      <SandboxRuntime workspaceId={agentId} />
      <InfrastructureRow agentId={agentId} />
    </>
  );
}

/* ---------- Personal profile ---------- */
export function Profile({ formKey, onSaved }: SectionProps) {
  const { me } = usePeople();
  const notify = useNotify();
  const usage = useUsage();
  const form = useStForm(formKey, me ? { name: me.name } : undefined);
  if (!form.values || !me) return null;
  const submit = () =>
    call("updateProfile", { name: form.values!.name.trim() })
      .then(() => (form.saved(), onSaved()))
      .catch(saveError(notify));
  return (
    <form
      id="st-form"
      data-scope="personal"
      data-section="general"
      onSubmit={(e) => (e.preventDefault(), void submit())}
    >
      <fieldset>
        <p className="st-intro">Your identity is separate from the organization and its settings.</p>
        <StField label="Display name">
          <input
            name="name"
            value={form.values.name}
            required
            maxLength={60}
            onChange={(e) => form.update({ name: e.target.value })}
          />
        </StField>
        <StField label="Email">
          <input type="email" value={me.email} readOnly />
        </StField>
        <p className="st-help">Sign in with your password or an emailed link or code.</p>
        <SpendNotice />
        <StRow
          title="Your usage"
          description="Only your model usage, workspaces and hosting estimates."
          action={<StButton onClick={usage}>View your usage</StButton>}
        />
      </fieldset>
    </form>
  );
}
export const clearStatus = () => setStatus("");
export { openSettingsAt, useOrg };
