import { getHostHub } from "./hosts/hub.ts";

export const workspaceStartContext = () => ({
  hostState: (id: string) => {
    const hub = getHostHub();
    return { online: hub?.online(id) ?? false, paused: hub?.state(id)?.paused ?? false };
  },
});
