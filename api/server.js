import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { timingSafeEqual, createHash, randomBytes } from "node:crypto";
import { Pool } from "pg";
import { createRemoteJWKSet, jwtVerify } from "jose";

const app = Fastify({ logger: true, trustProxy: true, bodyLimit: 16_384 });
const PORT = Number(process.env.PORT || 3000);
const TOKEN = process.env.CONTROL_TOKEN || "";
const WEBHOOK_URL = process.env.MACRODROID_WEBHOOK_URL || "";
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "";
const DATABASE_URL = process.env.DATABASE_URL || "";
const NEON_AUTH_BASE_URL = process.env.NEON_AUTH_BASE_URL || "";
const NEON_AUTH_JWKS_URL = process.env.NEON_AUTH_JWKS_URL || "";
const pool = DATABASE_URL ? new Pool({ connectionString:DATABASE_URL, max:5, idleTimeoutMillis:30_000, connectionTimeoutMillis:5_000 }) : null;
const JWKS = NEON_AUTH_JWKS_URL ? createRemoteJWKSet(new URL(NEON_AUTH_JWKS_URL)) : null;

const DEVICE_COMMANDS = new Set(["wifi_on","wifi_off","wifi_toggle","data_on","data_off","bluetooth_on","bluetooth_off","hotspot_on","hotspot_off","torch_on","torch_off","volume_max","dnd_off","dnd_silence","screen_on","screen_off","home","back","stop_sound","dns_set"]);

const COMMANDS = new Set([
  "wifi_on","wifi_off","wifi_toggle","data_on","data_off",
  "bluetooth_on","bluetooth_off","hotspot_on","hotspot_off",
  "torch_on","torch_off","volume_max","dnd_off","dnd_silence",
  "home","back","recent","quick_settings","screen_on","screen_off","stop_sound"
]);

const DNS_PROVIDERS = new Map([
  ["1.1.1.1", "one.one.one.one"],
  ["1.0.0.1", "one.one.one.one"],
  ["8.8.8.8", "dns.google"],
  ["8.8.4.4", "dns.google"],
  ["9.9.9.9", "dns.quad9.net"],
  ["149.112.112.112", "dns.quad9.net"]
]);

await app.register(helmet, { contentSecurityPolicy: false });
await app.register(cors, {
  origin: (origin, cb) => {
    if (!origin || !ALLOWED_ORIGIN || origin === ALLOWED_ORIGIN) return cb(null, true);
    cb(new Error("Origin not allowed"), false);
  },
  methods: ["GET","POST"],
  allowedHeaders: ["content-type","authorization"]
});
await app.register(rateLimit, { max: 30, timeWindow: "1 minute" });

