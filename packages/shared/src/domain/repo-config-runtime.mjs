const VARIABLE = "[A-Z_][A-Z0-9_]{0,127}";
const PLATFORM_NAMES = new Set([
  "NODE_ENV",
  "PORT",
  "HOST",
  "HOSTNAME",
  "CI",
  "HOME",
  "USER",
  "USERNAME",
  "LOGNAME",
  "SHELL",
  "PATH",
  "PWD",
  "OLDPWD",
  "TMP",
  "TEMP",
  "TMPDIR",
  "TERM",
  "LANG",
  "LANGUAGE",
  "TZ",
  "SHLVL",
  "DISPLAY",
  "COLORTERM",
  "_",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "NODE_OPTIONS",
  "NODE_PATH",
  "INIT_CWD",
  "EDITOR",
  "VISUAL",
  "NEXT_RUNTIME",
  "VERCEL",
  "VERCEL_ENV",
  "VERCEL_URL",
  "VERCEL_REGION",
  "CF_PAGES",
  "CF_PAGES_URL",
  "CF_PAGES_BRANCH",
  "CF_PAGES_COMMIT_SHA",
  "NETLIFY",
  "CONTEXT",
  "DEPLOY_URL",
  "URL",
  "GITHUB_WORKSPACE",
  "GITHUB_REPOSITORY",
  "GITHUB_REF",
  "GITHUB_SHA",
  "GITHUB_EVENT_NAME",
  "GITHUB_EVENT_PATH",
  "GITHUB_RUN_ID",
  "GITHUB_RUN_NUMBER",
  "GITHUB_SERVER_URL",
  "GITHUB_API_URL",
]);
const TEMPLATE_NAMES = new Set([
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.local.example",
  ".dev.vars.example",
  "example.env",
]);
const BINDING_NOTE = "Cloudflare binding; local development uses wrangler's local database, no key needed";
const basename = (path) => path.split("/").at(-1) ?? "";
const composeFile = (path) => /^(?:docker-)?compose(?:[.-][\w-]+)?\.ya?ml$/i.test(basename(path));
const readmeFile = (path) =>
  /^readme(?:\.[\w-]+)?\.(?:md|mdx|rst|txt)$/i.test(basename(path)) || /^readme$/i.test(basename(path));
const sourceFile = (path) => /\.(?:[cm]?[jt]sx?|py|rs|go|vue|svelte|astro)$/.test(path);
const platformName = (name) =>
  PLATFORM_NAMES.has(name) || /^(?:npm_|NPM_|LC_|GITHUB_ACTION|RUNNER_|VERCEL_GIT_)/.test(name);

export function isRepoConfigurationFile(path) {
  const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "");
  if (normalized.startsWith("/") || normalized.split("/").includes("..")) return false;
  if (
    /(?:^|\/)(?:node_modules|\.git|\.next|\.nuxt|\.svelte-kit|\.turbo|dist|build|coverage|vendor|target|venv|\.venv|__pycache__)(?:\/|$)/.test(
      normalized,
    )
  )
    return false;
  if (/(?:^|\/)(?:__tests__|__fixtures__|fixtures|tests?)(?:\/|$)|\.(?:test|spec)\.[^.]+$/.test(normalized))
    return false;
  return (
    basename(normalized) === ".gitignore" ||
    TEMPLATE_NAMES.has(basename(normalized)) ||
    readmeFile(normalized) ||
    composeFile(normalized) ||
    basename(normalized) === "wrangler.toml" ||
    sourceFile(normalized)
  );
}

function sourcePosition(text, index) {
  return text.slice(0, index).split("\n").length;
}

