/* Choices offered when starting or configuring an agent. Generated from mockups-mvp/settings.js
   and lifecycle.js. */
export const WORK_MODES: Record<string, string> = {
  build: "Build",
  plan: "Plan",
  discuss: "Discuss",
};

export const IDLE_POLICIES: Record<string, string> = {
  "15": "Stop after 15 minutes idle",
  "30": "Stop after 30 minutes idle",
  "60": "Stop after 1 hour idle",
  "120": "Stop after 2 hours idle",
  "240": "Stop after 4 hours idle",
  "480": "Stop after 8 hours idle",
  keep: "Keep running",
};

/* Spending limits in dollars; reaching one pauses model work. */
export const LIMIT_OPTIONS = [2, 5, 10, 20, 50];
