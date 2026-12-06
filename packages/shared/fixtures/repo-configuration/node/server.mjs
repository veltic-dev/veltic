const clientKey = process.env.OPENROUTER_API_KEY;
const searchKey = process.env["BRAVE_API_KEY"];
const label = process.env.FEATURE_LABEL ?? "demo";
const cacheUrl = process.env.CACHE_URL || "memory://";
const port = process.env.PORT || 3000;
const environment = process.env.NODE_ENV;
// process.env.NOT_A_KEY is an example in a comment.
const example = 'process.env.ALSO_NOT_A_KEY';
export const configuration = { clientKey, searchKey, label, cacheUrl, port, environment, example };
