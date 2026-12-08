#!/usr/bin/env node
/**
 * Disposable Auth + Storage + Kong + Postgres verification stack.
 * NOT the everyday supabase_*_NIX project (ports 54321–54329 untouched).
 *
 * - Host ports: 127.0.0.1:15532 (db), 127.0.0.1:15521 (kong)
 * - Bridge with enable_ip_masquerade=false (defense in depth; not sole proof)
 * - Fail-closed netns sidecar (NET_ADMIN) lock+probe on db/auth/storage/kong
 * - Real GoTrue + storage-api (no storage table stubs)
 * - Path A: all migrations from zero
 * - Path B: bootstrap through PATH_B_TIP, seed Auth/Storage/moderation, then remaining
 *
 * Exit 0 = PASS, 1 = FAIL, 2 = BLOCKED/PARTIAL. Teardown fail → 1.
 */
import { spawn } from "node:child_process";
import { verifyMediaStorageTrust } from './lib/media-storage-trust-check.mjs';
import { REALTIME_STUB_SQL } from './lib/realtime-stub-sql.mjs';
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  finalExitCode,
  lockAndVerifyRequiredServices,
  performStackTeardown,
  resolveNetworkCidr,
} from "./lib/c3b-isolated-guards.mjs";
import {
  buildSafePsqlEnv,
  buildStrippedChildEnv,
} from "./lib/safe-psql-env.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS_DIR = join(ROOT, "supabase", "migrations");


export const HOST_DB_PORT = 15532;
export const HOST_API_PORT = 15521;
export const PATH_B_TIP = "20260831150000_pre_delivery_moderation_f0_budget.sql";

const IMAGE_PG = "public.ecr.aws/supabase/postgres:17.6.1.165";
const IMAGE_AUTH = "public.ecr.aws/supabase/gotrue:v2.193.0";
const IMAGE_STORAGE = "public.ecr.aws/supabase/storage-api:v1.65.1";
const IMAGE_KONG = "public.ecr.aws/supabase/kong:2.8.1";
const IMAGE_PEER = "c3b-alpine-iptables:3.20";
const PEER_DOCKERFILE = `FROM alpine:3.20
RUN apk add --no-cache iptables iproute2 busybox-extras
`;

/** Local-only Supabase demo JWT material — never prod / Azure vault. */
const JWT_SECRET = "super-secret-jwt-token-with-at-least-32-characters-long";
const ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const SERVICE_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";
const PGUSER = "postgres";
const PGPASSWORD = "postgres";

