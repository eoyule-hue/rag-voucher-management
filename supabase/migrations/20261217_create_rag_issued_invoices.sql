-- RAG-issued invoices and payment receipts
create sequence if not exists public.rag_issued_invoice_number_seq;
create sequence if not exists public.rag_payment_receipt_number_seq;

create table if not exists public.rag_issued_invoices (
 id uuid primary key default gen_random_uuid(),
 invoice_number text not null unique default ('RAG-INV-'||to_char(now(),'YYYY')||'-'||lpad(nextval('public.rag_issued_invoice_number_seq')::text,6,'0')),
 customer_name text not null check(length(trim(customer_name)) between 1 and 160),
 customer_email text,
 customer_phone text,
 description text not null check(length(trim(description)) between 1 and 3000),
 amount numeric(14,2) not null check(amount > 0),
 currency text not null default 'KES' check(currency in ('KES','USD','EUR','GBP','TZS','UGX')),
 invoice_date date not null default current_date,
 due_date date,
 notes text,
 created_by uuid not null references auth.users(id),
 created_at timestamptz not null default now(),
 check(due_date is null or due_date >= invoice_date)
);
create table if not exists public.rag_invoice_payments (
 id uuid primary key default gen_random_uuid(),
 receipt_number text not null unique default ('RAG-RCT-'||to_char(now(),'YYYY')||'-'||lpad(nextval('public.rag_payment_receipt_number_seq')::text,6,'0')),
 invoice_id uuid not null references public.rag_issued_invoices(id) on delete restrict,
 amount_paid numeric(14,2) not null check(amount_paid > 0),
 payment_date date not null default current_date,
 payment_method text not null check(payment_method in ('Bank transfer','Mobile money','Cash','Cheque','Other')),
 payment_reference text,
 notes text,
 recorded_by uuid not null references auth.users(id),
 created_at timestamptz not null default now()
);

alter table public.rag_issued_invoices enable row level security;
alter table public.rag_invoice_payments enable row level security;

create policy "Staff can view RAG issued invoices" on public.rag_issued_invoices
 for select to authenticated using (public.current_app_role() in ('coordinator','assistant_coordinator'));
create policy "Staff can create RAG issued invoices" on public.rag_issued_invoices
 for insert to authenticated with check (public.current_app_role() in ('coordinator','assistant_coordinator') and created_by=(select auth.uid()));
create policy "Staff can view RAG invoice payments" on public.rag_invoice_payments
 for select to authenticated using (public.current_app_role() in ('coordinator','assistant_coordinator'));
create policy "Staff can record RAG invoice payments" on public.rag_invoice_payments
 for insert to authenticated with check (public.current_app_role() in ('coordinator','assistant_coordinator') and recorded_by=(select auth.uid()));

grant select,insert on public.rag_issued_invoices to authenticated;
grant select,insert on public.rag_invoice_payments to authenticated;
grant usage,select on sequence public.rag_issued_invoice_number_seq to authenticated;
grant usage,select on sequence public.rag_payment_receipt_number_seq to authenticated;
revoke all on public.rag_issued_invoices from anon;
revoke all on public.rag_invoice_payments from anon;

create or replace function public.enforce_rag_invoice_payment_limit()
returns trigger language plpgsql set search_path=public as $$
declare invoice_total numeric(14,2); already_paid numeric(14,2);
begin
 select amount into invoice_total from public.rag_issued_invoices where id=new.invoice_id for update;
 if invoice_total is null then raise exception 'Invoice not found.'; end if;
 select coalesce(sum(amount_paid),0) into already_paid from public.rag_invoice_payments where invoice_id=new.invoice_id;
 if already_paid + new.amount_paid > invoice_total then
  raise exception 'This payment exceeds the outstanding invoice balance of %.', invoice_total-already_paid;
 end if;
 return new;
end; $$;
create trigger rag_invoice_payment_limit before insert on public.rag_invoice_payments
 for each row execute function public.enforce_rag_invoice_payment_limit();
