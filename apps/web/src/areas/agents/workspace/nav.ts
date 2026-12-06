/* What dialogs opened from a workspace can ask the workspace screen to do: switch the visible
   panel, or open another of its dialogs. The workspace screen provides it. */
export type WorkspacePanel = "conversation" | "preview" | "files" | "changes" | "terminals";
export interface WorkspaceNav {
  show: (panel: WorkspacePanel) => void;
  usage: () => void;
  checks: () => void;
  history: () => void;
  aiAccess: () => void;
  startWorkspace: () => void;
  reconnect: () => void;
  recover: () => void;
}
