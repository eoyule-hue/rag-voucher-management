-- Replace the previously mistaken outbound-client invoice feature with incoming payee invoices.
-- The prior invoices and invoice_items tables were verified empty before removal.
drop function if exists public.create_rag_invoice(text,text,text,date,date,text,numeric,text,jsonb);
drop function if exists public.mark_rag_invoice_paid(uuid);
drop table if exists public.invoice_items;
drop table if exists public.invoices;
drop sequence if exists public.rag_invoice_number_seq;

create table if not exists public.supplier_invoices (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  payee_name text not null,
  payee_email text not null,
  payee_phone text,
  supplier_invoice_number text not null,
  invoice_date date not null,
  amount numeric(14,2) not null check (amount > 0),
  currency text not null default 'KES' check (currency ~ '^[A-Z]{3}$'),
  description text not null,
  invoice_file_path text not null,
  access_token_hash text not null,
  status text not null default 'pending_verification'
    check (status in ('pending_verification','returned_for_correction','rejected','verified','awaiting_payee_acknowledgement','payment_disputed','paid_acknowledged')),
  review_notes text,
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  payment_amount numeric(14,2),
  payment_date date,
  payment_method text,
  payment_reference text,
  payment_proof_path text,
  payment_recorded_by uuid references auth.users(id),
  payment_recorded_at timestamptz,
  acknowledgement_status text check (acknowledgement_status in ('received_full','received_partial','not_received')),
  acknowledged_amount numeric(14,2),
  acknowledgement_note text,
  acknowledged_at timestamptz,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint supplier_invoice_payment_fields check (
    status not in ('awaiting_payee_acknowledgement','payment_disputed','paid_acknowledged')
    or (payment_amount is not null and payment_date is not null and payment_method is not null and payment_reference is not null and payment_recorded_at is not null)
  )
);
create index if not exists supplier_invoices_status_created_idx on public.supplier_invoices(status,created_at desc);
create index if not exists supplier_invoices_reference_idx on public.supplier_invoices(reference);

create table if not exists public.supplier_invoice_events (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.supplier_invoices(id) on delete cascade,
  event_type text not null,
  actor_type text not null check (actor_type in ('staff','payee','system')),
  actor_id uuid references auth.users(id),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists supplier_invoice_events_invoice_idx on public.supplier_invoice_events(invoice_id,created_at);

alter table public.supplier_invoices enable row level security;
alter table public.supplier_invoice_events enable row level security;
drop policy if exists "Staff can view supplier invoices" on public.supplier_invoices;
create policy "Staff can view supplier invoices" on public.supplier_invoices for select to authenticated
using (exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.role in ('coordinator','assistant_coordinator')));
drop policy if exists "Staff can update supplier invoices" on public.supplier_invoices;
create policy "Staff can update supplier invoices" on public.supplier_invoices for update to authenticated
using (exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.role in ('coordinator','assistant_coordinator')))
with check (exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.role in ('coordinator','assistant_coordinator')));
drop policy if exists "Staff can view supplier invoice events" on public.supplier_invoice_events;
create policy "Staff can view supplier invoice events" on public.supplier_invoice_events for select to authenticated
using (exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.role in ('coordinator','assistant_coordinator')));
drop policy if exists "Staff can insert supplier invoice events" on public.supplier_invoice_events;
create policy "Staff can insert supplier invoice events" on public.supplier_invoice_events for insert to authenticated
with check (actor_type='staff' and actor_id=(select auth.uid()) and exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.role in ('coordinator','assistant_coordinator')));
grant select,update on public.supplier_invoices to authenticated;
grant select,insert on public.supplier_invoice_events to authenticated;
grant select,insert,update,delete on public.supplier_invoices to service_role;
grant select,insert on public.supplier_invoice_events to service_role;
revoke all on public.supplier_invoices,public.supplier_invoice_events from anon;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('rag-supplier-invoices','rag-supplier-invoices',false,10485760,array['application/pdf','image/jpeg','image/png'])
on conflict(id) do update set public=false,file_size_limit=10485760,allowed_mime_types=array['application/pdf','image/jpeg','image/png'];
drop policy if exists "Staff can access supplier invoice files" on storage.objects;
create policy "Staff can access supplier invoice files" on storage.objects for select to authenticated
using(bucket_id='rag-supplier-invoices' and exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.role in ('coordinator','assistant_coordinator')));
drop policy if exists "Staff can upload supplier invoice files" on storage.objects;
create policy "Staff can upload supplier invoice files" on storage.objects for insert to authenticated
with check(bucket_id='rag-supplier-invoices' and exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.role in ('coordinator','assistant_coordinator')));
