type Environment = { DB: { prepare(sql: string): unknown } };
export function onRequest(context: { env: Environment }) {
  return context.env.DB.prepare("SELECT 1");
}
