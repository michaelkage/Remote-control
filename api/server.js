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

app.get("/healthz", async () => ({ ok:true, service:"remote-control-api", configured:Boolean(TOKEN && WEBHOOK_URL) }));
app.get("/api/status", async (request, reply) => {
  if (!authenticate(request, reply)) return;
  return { ok:true, device:"reachable", commands:COMMANDS.size };
});
app.post("/api/commands", async (request, reply) => {
  if (!authenticate(request, reply)) return;
  const command = typeof request.body?.command === "string" ? request.body.command : "";
  if (!COMMANDS.has(command)) return reply.code(400).send({ ok:false, error:"unsupported_command" });

  let target;
  try {
    target = new URL(WEBHOOK_URL);
    target.searchParams.set("cmd", command);
  } catch {
    return reply.code(503).send({ ok:false, error:"invalid_webhook_configuration" });
  }

  try {
    const response = await fetch(target, { method:"GET", signal:AbortSignal.timeout(12_000) });
    if (!response.ok) {
      request.log.warn({ status:response.status, command }, "MacroDroid webhook rejected request");
      return reply.code(502).send({ ok:false, error:"device_endpoint_error" });
    }
    return { ok:true, command, accepted:true, message:"Command delivered to MacroDroid. Device-side completion is not yet confirmed." };
  } catch (error) {
    request.log.error({ err:error, command }, "MacroDroid webhook request failed");
    return reply.code(502).send({ ok:false, error:"device_unreachable" });
  }
});

app.setErrorHandler((error, request, reply) => {
  request.log.error(error);
  reply.code(error.statusCode || 500).send({ ok:false, error:"request_failed" });
});
app.listen({ port:PORT, host:"0.0.0.0" }).catch(error => {
  app.log.error(error);
  process.exit(1);
});
