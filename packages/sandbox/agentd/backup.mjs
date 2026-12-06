import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const MAX_DUMP_BYTES = 64 * 1024 * 1024;
const quote = (value) => `'${value.replaceAll("'", "''")}'`;
const refuse = (message) => Object.assign(new Error(message), { status: 400 });

export function createDatabaseBackups({ root, env = process.env, exec = execute }) {
  const within = async (value, parent = false) => {
    if (typeof value !== "string" || !value || path.isAbsolute(value) || value.split(/[\\/]/).includes(".."))
      throw refuse("Database path must stay within the workspace");
    const file = path.resolve(root, value);
    const base = await realpath(root);
    if (parent) {
      const pieces = path.relative(path.resolve(root), path.dirname(file)).split(path.sep).filter(Boolean);
      let current = path.resolve(root);
      for (const piece of pieces) {
        current = path.join(current, piece);
        await mkdir(current).catch((error) => {
          if (error.code !== "EEXIST") throw error;
        });
        const canonical = await realpath(current);
        if (canonical !== base && !canonical.startsWith(`${base}${path.sep}`))
          throw refuse("Database path must stay within the workspace");
      }
    }
    const existing = await realpath(parent ? path.dirname(file) : file);
    if (existing !== base && !existing.startsWith(`${base}${path.sep}`))
      throw refuse("Database path must stay within the workspace");
    return file;
  };
  const connection = (target) => {
    let url;
    try {
      url = new URL(target);
    } catch {
      throw refuse("Invalid local Postgres connection");
    }
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.search ||
      url.hash
    )
      throw refuse("Postgres backups require a local database connection");
    const database = decodeURIComponent(url.pathname.slice(1));
    if (!database) throw refuse("A Postgres database name is required");
    return {
      ...Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("PG"))),
      VELTIC_AGENTD_TOKEN: "",
      PGHOST: url.hostname.replace(/^\[|\]$/g, ""),
      PGPORT: url.port || "5432",
      PGUSER: decodeURIComponent(url.username) || "postgres",
      PGPASSWORD: decodeURIComponent(url.password),
      PGDATABASE: database,
      PGCONNECT_TIMEOUT: "10",
    };
  };
  const command = async (binary, args, processEnv = env) => {
    try {
      return await exec(binary, args, { env: processEnv, timeout: 120_000, maxBuffer: 1024 * 1024 });
    } catch {
      throw new Error(`${binary} failed while copying app data`);
    }
  };
  const temporary = async (work) => {
    const dir = await mkdtemp(path.join(tmpdir(), "veltic-data-"));
    try {
      return await work(path.join(dir, "database"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
  return {
    async dump(declaration) {
      return temporary(async (file) => {
        if (declaration.kind === "postgres") {
          await command(
            "pg_dump",
            ["--format=custom", "--no-owner", "--no-acl", "--file", file],
            connection(declaration.target),
          );
        } else if (declaration.kind === "sqlite") {
          const source = await within(declaration.target);
          await command("sqlite3", [source, `.backup ${quote(file)}`]);
        } else throw refuse("Unsupported app database");
        if ((await stat(file)).size > MAX_DUMP_BYTES) throw new Error("App data dump exceeds the 64 MB backup limit");
        const bytes = await readFile(file);
        return { base64: bytes.toString("base64") };
      });
    },
    async restore({ declaration, base64 }) {
      if (
        typeof base64 !== "string" ||
        base64.length > Math.ceil(MAX_DUMP_BYTES / 3) * 4 ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)
      )
        throw refuse("Invalid app database dump");
      return temporary(async (file) => {
        await writeFile(file, Buffer.from(base64, "base64"), { mode: 0o600 });
        if (declaration.kind === "postgres") {
          const pg = connection(declaration.target);
          await command(
            "pg_restore",
            ["--clean", "--if-exists", "--no-owner", "--no-acl", "--exit-on-error", "--dbname", pg.PGDATABASE, file],
            pg,
          );
        } else if (declaration.kind === "sqlite") {
          const destination = await within(declaration.target, true);
          const sibling = `${destination}.veltic-restore`;
          await rm(sibling, { force: true });
          try {
            await command("sqlite3", [file, `.backup ${quote(sibling)}`]);
            await rename(sibling, destination);
            await rm(`${destination}-wal`, { force: true });
            await rm(`${destination}-shm`, { force: true });
          } finally {
            await rm(sibling, { force: true });
          }
        } else throw refuse("Unsupported app database");
        return { ok: true };
      });
    },
  };
}
