// Deno Deploy entry: reuses the Cloudflare Worker handler with Deno KV as DB.
// @ts-ignore worker.js is plain JS
import worker from "../worker/worker.js";
const kv = await Deno.openKv();
const env = {
  DB: {
    get: async (k: string) => (await kv.get<string>([k])).value,
    put: async (k: string, v: string) => { await kv.set([k], v); },
  },
  PI_SANDBOX: Deno.env.get("PI_SANDBOX") ?? "true",
  ALLOW_PREVIEW_API: Deno.env.get("ALLOW_PREVIEW_API") ?? "false",
  PI_VALIDATION_KEY: Deno.env.get("PI_VALIDATION_KEY") ?? "REPLACE_WITH_PI_VALIDATION_KEY_FROM_DEVCONSOLE",
  PI_API_KEY: Deno.env.get("PI_API_KEY") ?? "",
};
Deno.serve((req) => worker.fetch(req, env));
