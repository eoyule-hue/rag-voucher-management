-- RAG Voucher Management: staff read access for retirement reports
-- Apply in Supabase SQL Editor before using the retirement list in staff.html.
-- RLS remains enabled. Only the two active staff roles may read reports.
-- No INSERT, UPDATE, or DELETE policy is created here; submissions and verification
-- remain handled by their dedicated Edge Functions.

DROP POLICY IF EXISTS "Authorized staff view retirement reports"
ON public.retirement_reports;

CREATE POLICY "Authorized staff view retirement reports"
ON public.retirement_reports
FOR SELECT
TO authenticated
USING (
  (SELECT public.current_app_role())
  IN ('coordinator', 'assistant_coordinator')
);