function safeEqual(a, b) {
  const aa = Buffer.from(a);
  const bb = Buffer.from(b);
  return aa.length === bb.length && timingSafeEqual(aa, bb);
}
function authenticate(request, reply) {
  if (!TOKEN || !WEBHOOK_URL) {
    reply.code(503).send({ ok:false, error:"server_not_configured" });
    return false;
  }
  const header = request.headers.authorization || "";
  const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!supplied || !safeEqual(supplied, TOKEN)) {
    reply.code(401).send({ ok:false, error:"unauthorized" });
    return false;
  }
  return true;
}
function webhookTarget(params) {
  const target = new URL(WEBHOOK_URL);
  for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
  return target;
}
async function deliverToMacroDroid(request, reply, params, label) {
  let target;
  try {
    target = webhookTarget(params);
  } catch {
    return reply.code(503).send({ ok:false, error:"invalid_webhook_configuration" });
  }
  try {
    const response = await fetch(target, { method:"GET", signal:AbortSignal.timeout(12_000) });
    if (!response.ok) {
      request.log.warn({ status:response.status, command:label }, "MacroDroid webhook rejected request");
      return reply.code(502).send({ ok:false, error:"device_endpoint_error" });
    }
    return { ok:true, command:label, accepted:true, message:"Command delivered to MacroDroid. Android-side completion is not yet confirmed." };
  } catch (error) {
    request.log.error({ err:error, command:label }, "MacroDroid webhook request failed");
    return reply.code(502).send({ ok:false, error:"device_unreachable" });
  }
}
function resolveDnsProvider(input) {
  let value = input.trim().toLowerCase();
  if (value.endsWith(".")) value = value.slice(0, -1);
  if (DNS_PROVIDERS.has(value)) return DNS_PROVIDERS.get(value);
  if (/^[0-9.]+$/.test(value) || value.length > 253 || !value.includes(".")) return null;
  const labels = value.split(".");
  if (labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  return value;
}
function parseTerminalInput(input) {
  if (typeof input !== "string" || input.length > 180) return { error:"invalid_command" };
  const words = input.trim().toLowerCase().split(" ").filter(Boolean);
  if (words.length !== 3 || words[0] !== "dns" || words[1] !== "set") {
    return { error:"unsupported_terminal_command", message:"Currently supported: dns set 1.1.1.1 (or a DNS-over-TLS provider hostname)." };
  }
  const hostname = resolveDnsProvider(words[2]);
  if (!hostname) return { error:"unsupported_dns_provider", message:"Use a valid provider hostname or a supported DNS IP: 1.1.1.1, 8.8.8.8 or 9.9.9.9." };
  return { params:{ cmd:"dns_set", dns:hostname }, output:"Private DNS provider: " + hostname };
}

app.get("/healthz", async () => ({ ok:true, service:"remote-control-api", configured:Boolean(TOKEN && WEBHOOK_URL), accountsConfigured:Boolean(pool && JWKS && NEON_AUTH_BASE_URL) }));
app.get("/api/status", async (request, reply) => {
  if (!authenticate(request, reply)) return;
  return { ok:true, device:"reachable", commands:COMMANDS.size, terminalCommands:["dns set <provider>"] };
});
app.post("/api/commands", async (request, reply) => {
  if (!authenticate(request, reply)) return;
  const command = typeof request.body?.command === "string" ? request.body.command : "";
  if (!COMMANDS.has(command)) return reply.code(400).send({ ok:false, error:"unsupported_command" });
  return deliverToMacroDroid(request, reply, {cmd:command}, command);
});
app.post("/api/terminal", async (request, reply) => {
  if (!authenticate(request, reply)) return;
  const parsed = parseTerminalInput(request.body?.input);
  if (parsed.error) return reply.code(400).send({ ok:false, error:parsed.error, message:parsed.message });
  const result = await deliverToMacroDroid(request, reply, parsed.params, "dns_set");
  if (result?.ok) return { ...result, output:parsed.output };
  return result;
});


function bearerToken(request) {
  const header = request.headers.authorization || "";
  return header.startsWith("Bearer ") ? header.slice(7) : "";
}
async function requireUser(request, reply) {
  if (!pool || !JWKS || !NEON_AUTH_BASE_URL) {
    reply.code(503).send({ok:false,error:"account_auth_not_configured"});
    return null;
  }
  const token = bearerToken(request);
  if (!token) {
    reply.code(401).send({ok:false,error:"unauthorized"});
    return null;
  }
  try {
    const { payload } = await jwtVerify(token, JWKS, { issuer:NEON_AUTH_BASE_URL });
    if (typeof payload.sub !== "string") throw new Error("missing_subject");
    return payload.sub;
  } catch (error) {
    request.log.warn({ reason:error?.code || error?.name || "token_verification_failed" }, "Neon session token rejected");
    reply.code(401).send({ok:false,error:"invalid_session"});
    return null;
  }
}
async function requireDevice(request, reply) {
  if (!pool) {
    reply.code(503).send({ok:false,error:"database_not_configured"});
    return null;
  }
  const token = bearerToken(request);
  if (!token || token.length < 24) {
    reply.code(401).send({ok:false,error:"unauthorized"});
    return null;
  }
  const hash = createHash("sha256").update(token).digest();
  const result = await pool.query(
    "UPDATE public.devices SET last_seen_at=now(), status='online', updated_at=now() WHERE device_token_hash=$1 AND status <> 'revoked' RETURNING id",
    [hash]
  );
  if (!result.rowCount) {
    reply.code(401).send({ok:false,error:"invalid_device_token"});
    return null;
  }
  return result.rows[0].id;
}
function sha256(value) {
  return createHash("sha256").update(value).digest();
}

app.get("/api/me", async (request, reply) => {
  const userId = await requireUser(request, reply);
  if (!userId) return;
  const result = await pool.query(
    'SELECT id, name, email, image FROM neon_auth."user" WHERE id=$1',
    [userId]
  );
  if (!result.rowCount) return reply.code(401).send({ok:false,error:"account_not_found"});
  return {ok:true,user:result.rows[0]};
});

app.get("/api/devices", async (request, reply) => {
  const userId = await requireUser(request, reply);
  if (!userId) return;
  const result = await pool.query(
    `SELECT d.id, d.device_name, CASE WHEN d.last_seen_at IS NULL OR d.last_seen_at < now()-interval '2 minutes' THEN 'offline' ELSE d.status END AS status, d.macro_version, d.capabilities,
            d.last_seen_at, d.paired_at, dm.role, dm.permissions
       FROM public.devices d
       JOIN public.device_members dm ON dm.device_id=d.id
      WHERE dm.user_id=$1 AND d.status <> 'revoked'
      ORDER BY d.created_at DESC`,
    [userId]
  );
  return {ok:true,devices:result.rows};
});

app.post("/api/pairing-codes", {config:{rateLimit:{max:5,timeWindow:"1 minute"}}}, async (request, reply) => {
  const userId = await requireUser(request, reply);
  if (!userId) return;
  const code = randomBytes(6).toString("hex").toUpperCase();
  await pool.query(
    "INSERT INTO public.device_pairing_codes (code_hash, created_by_user_id, expires_at) VALUES ($1,$2,now()+interval '5 minutes')",
    [sha256(code), userId]
  );
  return {ok:true,code,expiresInSeconds:300,message:"Enter this one-time code in the device pairing step. It expires in five minutes."};
});

app.post("/api/pair/claim", {config:{rateLimit:{max:5,timeWindow:"1 minute"}}}, async (request, reply) => {
  if (!pool) return reply.code(503).send({ok:false,error:"database_not_configured"});
  const code = typeof request.body?.code === "string" ? request.body.code.trim().toUpperCase() : "";
  const deviceName = typeof request.body?.deviceName === "string" ? request.body.deviceName.trim().slice(0,80) : "Android device";
  const macroVersion = typeof request.body?.macroVersion === "string" ? request.body.macroVersion.trim().slice(0,32) : "unknown";
  if (!/^[A-F0-9]{12}$/.test(code)) return reply.code(400).send({ok:false,error:"invalid_pairing_code"});
  const token = randomBytes(32).toString("base64url");
  const tokenHash = sha256(token);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const pairing = await client.query(
      "SELECT id, created_by_user_id FROM public.device_pairing_codes WHERE code_hash=$1 AND consumed_at IS NULL AND expires_at>now() FOR UPDATE",
      [sha256(code)]
    );
    if (!pairing.rowCount) {
      await client.query("ROLLBACK");
      return reply.code(400).send({ok:false,error:"pairing_code_expired_or_used"});
    }
    const ownerId = pairing.rows[0].created_by_user_id;
    const device = await client.query(
      "INSERT INTO public.devices (owner_user_id,device_name,device_token_hash,status,macro_version,paired_at,last_seen_at) VALUES ($1,$2,$3,'offline',$4,now(),NULL) RETURNING id",
      [ownerId,deviceName || "Android device",tokenHash,macroVersion]
    );
    const deviceId = device.rows[0].id;
    await client.query(
      "INSERT INTO public.device_members (device_id,user_id,role,permissions) VALUES ($1,$2,'owner',$3::jsonb)",
      [deviceId,ownerId,JSON.stringify({commands:true,manage:true})]
    );
    await client.query(
      "UPDATE public.device_pairing_codes SET consumed_at=now(),claimed_device_id=$1 WHERE id=$2",
      [deviceId,pairing.rows[0].id]
    );
    await client.query("COMMIT");
    return {ok:true,deviceId,deviceToken:token,message:"Device paired. Store this token securely on the phone; it will not be shown again."};
  } catch (error) {
    await client.query("ROLLBACK");
    request.log.error({err:error},"Device pairing failed");
    return reply.code(500).send({ok:false,error:"pairing_failed"});
  } finally {
    client.release();
  }
});