function codeMask(text, path) {
  const chars = text.split("");
  const python = path.endsWith(".py");
  const rust = path.endsWith(".rs");
  const mask = (start, end) => {
    for (let pos = start; pos < Math.min(end, text.length); pos++) if (text[pos] !== "\n") chars[pos] = " ";
  };
  const scanString = (start) => {
    const quote = text[start];
    const delimiter = python && text.slice(start, start + 3) === quote.repeat(3) ? quote.repeat(3) : quote;
    const interpolation =
      quote === "`" && !path.endsWith(".go")
        ? "${"
        : python && /(?:^|\W)[fF][rR]?$/.test(text.slice(Math.max(0, start - 3), start))
          ? "{"
          : undefined;
    let index = start + delimiter.length;
    mask(start, index);
    while (index < text.length) {
      if (text.slice(index, index + delimiter.length) === delimiter) {
        mask(index, index + delimiter.length);
        return index + delimiter.length;
      }
      if (text[index] === "\\") {
        mask(index, index + 2);
        index += 2;
      } else if (interpolation && text.slice(index, index + interpolation.length) === interpolation) {
        if (python && text[index + 1] === "{") {
          mask(index, index + 2);
          index += 2;
          continue;
        }
        mask(index, index + interpolation.length);
        index = scanCode(index + interpolation.length, true);
      } else {
        mask(index, index + 1);
        index++;
      }
    }
    return index;
  };
  const scanCode = (start, interpolation = false) => {
    let index = start;
    let depth = 0;
    while (index < text.length) {
      if (interpolation && text[index] === "}" && depth === 0) {
        mask(index, index + 1);
        return index + 1;
      }
      if ((python && text[index] === "#") || (!python && text.slice(index, index + 2) === "//")) {
        const end = text.indexOf("\n", index);
        const next = end < 0 ? text.length : end;
        mask(index, next);
        index = next;
      } else if (!python && text.slice(index, index + 2) === "/*") {
        const end = text.indexOf("*/", index + 2);
        const next = end < 0 ? text.length : end + 2;
        mask(index, next);
        index = next;
      } else if (text[index] === '"' || text[index] === "'" || text[index] === "`") {
        const lifetime = rust && /^'[a-zA-Z_]\w*/.exec(text.slice(index));
        if (lifetime && text[index + lifetime[0].length] !== "'") index += lifetime[0].length;
        else index = scanString(index);
      } else {
        if (interpolation && text[index] === "{") depth++;
        if (interpolation && text[index] === "}") depth--;
        index++;
      }
    }
    return index;
  };
  scanCode(0);
  return chars.join("");
}

function hasFallback(text, match) {
  const suffix = text.slice(match.index + match[0].length, match.index + match[0].length + 400);
  if (/^(?:\s*\)|\s*\.\s*(?:trim|toString)\(\s*\))*\s*(?:\?\?|\|\||\bor\b)/.test(suffix)) return true;
  if (/^\s*\.\s*(?:ok|unwrap_or|unwrap_or_else|unwrap_or_default)\s*\(/.test(suffix)) return true;
  const before = text.slice(Math.max(0, match.index - 150), match.index);
  if (/\b(?:cmp\.Or|coalesce)\(\s*$/.test(before)) return true;
  const assigned = /(?:^|\n)\s*(?:(?:const|let|var)\s+)?([a-zA-Z_]\w*)\s*(?::=|=)\s*$/.exec(before)?.[1];
  if (!assigned) return false;
  const escaped = assigned.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `^\\s*[;\\n]\\s*(?:if\\s*\\(?\\s*(?:!\\s*${escaped}|not\\s+${escaped}|${escaped}\\s*==\\s*["']["'])\\s*\\)?\\s*[:{]\\s*${escaped}\\s*=\\s*[^\\s}]+)`,
  ).test(suffix);
}

