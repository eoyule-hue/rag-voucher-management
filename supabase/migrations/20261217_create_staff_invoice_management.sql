create sequence if not exists public.rag_invoice_number_seq;

create table if not exists public.invoices (
  id uuid primary key default gen_random_uuid(),
  invoice_number text not null unique,
  client_name text not null,
  client_email text,
  client_address text,
  issue_date date not null default current_date,
  due_date date,
  currency text not null default 'KES',
  subtotal numeric(14,2) not null check (subtotal >= 0),
  tax_amount numeric(14,2) not null default 0 check (tax_amount >= 0),
  total_amount numeric(14,2) not null check (total_amount >= 0),
  status text not null default 'issued' check (status in ('issued','paid','void')),
  notes text,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (due_date is null or due_date >= issue_date)
);

create table if not exists public.invoice_items (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  description text not null,
  quantity numeric(12,2) not null check (quantity > 0),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  line_total numeric(14,2) not null check (line_total >= 0),
  created_at timestamptz not null default now()
);

alter table public.invoices enable row level security;
alter table public.invoice_items enable row level security;

drop policy if exists invoices_staff_select on public.invoices;
create policy invoices_staff_select on public.invoices
for select to authenticated
using (exists (select 1 from public.profiles p where p.id=auth.uid() and p.role in ('coordinator','assistant_coordinator')));

drop policy if exists invoice_items_staff_select on public.invoice_items;
create policy invoice_items_staff_select on public.invoice_items
for select to authenticated
using (exists (select 1 from public.profiles p where p.id=auth.uid() and p.role in ('coordinator','assistant_coordinator')));

revoke all on public.invoices, public.invoice_items from anon, authenticated;
grant select on public.invoices, public.invoice_items to authenticated;
grant usage, select on sequence public.rag_invoice_number_seq to postgres, service_role;

create or replace function public.create_rag_invoice(
  p_client_name text,p_client_email text,p_client_address text,p_issue_date date,
  p_due_date date,p_currency text,p_tax_amount numeric,p_notes text,p_items jsonb
) returns uuid language plpgsql security definer set search_path=public as $$
declare
  v_invoice_id uuid; v_invoice_number text; v_subtotal numeric(14,2); v_tax numeric(14,2);
  v_item jsonb; v_qty numeric(12,2); v_price numeric(14,2); v_description text;
begin
  if auth.uid() is null or not exists(select 1 from public.profiles where id=auth.uid() and role in ('coordinator','assistant_coordinator')) then
    raise exception 'Only the Coordinator and Assistant Coordinator can create invoices.';
  end if;
  if nullif(trim(p_client_name),'') is null then raise exception 'Client name is required.'; end if;
  if p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0 then raise exception 'At least one invoice line item is required.'; end if;
  if p_due_date is not null and p_due_date<coalesce(p_issue_date,current_date) then raise exception 'Due date cannot be earlier than issue date.'; end if;
  if coalesce(length(trim(p_currency)),0)<>3 then raise exception 'Enter a valid three-letter currency code.'; end if;
  v_tax:=coalesce(p_tax_amount,0); if v_tax<0 then raise exception 'Tax amount cannot be negative.'; end if;
  v_subtotal:=0;
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_description:=nullif(trim(v_item->>'description'),'');
    v_qty:=(v_item->>'quantity')::numeric; v_price:=(v_item->>'unit_price')::numeric;
    if v_description is null or v_qty<=0 or v_price<0 then raise exception 'Each invoice item needs a description, positive quantity and non-negative unit price.'; end if;
    v_subtotal:=v_subtotal+round(v_qty*v_price,2);
  end loop;
  v_invoice_number:='RAG-'||to_char(coalesce(p_issue_date,current_date),'YYYY')||'-'||lpad(nextval('public.rag_invoice_number_seq')::text,6,'0');
  insert into public.invoices(invoice_number,client_name,client_email,client_address,issue_date,due_date,currency,subtotal,tax_amount,total_amount,status,notes,created_by)
  values(v_invoice_number,trim(p_client_name),nullif(trim(p_client_email),''),nullif(trim(p_client_address),''),coalesce(p_issue_date,current_date),p_due_date,upper(trim(p_currency)),v_subtotal,v_tax,v_subtotal+v_tax,'issued',nullif(trim(p_notes),''),auth.uid())
  returning id into v_invoice_id;
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_description:=trim(v_item->>'description'); v_qty:=(v_item->>'quantity')::numeric; v_price:=(v_item->>'unit_price')::numeric;
    insert into public.invoice_items(invoice_id,description,quantity,unit_price,line_total) values(v_invoice_id,v_description,v_qty,v_price,round(v_qty*v_price,2));
  end loop;
  return v_invoice_id;
end; $$;

revoke all on function public.create_rag_invoice(text,text,text,date,date,text,numeric,text,jsonb) from public,anon;
grant execute on function public.create_rag_invoice(text,text,text,date,date,text,numeric,text,jsonb) to authenticated;

create or replace function public.mark_rag_invoice_paid(p_invoice_id uuid)
returns void language plpgsql security definer set search_path=public as $$
begin
  if auth.uid() is null or not exists(select 1 from public.profiles where id=auth.uid() and role in ('coordinator','assistant_coordinator')) then
    raise exception 'Only the Coordinator and Assistant Coordinator can update invoices.';
  end if;
  update public.invoices set status='paid',updated_at=now() where id=p_invoice_id and status='issued';
  if not found then raise exception 'Invoice not found or is no longer awaiting payment.'; end if;
end; $$;
revoke all on function public.mark_rag_invoice_paid(uuid) from public,anon;
grant execute on function public.mark_rag_invoice_paid(uuid) to authenticated;