app.post("/api/device/heartbeat", async (request, reply) => {
  const deviceId = await requireDevice(request, reply);
  if (!deviceId) return;
  return {ok:true,deviceId,receivedAt:new Date().toISOString()};
});

app.post("/api/device/events", async (request, reply) => {
  const deviceId = await requireDevice(request, reply);
  if (!deviceId) return;
  const eventType = typeof request.body?.eventType === "string" ? request.body.eventType.trim().slice(0,80) : "";
  const payload = request.body?.payload && typeof request.body.payload === "object" && !Array.isArray(request.body.payload) ? request.body.payload : {};
  if (!/^[a-zA-Z0-9_.-]{1,80}$/.test(eventType) || Buffer.byteLength(JSON.stringify(payload)) > 8192) {
    return reply.code(400).send({ok:false,error:"invalid_event"});
  }
  await pool.query(
    "INSERT INTO public.device_events (device_id,event_type,payload) VALUES ($1,$2,$3::jsonb)",
    [deviceId,eventType,JSON.stringify(payload)]
  );
  return {ok:true,accepted:true};
});

app.get("/api/device/commands", async (request, reply) => {
  const deviceId = await requireDevice(request, reply);
  if (!deviceId) return;
  const result = await pool.query(
    "UPDATE public.device_commands SET status='delivered',delivered_at=now() WHERE id IN (SELECT id FROM public.device_commands WHERE device_id=$1 AND status='queued' ORDER BY requested_at LIMIT 20 FOR UPDATE SKIP LOCKED) RETURNING id,command,parameters,requested_at",
    [deviceId]
  );
  return {ok:true,commands:result.rows};
});

