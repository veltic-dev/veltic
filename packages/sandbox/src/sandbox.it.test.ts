import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { agentdFor, sandboxDriver, sandboxToken, type SandboxRef } from "./index.ts";
import { localBackupStore } from "./backup.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const run = promisify(execFile);
/* Searches a container's files for `needle`, which travels only on stdin: never in an argument,
   the environment or a file. The search runs privileged so root reads every file even in the
   proxy, which otherwise has no capabilities. */
const grepContainer = (container: string, needle: string, roots: string[]) =>
  new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(
      "docker",
      [
        ...["exec", "-i", "--privileged", "-u", "0", container, "grep", "-rlF", "-D", "skip"],
        ...["--exclude-dir=proc", "--exclude-dir=sys", "--exclude-dir=dev", "-f", "/dev/stdin", ...roots],
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr = `${stderr}${chunk.toString()}`.slice(-2000)));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(`${needle}\n`);
  });

/* Runs against a real driver (SANDBOX_DRIVER, default docker) only when SANDBOX_IT=1. */
const enabled = process.env.SANDBOX_IT === "1";
const SECRET = "sandbox-integration-test";

describe.runIf(enabled)("a real sandbox", () => {
  const driver = sandboxDriver();
  const workspaceId = randomUUID();
  let ref: SandboxRef;
  /* Fake brokered credentials made up for this run; httpbin checks them without storing anything. */
  const password = randomBytes(18).toString("base64url");
  const value = Buffer.from(`veltic:${password}`).toString("base64");
  const placeholder = `veltic_secret_it_${randomBytes(12).toString("hex")}`;
  const other = `veltic_secret_other_${randomBytes(12).toString("hex")}`;
  const otherValue = `other-${randomBytes(16).toString("hex")}`;
  afterAll(async () => {
    if (!ref) return;
    await driver.destroy(ref);
    if ((await driver.status(ref)) !== "missing") throw new Error(`Sandbox ${ref.externalId} survived teardown`);
  }, 90_000);

  it("runs commands, tracks changes and proxies an app", { timeout: 240_000 }, async () => {
    ref = await driver.create({ workspaceId, accountId: "a", ownerUserId: "u" }, sandboxToken(workspaceId, SECRET));
    const agentd = agentdFor(ref, workspaceId, SECRET);
    await agentd.ready();
    await agentd.seed("demo", {
      "server.js": "require('http').createServer((q,s)=>s.end('hello from '+q.url)).listen(3000,'127.0.0.1')",
      "README.md": "# demo\n",
    });
    const echo = await agentd.exec("node --version && ls", { cwd: "demo" });
    expect(echo.code).toBe(0);
    expect(echo.stdout).toContain("server.js");
    /* A command that waits for input gets none and moves on, instead of hanging. */
    const started = Date.now();
    const prompt = await agentd.exec("read -p 'Password: ' x; echo got:$x", { timeoutMs: 20_000 });
    expect(prompt.stdout).toContain("got:");
    expect(Date.now() - started).toBeLessThan(5000);

    await agentd.writeFiles({ "demo/new.txt": "new file\n" });
    await agentd.exec("echo more >> README.md", { cwd: "demo" });
    const changes = await agentd.changes("demo");
    expect(Object.keys(changes.changed).sort()).toEqual(["README.md", "new.txt"]);
    /* A commit inside the sandbox doesn't hide working changes from Veltic. */
    await agentd.exec("git add -A && git -c user.email=a@b -c user.name=a commit -qm work", { cwd: "demo" });
    expect(Object.keys((await agentd.changes("demo")).changed).sort()).toEqual(["README.md", "new.txt"]);

    await agentd.startProcess({ name: "web", command: "node server.js", cwd: "demo" });
    let body = "";
    for (let i = 0; i < 20 && !body.startsWith("hello"); i++) {
      await new Promise((r) => setTimeout(r, 300));
      const res = await fetch(`${agentd.url}/some/path?x=1`, {
        headers: { ...agentd.headers, "x-veltic-port": "3000" },
      });
      body = await res.text();
    }
    expect(body).toBe("hello from /some/path?x=1");
    /* A server started outside agentd still gets out of the way of a new app on its port. */
    await agentd.exec(
      "nohup node -e \"require('http').createServer((q,s)=>s.end('stray')).listen(3001,'0.0.0.0')\" >/dev/null 2>&1 &",
      {
        cwd: "demo",
      },
    );
    await new Promise((r) => setTimeout(r, 800));
    const freed = await agentd.freePort(3001);
    expect(freed.killed.length).toBe(1);
    expect((await agentd.exec("curl -s -o /dev/null -w '%{http_code}' localhost:3001 || true")).stdout).not.toBe("200");
    const unauthorized = await fetch(`${agentd.url}/health`, { headers: ref.headers });
    expect(unauthorized.status).toBe(401);
  });

  it.runIf(driver.name === "fly")(
    "denies the agent access to the Fly Machines API over Unix socket and internal HTTP",
    { timeout: 30_000 },
    async () => {
      const agentd = agentdFor(ref, workspaceId, SECRET);
      expect((await agentd.exec("id -u")).stdout.trim()).toBe("1000");
      for (const command of [
        "curl --noproxy '*' --silent --max-time 5 --output /dev/null --unix-socket /.fly/api http://flaps/v1/apps/$FLY_APP_NAME/machines",
        "curl --noproxy '*' --silent --max-time 5 --output /dev/null http://_api.internal:4280/v1/apps/$FLY_APP_NAME/machines",
      ]) {
        const result = await agentd.exec(command, { timeoutMs: 10_000 });
        expect(result.code).not.toBe(0);
        expect(result.timedOut).toBe(false);
      }
    },
  );

  it.runIf(driver.name === "docker" || driver.name === "fly")(
    "enforces egress outside the workspace and reports denials",
    { timeout: 120_000 },
    async () => {
      const agentd = agentdFor(ref, workspaceId, SECRET);
      const privilege = await agentd.exec(
        "id -u; /usr/sbin/nft list ruleset; setpriv --reuid=0 id -u; cat /proc/1/environ",
        { timeoutMs: 5000 },
      );
      expect(privilege.stdout.trim()).toBe("1000");
      expect(privilege.code).not.toBe(0);
      const allowed = await agentd.exec(
        "curl --fail --silent --show-error --max-time 20 https://registry.npmjs.org/pnpm/latest",
        { timeoutMs: 25_000 },
      );
      if (allowed.code !== 0) throw new Error(JSON.stringify({ ...allowed, egress: await agentd.egressEvents() }));
      expect(JSON.parse(allowed.stdout).name).toBe("pnpm");
      const denied = await agentd.exec("curl --fail --silent --show-error --max-time 5 https://example.com", {
        timeoutMs: 10_000,
      });
      expect(denied.code).not.toBe(0);
      const rawProxy = await agentd.exec("curl --fail --silent --show-error --max-time 5 https://1.1.1.1", {
        timeoutMs: 10_000,
      });
      expect(rawProxy.code).not.toBe(0);
      for (const host of ["1.1.1.1", "[2606:4700:4700::1111]"]) {
        const rawDirect = await agentd.exec(
          `curl --noproxy '*' --fail --silent --show-error --max-time 5 https://${host}`,
          { timeoutMs: 10_000 },
        );
        expect(rawDirect.code, host).not.toBe(0);
      }
      for (const [family, host] of [
        ["AF_INET", "8.8.8.8"],
        ["AF_INET6", "2606:4700:4700::1111"],
        ["AF_INET6", "fdaa::3"],
      ]) {
        for (const kind of ["SOCK_DGRAM", "SOCK_STREAM"]) {
          const query = [
            "import socket, struct",
            `s=socket.socket(socket.${family},socket.${kind})`,
            "s.settimeout(2)",
            `s.connect(("${host}",53))`,
            'q=struct.pack("!6H",1234,256,1,0,0,0)+b"\\x07example\\x03com\\x00"+struct.pack("!2H",1,1)',
            kind === "SOCK_STREAM" ? 's.sendall(struct.pack("!H",len(q))+q)' : "s.sendall(q)",
            "assert s.recv(512)",
          ].join("; ");
          const dns = await agentd.exec(`python3 -c '${query}'`, { timeoutMs: 5000 });
          expect(dns.code, `${host} ${kind}: ${dns.stdout}`).not.toBe(0);
        }
      }
      const nft = await agentd.exec("/usr/sbin/nft --version", { timeoutMs: 5000 });
      expect(nft.code, nft.stderr).toBe(0);
      for (const command of [
        "/usr/sbin/nft flush ruleset",
        "/usr/sbin/nft add table inet veltic_agent_probe",
        "/usr/sbin/nft add rule inet veltic_egress output accept",
      ]) {
        const modification = await agentd.exec(command, { timeoutMs: 5000 });
        expect(modification.code, command).not.toBe(0);
        expect(modification.stderr, command).toMatch(/Operation not permitted|Permission denied/i);
      }
      const events = await agentd.egressEvents();
      expect(events.events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ host: "example.com" }),
          expect.objectContaining({ host: "1.1.1.1" }),
        ]),
      );
      await agentd.egressPolicy({ allowedHosts: ["example.com"], controlPlaneOrigins: [] });
      const permitted = await agentd.exec("curl --fail --silent --show-error --max-time 15 https://example.com", {
        timeoutMs: 20_000,
      });
      expect(permitted.code, permitted.stderr).toBe(0);
      await agentd.egressPolicy({ allowedHosts: [], controlPlaneOrigins: [] });
      const revoked = await agentd.exec("curl --fail --silent --show-error --max-time 5 https://example.com", {
        timeoutMs: 10_000,
      });
      expect(revoked.code).not.toBe(0);
    },
  );

  it.runIf(driver.name === "docker" || driver.name === "fly")(
    "brokers a secret only to its bound host and never into the workspace",
    { timeout: 600_000 },
    async () => {
      const agentd = agentdFor(ref, workspaceId, SECRET);
      await agentd.egressPolicy({ allowedHosts: ["httpbin.org", "example.com"], controlPlaneOrigins: [] });
      expect(
        await agentd.egressSecrets([
          { id: "it-httpbin", name: "HTTPBIN_AUTH", placeholder, value, hosts: ["httpbin.org"] },
          { id: "it-other", name: "OTHER_KEY", placeholder: other, value: otherValue, hosts: ["example.com"] },
        ]),
      ).toEqual({ ok: true, intercepting: true, rejected: [] });
      const env = { ECHO_PLACEHOLDER: placeholder };
      const url = `https://httpbin.org/basic-auth/veltic/${password}`;
      /* Retries only transient failures (this machine's DNS, httpbin's availability): a broken
         broker answers 401 every time. */
      const status = async (command: string) => {
        let last: { status: string | undefined; result: Awaited<ReturnType<typeof agentd.exec>> } | undefined;
        for (let attempt = 0; attempt < 3; attempt++) {
          const result = await agentd.exec(command, { env, timeoutMs: 60_000 });
          last = { status: result.stdout.trim().split("\n").at(-1), result };
          if (last.status === "200" || last.status === "401") break;
          await new Promise((resolve) => setTimeout(resolve, 3000));
        }
        return last!;
      };
      /* 200 only if httpbin received the real credentials: the placeholder alone gets 401. */
      const clients = {
        curl: `curl -sS --max-time 45 -o /dev/null -w '%{http_code}' -H "Authorization: Basic $ECHO_PLACEHOLDER" ${url}`,
        node: `node -e "fetch('${url}',{headers:{authorization:'Basic '+process.env.ECHO_PLACEHOLDER}}).then(r=>console.log(r.status))"`,
        python: `python3 -c "import os,urllib.request as u; print(u.urlopen(u.Request('${url}',headers={'Authorization':'Basic '+os.environ['ECHO_PLACEHOLDER']}),timeout=45).status)"`,
      };
      for (const [client, command] of Object.entries(clients)) {
        const { status: code, result } = await status(command);
        expect(code, `${client}: ${JSON.stringify(result)}`).toBe("200");
      }
      const echo = await agentd.exec(
        `curl -sS --max-time 45 -H "Authorization: Basic $ECHO_PLACEHOLDER" https://httpbin.org/headers`,
        { env, timeoutMs: 60_000 },
      );
      expect(echo.stdout, echo.stderr).toContain(`Basic ${placeholder}`);
      expect(echo.stdout).not.toContain(value);
      const blocked = await agentd.exec(
        `curl -sS --max-time 30 -w '\\n%{http_code}' -H "Authorization: Bearer $ECHO_PLACEHOLDER" https://example.com/`,
        { env, timeoutMs: 40_000 },
      );
      expect(blocked.stdout, blocked.stderr).toBe("blocked: HTTPBIN_AUTH is not bound to example.com\n\n403");
      /* A host without a binding keeps its end-to-end tunnel and the provider's own certificate. */
      const tunnel = await agentd.exec(
        "curl -sS --max-time 30 -o /dev/null -w '%{http_code} %{ssl_verify_result}' -v https://registry.npmjs.org/pnpm 2>&1 | grep -E 'issuer:|^[0-9]{3} '",
        { timeoutMs: 40_000 },
      );
      expect(tunnel.stdout).not.toContain("Veltic sandbox egress");
      const uses = await agentd.egressSecretEvents();
      expect(uses.events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ secretId: "it-httpbin", host: "httpbin.org", outcome: "injected" }),
          expect.objectContaining({ secretId: "it-httpbin", host: "example.com", outcome: "blocked" }),
        ]),
      );
      expect(JSON.stringify(uses)).not.toContain(value);

      const environ = await agentd.exec("cat /proc/*/environ 2>/dev/null | tr '\\0' '\\n'", { timeoutMs: 20_000 });
      expect(environ.stdout).toContain("NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/veltic-egress.crt");
      expect(environ.stdout).toContain("SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt");
      for (const secret of [value, otherValue]) expect(environ.stdout).not.toContain(secret);
      const key = await agentd.exec("cat /var/lib/veltic-egress/ca-key.pem", { timeoutMs: 10_000 });
      expect(key.code).not.toBe(0);
      expect(key.stdout).not.toContain("PRIVATE KEY");
      /* Revoking the set stops delivery at once. */
      await agentd.egressSecrets([]);
      expect((await status(clients.curl)).status).toBe("401");
      await agentd.egressPolicy({ allowedHosts: [], controlPlaneOrigins: [] });
    },
  );

  it.runIf(driver.name === "docker")(
    "leaves no brokered value in either container's files, config or logs",
    { timeout: 900_000 },
    async () => {
      const workspace = ref.externalId.replace(/-egress$/, "");
      for (const container of [workspace, ref.externalId]) {
        const inspect = await run("docker", ["inspect", container], { maxBuffer: 20_000_000 });
        const logs = await run("docker", ["logs", container], { maxBuffer: 20_000_000 });
        for (const secret of [value, otherValue]) {
          expect(inspect.stdout, `docker inspect ${container}`).not.toContain(secret);
          expect(`${logs.stdout}${logs.stderr}`, `docker logs ${container}`).not.toContain(secret);
          const files = await grepContainer(container, secret, ["/"]);
          expect({ code: files.code, stdout: files.stdout }, `files in ${container}: ${files.stderr}`).toEqual({
            code: 1,
            stdout: "",
          });
        }
      }
      const proxyFiles = await run("docker", ["exec", "-u", "0", ref.externalId, "ls", "/var/lib/veltic-egress"]);
      expect(proxyFiles.stdout.split("\n").filter(Boolean)).toEqual(
        expect.arrayContaining(["ca-key.pem", "ca.pem", "events.json"]),
      );
      const workspaceState = await run("docker", ["exec", "-u", "0", workspace, "ls", "/var/lib/veltic-egress"]).then(
        () => "present",
        () => "absent",
      );
      expect(workspaceState).toBe("absent");
    },
  );

  it.runIf(Boolean(driver.suspend))(
    "suspends and resumes with its apps still running",
    { timeout: 180_000 },
    async () => {
      const agentd = agentdFor(ref, workspaceId, SECRET);
      await agentd.writeFiles({
        "count/server.js": "let n=0;require('http').createServer((q,s)=>s.end(String(++n))).listen(3003,'0.0.0.0')",
      });
      await agentd.startProcess({ name: "count", command: "node server.js", cwd: "count" });
      await new Promise((r) => setTimeout(r, 1500));
      const hit = async (a: typeof agentd) =>
        (await fetch(`${a.url}/`, { headers: { ...a.headers, "x-veltic-port": "3003" } })).text();
      expect(await hit(agentd)).toBe("1");
      const before = (await agentd.health()).bootedAt;
      await driver.suspend!(ref);
      expect(await driver.status(ref)).toBe("stopped");
      const resumed = agentdFor(await driver.start(ref), workspaceId, SECRET);
      await resumed.ready();
      expect(await hit(resumed)).toBe("2");
      expect((await resumed.health()).bootedAt).toBe(before);
    },
  );

  it("opens an app in the sandbox's browser, runs steps and reports errors", { timeout: 120_000 }, async () => {
    const agentd = agentdFor(ref, workspaceId, SECRET);
    await agentd.writeFiles({
      "site/index.html": [
        "<!doctype html><title>Crumb</title><h1 id=greeting>Hello</h1>",
        "<input placeholder='Your name'><button onclick=\"greeting.textContent='Hi '+document.querySelector('input').value\">Greet</button>",
        "<script>console.error('boom from the page'); fetch('/missing.json')</script>",
      ].join(""),
    });
    await agentd.startProcess({ name: "site", command: "python3 -m http.server 3002 --bind 0.0.0.0", cwd: "site" });
    await new Promise((r) => setTimeout(r, 1500));
    const seen = await agentd.browse({
      port: 3002,
      viewport: "mobile",
      actions: [
        { action: "fill", text: "Your name", value: "Ada" },
        { action: "click", text: "Greet" },
      ],
    });
    expect(seen.title).toBe("Crumb");
    expect(seen.status).toBe(200);
    expect(seen.steps.every((s) => s.endsWith("done"))).toBe(true);
    expect(seen.text).toContain("Hi Ada");
    expect(seen.console.join("\n")).toContain("boom from the page");
    expect(seen.console.join("\n")).toContain("[http 404] /missing.json");
    expect(seen.viewport.width).toBe(390);
    expect(Buffer.from(seen.image, "base64").subarray(0, 2).toString("hex")).toBe("ffd8");
    const missing = await agentd.browse({ port: 3999 }).catch((e: Error) => e.message);
    expect(String(missing)).toContain("ERR_CONNECTION_REFUSED");
    const png = await agentd.exec("printf '\\x89PNG\\r\\n\\x1a\\n\\0\\0' > site/dot.png && ls -l site/dot.png");
    expect(png.code).toBe(0);
    expect((await agentd.readFile("site/dot.png", { binary: true })).base64).toBe("iVBORw0KGgoAAA==");
    await agentd.writeFiles({ ".veltic/uploads/logo.png": "iVBORw0KGgoAAA==" }, { base64: true });
    expect((await agentd.readFile(".veltic/uploads/logo.png", { binary: true })).base64).toBe("iVBORw0KGgoAAA==");
  });

  it("follows a file by whole lines and types into waiting processes", { timeout: 60_000 }, async () => {
    const agentd = agentdFor(ref, workspaceId, SECRET);
    await agentd.writeFiles({ "run/out.jsonl": '{"a":1}\n{"b":"é"}\n{"c":' });
    const first = await agentd.tail("run/out.jsonl", 0);
    expect(first.text).toBe('{"a":1}\n{"b":"é"}\n');
    expect((await agentd.tail("run/out.jsonl", first.offset)).text).toBe("");
    await agentd.exec("printf '3}\\n' >> run/out.jsonl");
    expect((await agentd.tail("run/out.jsonl", first.offset)).text).toBe('{"c":3}\n');
    expect((await agentd.tail("run/none.jsonl", 0)).missing).toBe(true);

    /* A sign-in waiting for a pasted code: plain stdin, and a pseudo-terminal for CLIs that
       only prompt on one. */
    for (const pty of [false, true]) {
      const name = pty ? "ask-pty" : "ask";
      await agentd.startProcess({
        name,
        command: "read -p 'Paste code here > ' code; echo \"got:$code\"; sleep 1",
        stdin: true,
        pty,
      });
      await new Promise((r) => setTimeout(r, 800));
      expect((await agentd.writeInput(name, pty ? "abc-123\r" : "abc-123\n")).ok).toBe(true);
      let logs = "";
      for (let i = 0; i < 20 && !logs.includes("got:abc-123"); i++) {
        await new Promise((r) => setTimeout(r, 250));
        logs = (await agentd.logs(name)).lines.map((l) => l.text).join("\n");
      }
      expect(logs).toContain("got:abc-123");
    }
    expect((await agentd.writeInput("no-such-process", "x")).ok).toBe(false);
  });

  it(
    "recovers app data into a replacement sandbox after compute and its volume are deleted",
    { timeout: 300_000 },
    async () => {
      const directory = await mkdtemp(path.join(tmpdir(), "veltic-sandbox-backup-it-"));
      const store = localBackupStore(directory);
      const backupScope = { accountId: "test", workspaceId, backupId: "recovery" };
      const declaration = { name: "app", kind: "sqlite" as const, target: "data/app.sqlite" };
      try {
        const before = agentdFor(ref, workspaceId, SECRET);
        const setup = await before.exec(
          "mkdir -p data && sqlite3 data/app.sqlite \"create table saved(value text); insert into saved values ('survived volume loss');\"",
        );
        expect(setup.code, setup.stderr).toBe(0);
        const dump = await before.backupDatabase(declaration);
        const object = await store.put(backupScope, declaration.name, Buffer.from(dump.base64, "base64"));
        await driver.destroy(ref);
        expect(await driver.status(ref)).toBe("missing");
        ref = await driver.create({ workspaceId, accountId: "a", ownerUserId: "u" }, sandboxToken(workspaceId, SECRET));
        const after = agentdFor(ref, workspaceId, SECRET);
        await after.ready();
        expect((await after.readFile(declaration.target)).missing).toBe(true);
        await after.restoreDatabase({ declaration, base64: (await store.get(backupScope, object)).toString("base64") });
        const restored = await after.exec("sqlite3 data/app.sqlite 'select value from saved;'");
        expect(restored.code, restored.stderr).toBe(0);
        expect(restored.stdout.trim()).toBe("survived volume loss");
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it("serves Veltic's tools to coding CLIs over MCP", { timeout: 60_000 }, async () => {
    const agentd = agentdFor(ref, workspaceId, SECRET);
    const clis = await agentd.exec(
      "claude --version && codex --version && grok --version && command -v muse && bash -n /opt/muse/muse-launcher.sh",
    );
    expect(clis.code, clis.stderr).toBe(0);
    const requests = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "start_app",
          arguments: { name: "Web", command: "node server.js", cwd: "/workspace/mcp", port: 3004 },
        },
      },
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "ask_user", arguments: { question: "Blue or green?", options: ["Blue", "Green"] } },
      },
    ];
    await agentd.writeFiles({
      "mcp/server.js": "require('http').createServer((q,s)=>s.end('mcp app')).listen(3004,'0.0.0.0')",
      "mcp/requests.jsonl": `${requests.map((m) => JSON.stringify(m)).join("\n")}\n`,
    });
    const out = await agentd.exec("node /opt/veltic/mcp.mjs < mcp/requests.jsonl", { timeoutMs: 30_000 });
    const replies = out.stdout
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { id: number; result: Record<string, unknown> });
    const byId = (id: number) => replies.find((r) => r.id === id)?.result;
    expect(byId(1)).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "veltic" } });
    expect(((byId(2)?.tools ?? []) as Array<{ name: string }>).map((t) => t.name)).toEqual([
      "start_app",
      "app_logs",
      "browser",
      "ask_user",
    ]);
    expect(JSON.stringify(byId(3))).toContain("Started web on port 3004");
    const apps = await agentd.processes();
    expect(apps.find((p) => p.name === "web")).toMatchObject({ port: 3004, status: "running" });
    const events = (await agentd.tail(".veltic/cli/events.jsonl", 0)).text
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    /* Calls run concurrently, so the quick question can land before the app. */
    expect(events).toHaveLength(2);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "app", name: "web", port: 3004, cwd: "mcp", service: "web" }),
        expect.objectContaining({ type: "ask", question: "Blue or green?", options: ["Blue", "Green"] }),
      ]),
    );
  });
});
