// Paired public voucher retrieval endpoint for Submit--voucher-secure.
// Uses the same HMAC-SHA256 access-code hashing scheme as the paired submission draft.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function cleanText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

async function hmacHex(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const ipSalt = Deno.env.get("SUBMISSION_RATE_LIMIT_SALT");
    const accessSecret = Deno.env.get("VOUCHER_ACCESS_CODE_SECRET");

    if (!supabaseUrl || !serviceKey || !ipSalt || !accessSecret) {
      console.error("Voucher retrieval configuration is incomplete.");
      return reply(500, { error: "Voucher retrieval is temporarily unavailable." });
    }

    const clientIp = req.headers.get("cf-connecting-ip")?.trim();
    if (!clientIp) return reply(400, { error: "Unable to validate this retrieval request." });

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return reply(400, { error: "Please provide your voucher number and access code." });
    }

    const voucherNumber = cleanText(body.voucher_number, 40).toUpperCase();
    const accessCode = cleanText(body.access_code, 128).toLowerCase();

    if (!voucherNumber || !/^[A-Z0-9-]{6,40}$/.test(voucherNumber) ||
        !/^[a-f0-9]{32}$/.test(accessCode)) {
      return reply(400, { error: "Please check your voucher number and access code." });
    }

    const db = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const ipHash = await hmacHex(ipSalt, clientIp);
    const { data: allowed, error: limitError } = await db.rpc(
      "check_voucher_access_limit",
      { p_ip_hash: ipHash },
    );

    if (limitError) {
      console.error("Voucher retrieval rate-limit check failed:", limitError.message);
      return reply(503, { error: "Voucher retrieval is temporarily unavailable. Please try again later." });
    }
    if (allowed !== true) {
      return reply(429, { error: "Too many attempts. Please wait before trying again." });
    }

    const accessCodeHash = await hmacHex(accessSecret, accessCode);
    const { data: voucher, error } = await db
      .from("vouchers")
      .select("voucher_number, submitted_by_name, department, purpose, description, amount, currency, expenditure_date, status, created_at, updated_at")
      .eq("voucher_number", voucherNumber)
      .eq("access_code_hash", accessCodeHash)
      .maybeSingle();

    if (error) {
      console.error("Voucher retrieval query failed:", error.message);
      return reply(500, { error: "Voucher could not be retrieved. Please try again." });
    }
    if (!voucher) {
      // Keep the response identical for unknown voucher numbers and incorrect codes.
      return reply(404, { error: "Voucher number or access code is incorrect." });
    }

    return reply(200, { success: true, voucher });
  } catch (error) {
    console.error("Unexpected voucher retrieval error:", error);
    return reply(500, { error: "Voucher retrieval failed. Please try again later." });
  }
});
