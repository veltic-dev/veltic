/* What the core seed hands each area's seed: the demo account and lookups from the
   mockups' slugs and keys (mockups-mvp/data.js) to the generated ids. */
export interface World {
  accountId: string;
  foreignAccountId: string;
  userId: (mockupUser: string) => string;
  project: (slug: string) => string;
  projectIds: Map<string, string>;
  repoIds: Map<string, string>;
  taskIds: Map<string, string>;
  workspaceIds: Map<string, string>;
}
