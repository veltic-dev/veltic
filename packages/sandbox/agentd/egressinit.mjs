import { execFileSync, spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createEgressService } from "./egressadmin.mjs";
import { loadOrCreateCa } from "./egressca.mjs";
import { createFirewallCollector, nftRules } from "./egressrules.mjs";
import { secureFlyApi } from "./isolation.mjs";

const mode = process.env.VELTIC_EGRESS_MODE ?? "fly";
const uid = 1000;
const adminToken = process.env.VELTIC_EGRESS_ADMIN_TOKEN;
const agentdToken = process.env.VELTIC_AGENTD_TOKEN;
const reportToken = process.env.VELTIC_EGRESS_REPORT_TOKEN;
const stateDir = "/var/lib/veltic-egress";
const CA_FILE = "/usr/local/share/ca-certificates/veltic-egress.crt";
const SYSTEM_BUNDLE = "/etc/ssl/certs/ca-certificates.crt";
if (process.getuid() !== 0) throw new Error("Sandbox networking must be initialized as root");
if (mode !== "workspace" && !adminToken) throw new Error("A separate egress admin token is required");
if (mode === "fly") secureFlyApi();

let agentd;
let service;
if (process.env.VELTIC_SANDBOX_EXPIRES_AT) {
  const deadline = Number(process.env.VELTIC_SANDBOX_EXPIRES_AT);
  const remaining = deadline - Date.now();
  if (!Number.isSafeInteger(deadline) || remaining > 86_400_000)
    throw new Error("A sandbox deadline must be within 24 hours");
  if (remaining <= 0) process.exit(0);
  setTimeout(() => {
    if (agentd) agentd.kill("SIGTERM");
    else process.exit(0);
    setTimeout(() => process.exit(0), 5000);
  }, remaining);
}

/* The secrets broker's CA joins the system store, so tools verifying against it accept the
   proxy's certificates for bound hosts; runtimes with their own stores are pointed at it. */
function trustCa(pem) {
  if (!new X509Certificate(pem).ca) throw new Error("The egress certificate authority is not a CA certificate");
  mkdirSync("/usr/local/share/ca-certificates", { recursive: true });
  writeFileSync(CA_FILE, pem, { mode: 0o644 });
  execFileSync("update-ca-certificates", [], { stdio: ["ignore", "ignore", "inherit"], timeout: 60_000 });
  return {
    NODE_EXTRA_CA_CERTS: CA_FILE,
    DENO_CERT: CA_FILE,
    SSL_CERT_FILE: SYSTEM_BUNDLE,
    REQUESTS_CA_BUNDLE: SYSTEM_BUNDLE,
    CURL_CA_BUNDLE: SYSTEM_BUNDLE,
  };
}
/* Docker: the proxy container keeps the CA key; the driver hands the workspace the certificate.
   Sandboxes created before the broker have neither and report `intercepting: false`.
   Fly: root holds the key in its 0700 state directory, which UID 1000 cannot read. */
let ca = null;
let trust = {};
if (mode === "proxy" && process.env.VELTIC_EGRESS_INTERCEPT === "1") ca = loadOrCreateCa(stateDir);
if (mode === "workspace" && process.env.VELTIC_EGRESS_CA_PEM) trust = trustCa(process.env.VELTIC_EGRESS_CA_PEM);
if (mode === "fly")
  try {
    ca = loadOrCreateCa(stateDir);
    trust = trustCa(ca.cert);
  } catch (error) {
    console.warn(`Brokered secrets are unavailable in this sandbox: ${error.message}`);
    ca = null;
  }

if (mode !== "workspace") {
  service = createEgressService({
    stateDir,
    adminToken,
    reportToken,
    initialPolicy: JSON.parse(process.env.VELTIC_EGRESS_POLICY ?? "{}"),
    ca,
    agentd: mode === "fly" ? { host: "127.0.0.1", port: 18082 } : { host: "workspace", port: 8080 },
  });
  service.proxy.server.listen(18080, mode === "fly" ? "127.0.0.1" : "0.0.0.0");
  service.admin.listen(8080, "0.0.0.0");
}

