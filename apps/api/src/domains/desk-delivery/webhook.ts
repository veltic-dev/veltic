import { createHmac } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import { publicAddress as isPublicWebhookAddress } from "@veltic/shared/public-address";
import { VelticError } from "@veltic/shared";
import { deskWebhookUrl } from "../../../../../packages/shared/src/domain/desk-delivery.ts";
import type { DeskDeliveryPayload } from "@veltic/shared";

// Notifications uses the same minimal public shape shown in the Payload disclosure.
export function deskNotificationMessage(payload: DeskDeliveryPayload, sentAt: Date) {
  return {
    type: (
      {
        answers: "agent.question",
        blockers: "agent.blocked",
        reviews: "review.requested",
        completion: "agent.completed",
        finding: "desk.finding",
        brief: "desk.brief",
      } as const
    )[payload.kind ?? "finding"],
    desk: payload.deskName,
    product: payload.product,
    title: payload.title,
    severity: ({ p0: "urgent", p1: "high", p2: "medium", p3: "low" } as const)[payload.severity],
    url: new URL(payload.link, process.env.WEB_ORIGIN ?? "http://localhost:5180").href,
    sentAt: sentAt.toISOString(),
  };
}

export interface DeskWebhookRequest {
  url: string;
  body: string;
  headers: Record<string, string>;
}
export type DeskWebhookClient = (input: DeskWebhookRequest) => Promise<{ status: number }>;

export function deskWebhookKey(channelId: string) {
  const secret =
    process.env.DESK_WEBHOOK_SECRET ?? (process.env.MODEL_MODE !== "live" ? "veltic-mock-desk-webhook-secret-v1" : "");
  if (secret.length < 32)
    throw new VelticError(
      "BAD_REQUEST",
      "Configure DESK_WEBHOOK_SECRET with at least 32 characters before enabling webhooks.",
    );
  return createHmac("sha256", secret).update(`desk-channel:${channelId}`).digest("hex");
}
export const signDeskWebhook = (channelId: string, body: string) =>
  `sha256=${createHmac("sha256", deskWebhookKey(channelId)).update(body).digest("hex")}`;

export { publicAddress as isPublicWebhookAddress } from "@veltic/shared/public-address";

export async function publicWebhookTarget(
  value: string,
  resolve: (hostname: string) => Promise<Array<{ address: string; family: number }>> = (hostname) =>
    lookup(hostname, { all: true }),
) {
  const url = new URL(deskWebhookUrl.parse(value));
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await resolve(hostname);
  if (!addresses.length || addresses.some((target) => !isPublicWebhookAddress(target.address)))
    throw new Error("Webhook URL must resolve only to public internet addresses.");
  return { url, target: addresses[0]! };
}

export const liveDeskWebhook: DeskWebhookClient = async (input) => {
  const { url, target } = await publicWebhookTarget(input.url);
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "POST",
        family: target.family,
        timeout: 10_000,
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(input.body).toString(),
          ...input.headers,
        },
        // Pin the validated address; a DNS change cannot redirect this request internally.
        lookup: (_hostname, _options, callback) => callback(null, target.address, target.family),
      },
      (response) => {
        response.destroy();
        resolve({ status: response.statusCode ?? 0 });
      },
    );
    req.on("timeout", () => req.destroy(new Error("Webhook request timed out.")));
    req.on("error", reject);
    req.end(input.body);
  });
};
export const mockDeskWebhook: DeskWebhookClient = async () => ({ status: 204 });
