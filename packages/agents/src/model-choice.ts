import { availableProviderKeys, type Executor } from "@veltic/db";
import { agentModel, COMPANIES, SOURCES, VelticError, type AuthContext } from "@veltic/shared";

export async function requireAgentModel(db: Executor, ctx: AuthContext, source: string, model: string) {
  const spec = SOURCES[source];
  if (!spec || spec.kind === "tool") return;
  const live = process.env.MODEL_MODE === "live";
  const selected = agentModel(source, model);
  if (!selected && (spec.kind === "api" || live))
    throw new VelticError("BAD_REQUEST", `${model} is not available through ${spec.name}. Choose another model.`);
  if (!selected || (selected.provider === "fireworks" && (!live || process.env.FIREWORKS_API_KEY))) return;
  const available = await availableProviderKeys(db, { accountId: ctx.accountId, ownerUserId: ctx.userId });
  if (available.includes(selected.provider)) return;
  if (selected.provider === "fireworks")
    throw new VelticError(
      "BAD_REQUEST",
      "Veltic AI needs a Fireworks key on this server. Choose a model from a key you added, or an official CLI such as Claude Code.",
    );
  throw new VelticError(
    "BAD_REQUEST",
    `Add your ${COMPANIES[selected.provider]?.name ?? selected.provider} key in Personal → API keys`,
  );
}