if (mode !== "proxy") {
  const rules = nftRules(uid, mode === "workspace" ? process.env.VELTIC_EGRESS_PROXY_IP : null);
  if (mode === "workspace" && !process.env.VELTIC_EGRESS_PROXY_IP)
    throw new Error("Docker requires its external egress proxy");
  /* Any missing capability, nft binary or kernel support stops startup before commands run. */
  execFileSync("nft", ["-f", "-"], { input: rules, stdio: ["pipe", "inherit", "inherit"] });
  if (!agentdToken) throw new Error("VELTIC_AGENTD_TOKEN is required");
  execFileSync("chown", ["-R", "1000:1000", "/workspace"]);
  const proxyUrl =
    mode === "workspace" ? `http://${process.env.VELTIC_EGRESS_PROXY_IP}:18080` : "http://127.0.0.1:18080";
  const env = {
    ...process.env,
    ...trust,
    HOME: "/home/node",
    USER: "node",
    LOGNAME: "node",
    VELTIC_AGENTD_TOKEN_FD: "3",
    VELTIC_AGENTD_PORT: mode === "fly" ? "18082" : "8080",
    VELTIC_AGENTD_HOST: mode === "fly" ? "127.0.0.1" : "0.0.0.0",
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    ALL_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    all_proxy: proxyUrl,
    NO_PROXY: "localhost,127.0.0.1,::1",
    no_proxy: "localhost,127.0.0.1,::1",
    NODE_USE_ENV_PROXY: "1",
  };
  for (const key of [
    "VELTIC_AGENTD_TOKEN",
    "VELTIC_EGRESS_ADMIN_TOKEN",
    "VELTIC_EGRESS_REPORT_TOKEN",
    "VELTIC_EGRESS_POLICY",
    "VELTIC_EGRESS_MODE",
    "VELTIC_EGRESS_PROXY_IP",
    "VELTIC_EGRESS_CA_PEM",
    "VELTIC_EGRESS_INTERCEPT",
  ])
    delete env[key];
  agentd = spawn(
    "setpriv",
    [
      "--reuid=1000",
      "--regid=1000",
      "--clear-groups",
      "--bounding-set=-all",
      "--inh-caps=-all",
      "--ambient-caps=-all",
      "--no-new-privs",
      process.execPath,
      "/opt/veltic/agentd.mjs",
    ],
    { env, stdio: ["ignore", "inherit", "inherit", "pipe"] },
  );
  agentd.stdio[3].end(agentdToken);
  agentd.on("error", (error) => {
    console.error(error);
    process.exit(1);
  });
  agentd.on("exit", (code) => process.exit(code ?? 1));
  const collectDenials = createFirewallCollector();
  setInterval(() => {
    try {
      const table = JSON.parse(
        execFileSync("nft", ["-j", "list", "table", "inet", "veltic_egress"], { encoding: "utf8", timeout: 2000 }),
      );
      for (const destination of collectDenials(table)) {
        if (mode === "fly") service?.proxy.recordDirectDenial(destination);
        else {
          const request = http.request(
            {
              hostname: process.env.VELTIC_EGRESS_PROXY_IP,
              port: 18080,
              path: "/_veltic/firewall-denied",
              method: "POST",
              headers: { "content-type": "application/json", "x-veltic-report-token": reportToken },
              timeout: 2000,
            },
            (response) => response.resume(),
          );
          request.on("error", () => {});
          request.on("timeout", () => request.destroy());
          request.end(JSON.stringify(destination));
        }
      }
    } catch (error) {
      console.warn(`Cannot collect egress firewall counters: ${error.message}`);
    }
  }, 5000).unref();
}

for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () => {
    if (agentd) agentd.kill(signal);
    else process.exit(0);
  });
