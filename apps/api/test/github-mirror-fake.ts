import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

export interface FakePullRequest {
  number: number;
  title: string;
  body: string;
  draft: boolean;
  state: "open" | "closed";
  merged: boolean;
  html_url: string;
  head: { ref: string; sha: string; label: string };
  base: { ref: string };
  repository: string;
}

export const command = (args: string[], input?: Buffer, env?: NodeJS.ProcessEnv) =>
  new Promise<Buffer>((resolve, reject) => {
    const child = spawn("git", args, { env: env ?? process.env, stdio: "pipe" });
    const output: Buffer[] = [];
    const errors: Buffer[] = [];
    let inputError: NodeJS.ErrnoException | undefined;
    child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    child.on("error", reject);
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      inputError = error;
    });
    child.on("close", (code, signal) => {
      if (code !== 0) return reject(new Error(Buffer.concat(errors).toString() || `Git exited with ${signal ?? code}`));
      // http-backend can return a complete response before consuming the request body.
      if (inputError && inputError.code !== "EPIPE") return reject(inputError);
      resolve(Buffer.concat(output));
    });
    child.stdin.end(input);
  });
const respond = (response: ServerResponse, body: unknown, status = 200) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

// Both browser and API suites use a real receive-pack, so object isolation assertions
// inspect the remote object store rather than an intercepted push command.
export async function createGithubMirrorFake() {
  const root = await mkdtemp(path.join(tmpdir(), "veltic-fake-github-"));
  const initialized = new Set<string>();
  const pulls: FakePullRequest[] = [];
  const failures = { afterCreate: 0 };
  const gitRequests: Array<{ method: string; path: string; authorization?: string }> = [];
  const comments: Array<{ repository: string; number: number; body: string }> = [];
  const requests: Array<{ method: string; path: string; authorization?: string; body: Record<string, unknown> }> = [];
  const repoPath = async (repository: string) => {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error("Invalid fake repository");
    const target = path.join(root, `${repository}.git`);
    if (!initialized.has(repository)) {
      await mkdir(path.dirname(target), { recursive: true });
      await command(["init", "--bare", "--initial-branch=main", target]);
      await command(["--git-dir", target, "config", "http.receivepack", "true"]);
      initialized.add(repository);
    }
    return target;
  };
  const readRef = async (repository: string, ref: string) =>
    (await command(["--git-dir", await repoPath(repository), "rev-parse", `refs/heads/${ref}`])).toString().trim();
  const hasObject = async (repository: string, sha: string) =>
    command(["--git-dir", await repoPath(repository), "cat-file", "-e", `${sha}^{commit}`]).then(
      () => true,
      () => false,
    );
  const refresh = async (pull: FakePullRequest) => {
    pull.head.sha = await readRef(pull.repository, pull.head.ref).catch(() => pull.head.sha);
    return pull;
  };
  const handle = async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    const transport = /^\/([\w.-]+\/[\w.-]+)\.git\/(info\/refs|git-receive-pack|git-upload-pack)$/.exec(url.pathname);
    if (transport) {
      gitRequests.push({ method: request.method!, path: url.pathname, authorization: request.headers.authorization });
      await repoPath(transport[1]!);
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const input = Buffer.concat(chunks);
      const result = await command(["http-backend"], input, {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: request.method!,
        CONTENT_TYPE: String(request.headers["content-type"] ?? ""),
        CONTENT_LENGTH: String(input.length),
        REMOTE_USER: "test-installation",
      });
      const separator = result.indexOf("\r\n\r\n");
      const headers = result.subarray(0, separator).toString().split("\r\n");
      let status = 200;
      for (const header of headers) {
        const colon = header.indexOf(":");
        if (colon < 0) continue;
        const name = header.slice(0, colon);
        const value = header.slice(colon + 1).trim();
        if (name.toLowerCase() === "status") status = Number(value.slice(0, 3));
        else response.setHeader(name, value);
      }
      response.writeHead(status);
      response.end(result.subarray(separator + 4));
      return true;
    }
    const match = /^\/repos\/([\w.-]+\/[\w.-]+)(.*)$/.exec(decodeURIComponent(url.pathname));
    if (!match) return false;
    const repository = match[1]!;
    const route = match[2]!;
    if (!/^\/(pulls|issues|git\/refs)(\/|$)/.test(route) && route !== "") return false;
    let raw = "";
    for await (const chunk of request) raw += String(chunk);
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    requests.push({
      method: request.method!,
      path: url.pathname + url.search,
      authorization: request.headers.authorization,
      body,
    });
    if (route === "") {
      respond(response, {
        full_name: repository,
        default_branch: "main",
        clone_url: `${url.origin}/${repository}.git`,
      });
      return true;
    }
    if (route === "/pulls" && request.method === "GET") {
      const head = url.searchParams.get("head")?.split(":").slice(-1)[0];
      const state = url.searchParams.get("state") ?? "open";
      const found = pulls.filter(
        (pull) =>
          pull.repository === repository &&
          (!head || pull.head.ref === head) &&
          (state === "all" || pull.state === state),
      );
      respond(response, await Promise.all(found.map(refresh)));
      return true;
    }
    if (route === "/pulls" && request.method === "POST") {
      const head = String(body.head).split(":").slice(-1)[0]!;
      const pull: FakePullRequest = {
        number: pulls.length + 42,
        title: String(body.title),
        body: String(body.body),
        draft: body.draft === true,
        state: "open",
        merged: false,
        html_url: `https://github.com/${repository}/pull/${pulls.length + 42}`,
        head: { ref: head, sha: await readRef(repository, head), label: `${repository.split("/")[0]}:${head}` },
        base: { ref: String(body.base) },
        repository,
      };
      pulls.push(pull);
      if (failures.afterCreate > 0) {
        failures.afterCreate--;
        respond(response, { message: "Connection failed after creating the pull request" }, 502);
        return true;
      }
      respond(response, pull, 201);
      return true;
    }
    const number = /^\/pulls\/(\d+)$/.exec(route)?.[1];
    if (number) {
      const pull = pulls.find((item) => item.repository === repository && item.number === Number(number));
      if (!pull) respond(response, { message: "Not Found" }, 404);
      else {
        if (request.method === "PATCH") {
          if (body.state === "closed" || body.state === "open") pull.state = body.state;
          if (typeof body.title === "string") pull.title = body.title;
          if (typeof body.body === "string") pull.body = body.body;
        }
        respond(response, await refresh(pull));
      }
      return true;
    }
    const issue = /^\/issues\/(\d+)\/comments$/.exec(route)?.[1];
    if (issue && request.method === "GET") {
      const page = Number(url.searchParams.get("page") ?? "1");
      const perPage = Number(url.searchParams.get("per_page") ?? "30");
      respond(
        response,
        comments
          .filter((comment) => comment.repository === repository && comment.number === Number(issue))
          .slice((page - 1) * perPage, page * perPage),
      );
      return true;
    }
    if (issue && request.method === "POST") {
      const comment = { repository, number: Number(issue), body: String(body.body) };
      comments.push(comment);
      respond(response, { id: comments.length, ...comment }, 201);
      return true;
    }
    const ref = /^\/git\/refs\/heads\/(.+)$/.exec(route)?.[1];
    if (ref && request.method === "DELETE") {
      await command(["--git-dir", await repoPath(repository), "update-ref", "-d", `refs/heads/${ref}`]);
      response.writeHead(204);
      response.end();
      return true;
    }
    respond(response, { message: "Unknown fake mirror route" }, 404);
    return true;
  };
  return {
    handle,
    pulls,
    comments,
    requests,
    repoPath,
    readRef,
    hasObject,
    failures,
    gitRequests,
    close: () => rm(root, { recursive: true, force: true }),
  };
}