export function createDefaultRun() {
  return function run(cmd, args, opts = {}) {
    return new Promise((resolve) => {
      const child = spawn(cmd, args, {
        env: opts.env ?? process.env,
        cwd: opts.cwd || ROOT,
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => {
        stdout += d;
      });
      child.stderr.on("data", (d) => {
        stderr += d;
      });
      if (opts.input != null) child.stdin.end(opts.input);
      child.on("error", (error) => resolve({ status: 1, stdout, stderr: error.message }));
      child.on("close", (status) =>
        resolve({ status: status ?? 1, stdout, stderr }),
      );
    });
  };
}

function log(msg) {
  console.log(msg);
}

function resolvePath(deps) {
  const raw = String(deps.path ?? process.env.C3B_AUTHSTORE_PATH ?? "A").toUpperCase();
  if (raw !== "A" && raw !== "B") {
    throw new Error(`BLOCKED: path must be A|B, got ${raw}`);
  }
  return raw;
}

function migrationFiles() {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

function filesForPath(path) {
  const all = migrationFiles();
  if (path === "A") return { bootstrap: [], remaining: all };
  const tipIdx = all.indexOf(PATH_B_TIP);
  if (tipIdx < 0) {
    throw new Error(`BLOCKED: Path B tip missing: ${PATH_B_TIP}`);
  }
  return {
    bootstrap: all.slice(0, tipIdx + 1),
    remaining: all.slice(tipIdx + 1),
  };
}

function buildKongYml() {
  return `_format_version: "1.1"
services:
  - name: auth-v1
    url: http://auth:9999/
    routes:
      - name: auth-v1-all
        strip_path: true
        paths:
          - /auth/v1/
  - name: storage-v1
    url: http://storage:5000/
    routes:
      - name: storage-v1-all
        strip_path: true
        paths:
          - /storage/v1/
`;
}

/** Parse curl body + trailing HTTP code line written by -w. */
export function splitCurlHttp(stdout) {
  const text = String(stdout ?? "");
  const nl = text.lastIndexOf("\n");
  if (nl < 0) {
    const code = Number(text.trim());
    if (Number.isInteger(code) && code >= 100 && code <= 599) {
      return { body: "", status: code };
    }
    return { body: text, status: null };
  }
  const body = text.slice(0, nl);
  const status = Number(text.slice(nl + 1).trim());
  return {
    body,
    status: Number.isInteger(status) ? status : null,
  };
}

function curlEnv() {
  return buildStrippedChildEnv({ PATH: process.env.PATH, HOME: process.env.HOME });
}

/**
 * @param {{
 *   run?: ReturnType<typeof createDefaultRun>,
 *   path?: 'A'|'B'|string,
 * }} [deps]
 */
export async function runAuthStorageVerify(deps = {}) {
  const run = deps.run ?? createDefaultRun();
  const path = resolvePath(deps);
  const id = randomUUID().replace(/-/g, "").slice(0, 12);
  const runId = randomUUID();
  const network = `c3b-authstore-net-${id}`;
  const volume = `c3b-authstore-vol-${id}`;
  const dbName = `c3b-authstore-${id}-db`;
  const authName = `c3b-authstore-${id}-auth`;
  const storageName = `c3b-authstore-${id}-storage`;
  const kongName = `c3b-authstore-${id}-kong`;
  const containers = [];
  const volumes = [];
  let networkCreated = false;
  let tryExit = 1;
  let kongDir = "";

  async function psqlSql(sql, user = PGUSER) {
    return run(
      "psql",
      [
        "-X",
        "-v",
        "ON_ERROR_STOP=1",
        "-h",
        "127.0.0.1",
        "-p",
        String(HOST_DB_PORT),
        "-U",
        user,
        "-d",
        "postgres",
        "-At",
        "-c",
        sql,
      ],
      { env: buildSafePsqlEnv(PGPASSWORD) },
    );
  }

  async function psqlFile(file, variables = {}) {
    return run(
      "psql",
      [
        "-X",
        "-v",
        "ON_ERROR_STOP=1",
        "-h",
        "127.0.0.1",
        "-p",
        String(HOST_DB_PORT),
        "-U",
        PGUSER,
        "-d",
        "postgres",
        ...Object.entries(variables).flatMap(([name, value]) => ['-v', `${name}=${value}`]),
        "-f",
        file,
      ],
      { env: buildSafePsqlEnv(PGPASSWORD) },
    );
  }

  async function waitForPostgres(maxMs = 180_000) {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      const r = await psqlSql(
        "SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') AND EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='storage');",
      );
      if (r.status === 0 && r.stdout.trim() === "t") return true;
      await new Promise((res) => setTimeout(res, 2000));
    }
    return false;
  }

  async function waitHttp(url, maxMs = 120_000) {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      const r = await run(
        "curl",
        ["-sS", "-o", "/dev/null", "-w", "%{http_code}", url],
        { env: curlEnv() },
      );
      const code = Number(r.stdout.trim());
      if (r.status === 0 && code > 0 && code < 500) return true;
      await new Promise((res) => setTimeout(res, 2000));
    }
    return false;
  }

  async function applyMigrations(files) {
    for (const f of files) {
      log(`APPLY ${f}`);
      const applied = await psqlFile(join(MIGRATIONS_DIR, f));
      if (applied.status !== 0) {
        console.error(`FAIL: migration ${f}`, applied.stderr || applied.stdout);
        return false;
      }
    }
    return true;
  }

  async function runPgTap(label, file) {
    log(`RUN ${label}`);
    const tap = await psqlFile(file);
    const tapOut = tap.stdout + tap.stderr;
    if (tap.status !== 0 || /not ok /i.test(tapOut)) {
      console.error(`FAIL: ${label}`, tapOut);
      return false;
    }
    log(`${label}_OK`);
    return true;
  }

  async function httpJson(method, url, { headers = [], body, okStatuses }) {
    const args = ["-sS", "-X", method, url, "-w", "\n%{http_code}"];
    for (const h of headers) {
      args.push("-H", h);
    }
    if (body !== undefined) {
      args.push("--data-binary", body);
    }
    const r = await run("curl", args, { env: curlEnv() });
    if (r.status !== 0) {
      return { ok: false, detail: r.stderr || "curl failed", status: null, json: null, body: "" };
    }
    const { body: respBody, status } = splitCurlHttp(r.stdout);
    let json = null;
    try {
      json = respBody.trim() ? JSON.parse(respBody) : null;
    } catch {
      json = null;
    }
    const ok = okStatuses.includes(status) && json !== null;
    return { ok, status, json, body: respBody, detail: ok ? "ok" : `status=${status} body=${respBody.slice(0, 200)}` };
  }

  async function ensureBucket(name) {
    const created = await httpJson(
      "POST",
      `http://127.0.0.1:${HOST_API_PORT}/storage/v1/bucket`,
      {
        headers: [
          `apikey: ${SERVICE_KEY}`,
          `Authorization: Bearer ${SERVICE_KEY}`,
          "Content-Type: application/json",
        ],
        body: JSON.stringify({ id: name, name, public: false }),
        okStatuses: [200, 201],
      },
    );
    if (created.ok) return true;
    // already exists → GET must succeed
    const got = await httpJson(
      "GET",
      `http://127.0.0.1:${HOST_API_PORT}/storage/v1/bucket/${name}`,
      {
        headers: [
          `apikey: ${SERVICE_KEY}`,
          `Authorization: Bearer ${SERVICE_KEY}`,
        ],
        okStatuses: [200],
      },
    );
    return got.ok;
  }

  async function uploadObject(bucket, objectPath, content) {
    const url = `http://127.0.0.1:${HOST_API_PORT}/storage/v1/object/${bucket}/${objectPath}`;
    const r = await run(
      "curl",
      [
        "-sS",
        "-X",
        "POST",
        url,
        "-H",
        `apikey: ${SERVICE_KEY}`,
        "-H",
        `Authorization: Bearer ${SERVICE_KEY}`,
        "-H",
        "Content-Type: text/plain",
        "--data-binary",
        content,
        "-w",
        "\n%{http_code}",
      ],
      { env: curlEnv() },
    );
    if (r.status !== 0) {
      return { ok: false, detail: r.stderr || "upload curl failed" };
    }
    const { body, status } = splitCurlHttp(r.stdout);
    let json = null;
    try {
      json = body.trim() ? JSON.parse(body) : null;
    } catch {
      json = null;
    }
    if (![200, 201].includes(status) || !json) {
      return { ok: false, detail: `upload status=${status} body=${body.slice(0, 200)}` };
    }
    const row = await psqlSql(
      `SELECT COUNT(*)::int FROM storage.objects WHERE bucket_id='${bucket}' AND name='${objectPath}'`,
    );
    if (row.status !== 0 || Number(row.stdout.trim()) !== 1) {
      return {
        ok: false,
        detail: `exact object missing bucket=${bucket} name=${objectPath} count=${row.stdout.trim()}`,
      };
    }
    return { ok: true, detail: objectPath };
  }

  async function signupUser(email, password) {
    const r = await httpJson(
      "POST",
      `http://127.0.0.1:${HOST_API_PORT}/auth/v1/signup`,
      {
        headers: [`apikey: ${ANON_KEY}`, "Content-Type: application/json"],
        body: JSON.stringify({ email, password }),
        okStatuses: [200],
      },
    );
    if (!r.ok) return { ok: false, detail: r.detail };
    const userId = r.json?.user?.id || r.json?.id;
    if (!userId || typeof userId !== "string") {
      return { ok: false, detail: "signup JSON missing user.id" };
    }
    return { ok: true, userId, json: r.json };
  }

  try {
    log(`PATH=${path} RUN_ID=${runId}`);
    log(`PATH_B_TIP=${PATH_B_TIP}`);
    log(`IMAGES pg=${IMAGE_PG} auth=${IMAGE_AUTH} storage=${IMAGE_STORAGE} kong=${IMAGE_KONG}`);

    const peerImg = await run("docker", ["image", "inspect", IMAGE_PEER]);
    if (peerImg.status !== 0) {
      log(`BUILD_PEER_IMAGE ${IMAGE_PEER}`);
      const built = await run("docker", ["build", "-t", IMAGE_PEER, "-"], {
        cwd: ROOT,
        input: PEER_DOCKERFILE,
      });
      if (built.status !== 0) {
        console.error("BLOCKED: cannot build peer iptables image", built.stderr || built.stdout);
        tryExit = 2;
        return;
      }
    }

    // No IP masquerade → containers cannot NAT to the public Internet; host publish still works.
    const net = await run("docker", [
      "network",
      "create",
      "--opt",
      "com.docker.network.bridge.enable_ip_masquerade=false",
      network,
    ]);
    if (net.status !== 0) {
      console.error("BLOCKED: network create failed", net.stderr || net.stdout);
      tryExit = 2;
      return;
    }
    networkCreated = true;

    const vol = await run("docker", ["volume", "create", volume]);
    if (vol.status !== 0) {
      console.error("BLOCKED: volume create failed", vol.stderr || vol.stdout);
      tryExit = 2;
      return;
    }
    volumes.push(volume);

    const dbRun = await run("docker", [
      "run",
      "-d",
      "--name",
      dbName,
      "--network",
      network,
      "--network-alias",
      "db",
      "--cap-add=NET_ADMIN",
      "-e",
      `POSTGRES_PASSWORD=${PGPASSWORD}`,
      "-p",
      `127.0.0.1:${HOST_DB_PORT}:5432`,
      IMAGE_PG,
    ]);
    if (dbRun.status !== 0) {
      console.error("BLOCKED: db run failed", dbRun.stderr || dbRun.stdout);
      tryExit = 2;
      return;
    }
    containers.push(dbName);
    log("DB_STARTED");

    if (!(await waitForPostgres())) {
      console.error("BLOCKED: postgres on :15532 not ready");
      tryExit = 2;
      return;
    }
    log("POSTGRES_READY");

    const passInit = await psqlSql(
      "ALTER ROLE supabase_auth_admin WITH PASSWORD 'postgres'; ALTER ROLE supabase_storage_admin WITH PASSWORD 'postgres';",
      "supabase_admin",
    );
    if (passInit.status !== 0) {
      console.error(
        "BLOCKED: cannot set auth/storage role passwords",
        passInit.stderr || passInit.stdout,
      );
      tryExit = 2;
      return;
    }
    log("ROLE_PASSWORDS_OK");

    const authRun = await run("docker", [
      "run",
      "-d",
      "--name",
      authName,
      "--network",
      network,
      "--network-alias",
      "auth",
      "-e",
      "GOTRUE_API_HOST=0.0.0.0",
      "-e",
      "GOTRUE_API_PORT=9999",
      "-e",
      "API_EXTERNAL_URL=http://127.0.0.1:15521/auth/v1",
      "-e",
      "GOTRUE_DB_DRIVER=postgres",
      "-e",
      "GOTRUE_DB_DATABASE_URL=postgresql://supabase_auth_admin:postgres@db:5432/postgres",
      "-e",
      `GOTRUE_JWT_SECRET=${JWT_SECRET}`,
      "-e",
      "GOTRUE_JWT_AUD=authenticated",
      "-e",
      "GOTRUE_JWT_ISSUER=http://127.0.0.1:15521/auth/v1",
      "-e",
      "GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated",
      "-e",
      "GOTRUE_JWT_ADMIN_ROLES=service_role",
      "-e",
      "GOTRUE_SITE_URL=http://127.0.0.1:15521",
      "-e",
      "GOTRUE_URI_ALLOW_LIST=http://127.0.0.1:15521",
      "-e",
      "GOTRUE_DISABLE_SIGNUP=false",
      "-e",
      "GOTRUE_MAILER_AUTOCONFIRM=true",
      "-e",
      "GOTRUE_EXTERNAL_EMAIL_ENABLED=true",
      "-e",
      "GOTRUE_EXTERNAL_PHONE_ENABLED=false",
      "-e",
      "GOTRUE_EXTERNAL_APPLE_ENABLED=false",
      IMAGE_AUTH,
    ]);
    if (authRun.status !== 0) {
      console.error("BLOCKED: auth run failed", authRun.stderr || authRun.stdout);
      tryExit = 2;
      return;
    }
    containers.push(authName);

    const storageRun = await run("docker", [
      "run",
      "-d",
      "--name",
      storageName,
      "--network",
      network,
      "--network-alias",
      "storage",
      "--cap-add=NET_ADMIN",
      "-e",
      "DATABASE_URL=postgresql://supabase_storage_admin:postgres@db:5432/postgres",
      "-e",
      `PGRST_JWT_SECRET=${JWT_SECRET}`,
      "-e",
      `JWT_SECRET=${JWT_SECRET}`,
      "-e",
      `ANON_KEY=${ANON_KEY}`,
      "-e",
      `SERVICE_KEY=${SERVICE_KEY}`,
      "-e",
      "STORAGE_BACKEND=file",
      "-e",
      "FILE_STORAGE_BACKEND_PATH=/var/lib/storage",
      "-e",
      "TENANT_ID=stub",
      "-e",
      "GLOBAL_S3_BUCKET=stub",
      "-e",
      "REGION=local",
      "-e",
      "REQUEST_ALLOW_X_FORWARDED_PATH=true",
      "-v",
      `${volume}:/var/lib/storage`,
      IMAGE_STORAGE,
    ]);
    if (storageRun.status !== 0) {
      console.error("BLOCKED: storage run failed", storageRun.stderr || storageRun.stdout);
      tryExit = 2;
      return;
    }
    containers.push(storageName);

    kongDir = join(
      process.env.HOME || tmpdir(),
      ".nix-ops",
      "p0-3-c3b-audit-fixes",
      `kong-cfg-${id}`,
    );
    mkdirSync(kongDir, { recursive: true });
    writeFileSync(join(kongDir, "kong.yml"), buildKongYml());

    const kongRun = await run("docker", [
      "run",
      "-d",
      "--name",
      kongName,
      "--network",
      network,
      "--cap-add=NET_ADMIN",
      "-e",
      "KONG_DATABASE=off",
      "-e",
      "KONG_DECLARATIVE_CONFIG=/kong/kong.yml",
      "-e",
      "KONG_DNS_ORDER=LAST,A,CNAME",
      "-e",
      "KONG_PLUGINS=cors",
      "-p",
      `127.0.0.1:${HOST_API_PORT}:8000`,
      "-v",
      `${kongDir}:/kong:ro`,
      IMAGE_KONG,
    ]);
    if (kongRun.status !== 0) {
      console.error("BLOCKED: kong run failed", kongRun.stderr || kongRun.stdout);
      tryExit = 2;
      return;
    }
    containers.push(kongName);
    log("STACK_STARTED");

    await new Promise((res) => setTimeout(res, 3000));
    const authState = await run("docker", [
      "inspect",
      "-f",
      "{{.State.Running}}",
      authName,
    ]);
    if (authState.status !== 0 || authState.stdout.trim() !== "true") {
      const logs = await run("docker", ["logs", authName]);
      console.error(
        "BLOCKED: auth container not running",
        logs.stderr || logs.stdout || authState.stderr,
      );
      tryExit = 2;
      return;
    }
    log("AUTH_CONTAINER_RUNNING");

    if (!(await waitHttp(`http://127.0.0.1:${HOST_API_PORT}/auth/v1/health`))) {
      console.error("BLOCKED: auth via kong not ready");
      tryExit = 2;
      return;
    }
    log("AUTH_HTTP_READY");

    const cidrInfo = await resolveNetworkCidr(run, network);
    if (!cidrInfo.ok) {
      console.error("BLOCKED: cannot resolve network CIDR", cidrInfo.detail);
      tryExit = 2;
      return;
    }

    // Fail-closed: lock+probe each required service netns via NET_ADMIN sidecar.
    const required = [
      { name: dbName, internalPeer: { host: "127.0.0.1", port: 5432 } },
      { name: authName, internalPeer: { host: "db", port: 5432 } },
      { name: storageName, internalPeer: { host: "db", port: 5432 } },
      { name: kongName, internalPeer: { host: "auth", port: 9999 } },
    ];
    const locked = await lockAndVerifyRequiredServices(run, required, {
      image: IMAGE_PEER,
      cidr: cidrInfo.cidr,
      onSidecarCreated: (name) => {
        if (!containers.includes(name)) {
          containers.push(name);
        }
      },
    });
    if (!locked.ok) {
      if (locked.cleanupFailed) {
        console.error("FAIL: sidecar cleanup:", locked.detail);
        tryExit = 1;
      } else {
        console.error("BLOCKED: service netns egress lock/probe failed:", locked.detail);
        tryExit = 2;
      }
      return;
    }
    if (locked.locked.length !== required.length) {
      console.error(
        "BLOCKED: incomplete service netns lock",
        `locked=${locked.locked.join(",")} required=${required.map((s) => s.name).join(",")}`,
      );
      tryExit = 2;
      return;
    }
    log(
      `EGRESS_STACK_OK cidr=${cidrInfo.cidr} locked=${locked.locked.join(",")} ipv6=${locked.ipv6Enabled} mode=netns-sidecar`,
    );
    for (const d of locked.details) {
      log(
        `EGRESS_SVC_OK service=${d.name} ${d.detail}${d.peerDetail ? ` peer=${d.peerDetail}` : ""}`,
      );
    }

    const cron = await psqlSql("CREATE EXTENSION IF NOT EXISTS pg_cron;");
    if (cron.status !== 0) {
      console.error("FAIL: pg_cron", cron.stderr || cron.stdout);
      tryExit = 1;
      return;
    }

    const roleOk = await psqlSql(`
      DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE service_role NOLOGIN BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      GRANT service_role TO CURRENT_USER;
    `);
    if (roleOk.status !== 0) {
      console.error("PARTIAL: roles", roleOk.stderr || roleOk.stdout);
      tryExit = 2;
      return;
    }

    // Realtime is a separate service in Supabase; the bare Postgres image has no realtime.messages.
    const realtime = await psqlSql(REALTIME_STUB_SQL, "supabase_admin");
    if (realtime.status !== 0) {
      console.error("PARTIAL: realtime stubs", realtime.stderr || realtime.stdout);
      tryExit = 2;
      return;
    }
    log("REALTIME_STUB_OK");

    const { bootstrap, remaining } = filesForPath(path);
    let pathBSeed = null;

    if (bootstrap.length) {
      log(`PATH_B_BOOTSTRAP tip=${PATH_B_TIP} count=${bootstrap.length}`);
      if (!(await applyMigrations(bootstrap))) {
        tryExit = 1;
        return;
      }
      log("PATH_B_BOOTSTRAP_OK");

      const emailPre = `path-b-pre-${id}@example.invalid`;
      const emailPeer = `path-b-peer-${id}@example.invalid`;
      const password = "c3b-path-b-password-9";
      const userPre = await signupUser(emailPre, password);
      if (!userPre.ok) {
        console.error("FAIL: Path B pre-upgrade signup", userPre.detail);
        tryExit = 1;
        return;
      }
      const userPeer = await signupUser(emailPeer, password);
      if (!userPeer.ok) {
        console.error("FAIL: Path B pre-upgrade peer signup", userPeer.detail);
        tryExit = 1;
        return;
      }
      if (!(await ensureBucket("c3b-path-b"))) {
        console.error("FAIL: Path B pre-upgrade bucket");
        tryExit = 1;
        return;
      }
      const objectPath = `pre/${id}.txt`;
      const up = await uploadObject("c3b-path-b", objectPath, "path-b-pre-upgrade");
      if (!up.ok) {
        console.error("FAIL: Path B pre-upgrade upload", up.detail);
        tryExit = 1;
        return;
      }
      const jobMarker = `c3b-path-b-pre-${id}`;
      const seedSql = `
        INSERT INTO public.moderation_text_payloads(body)
        VALUES ('path-b-pre-upgrade-text')
        RETURNING id;
      `;
      const payload = await psqlSql(seedSql);
      if (payload.status !== 0 || !payload.stdout.trim()) {
        console.error("FAIL: Path B text payload", payload.stderr || payload.stdout);
        tryExit = 1;
        return;
      }
      const payloadId = payload.stdout.trim().split("\n")[0];
      const jobIns = await psqlSql(`
        INSERT INTO public.moderation_jobs(
          content_kind, text_payload_id, sender_id, receiver_id, status, client_message_id
        ) VALUES (
          'text',
          '${payloadId}'::uuid,
          '${userPre.userId}'::uuid,
          '${userPeer.userId}'::uuid,
          'pending',
          '${jobMarker}'
        )
        RETURNING id;
      `);
      if (jobIns.status !== 0 || !jobIns.stdout.trim()) {
        console.error("FAIL: Path B moderation job", jobIns.stderr || jobIns.stdout);
        tryExit = 1;
        return;
      }
      pathBSeed = {
        emailPre,
        userPreId: userPre.userId,
        userPeerId: userPeer.userId,
        objectPath,
        payloadId,
        jobId: jobIns.stdout.trim().split("\n")[0],
        jobMarker,
      };
      log(
        `PATH_B_SEED_OK user=${pathBSeed.userPreId} object=${objectPath} job=${pathBSeed.jobId}`,
      );
    }

    if (!(await applyMigrations(remaining))) {
      tryExit = 1;
      return;
    }
    log("MIGRATIONS_APPLIED");

    if (pathBSeed) {
      const userStill = await psqlSql(
        `SELECT COUNT(*)::int FROM auth.users WHERE id='${pathBSeed.userPreId}' AND email='${pathBSeed.emailPre}'`,
      );
      const objStill = await psqlSql(
        `SELECT COUNT(*)::int FROM storage.objects WHERE bucket_id='c3b-path-b' AND name='${pathBSeed.objectPath}'`,
      );
      const jobStill = await psqlSql(
        `SELECT COUNT(*)::int FROM public.moderation_jobs WHERE id='${pathBSeed.jobId}' AND client_message_id='${pathBSeed.jobMarker}' AND sender_id='${pathBSeed.userPreId}'`,
      );
      if (
        Number(userStill.stdout.trim()) !== 1 ||
        Number(objStill.stdout.trim()) !== 1 ||
        Number(jobStill.stdout.trim()) !== 1
      ) {
        console.error(
          "FAIL: Path B post-upgrade seed integrity",
          { userStill: userStill.stdout, objStill: objStill.stdout, jobStill: jobStill.stdout },
        );
        tryExit = 1;
        return;
      }
      log("PATH_B_POST_UPGRADE_SEED_OK");
    }

    const hasReserve = await psqlSql(
      `SELECT COUNT(*)::int FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname='public' AND p.proname='reserve_moderation_budget';`,
    );
    if (Number(hasReserve.stdout.trim()) < 1) {
      console.error("FAIL: reserve_moderation_budget missing");
      tryExit = 1;
      return;
    }

    const sentinel = await psqlSql(`
      CREATE TABLE IF NOT EXISTS private.c3b_isolated_run (
        run_id text PRIMARY KEY,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      DELETE FROM private.c3b_isolated_run;
      INSERT INTO private.c3b_isolated_run(run_id) VALUES ('${runId}');
    `);
    if (sentinel.status !== 0) {
      console.error("FAIL: sentinel", sentinel.stderr || sentinel.stdout);
      tryExit = 1;
      return;
    }
    log(`SENTINEL_OK ${runId}`);

    await psqlSql("CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;");
    for (const file of readdirSync(join(ROOT, 'supabase', 'tests')).filter((name) => name.endsWith('.sql')).sort()) {
      if (!(await runPgTap(file, join(ROOT, 'supabase', 'tests', file)))) {
        tryExit = 1;
        return;
      }
    }

    const race = await run(
      "node",
      [join(ROOT, "scripts", "c3b-f0-budget-concurrency.mjs")],
      {
        env: buildStrippedChildEnv({
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TMPDIR: process.env.TMPDIR,
          C3B_CONC_ALLOW_PORT: String(HOST_DB_PORT),
          C3B_CONC_DIRECT: "1",
          C3B_ISOLATED_RUN_ID: runId,
          SUPABASE_DB_URL: `postgresql://postgres:postgres@127.0.0.1:${HOST_DB_PORT}/postgres`,
        }),
      },
    );
    process.stdout.write(race.stdout);
    process.stderr.write(race.stderr);
    if (race.status !== 0) {
      console.error(`FAIL: DIRECT race exit=${race.status}`);
      tryExit = 1;
      return;
    }
    log("ISOLATED_DIRECT_RACE_OK");

    const email = `c3b-${id}@example.invalid`;
    const password = "c3b-test-password-9";
    const signup = await signupUser(email, password);
    if (!signup.ok) {
      console.error("FAIL: auth signup", signup.detail);
      tryExit = 1;
      return;
    }
    log(`AUTH_SIGNUP_OK user=${signup.userId}`);

    if (!(await ensureBucket("c3b-smoke"))) {
      console.error("FAIL: storage bucket");
      tryExit = 1;
      return;
    }
    log("STORAGE_BUCKET_OK");

    const smokeName = `smoke-${id}.txt`;
    const upload = await uploadObject("c3b-smoke", smokeName, "c3b-authstore-smoke");
    if (!upload.ok) {
      console.error("FAIL: storage upload", upload.detail);
      tryExit = 1;
      return;
    }
    log(`STORAGE_UPLOAD_OK name=${smokeName}`);

    // Real user JWTs exercise Storage API permission checks before object writes.
    const receiver = await signupUser(`c3b-receiver-${id}@example.invalid`, password);
    const senderToken = signup.json?.access_token;
    if (!receiver.ok || typeof senderToken !== 'string'
      || !/^[0-9a-f-]{36}$/i.test(signup.userId) || !/^[0-9a-f-]{36}$/i.test(receiver.userId)) {
      throw new Error('Storage trust fixture requires real Auth UUIDs and a user JWT');
    }
    const fixture = await psqlFile(join(ROOT, 'supabase/tests/fixtures/media_storage_trust.sql'), {
      sender_id: signup.userId, receiver_id: receiver.userId,
    });
    if (fixture.status !== 0) throw new Error(`Storage trust fixture failed: ${fixture.stderr}`);
    const objectUrl = `http://127.0.0.1:${HOST_API_PORT}/storage/v1/object/media-vault/nixes/${signup.userId}/storage-trust.jpg`;
    async function userObjectRequest(method, body) {
      const args = ['-sS', '-X', method, objectUrl, '-H', `Authorization: Bearer ${senderToken}`,
        '-H', `apikey: ${ANON_KEY}`, '-H', 'Content-Type: image/jpeg', '-w', '\n%{http_code}'];
      if (body !== undefined) args.push('--data-binary', body);
      const result = await run('curl', args, { env: curlEnv() });
      if (result.status !== 0) throw new Error('Storage user HTTP request failed');
      return splitCurlHttp(result.stdout);
    }
    await verifyMediaStorageTrust(userObjectRequest, async () => {
      const approved = await psqlFile(join(ROOT, 'supabase/tests/fixtures/media_storage_approve.sql'));
      if (approved.status !== 0) throw new Error(`Storage trust approval failed: ${approved.stderr}`);
    });
    log('STORAGE_USER_JWT_PENDING_WRITE_AND_APPROVED_FREEZE_OK');
    log(`status=PASS path=${path} auth+storage real stack`);
    tryExit = 0;
  } catch (err) {
    console.error(err);
    tryExit = 1;
  } finally {
    const { teardownOk, leftover } = await performStackTeardown(run, {
      containers,
      network: networkCreated ? network : "",
      volumes,
    });
    if (kongDir) {
      try {
        rmSync(kongDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
    if (!teardownOk) {
      console.error(
        `TEARDOWN_FAIL${leftover ? `: ${leftover}` : " (stack resources)"}`,
      );
    } else if (containers.length || networkCreated || volumes.length) {
      log("TEARDOWN_OK authstore stack removed");
    }
    return finalExitCode(tryExit, teardownOk);
  }
}

const isDirect =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirect) {
  runAuthStorageVerify()
    .then((code) => process.exit(code ?? 1))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
