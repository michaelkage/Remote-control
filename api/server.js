import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { timingSafeEqual } from "node:crypto";

const app = Fastify({ logger: true, trustProxy: true, bodyLimit: 16_384 });
const PORT = Number(process.env.PORT || 3000);
const TOKEN = process.env.CONTROL_TOKEN || "";
const WEBHOOK_URL = process.env.MACRODROID_WEBHOOK_URL || "";
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "";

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
  const words = input.trim().toLowerCase().split(/\\s+/);
  if (words.length !== 3 || words[0] !== "dns" || words[1] !== "set") {
    return { error:"unsupported_terminal_command", message:"Currently supported: dns set 1.1.1.1 (or a DNS-over-TLS provider hostname)." };
  }
  const hostname = resolveDnsProvider(words[2]);
  if (!hostname) return { error:"unsupported_dns_provider", message:"Use a valid provider hostname or a supported DNS IP: 1.1.1.1, 8.8.8.8 or 9.9.9.9." };
  return { params:{ cmd:"dns_set", dns:hostname }, output:"Private DNS provider: " + hostname };
}

app.get("/healthz", async () => ({ ok:true, service:"remote-control-api", configured:Boolean(TOKEN && WEBHOOK_URL) }));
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

app.setErrorHandler((error, request, reply) => {
  request.log.error(error);
  reply.code(error.statusCode || 500).send({ ok:false, error:"request_failed" });
});
app.listen({ port:PORT, host:"0.0.0.0" }).catch(error => {
  app.log.error(error);
  process.exit(1);
});
