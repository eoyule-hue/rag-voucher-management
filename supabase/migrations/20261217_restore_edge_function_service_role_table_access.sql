-- Restore the minimum table privileges required by Supabase Edge Functions.
-- service_role is a server-only key and bypasses RLS; never expose it in browser code.
-- DELETE remains unavailable to service_role on these tables.
GRANT SELECT, INSERT, UPDATE ON TABLE
  public.profiles,
  public.vouchers,
  public.payments,
  public.audit_logs,
  public.voucher_documents,
  public.retirement_reports,
  public.bank_statement_imports,
  public.bank_transactions,
  public.bank_reconciliation_audit
TO service_role;
