import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const cli = path.resolve("deploy/veltic");
const fakeDocker = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.DOCKER_TEST_LOG, JSON.stringify(args) + '\\n');
let command = args;
if (args[0] === 'compose') {
  if (args[1] === 'version') process.exit(0);
  command = args.slice(args.indexOf('-f') + 2);
  if (command[0] === 'ps' && command.at(-1) === process.env.DOCKER_TEST_RUNNING) console.log('compose-running');
  if (command.includes('pg_dump')) process.stdout.write('database snapshot');
  if (command.includes('pg_dump') && process.env.DOCKER_TEST_FAIL_DUMP) process.exit(9);
  if (command.includes('pg_restore') && process.env.DOCKER_TEST_FAIL_RESTORE) process.exit(8);
  if (command.includes('tar')) process.stdout.write(fs.readFileSync(process.env.DOCKER_TEST_TAR));
  if (command.includes('sh') && command.at(-1).includes('cat >/data/instance/.last-backup.json.tmp')) {
    if (process.env.DOCKER_TEST_FAIL_RECORD) process.exit(7);
    fs.writeFileSync(process.env.DOCKER_TEST_RECORD, fs.readFileSync(0));
  }
  process.exit(0);
}
if (command[0] === 'network') {
  if (command.at(-1) === 'veltic-egress') console.log('egress-proxy');
  if (command.at(-1) === 'workspace-net') console.log('egress-proxy\\nworkspace');
}
if (command[0] === 'inspect') {
  const format = command[2];
  if (format.includes('veltic.workspace')) console.log('private-workspace');
  if (format.includes('veltic.egress-network')) console.log('workspace-net');
  if (format.includes('veltic.runner-instance')) console.log('a87a1912-286c-4eaf-9736-a447530da880');
  if (format.includes('.State.Running')) console.log('true false');
  if (format.includes('com.docker.compose.project.working_dir')) console.log('/unrelated/project');
}
if (command[0] === 'ps' && process.env.DOCKER_TEST_FOREIGN_PROJECT) console.log('foreign-project-container');
`;

function fixture() {
  const directory = mkdtempSync(path.join(tmpdir(), "veltic-operations-test-"));
  const bin = path.join(directory, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "docker"), fakeDocker);
  chmodSync(path.join(bin, "docker"), 0o755);
  const data = path.join(directory, "archive-data");
  mkdirSync(path.join(data, "instance"), { recursive: true });
  writeFileSync(path.join(data, "instance", "test-secret"), "retained-secret");
  const archive = path.join(directory, "fixture.tar.gz");
  execFileSync("tar", ["-C", data, "-czf", archive, "."]);
  writeFileSync(path.join(directory, ".veltic-managed"), "veltic-install-format=1\n");
  writeFileSync(path.join(directory, ".env"), "VELTIC_VERSION=test-tag\n");
  writeFileSync(path.join(directory, "docker-compose.yml"), "services: {}\n");
  const log = path.join(directory, "docker.jsonl");
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    VELTIC_DIR: directory,
    DOCKER_TEST_LOG: log,
    DOCKER_TEST_TAR: archive,
    DOCKER_TEST_RECORD: path.join(directory, "last-backup.json"),
    DOCKER_TEST_RUNNING: "veltic",
  };
  return {
    directory,
    record: () => readFileSync(path.join(directory, "last-backup.json"), "utf8"),
    run: (args, extra = {}) => spawnSync("bash", [cli, ...args], { env: { ...env, ...extra }, encoding: "utf8" }),
    calls: () => readFileSync(log, "utf8").trim().split("\n").map(JSON.parse),
    clear: () => writeFileSync(log, ""),
    close: () => rmSync(directory, { recursive: true, force: true }),
  };
}

test("backup quiesces only instance workspace networks, saves database and instance secrets, and resumes prior services", () => {
  const f = fixture();
  try {
    const backup = path.join(f.directory, "saved");
    const result = f.run(["backup", backup]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(path.join(backup, "database.dump"), "utf8"), "database snapshot");
    assert.match(
      execFileSync("tar", ["-tzf", path.join(backup, "data.tar.gz")], { encoding: "utf8" }),
      /instance\/test-secret/,
    );
    const calls = f.calls();
    const stop = calls.findIndex((args) => args.includes("stop"));
    const dump = calls.findIndex((args) => args.includes("pg_dump"));
    assert.ok(stop >= 0 && dump > stop);
    assert.deepEqual(
      calls.filter((args) => args[0] === "pause"),
      [
        ["pause", "egress-proxy"],
        ["pause", "workspace"],
      ],
    );
    assert.deepEqual(
      calls.filter((args) => args[0] === "unpause"),
      [
        ["unpause", "egress-proxy"],
        ["unpause", "workspace"],
      ],
    );
    assert.deepEqual(
      calls.filter((args) => args.includes("up")).map((args) => args.slice(-3)),
      [["up", "-d", "veltic"]],
    );
  } finally {
    f.close();
  }
});

test("backup records its completion time for Organization -> Instance, and restore keeps the current record", () => {
  const f = fixture();
  try {
    const backup = path.join(f.directory, "saved");
    const result = f.run(["backup", backup]);
    assert.equal(result.status, 0, result.stderr);
    const created = /^created=(.+)$/m.exec(readFileSync(path.join(backup, "manifest"), "utf8"))?.[1];
    assert.ok(created);
    assert.deepEqual(JSON.parse(f.record()), { version: 1, lastAt: created });
    const calls = f.calls();
    const archive = calls.findIndex((args) => args.includes("tar"));
    const record = calls.findIndex((args) => args.at(-1).includes("last-backup.json"));
    assert.ok(archive >= 0 && record > archive, "the record is written after the archive is complete");
    assert.ok(record < calls.findIndex((args) => args.slice(-3).join(" ") === "up -d veltic"));
    f.clear();
    assert.equal(f.run(["restore", backup, "--yes"]).status, 0);
    const script =
      f
        .calls()
        .find((args) => args.at(-1).includes("tar -C /data"))
        ?.at(-1) ?? "";
    assert.match(script, /! -name runner ! -name last-backup\.json/);
    assert.match(script, /tar -C \/data --exclude=instance\/last-backup\.json -xzf -/);
    const unrecorded = f.run(["backup", path.join(f.directory, "second")], { DOCKER_TEST_FAIL_RECORD: "1" });
    assert.equal(unrecorded.status, 0, unrecorded.stderr);
    assert.match(unrecorded.stderr, /backup is complete, but its time could not be recorded/);
  } finally {
    f.close();
  }
});

test("restore refuses corrupted backups before stopping any service", () => {
  const f = fixture();
  try {
    const backup = path.join(f.directory, "saved");
    assert.equal(f.run(["backup", backup]).status, 0);
    writeFileSync(path.join(backup, "database.dump"), "corrupted");
    f.clear();
    const result = f.run(["restore", backup, "--yes"]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /checksum verification failed/);
    assert.equal(
      f.calls().some((args) => args.includes("stop")),
      false,
    );
  } finally {
    f.close();
  }
});

test("backup refuses a foreign Compose project and recovers services after dump failure", () => {
  const f = fixture();
  try {
    const backup = path.join(f.directory, "saved");
    const refused = f.run(["backup", backup], { DOCKER_TEST_FOREIGN_PROJECT: "1" });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /belongs to \/unrelated\/project/);
    assert.equal(
      f.calls().some((args) => args.includes("stop")),
      false,
    );
    f.clear();
    const failure = f.run(["backup", backup], { DOCKER_TEST_FAIL_DUMP: "1" });
    assert.notEqual(failure.status, 0);
    assert.ok(f.calls().some((args) => args.slice(-3).join(" ") === "up -d veltic"));
    assert.ok(f.calls().some((args) => args[0] === "unpause"));
    assert.equal(spawnSync("test", ["-e", backup]).status, 1);
  } finally {
    f.close();
  }
});

test("failed restore stays offline and successful restore leaves old workspace containers stopped", () => {
  const f = fixture();
  try {
    const backup = path.join(f.directory, "saved");
    assert.equal(f.run(["backup", backup]).status, 0);
    f.clear();
    const failure = f.run(["restore", backup, "--yes"], { DOCKER_TEST_FAIL_RESTORE: "1" });
    assert.notEqual(failure.status, 0);
    assert.equal(
      f.calls().some((args) => args.includes("up")),
      false,
    );
    f.clear();
    const success = f.run(["restore", backup, "--yes"]);
    assert.equal(success.status, 0, success.stderr);
    assert.ok(f.calls().some((args) => args.join(" ") === "stop workspace"));
    assert.ok(
      f.calls().some((args) => args.includes("pg_restore") && args.includes("--create") && args.includes("postgres")),
    );
    assert.ok(f.calls().some((args) => args.slice(-5).join(" ") === "up -d postgres veltic runner"));
  } finally {
    f.close();
  }
});

test("installer help is unprivileged and deployment keeps Docker access out of the API", () => {
  const help = spawnSync("bash", ["install.sh", "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--domain/);
  const compose = readFileSync("deploy/docker-compose.yml", "utf8");
  const app = compose.split("  veltic:\n")[1].split("\n  runner:")[0];
  assert.equal(app.includes("docker.sock"), false);
  assert.match(compose, /postgres-data:\/var\/lib\/postgresql/);
  const runner = compose.split("  runner:\n")[1].split("\n  caddy:")[0];
  assert.equal(runner.includes("veltic-data:"), false);
  assert.match(runner, /runner-enrollment:\/enrollment:ro/);
});

test("encrypted backups never publish plaintext and require the passphrase before stopping restore services", () => {
  const f = fixture();
  try {
    const passphrase = path.join(f.directory, "passphrase");
    writeFileSync(passphrase, "correct horse battery staple\n", { mode: 0o600 });
    const backup = path.join(f.directory, "encrypted");
    const encrypted = f.run(["backup", backup, "--encrypt", "--passphrase-file", passphrase]);
    assert.equal(encrypted.status, 0, encrypted.stderr);
    assert.equal(spawnSync("test", ["-e", path.join(backup, "database.dump")]).status, 1);
    assert.equal(spawnSync("test", ["-e", path.join(backup, "data.tar.gz")]).status, 1);
    assert.equal(
      readFileSync(path.join(backup, "database.dump.gpg")).includes(Buffer.from("database snapshot")),
      false,
    );
    assert.equal(readFileSync(path.join(backup, "manifest"), "utf8").startsWith("format=2\n"), true);
    f.clear();
    writeFileSync(passphrase, "incorrect passphrase for restore\n");
    const wrong = f.run(["restore", backup, "--yes", "--passphrase-file", passphrase]);
    assert.notEqual(wrong.status, 0);
    assert.match(wrong.stderr, /decryption failed/);
    assert.equal(
      f.calls().some((args) => args.includes("stop")),
      false,
    );
    f.clear();
    writeFileSync(passphrase, "correct horse battery staple\n");
    const restored = f.run(["restore", backup, "--yes", "--passphrase-file", passphrase]);
    assert.equal(restored.status, 0, restored.stderr);
    assert.ok(f.calls().some((args) => args.includes("pg_restore")));
  } finally {
    f.close();
  }
});

test("deployment files pin releases, isolate database networking and reserve the trusted Caddy address", () => {
  const installer = readFileSync("install.sh", "utf8");
  const release = /release_version=(v\d+\.\d+\.\d+)/.exec(installer)?.[1];
  assert.equal(release, "v0.1.0");
  assert.match(installer, /raw\.githubusercontent\.com\/\$source_repository\/\$version\/deploy\/\$file/);
  assert.equal(installer.includes('"$version" == main'), false);
  for (const filename of ["deploy/docker-compose.yml", "deploy/coolify/docker-compose.yml"]) {
    const compose = readFileSync(filename, "utf8");
    assert.equal(compose.includes("VELTIC_VERSION:-main"), false);
    assert.ok(compose.includes(`VELTIC_VERSION:-${release}`));
    const postgres = compose.split("  postgres:\n")[1].split("\n  veltic:")[0];
    assert.match(postgres, /networks: \[backend\]/);
    const app = compose.split("  veltic:\n")[1].split("\n  runner:")[0];
    assert.match(app, /networks: \[(?:control|default), backend, egress\]/);
    assert.match(compose, /backend:\n    internal: true/);
  }
  const compose = readFileSync("deploy/docker-compose.yml", "utf8");
  assert.match(compose, /RUNNER_LEGACY_NETWORK: \$\{VELTIC_NETWORK:-veltic-control\}/);
  assert.match(compose, /ip_range: \$\{VELTIC_DYNAMIC_RANGE:-172\.30\.212\.128\/25\}/);
  assert.match(compose, /ipv4_address: \$\{VELTIC_CADDY_IP:-172\.30\.212\.10\}/);
  assert.match(
    readFileSync("deploy/coolify/docker-compose.yml", "utf8"),
    /API_TRUSTED_PROXIES: \$\{API_TRUSTED_PROXIES:\?/,
  );
});

test("the public app denies framing and internal TLS authorization routes", () => {
  const app = readFileSync("deploy/Caddyfile", "utf8").split("{$VELTIC_DOMAIN} {")[1].split("# A catch-all")[0];
  assert.match(app, /X-Frame-Options DENY/);
  assert.match(app, /frame-ancestors 'none'/);
  assert.match(app, /respond \/internal\/\* 404/);
  assert.equal(readFileSync("Dockerfile", "utf8").includes("gh auth git-credential"), false);
});

test("sandbox installer is checksum-verified before execution and external image references use digests", () => {
  const sandbox = readFileSync("images/sandbox/Dockerfile", "utf8");
  assert.equal(sandbox.includes("https://x.ai/cli/install.sh |"), false);
  const checksum = sandbox.indexOf("bdd23859b10bd0c1492ffc3443e8413b73a9b09966d48d4d3fa32121043956fc");
  assert.ok(checksum > 0 && checksum < sandbox.indexOf("bash /tmp/grok-install.sh"));
  for (const filename of ["Dockerfile", "apps/runner/Dockerfile", "images/sandbox/Dockerfile"]) {
    const dockerfile = readFileSync(filename, "utf8");
    for (const [, image] of dockerfile.matchAll(/^FROM (\S+)/gm)) {
      if (image.includes(":")) assert.match(image, /@sha256:[a-f0-9]{64}$/);
    }
  }
});

test("an update names the running version and does not send the operator to /setup again", () => {
  const installer = readFileSync("install.sh", "utf8");
  const ending = installer.slice(installer.lastIndexOf("\nif ((existing)); then\n"));
  const [update, rest] = ending.split("\nelse\n");
  const fresh = rest.split("\nfi\n")[0];
  assert.match(update, /Veltic is ready: %s is running\. Open https:\/\/%s/);
  assert.doesNotMatch(update, /\/setup|enter this code/);
  assert.match(fresh, /Veltic is ready\. Open https:\/\/%s\/setup/);
  assert.match(fresh, /enter this code/);
});
