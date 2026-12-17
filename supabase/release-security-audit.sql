-- READ-ONLY RELEASE SECURITY AUDIT
-- Run in Supabase SQL Editor. This script makes no changes.
-- Review the output before preparing any permission-removal migration.

WITH profile_roles AS (
  SELECT
    'PROFILE ROLE COUNTS'::text AS section,
    COALESCE(role, '[NULL]') AS object_name,
    jsonb_build_object('account_count', count(*)) AS details
  FROM public.profiles
  GROUP BY role
),
finance_admin_policies AS (
  SELECT
    'POLICIES MENTIONING FINANCE_ADMIN'::text AS section,
    schemaname || '.' || tablename || '.' || policyname AS object_name,
    jsonb_build_object(
      'roles', roles,
      'command', cmd,
      'using_expression', qual,
      'with_check_expression', with_check
    ) AS details
  FROM pg_policies
  WHERE schemaname = 'public'
    AND (
      'finance_admin' = ANY (roles::text[])
      OR COALESCE(qual, '') ILIKE '%finance_admin%'
      OR COALESCE(with_check, '') ILIKE '%finance_admin%'
    )
),
sensitive_policies AS (
  SELECT
    'SENSITIVE TABLE POLICIES'::text AS section,
    schemaname || '.' || tablename || '.' || policyname AS object_name,
    jsonb_build_object(
      'roles', roles,
      'command', cmd,
      'using_expression', qual,
      'with_check_expression', with_check
    ) AS details
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename IN (
      'profiles', 'vouchers', 'approvals', 'payments',
      'retirement_reports', 'voucher_documents',
      'bank_statement_imports', 'bank_transactions',
      'bank_reconciliation_audit', 'audit_logs'
    )
),
sensitive_functions AS (
  SELECT
    'SENSITIVE FUNCTION DEFINITIONS AND EXECUTE GRANTS'::text AS section,
    n.nspname || '.' || p.proname || '(' ||
      pg_get_function_identity_arguments(p.oid) || ')' AS object_name,
    jsonb_build_object(
      'security_definer', p.prosecdef,
      'owner', pg_get_userbyid(p.proowner),
      'execute_anon', has_function_privilege('anon', p.oid, 'EXECUTE'),
      'execute_authenticated', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
      'execute_service_role', has_function_privilege('service_role', p.oid, 'EXECUTE'),
      'definition', pg_get_functiondef(p.oid)
    ) AS details
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN (
      'record_voucher_payment',
      'review_voucher',
      'current_app_role',
      'manage_bank_reconciliation',
      'record_financial_entry'
    )
),
retirement_functions AS (
  SELECT
    'RETIREMENT FUNCTION DEFINITIONS AND EXECUTE GRANTS'::text AS section,
    n.nspname || '.' || p.proname || '(' ||
      pg_get_function_identity_arguments(p.oid) || ')' AS object_name,
    jsonb_build_object(
      'security_definer', p.prosecdef,
      'execute_anon', has_function_privilege('anon', p.oid, 'EXECUTE'),
      'execute_authenticated', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
      'execute_service_role', has_function_privilege('service_role', p.oid, 'EXECUTE'),
      'definition', pg_get_functiondef(p.oid)
    ) AS details
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND (
      p.proname ILIKE '%retir%'
      OR p.proname ILIKE '%verify%'
    )
)
SELECT section, object_name, details FROM profile_roles
UNION ALL
SELECT section, object_name, details FROM finance_admin_policies
UNION ALL
SELECT section, object_name, details FROM sensitive_policies
UNION ALL
SELECT section, object_name, details FROM sensitive_functions
UNION ALL
SELECT section, object_name, details FROM retirement_functions
ORDER BY section, object_name;