function sourceReferences(path, text, add) {
  const mask = codeMask(text, path);
  const patterns = [
    new RegExp(
      `(?:process\\s*\\.\\s*env|import\\s*\\.\\s*meta\\s*\\.\\s*env)\\s*(?:\\.\\s*(${VARIABLE})|\\[\\s*["'](${VARIABLE})["']\\s*\\])`,
      "g",
    ),
    new RegExp(`Deno\\s*\\.\\s*env\\s*\\.\\s*get\\s*\\(\\s*["'](${VARIABLE})["']\\s*\\)`, "g"),
    new RegExp(`os\\s*\\.\\s*environ\\s*\\[\\s*["'](${VARIABLE})["']\\s*\\]`, "g"),
    new RegExp(
      `os\\s*\\.\\s*(?:getenv|environ\\s*\\.\\s*get)\\s*\\(\\s*["'](${VARIABLE})["']\\s*(,\\s*[^)]+)?\\)`,
      "g",
    ),
    new RegExp(`(?:std\\s*::\\s*)?env\\s*::\\s*var\\s*\\(\\s*["'](${VARIABLE})["']\\s*\\)`, "g"),
    new RegExp(`os\\s*\\.\\s*Getenv\\s*\\(\\s*["'](${VARIABLE})["']\\s*\\)`, "g"),
  ];
  for (const [patternIndex, pattern] of patterns.entries()) {
    for (const match of text.matchAll(pattern)) {
      if (mask[match.index] === " ") continue;
      const name = patternIndex === 0 ? (match[1] ?? match[2]) : match[1];
      if (
        patternIndex === 0 &&
        /^import\s*\./.test(match[0]) &&
        ["DEV", "PROD", "MODE", "BASE_URL", "SSR"].includes(name)
      )
        continue;
      const fallback = (patternIndex === 3 && Boolean(match[2])) || hasFallback(text, match);
      add(name, !fallback, { path, line: sourcePosition(text, match.index), kind: "code" });
    }
  }
}

function templateReferences(path, text, add) {
  const lines = text.split(/\r?\n/);
  let comments = "";
  let quote;
  for (const [index, line] of lines.entries()) {
    if (quote) {
      if (new RegExp(`(?<!\\\\)${quote}`).test(line)) quote = undefined;
      continue;
    }
    if (/^\s*#/.test(line)) {
      comments += ` ${line}`;
      continue;
    }
    const match = new RegExp(`^\\s*(?:export\\s+)?(${VARIABLE})\\s*=`).exec(line);
    if (match) {
      const inlineComment = line.match(/\s+#(.*)$/)?.[1] ?? "";
      const optional = /\boptional\b|\bdefaults?\s+(?:to|is)\b|\bnot required\b/i.test(`${comments} ${inlineComment}`);
      add(match[1], !optional, { path, line: index + 1, kind: "env-template" });
      const value = line.slice(match[0].length).trimStart();
      if ((value[0] === '"' || value[0] === "'") && !new RegExp(`(?<!\\\\)${value[0]}`).test(value.slice(1)))
        quote = value[0];
    }
    comments = "";
  }
}

function readmeReferences(path, text, add) {
  let section = 0;
  let sectionHeading = "";
  const lines = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const underlined = /^\s*([=-])\1{2,}\s*$/.exec(lines[index + 1] ?? "");
    const heading =
      /^(#{1,6})\s+(.+)$/.exec(line) ??
      (underlined && line.trim() ? [line, underlined[1] === "=" ? "#" : "##", line] : null);
    if (heading) {
      if (/\benv(?:ironment)?(?:\s+variables?)?\b|\bconfiguration\b/i.test(heading[2])) {
        section = heading[1].length;
        sectionHeading = heading[2];
      } else if (section && heading[1].length <= section) section = 0;
      continue;
    }
    if (!section) continue;
    const names = new Set();
    const assignment = new RegExp(`^\\s*(?:export\\s+)?(${VARIABLE})\\s*=`).exec(line);
    if (assignment) names.add(assignment[1]);
    const table = new RegExp("^\\s*\\|?\\s*`?(" + VARIABLE + ")`?\\s*\\|").exec(line);
    if (table && table[1].length > 1) names.add(table[1]);
    for (const match of line.matchAll(new RegExp("`(" + VARIABLE + ")`", "g"))) {
      if (match[1].includes("_")) names.add(match[1]);
    }
    if (!assignment && !table) {
      for (const match of line.matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b(?!\*)/g)) names.add(match[0]);
    }
    const optional = /\boptional\b|\bnot required\b|\bdefaults?\s+to\b|\|\s*(?:no|false)\s*\|/i.test(
      `${sectionHeading} ${line}`,
    );
    for (const name of names) add(name, !optional, { path, line: index + 1, kind: "readme" });
  }
}

