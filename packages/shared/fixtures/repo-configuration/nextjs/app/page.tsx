const database = process.env.DATABASE_URL;
const publicUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const feedToken = process.env.X_BEARER_TOKEN ?? "";
export default function Page() {
  return <main data-connected={Boolean(database && publicUrl)} data-feed={Boolean(feedToken)}>Projects</main>;
}