app.get("/api/device/commands/next", async (request, reply) => {
  const deviceId = await requireDevice(request, reply);
  if (!deviceId) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `WITH candidate AS (
         SELECT id FROM public.device_commands
          WHERE device_id=$1 AND (
            status='queued' OR
            (status='delivered' AND delivered_at < now()-interval '2 minutes')
          )
          ORDER BY requested_at
          LIMIT 1
          FOR UPDATE SKIP LOCKED
       )
       UPDATE public.device_commands AS c
          SET status='delivered', delivered_at=now()
         FROM candidate
        WHERE c.id=candidate.id
        RETURNING c.id,c.command,c.parameters,c.requested_at`,
      [deviceId]
    );
    await client.query("COMMIT");
    if (!result.rowCount) return {ok:true,hasCommand:false,id:"",command:"",parameters:{}};
    const row=result.rows[0];
    return {ok:true,hasCommand:true,id:row.id,command:row.command,parameters:row.parameters||{},requestedAt:row.requested_at};
  } catch(error) {
    await client.query("ROLLBACK");
    request.log.error({err:error},"Device command poll failed");
    return reply.code(500).send({ok:false,error:"command_poll_failed"});
  } finally {
    client.release();
  }
});

app.post("/api/device/commands/:id/result", async (request, reply) => {
  const deviceId = await requireDevice(request, reply);
  if (!deviceId) return;
  const commandId = request.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(commandId)) return reply.code(400).send({ok:false,error:"invalid_command_id"});
  const success = request.body?.success === true;
  const resultData = request.body?.result && typeof request.body.result === "object" ? request.body.result : {};
  if (Buffer.byteLength(JSON.stringify(resultData)) > 8192) return reply.code(400).send({ok:false,error:"result_too_large"});
  const result = await pool.query(
    "UPDATE public.device_commands SET status=$1,completed_at=now(),result=$2::jsonb WHERE id=$3 AND device_id=$4 AND status='delivered' RETURNING id",
    [success ? "completed" : "failed",JSON.stringify(resultData),commandId,deviceId]
  );
  if (!result.rowCount) return reply.code(404).send({ok:false,error:"command_not_found"});
  return {ok:true,updated:true};
});

app.post("/api/devices/:deviceId/commands", async (request, reply) => {
  const userId = await requireUser(request, reply);
  if (!userId) return;
  const {deviceId} = request.params;
  if (!/^[0-9a-f-]{36}$/i.test(deviceId)) return reply.code(400).send({ok:false,error:"invalid_device_id"});
  const command = typeof request.body?.command === "string" ? request.body.command : "";
  let parameters = request.body?.parameters && typeof request.body.parameters === "object" && !Array.isArray(request.body.parameters) ? request.body.parameters : {};
  if (!DEVICE_COMMANDS.has(command)) return reply.code(400).send({ok:false,error:"unsupported_command"});
  if (Buffer.byteLength(JSON.stringify(parameters)) > 2048) return reply.code(400).send({ok:false,error:"parameters_too_large"});
  if (command === "dns_set") {
    const hostname = typeof parameters.hostname === "string" ? resolveDnsProvider(parameters.hostname) : null;
    if (!hostname) return reply.code(400).send({ok:false,error:"unsupported_dns_provider"});
    parameters = {hostname};
  } else if (Object.keys(parameters).length) {
    return reply.code(400).send({ok:false,error:"unexpected_command_parameters"});
  }
  const member = await pool.query(
    "SELECT role FROM public.device_members WHERE device_id=$1 AND user_id=$2",
    [deviceId,userId]
  );
  if (!member.rowCount || !["owner","admin","operator"].includes(member.rows[0].role)) {
    return reply.code(403).send({ok:false,error:"device_permission_denied"});
  }
  const inserted = await pool.query(
    "INSERT INTO public.device_commands (device_id,requested_by_user_id,command,parameters) VALUES ($1,$2,$3,$4::jsonb) RETURNING id,status,requested_at",
    [deviceId,userId,command,JSON.stringify(parameters)]
  );
  return {ok:true,command:inserted.rows[0],message:"Command queued for this device. MacroDroid will execute it on its next check-in."};
});

app.addHook("onClose", async () => { if (pool) await pool.end(); });

app.setErrorHandler((error, request, reply) => {
  request.log.error(error);
  reply.code(error.statusCode || 500).send({ ok:false, error:"request_failed" });
});
app.listen({ port:PORT, host:"0.0.0.0" }).catch(error => {
  app.log.error(error);
  process.exit(1);
});
