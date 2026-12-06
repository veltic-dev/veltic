import { z } from "zod";
import { id, revision } from "../domain/common.ts";
import { hostName, hostView, pairingView } from "../domain/host-settings.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

export const hostContracts = {
  // Hosted Host
  hostConnection: query({
    name: "hosts.connection",
    path: "/hosts/connection",
    summary: "Device availability and server address for this instance",
    scope: "account",
    input: z.object({}),
    output: z.object({ enabled: z.boolean(), serverAddress: z.string() }),
  }),
  createHostPairing: mutation({
    name: "hosts.createPairing",
    path: "/hosts/pairings",
    summary: "Create a single-use code to pair your own device",
    scope: "account",
    input: z.object({ idempotencyKey }),
    output: pairingView,
  }),
  listHosts: query({
    name: "hosts.list",
    path: "/hosts",
    summary: "Your own Veltic Host devices and the workspaces placed there",
    scope: "account",
    input: z.object({}),
    output: z.array(hostView),
  }),
  renameHost: mutation({
    name: "hosts.rename",
    path: "/hosts/:hostId/name",
    summary: "Rename your device",
    scope: "owner",
    input: z.object({ hostId: id, name: hostName, expectedRevision: revision, idempotencyKey }),
    output: hostView,
  }),
  pauseHost: mutation({
    name: "hosts.pause",
    path: "/hosts/:hostId/pause",
    summary: "Pause hosting on your connected device",
    scope: "owner",
    input: z.object({ hostId: id, expectedRevision: revision, idempotencyKey }),
    output: hostView,
  }),
  resumeHost: mutation({
    name: "hosts.resume",
    path: "/hosts/:hostId/resume",
    summary: "Resume hosting on your connected device",
    scope: "owner",
    input: z.object({ hostId: id, expectedRevision: revision, idempotencyKey }),
    output: hostView,
  }),
  removeHost: mutation({
    name: "hosts.remove",
    path: "/hosts/:hostId/remove",
    summary: "Revoke your device, retaining its workspace folders",
    scope: "owner",
    input: z.object({ hostId: id, expectedRevision: revision, idempotencyKey }),
    output: hostView,
  }),
};
