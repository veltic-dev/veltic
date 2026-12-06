import { deviceAuthContracts, deviceAuthError } from "@veltic/shared";
import type { FastifyInstance } from "fastify";
import type { Auth } from "./auth.ts";
import type { ApiConfig } from "./env.ts";
import { forwardAuth } from "./domains/signin.ts";

export function registerDeviceRoutes(app: FastifyInstance, auth: Auth, config: ApiConfig) {
  for (const contract of Object.values(deviceAuthContracts))
    app.route({
      method: contract.method,
      url: contract.path,
      schema: {
        operationId: contract.name,
        summary:
          contract.name === "device.code"
            ? "Request a code for Veltic on a phone"
            : contract.name === "device.session"
              ? "Use the approved phone web session as an httpOnly cookie"
              : "Poll for the approved database session token",
        tags: ["device"],
        security: [],
        body: contract.input,
        response: { 200: contract.output, 400: deviceAuthError },
      },
      handler: (request, reply) => forwardAuth(auth, config, request, reply),
    });
}
