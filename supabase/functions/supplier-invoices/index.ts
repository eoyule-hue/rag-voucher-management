import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};
const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: cors });
const clean = (v: FormDataEntryValue | null, max: number) =>
  typeof v === "string" ? v.trim().slice(0, max) : "";
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const randomHex = (n: number) => {
  const b = new Uint8Array(n); crypto.getRandomValues(b); return hex(b);
};
async function hmac(secret: string, value: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value))));
}
function validDate(v: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) &&
    new Date(v).toISOString().slice(0, 10) === v;
}
function fileType(file: File) {
  if (file.type === "application/pdf") return "pdf";
  if (file.type === "image/jpeg") return "jpg";
  if (file.type === "image/png") return "png";
  return null;
}
async function signatureOk(file: File, type: string) {
  const b = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (type === "pdf") return new TextDecoder().decode(b.slice(0, 5)) === "%PDF-";
  if (type === "jpg") return b[0] === 255 && b[1] === 216 && b[2] === 255;
  return b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71 &&
    b[4] === 13 && b[5] === 10 && b[6] === 26 && b[7] === 10;
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." });
  try {
    const url = Deno.env.get("SUPABASE_URL");
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const salt = Deno.env.get("SUBMISSION_RATE_LIMIT_SALT");
    if (!url || !key || !salt) return reply(503, { error: "Invoice service is temporarily unavailable." });
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const contentType = req.headers.get("content-type") || "";

    if (contentType.includes("multipart/form-data")) {
      const ip = req.headers.get("cf-connecting-ip")?.trim();
      if (!ip) return reply(400, { error: "Unable to validate this submission request." });
      const form = await req.formData();
      const submissionAction = clean(form.get("action"), 20);
      if (submissionAction === "resubmit") {
        const token = clean(form.get("access_token"), 64);
        if (!/^[a-f0-9]{64}$/.test(token)) return reply(400, { error: "Invalid secure access code." });
        const tokenHash = await hmac(salt, token);
        const { data: existing, error: lookupError } = await db.from("supplier_invoices")
          .select("id,reference,status").eq("access_token_hash", tokenHash).maybeSingle();
        if (lookupError) throw lookupError;
        if (!existing || existing.status !== "returned_for_correction") {
          return reply(409, { error: "This invoice is not awaiting correction." });
        }
        const revisedNumber = clean(form.get("supplier_invoice_number"), 100);
        const revisedDate = clean(form.get("invoice_date"), 10);
        const revisedDescription = clean(form.get("description"), 2000);
        const revisedCurrency = clean(form.get("currency") || "KES", 3).toUpperCase();
        const revisedAmount = Number(clean(form.get("amount"), 30));
        const revisedFile = form.get("invoice_file");
        if (!revisedNumber || !revisedDescription || !validDate(revisedDate) ||
            !Number.isFinite(revisedAmount) || revisedAmount <= 0 ||
            !/^[A-Z]{3}$/.test(revisedCurrency) || !(revisedFile instanceof File)) {
          return reply(400, { error: "Complete the corrected invoice details and attach the revised invoice." });
        }
        const revisedType = fileType(revisedFile);
        if (!revisedType || revisedFile.size < 1 || revisedFile.size > 10 * 1024 * 1024 ||
            !(await signatureOk(revisedFile, revisedType))) {
          return reply(400, { error: "Revised invoice must be a valid PDF, JPG or PNG no larger than 10 MB." });
        }
        const revisedPath = "invoices/" + existing.id + "/revision-" + Date.now() + "." + revisedType;
        const { error: revisedUploadError } = await db.storage.from("rag-supplier-invoices").upload(revisedPath, revisedFile, {
          contentType: revisedFile.type, upsert: false, cacheControl: "3600",
        });
        if (revisedUploadError) throw revisedUploadError;
        const now = new Date().toISOString();
        const { data: revisedRow, error: revisedUpdateError } = await db.from("supplier_invoices").update({
          supplier_invoice_number: revisedNumber, invoice_date: revisedDate,
          description: revisedDescription, amount: revisedAmount, currency: revisedCurrency,
          invoice_file_path: revisedPath, status: "pending_verification",
          review_notes: null, reviewed_by: null, reviewed_at: null, updated_at: now,
        }).eq("id", existing.id).eq("status", "returned_for_correction").select("id").maybeSingle();
        if (revisedUpdateError) throw revisedUpdateError;
        if (!revisedRow) return reply(409, { error: "This invoice has already been updated. Track it again to see its current status." });
        const { error: revisionEventError } = await db.from("supplier_invoice_events").insert({
          invoice_id: existing.id, event_type: "payee_resubmitted_corrected_invoice",
          actor_type: "payee", details: { previous_reference: existing.reference, new_invoice_number: revisedNumber },
        });
        if (revisionEventError) throw revisionEventError;
        return reply(200, { success: true, reference: existing.reference, message: "Corrected invoice resubmitted for RAG verification." });
      }

      const name = clean(form.get("payee_name"), 120);
      const email = clean(form.get("payee_email"), 254).toLowerCase();
      const phone = clean(form.get("payee_phone"), 40);
      const invoiceNo = clean(form.get("supplier_invoice_number"), 100);
      const invoiceDate = clean(form.get("invoice_date"), 10);
      const description = clean(form.get("description"), 2000);
      const currency = clean(form.get("currency") || "KES", 3).toUpperCase();
      const amount = Number(clean(form.get("amount"), 30));
      const file = form.get("invoice_file");
      if (!name || !email || !invoiceNo || !description || !validDate(invoiceDate) ||
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
          !Number.isFinite(amount) || amount <= 0 || amount > 1000000000 ||
          !/^[A-Z]{3}$/.test(currency) || !(file instanceof File)) {
        return reply(400, { error: "Complete all required fields and attach a valid invoice." });
      }
      const type = fileType(file);
      if (!type || file.size < 1 || file.size > 10 * 1024 * 1024 || !(await signatureOk(file, type))) {
        return reply(400, { error: "Invoice must be a valid PDF, JPG or PNG file no larger than 10 MB." });
      }
      const ipHash = await hmac(salt, ip);
      const { data: allowed, error: rateError } = await db.rpc("check_submission_limit", { p_ip_hash: ipHash });
      if (rateError || allowed !== true) {
        return reply(rateError ? 503 : 429, { error: rateError ? "Submission service unavailable. Try later." : "Too many submissions. Please wait and try again." });
      }
      const token = randomHex(32);
      const tokenHash = await hmac(salt, token);
      const reference = "RAG-INV-" + new Date().getUTCFullYear() + "-" + randomHex(6).toUpperCase();
      const invoiceId = crypto.randomUUID();
      const path = "invoices/" + invoiceId + "/invoice." + type;
      const { error: uploadError } = await db.storage.from("rag-supplier-invoices").upload(path, file, {
        contentType: file.type, upsert: false, cacheControl: "3600",
      });
      if (uploadError) throw uploadError;
      const { error: insertError } = await db.from("supplier_invoices").insert({
        id: invoiceId, reference, payee_name: name, payee_email: email, payee_phone: phone || null,
        supplier_invoice_number: invoiceNo, invoice_date: invoiceDate, amount, currency,
        description, invoice_file_path: path, access_token_hash: tokenHash, status: "pending_verification",
      });
      if (insertError) {
        await db.storage.from("rag-supplier-invoices").remove([path]);
        throw insertError;
      }
      const { error: submissionEventError } = await db.from("supplier_invoice_events").insert({
        invoice_id: invoiceId, event_type: "invoice_submitted", actor_type: "payee",
        details: { reference, invoice_number: invoiceNo },
      });
      if (submissionEventError) {
        await db.from("supplier_invoices").delete().eq("id", invoiceId);
        await db.storage.from("rag-supplier-invoices").remove([path]);
        throw submissionEventError;
      }
      return reply(201, {
        success: true, reference, access_token: token,
        message: "Invoice submitted. Save the reference and secure access code; they are needed to track the invoice and acknowledge payment.",
      });
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return reply(400, { error: "Invalid request." });
    const token = typeof body.access_token === "string" ? body.access_token.trim() : "";
    if (!/^[a-f0-9]{64}$/.test(token)) return reply(400, { error: "Enter the secure access code from your submission." });
    const tokenHash = await hmac(salt, token);
    const { data: invoice, error } = await db.from("supplier_invoices").select(
      "id,reference,supplier_invoice_number,amount,currency,status,review_notes,payment_amount,payment_date,payment_method,payment_reference,acknowledgement_status,acknowledged_amount,acknowledgement_note,acknowledged_at"
    ).eq("access_token_hash", tokenHash).maybeSingle();
    if (error) throw error;
    if (!invoice) return reply(404, { error: "The access code was not recognised." });

    if (body.action === "status") {
      return reply(200, { success: true, invoice: {
        reference: invoice.reference, supplier_invoice_number: invoice.supplier_invoice_number,
        amount: invoice.amount, currency: invoice.currency, status: invoice.status,
        review_notes: invoice.review_notes, payment_amount: invoice.payment_amount,
        payment_date: invoice.payment_date, payment_method: invoice.payment_method,
        payment_reference: invoice.payment_reference, acknowledgement_status: invoice.acknowledgement_status,
        acknowledged_amount: invoice.acknowledged_amount, acknowledgement_note: invoice.acknowledgement_note,
        acknowledged_at: invoice.acknowledged_at,
      }});
    }
    if (body.action === "acknowledge") {
      if (invoice.status !== "awaiting_payee_acknowledgement") {
        return reply(409, { error: "There is no payment awaiting acknowledgement for this invoice." });
      }
      const choice = body.choice;
      const received = Number(body.received_amount);
      const note = typeof body.note === "string" ? body.note.trim().slice(0, 1000) : "";
      if (!["received_full","received_partial","not_received"].includes(choice)) {
        return reply(400, { error: "Choose whether the full amount, part of the amount, or no funds were received." });
      }
      if (choice !== "not_received" && (!Number.isFinite(received) || received < 0)) {
        return reply(400, { error: "Enter the amount received." });
      }
      const exact = choice === "received_full" &&
        Math.abs(received - Number(invoice.payment_amount)) < 0.005 &&
        Math.abs(Number(invoice.payment_amount) - Number(invoice.amount)) < 0.005;
      const nextStatus = exact ? "paid_acknowledged" : "payment_disputed";
      const now = new Date().toISOString();
      const { data: updatedInvoice, error: updateError } = await db.from("supplier_invoices").update({
        status: nextStatus, acknowledgement_status: choice,
        acknowledged_amount: choice === "not_received" ? 0 : received,
        acknowledgement_note: note || null, acknowledged_at: now, updated_at: now,
      }).eq("id", invoice.id).eq("status", "awaiting_payee_acknowledgement").select("id").maybeSingle();
      if (updateError) throw updateError;
      if (!updatedInvoice) return reply(409, { error: "This payment acknowledgement has already been submitted. Track the invoice for its current status." });
      const { error: acknowledgementEventError } = await db.from("supplier_invoice_events").insert({
        invoice_id: invoice.id, event_type: exact ? "payee_confirmed_receipt" : "payee_reported_payment_issue",
        actor_type: "payee", details: { choice, received_amount: choice === "not_received" ? 0 : received, note, resulting_status: nextStatus },
      });
      if (acknowledgementEventError) throw acknowledgementEventError;
      return reply(200, { success: true, status: nextStatus,
        message: exact ? "Receipt confirmed. This invoice is now finalised." : "Your response has been recorded as a payment issue. The invoice remains open for RAG follow-up." });
    }
    return reply(400, { error: "Unknown action." });
  } catch (error) {
    console.error("Supplier invoice request failed:", error);
    return reply(500, { error: "The invoice request could not be completed. Please try again." });
  }
});