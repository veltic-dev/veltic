import axios from "axios";
import got from "got";
import { discovery } from "./lib/discovery.mjs";

const HACKER_NEWS = "https://hn.algolia.com/api/v1/search";
const reddit = new URL("https://www.reddit.com/r/programming.json");
const bluesky = "https://public.api.bsky.app";

export async function loadFeed() {
  const news = await fetch(HACKER_NEWS);
  const posts = await fetch(reddit);
  const feed = await fetch(new URL("/xrpc/app.bsky.feed.getFeed", bluesky));
  return [news, posts, feed, await discovery()];
}

const github = axios.create({ baseURL: "https://api.github.com" });
const socialOptions = { prefixUrl: "https://bsky.social/xrpc" };
const social = got.extend(socialOptions);
export { github, social };
