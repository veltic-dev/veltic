import { DIGG_API as endpoint } from "./endpoints.mjs";

export async function discovery() {
  return fetch(endpoint);
}

export async function search() {
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  return fetch(url.href);
}

export async function latest() {
  return fetch("https://hn.algolia.com/api/v1/search_by_date");
}

// Documentation: fetch("https://documentation.invalid/api").
/* const example = await fetch("https://comment.invalid/api"); */
const instructions = 'Use fetch("https://quoted.invalid/api") to read the documentation.';
export { instructions };
