import type { Repository } from "@veltic/shared";

export const syncLabel = (r: Repository) =>
  ({
    none: "GitHub not connected",
    synced: "Up to date",
    ahead: `${r.ahead} commits to sync`,
    syncing: "Syncing…",
    conflict: "Remote has changes",
  })[r.sync] ?? "Not connected";
export const syncState = (r: Repository) =>
  ({ none: "", synced: "running", ahead: "waiting", syncing: "starting", conflict: "conflict" })[r.sync] ?? "";
