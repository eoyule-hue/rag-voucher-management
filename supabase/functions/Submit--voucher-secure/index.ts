// Secure public voucher submission endpoint.
// Deploy only after confirming the database RPC check_submission_limit returns true when a submission is allowed.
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

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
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
      console.error("Voucher submission configuration is incomplete.");
      return reply(500, { error: "Voucher submission is temporarily unavailable." });
    }

    // Cloudflare supplies this header for requests passing through its edge.
    const clientIp = req.headers.get("cf-connecting-ip")?.trim();
    if (!clientIp) return reply(400, { error: "Unable to validate this submission request." });

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return reply(400, { error: "Please provide valid voucher details." });
    }

    const submittedByName = cleanText(body.submitted_by_name, 120);
    const submittedByEmail = cleanText(body.submitted_by_email, 254).toLowerCase();
    const department = cleanText(body.department, 120);
    const purpose = cleanText(body.purpose, 240);
    const description = cleanText(body.description, 3000);
    const amount = Number(body.amount);
    const currency = cleanText(body.currency || "KES", 3).toUpperCase();
    const expenditureDate = cleanText(body.expenditure_date, 10);

    if (!submittedByName || !submittedByEmail || !department || !purpose || !description) {
      return reply(400, { error: "Name, email, department, purpose and description are required." });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(submittedByEmail)) {
      return reply(400, { error: "Please enter a valid email address." });
    }
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000000) {
      return reply(400, { error: "Please enter a valid amount greater than zero." });
    }
    if (!/^[A-Z]{3}$/.test(currency)) {
      return reply(400, { error: "Please use a valid three-letter currency code." });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expenditureDate) ||
        Number.isNaN(Date.parse(expenditureDate)) ||
        new Date(expenditureDate).toISOString().slice(0, 10) !== expenditureDate) {
      return reply(400, { error: "Please enter a valid expenditure date." });
    }

    const db = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const ipHash = await hmacHex(ipSalt, clientIp);
    const { data: allowed, error: limitError } = await db.rpc(
      "check_submission_limit",
      { p_ip_hash: ipHash },
    );

    // Fail closed: a rate-limit service error must never allow an unthrottled public submission.
    if (limitError) {
      console.error("Voucher submission rate-limit check failed:", limitError.message);
      return reply(503, { error: "Voucher submission is temporarily unavailable. Please try again later." });
    }
    if (allowed !== true) {
      return reply(429, { error: "Too many submission attempts. Please wait before trying again." });
    }

    const voucherNumber = `RAG-${new Date().getUTCFullYear()}-${randomHex(10)}`;
    const accessCode = randomHex(16).toLowerCase();
    const accessCodeHash = await hmacHex(accessSecret, accessCode);

    const { error: insertError } = await db.from("vouchers").insert({
      voucher_number: voucherNumber,
      submitted_by_name: submittedByName,
      submitted_by_email: submittedByEmail,
      department,
      purpose,
      description,
      amount,
      currency,
      expenditure_date: expenditureDate,
      status: "pending_coordinator",
      access_code_hash: accessCodeHash,
    });

    if (insertError) {
      console.error("Voucher submission insert failed:", insertError.message);
      return reply(500, { error: "Your voucher could not be submitted. Please try again." });
    }

    // The access code is returned once. Only its keyed hash is stored in the database.
    return reply(201, {
      success: true,
      message: "Voucher request submitted successfully.",
      voucher_number: voucherNumber,
      access_code: accessCode,
    });
  } catch (error) {
    console.error("Unexpected voucher submission error:", error);
    return reply(500, { error: "Voucher submission failed. Please try again later." });
  }
});
