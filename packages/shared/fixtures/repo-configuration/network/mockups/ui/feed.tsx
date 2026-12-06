const PROFILE = "https://x.com/siftly";
const website = new URL("https://www.siftly.invalid");
export function Feed() {
  return <nav><a href={PROFILE}>Siftly</a><a href="https://bsky.app/profile/siftly">Bluesky</a><a href={website.href}>Website</a></nav>;
}