function composeReferences(path, text, add) {
  for (const match of text.matchAll(new RegExp(`(?<!\\$)\\$\\{(${VARIABLE})(?:(:?[-+?])[^}]*)?\\}`, "g"))) {
    const prefix = text.slice(text.lastIndexOf("\n", match.index) + 1, match.index);
    if (/^\s*#/.test(prefix)) continue;
    add(match[1], !["-", ":-", "+", ":+"].includes(match[2]), {
      path,
      line: sourcePosition(text, match.index),
      kind: "docker-compose",
    });
  }
  let indentation;
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const inlineList = /^\s*environment\s*:\s*\[(.*)\]\s*(?:#.*)?$/.exec(line);
    if (inlineList) {
      for (const entry of inlineList[1].split(",")) {
        const name = new RegExp(`^\\s*["']?(${VARIABLE})["']?\\s*$`).exec(entry)?.[1];
        if (name) add(name, true, { path, line: index + 1, kind: "docker-compose" });
      }
      continue;
    }
    const block = /^(\s*)environment\s*:\s*(?:#.*)?$/.exec(line);
    if (block) {
      indentation = block[1].length;
      continue;
    }
    if (indentation === undefined || !line.trim() || line.trimStart().startsWith("#")) continue;
    if (line.length - line.trimStart().length <= indentation) {
      indentation = undefined;
      continue;
    }
    const entry = new RegExp(`^\\s*(?:-\\s*)?["']?(${VARIABLE})(?:\\s*[:=]\\s*(.*?))?["']?\\s*$`).exec(line);
    if (entry && /^(?:["']{2}|null|~)?\s*(?:#.*)?$/.test(entry[2] ?? "")) {
      add(entry[1], true, { path, line: index + 1, kind: "docker-compose" });
    }
  }
}

function wranglerBindings(path, text) {
  const bindings = [];
  let type;
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const section = /^\s*\[\[?([^\]]+)\]\]?/.exec(line);
    if (section) {
      const name = section[1].split(".").at(-1);
      type =
        name === "d1_databases" ? "D1" : name === "kv_namespaces" ? "KV" : name === "r2_buckets" ? "R2" : undefined;
      continue;
    }
    const binding = /^\s*binding\s*=\s*["']([A-Za-z_][A-Za-z0-9_]*)["']/.exec(line);
    if (binding && type)
      bindings.push({
        name: binding[1],
        type,
        foundIn: [{ path, line: index + 1, kind: "wrangler" }],
        note: BINDING_NOTE,
      });
  }
  return bindings;
}

const credentialFile = (file) => /(?:-key\.txt|\.key|\.pem)$|(?:^|\/)(?:credentials\.json|\.dev\.vars)$/i.test(file);
const escapePattern = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function ignoredCredential(file, files) {
  let ignored = false;
  for (const [source, content] of Object.entries(files).sort(([a], [b]) =>
    a === ".git/info/exclude" ? -1 : b === ".git/info/exclude" ? 1 : a.split("/").length - b.split("/").length,
  )) {
    if (basename(source) !== ".gitignore" && source !== ".git/info/exclude") continue;
    const base = source === ".git/info/exclude" ? "" : source.slice(0, -".gitignore".length);
    if (!file.startsWith(base)) continue;
    const relative = file.slice(base.length);
    for (let pattern of content.split(/\r?\n/)) {
      pattern = pattern.trim();
      if (!pattern || pattern.startsWith("#")) continue;
      const negate = pattern.startsWith("!");
      if (negate) pattern = pattern.slice(1);
      const anchored = pattern.startsWith("/") || pattern.slice(0, -1).includes("/");
      pattern = pattern.replace(/^\//, "").replace(/\/$/, "/**");
      const glob = escapePattern(pattern)
        .replaceAll("\\*\\*/", "<GLOB_DIRS>")
        .replaceAll("\\*\\*", "<GLOB_ANY>")
        .replaceAll("\\*", "[^/]*")
        .replaceAll("\\?", "[^/]")
        .replaceAll("<GLOB_ANY>", ".*")
        .replaceAll("<GLOB_DIRS>", "(?:.*/)?");
      if (new RegExp(`${anchored ? "^" : "(?:^|/)"}${glob}(?:$|/)`).test(relative)) ignored = !negate;
    }
  }
  return ignored;
}
function splitArguments(text) {
  const arguments_ = [];
  let start = 0;
  let depth = 0;
  let quote;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quote) {
      if (char === "\\") index++;
      else if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") quote = char;
    else if ("([{".includes(char)) depth++;
    else if (")]}".includes(char)) {
      if (depth === 0) return [...arguments_, text.slice(start, index).trim()];
      depth--;
    } else if (char === "," && depth === 0) {
      arguments_.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  return [...arguments_, text.slice(start).trim()];
}

function networkExpression(text, start) {
  while (/\s/.test(text[start] ?? "") && start < text.length) start++;
  let depth = 0;
  let quote;
  let end = start;
  for (; end < text.length; end++) {
    const char = text[end];
    if (quote) {
      if (char === "\\") end++;
      else if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'" || char === "`") quote = char;
    else if ("([{".includes(char)) depth++;
    else if (")]}".includes(char)) {
      if (!depth) break;
      depth--;
    } else if (!depth && (char === ";" || char === "," || char === "\n")) break;
  }
  return { text: text.slice(start, end).trim(), index: start };
}

function networkHost(value) {
  if (!/^https:\/\//i.test(value)) return null;
  const authority = /^https:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || /[${}\\\s]/.test(authority)) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (
      url.username ||
      url.password ||
      host.length > 253 ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host) ||
      /(?:^|\.)(?:localhost|example\.(?:com|net|org))$/.test(host)
    )
      return null;
    return host;
  } catch {
    return null;
  }
}

function networkReferences(selected) {
  const sources = new Map(
    selected.filter(([path]) => sourceFile(path)).map(([path, text]) => [path, { text, mask: codeMask(text, path) }]),
  );
  const declarations = new Map();
  for (const [path, { text, mask }] of sources) {
    const names = new Map();
    for (const match of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)(?:\s*:\s*[^=\n]+)?\s*=\s*/g)) {
      if (mask[match.index] === " ") continue;
      names.set(match[1], networkExpression(text, match.index + match[0].length));
    }
    declarations.set(path, names);
  }
  const imported = (path, name) => {
    const { text, mask } = sources.get(path);
    for (const match of text.matchAll(/\bimport\s*\{([^}]+)\}\s*from\s*["'](\.[^"']+)["']/g)) {
      if (mask[match.index] === " ") continue;
      const binding = match[1]
        .split(",")
        .map((item) => item.trim().split(/\s+as\s+/))
        .find(([original, alias]) => (alias ?? original) === name);
      if (!binding) continue;
      const parts = path.split("/").slice(0, -1);
      for (const part of match[2].split("/")) {
        if (part === "..") parts.pop();
        else if (part !== ".") parts.push(part);
      }
      const base = parts.join("/");
      const stem = base.replace(/\.[cm]?js$/, "");
      const target = [
        base,
        ...[".ts", ".mts", ".cts", ".js", ".mjs", ".cjs", "/index.ts", "/index.js"].map((suffix) => `${stem}${suffix}`),
      ].find((candidate) => sources.has(candidate));
      if (target) return { path: target, name: binding[0] };
    }
    return null;
  };
  const resolve = (expression, path, index, depth = 0) => {
    if (!expression || depth > 8) return null;
    expression = expression
      .trim()
      .replace(/^await\s+/, "")
      .replace(/\s+as\s+const$/, "");
    expression = expression.replace(/\.(?:href|toString\(\s*\))$/, "");
    const literal = /^(["'`])([\s\S]*)\1$/.exec(expression);
    if (literal && !literal[2].includes(literal[1])) {
      const value = literal[2];
      if (literal[1] === "`" && value.startsWith("${")) {
        const interpolation = /^\$\{([^}]+)\}([\s\S]*)$/.exec(value);
        const base = interpolation && resolve(interpolation[1], path, index, depth + 1);
        return base ? { ...base, value: `${base.value}${interpolation[2]}` } : null;
      }
      return { value, path, index };
    }
    const constructor = /^new\s+URL\s*\(([\s\S]*)\)$/.exec(expression);
    if (constructor) {
      const args = splitArguments(constructor[1]);
      const firstIndex = expression.indexOf(args[0], expression.indexOf("(") + 1);
      const first = resolve(args[0], path, index + firstIndex, depth + 1);
      return first && networkHost(first.value)
        ? first
        : resolve(args[1], path, index + expression.indexOf(args[1], firstIndex + args[0].length), depth + 1);
    }
    const identifier = /^([A-Za-z_$][\w$]*)(?:\s*\+[\s\S]*)?$/.exec(expression);
    if (!identifier) return null;
    const declaration = declarations.get(path)?.get(identifier[1]);
    if (declaration) return resolve(declaration.text, path, declaration.index, depth + 1);
    const binding = imported(path, identifier[1]);
    return binding ? resolve(binding.name, binding.path, 0, depth + 1) : null;
  };
  const hosts = new Map();
  const add = (reference) => {
    const host = reference && networkHost(reference.value);
    if (!host) return;
    const source = { path: reference.path, line: sourcePosition(sources.get(reference.path).text, reference.index) };
    const item = hosts.get(host) ?? { host, why: "Used by the app to make HTTPS requests.", foundIn: [] };
    if (!item.foundIn.some((entry) => entry.path === source.path && entry.line === source.line))
      item.foundIn.push(source);
    hosts.set(host, item);
  };
  const options = (expression, path, index, depth = 0) => {
    if (depth > 8) return;
    const declaration = declarations.get(path)?.get(expression.trim());
    if (declaration) return options(declaration.text, path, declaration.index, depth + 1);
    const mask = codeMask(expression, path);
    for (const property of expression.matchAll(/\b(?:baseURL|baseUrl|prefixUrl|prefixURL)\s*:\s*/g)) {
      if (mask[property.index] === " ") continue;
      const start = property.index + property[0].length;
      add(resolve(networkExpression(expression, start).text, path, index + start));
    }
  };
  for (const [path, { text, mask }] of sources) {
    for (const call of text.matchAll(
      /\b(fetch|axios|got)(?:\s*\.\s*(get|post|put|delete|patch|head|options|request|create|extend))?\s*\(/g,
    )) {
      if (mask[call.index] === " ") continue;
      const start = call.index + call[0].length;
      const args = splitArguments(text.slice(start));
      if (!["create", "extend"].includes(call[2])) add(resolve(args[0], path, text.indexOf(args[0], start)));
      if (call[1] !== "fetch") {
        let offset = start;
        for (const arg of args) {
          const index = text.indexOf(arg, offset);
          options(arg, path, index);
          offset = index + arg.length;
        }
      }
    }
    for (const assignment of text.matchAll(/\b(?:axios|got)\s*\.\s*defaults\s*\.\s*(?:baseURL|prefixUrl)\s*=\s*/g)) {
      if (mask[assignment.index] === " ") continue;
      const expression = networkExpression(text, assignment.index + assignment[0].length);
      add(resolve(expression.text, path, expression.index));
    }
  }
  return [...hosts.values()]
    .map((item) => ({ ...item, foundIn: item.foundIn.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line) }))
    .sort((a, b) => a.host.localeCompare(b.host));
}
function resolveCredentialPath(expression, text, source, depth = 0) {
  if (depth > 6 || !expression) return null;
  const literal = /^(["'`])([^"'`$\\]+)\1$/.exec(expression.trim());
  if (literal) return literal[2];
  const directory = source.split("/").slice(0, -1).join("/") || ".";
  if (/^(?:__dirname|import\.meta\.dirname)$/.test(expression.trim())) return directory;
  if (
    /^(?:(?:path|os\.path)\s*\.\s*)?dirname\s*\(\s*(?:fileURLToPath\s*\(\s*import\.meta\.url\s*\)|__filename|__file__)\s*\)$/.test(
      expression.trim(),
    )
  )
    return directory;
  if (/^process\.cwd\(\s*\)$/.test(expression.trim())) return ".";
  const joined = /^(?:(?:path|os\.path)\s*\.\s*)?(?:join|resolve)\s*\(([\s\S]*)\)$/.exec(expression.trim());
  if (joined) {
    const parts = splitArguments(joined[1]).map((argument) => resolveCredentialPath(argument, text, source, depth + 1));
    if (parts.some((part) => part === null)) return null;
    return parts.join("/");
  }
  if (/^[A-Za-z_]\w*$/.test(expression.trim())) {
    const variable = new RegExp(
      `(?:\\b(?:const|let|var)\\s+)?\\b${escapePattern(expression.trim())}\\s*=\\s*([^;\\n]+)`,
    ).exec(text);
    if (variable) return resolveCredentialPath(variable[1].trim(), text, source, depth + 1);
  }
  return null;
}
function normalizeCredentialPath(file) {
  if (file.startsWith("/") || file.includes("\\") || /^[a-zA-Z]:/.test(file)) return null;
  const parts = [];
  for (const part of file.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else if (part === ".git") return null;
    else parts.push(part);
  }
  return parts.join("/") || null;
}
function credentialName(file) {
  const stem = basename(file)
    .replace(/^\./, "")
    .replace(/\.(?:txt|key|pem|json)$/, "");
  const name = stem
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, "_")
    .replace(/^([0-9])/, "_$1");
  return name.endsWith("_KEY") ? name.replace(/_KEY$/, "_API_KEY") : `${name}_KEY`;
}
function fileReferences(source, text, files, add, repository) {
  const mask = codeMask(text, source);
  const addFile = (file, index, name) => {
    const normalized = normalizeCredentialPath(file);
    if (!normalized || !credentialFile(normalized) || !ignoredCredential(normalized, files)) return;
    add(
      name ?? credentialName(normalized),
      true,
      { path: source, line: sourcePosition(text, index), kind: "code" },
      {
        path: normalized,
        ...(repository ? { repo: repository } : {}),
      },
    );
  };
  for (const match of text.matchAll(/\b(?:readFileSync|readFile|open)\s*\(/g)) {
    if (mask[match.index] === " ") continue;
    const arguments_ = splitArguments(text.slice(match.index + match[0].length));
    if (/^open/.test(match[0]) && /^["'][wax]/.test(arguments_[1] ?? "")) continue;
    const file = resolveCredentialPath(arguments_[0], text, source);
    if (!file) continue;
    const before = text.slice(
      Math.max(text.lastIndexOf(";", match.index), text.lastIndexOf("{", match.index)) + 1,
      match.index,
    );
    const name = /process\s*\.\s*env\s*(?:\.\s*([A-Z_][A-Z0-9_]*)|\[\s*["']([A-Z_][A-Z0-9_]*)["']\s*\])/.exec(before);
    addFile(file, match.index, name?.[1] ?? name?.[2]);
  }
  /* Resolve small key loaders by substituting literal call arguments, never file contents. */
  const definitions =
    /\bfunction\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*\{|\b(?:const|let)\s+([A-Za-z_]\w*)\s*=\s*\(([^)]*)\)\s*=>\s*\{/g;
  for (const definition of text.matchAll(definitions)) {
    if (mask[definition.index] === " ") continue;
    const functionName = definition[1] ?? definition[3];
    const parameters = (definition[2] ?? definition[4]).split(",").map((item) => item.trim());
    const start = definition.index + definition[0].length;
    let end = start;
    let depth = 1;
    while (end < text.length && depth) {
      if (mask[end] === "{") depth++;
      if (mask[end] === "}") depth--;
      end++;
    }
    const body = text.slice(start, end - 1);
    const reads = [...body.matchAll(/\b(?:readFileSync|readFile|open)\s*\(/g)];
    if (!reads.length) continue;
    for (const call of text.matchAll(new RegExp(`\\b${escapePattern(functionName)}\\s*\\(`, "g"))) {
      if (mask[call.index] === " " || (call.index >= definition.index && call.index < end)) continue;
      const arguments_ = splitArguments(text.slice(call.index + call[0].length));
      const envParameter = /process\s*\.\s*env\s*\[\s*([A-Za-z_]\w*)\s*\]/.exec(body)?.[1];
      const envArgument = envParameter ? arguments_[parameters.indexOf(envParameter)] : undefined;
      const envName = envArgument && /^["']([A-Z_][A-Z0-9_]*)["']$/.exec(envArgument)?.[1];
      const before = text.slice(
        Math.max(text.lastIndexOf(";", call.index), text.lastIndexOf("{", call.index)) + 1,
        call.index,
      );
      const fallback = /process\s*\.\s*env\s*(?:\.\s*([A-Z_][A-Z0-9_]*)|\[\s*["']([A-Z_][A-Z0-9_]*)["']\s*\])/.exec(
        before,
      );
      let scope = body;
      for (const [index, parameter] of parameters.entries()) {
        if (/^[A-Za-z_]\w*$/.test(parameter) && arguments_[index])
          scope = scope.replace(new RegExp(`\\b${escapePattern(parameter)}\\b`, "g"), () => arguments_[index]);
      }
      for (const read of scope.matchAll(/\b(?:readFileSync|readFile|open)\s*\(/g)) {
        const fileArguments = splitArguments(scope.slice(read.index + read[0].length));
        if (/^open/.test(read[0]) && /^["'][wax]/.test(fileArguments[1] ?? "")) continue;
        const file = resolveCredentialPath(fileArguments[0], `${scope}\n${text}`, source);
        if (file) addFile(file, call.index, envName ?? fallback?.[1] ?? fallback?.[2]);
      }
    }
  }
}

export function detectRepoConfiguration(files, options = {}) {
  const selected = Object.entries(files)
    .filter(([path, text]) => typeof text === "string" && isRepoConfigurationFile(path))
    .sort(([a], [b]) => a.localeCompare(b));
  const bindings = selected
    .filter(([path]) => basename(path) === "wrangler.toml")
    .flatMap(([path, text]) => wranglerBindings(path, text));
  const existing = new Set(options.existingNames ?? []);
  const requirements = new Map();
  const add = (name, required, source, delivery) => {
    if (!name || platformName(name) || existing.has(name)) return;
    if (
      bindings.some(
        (binding) =>
          binding.name === name && source.path.startsWith(binding.foundIn[0].path.replace(/wrangler\.toml$/, "")),
      )
    )
      return;
    const item = requirements.get(name) ?? { name, required: false, codeRequired: false, codeSeen: false, foundIn: [] };
    item.required ||= required;
    if (delivery) item.delivery = delivery;
    if (source.kind === "code") {
      item.codeSeen = true;
      item.codeRequired ||= required;
    }
    if (
      !item.foundIn.some(
        (entry) => entry.path === source.path && entry.line === source.line && entry.kind === source.kind,
      )
    )
      item.foundIn.push(source);
    requirements.set(name, item);
  };
  for (const [path, text] of selected) {
    if (TEMPLATE_NAMES.has(basename(path))) templateReferences(path, text, add);
    else if (readmeFile(path)) readmeReferences(path, text, add);
    else if (composeFile(path)) composeReferences(path, text, add);
    else if (sourceFile(path)) {
      sourceReferences(path, text, add);
      fileReferences(path, text, files, add, options.repository);
    }
  }
  const secrets = [...requirements.values()]
    .map((item) => {
      const provider = options.providers?.find((entry) => new RegExp(entry.names, entry.flags ?? "").test(item.name));
      const destination = provider?.hosts.length
        ? provider
        : options.providers?.find(
            (entry) => entry.hosts.length && new RegExp(entry.names, entry.flags ?? "").test(item.name),
          );
      const browser = /^(?:NEXT_PUBLIC_|VITE_)/.test(item.name);
      const suggestion = browser
        ? { mode: "app", hosts: [], reason: "Built into the browser app." }
        : provider
          ? { mode: provider.mode, hosts: [...(destination?.hosts ?? [])], reason: provider.reason }
          : { mode: "app", hosts: [], reason: "Unknown credential. Brokering needs a declared HTTP destination host." };
      const foundIn = item.foundIn.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
      const required = item.codeSeen ? item.codeRequired : item.required;
      return {
        name: item.name,
        ...(item.delivery ? { delivery: item.delivery } : {}),
        required,
        optional: !required,
        why: required
          ? "Required by the repository to run the app or one of its features."
          : "Optional configuration; the app has a fallback or can run without this feature.",
        foundIn,
        ...suggestion,
      };
    })
    .sort((a, b) => Number(b.required) - Number(a.required) || a.name.localeCompare(b.name));
  return { secrets, bindings, network: networkReferences(selected) };
}
