import { z } from "zod";

/* A developer's personal preferences in this account, stored as one revisioned document
   (user_prefs.prefs). Keys follow the mockups (appearance.js, customise.js, today.js,
   providers.js); areas may add keys, and patches replace whole top-level keys. */
export const appearancePrefs = z
  .object({
    theme: z.string(),
    accent: z.string(),
    custom: z.string(),
    contrast: z.string(),
    density: z.string(),
    surface: z.string(),
    font: z.string(),
    codeFont: z.string(),
    radius: z.string(),
    scale: z.string(),
    tint: z.boolean(),
    codeSize: z.string(),
    reduceMotion: z.boolean(),
  })
  .partial();
export const layoutPrefs = z
  .object({
    /* Where Veltic opens: "home", "last" (lastProject) or "agents". */
    open: z.string(),
    sidebarPins: z.boolean(),
    /* Home sections hidden ("ask", "today", "resume") and sidebar items hidden ("agents",
       "companion", "repositories"). */
    hidden: z.array(z.string()),
    /* Home sections in your order ("ask", "needs", "today", "resume"); Your projects stays last. */
    home: z.array(z.string()),
    side: z.array(z.string()),
    keys: z.string(),
  })
  .partial();
export const notificationPrefs = z
  .object({
    answers: z.boolean(),
    blockers: z.boolean(),
    reviews: z.boolean(),
    completion: z.boolean(),
    privatePreview: z.boolean(),
    quiet: z.boolean(),
    from: z.string(),
    until: z.string(),
    brief: z.string(),
    recap: z.string(),
  })
  .partial();
export const prefs = z.looseObject({
  appearance: appearancePrefs.optional(),
  layout: layoutPrefs.optional(),
  notifications: notificationPrefs.optional(),
  /* Projects pinned to Today, by id. */
  today: z.array(z.string()).optional(),
  lastProject: z.string().optional(),
  /* Personal AI connections by source id, and the default model choice for new agents. */
  aiConnections: z.record(z.string(), z.unknown()).optional(),
  aiDefault: z.object({ source: z.string(), model: z.string() }).nullable().optional(),
  /* Saved questions shown at the top of ⌘K under "Your commands". */
  commands: z.array(z.object({ id: z.string(), name: z.string(), q: z.string() })).optional(),
  /* Make it yours: recent changes to this document's settings, newest first, with undo. */
  history: z.array(z.record(z.string(), z.unknown())).optional(),
  /* Your execution target for new agents, by project id ("managed" or a target id). */
  targetDefaults: z.record(z.string(), z.string()).optional(),
});
export type Prefs = z.infer<typeof prefs>;
