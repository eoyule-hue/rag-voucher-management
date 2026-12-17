-- Narrow the server-only service_role privileges to the operations required by Edge Functions.
-- No DELETE, TRUNCATE, REFERENCES, or TRIGGER privileges are granted.
REVOKE ALL PRIVILEGES ON TABLE
  public.profiles,
  public.vouchers,
  public.payments,
  public.audit_logs,
  public.voucher_documents,
  public.retirement_reports,
  public.bank_statement_imports,
  public.bank_transactions,
  public.bank_reconciliation_audit
FROM service_role;

GRANT SELECT ON TABLE public.profiles TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.vouchers TO service_role;
GRANT SELECT ON TABLE public.payments TO service_role;
GRANT INSERT ON TABLE public.audit_logs TO service_role;
GRANT SELECT, INSERT ON TABLE public.voucher_documents TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.retirement_reports TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.bank_statement_imports TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.bank_transactions TO service_role;
GRANT INSERT ON TABLE public.bank_reconciliation_audit TO service_role;
