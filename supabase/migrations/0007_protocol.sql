-- Protocolo sequencial das candidaturas (formato 0001-2026).
--
-- Regras:
--  * O número é GLOBAL e CONTÍNUO: nunca reinicia na virada do ano; só o sufixo (ano) muda.
--  * Gerado no banco, dentro de finalize_application (no momento em que a candidatura é efetivamente enviada),
--    sob o bloqueio de linha de um contador único: duas candidaturas simultâneas nunca recebem o mesmo número,
--    e rascunhos abandonados (pending_upload) não consomem números.
--  * O ano é o da data de recebimento, no fuso America/Sao_Paulo.
--  * Número nunca reutilizado: contador só cresce; protocol_number é UNIQUE.
--  * Candidaturas antigas JÁ ENVIADAS recebem protocolo (retroativo) na ordem de submitted_at.
--    Nenhuma linha é apagada; status, decisões, motivos e demais colunas não são tocados.
--    Rascunhos sem envio ficam sem protocolo até serem finalizados.
--
-- Só ADICIONA: colunas novas, uma tabela de contador e as funções abaixo. A única função existente
-- substituída é finalize_application (mesma assinatura, mesmas verificações; apenas atribui o protocolo
-- e o devolve no JSON).

alter table public.applications
  add column protocol_number integer,
  add column protocol_year smallint;

alter table public.applications
  add constraint applications_protocol_number_key unique (protocol_number),
  add constraint applications_protocol_consistency
    check ((protocol_number is null) = (protocol_year is null)),
  add constraint applications_protocol_positive check (protocol_number is null or protocol_number >= 1);

-- Contador de linha única.
create table public.protocol_counter (
  id boolean primary key default true check (id),
  last_number integer not null check (last_number >= 0)
);
alter table public.protocol_counter enable row level security;

-- Retroativo: candidaturas já enviadas, na ordem de envio.
with ordered as (
  select id, row_number() over (order by submitted_at, created_at, id) as n,
         extract(year from submitted_at at time zone 'America/Sao_Paulo')::smallint as y
    from public.applications
   where submitted_at is not null
)
update public.applications a
   set protocol_number = o.n, protocol_year = o.y
  from ordered o
 where a.id = o.id;

insert into public.protocol_counter (id, last_number)
values (true, coalesce((select max(protocol_number) from public.applications), 0));

-- Reserva o próximo número. O UPDATE trava a linha única até o fim da transação do chamador,
-- serializando concorrentes (sem lacunas e sem duplicidade). p_at existe para teste/auditoria.
create function public.next_protocol(p_at timestamptz default now())
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_number integer;
  v_year integer := extract(year from p_at at time zone 'America/Sao_Paulo')::int;
begin
  update public.protocol_counter set last_number = last_number + 1 where id returning last_number into v_number;
  -- Mínimo de 4 dígitos, sem truncar: lpad() cortaria números acima de 9999 (ex.: 12345 viraria 1234).
  return jsonb_build_object(
    'number', v_number,
    'year', v_year,
    'protocol', case when v_number < 10000 then lpad(v_number::text, 4, '0') else v_number::text end || '-' || v_year
  );
end $$;

revoke all on function public.next_protocol(timestamptz) from public, anon, authenticated;
grant execute on function public.next_protocol(timestamptz) to service_role;
grant select, insert, update, delete on public.protocol_counter to service_role;

create or replace function public.finalize_application(
  p_application_id uuid,
  p_review_token_hash text,
  p_ttl_hours integer
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_status public.application_status;
  v_uploaded integer;
  v_now timestamptz := now();
  v_proto jsonb;
begin
  select status into v_status from public.applications where id = p_application_id for update;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;
  if v_status <> 'pending_upload' then
    return jsonb_build_object('result', 'already_finalized');
  end if;

  select count(*) into v_uploaded
  from public.application_files
  where application_id = p_application_id and uploaded_at is not null;
  if v_uploaded <> 4 then
    return jsonb_build_object('result', 'files_missing');
  end if;

  -- Só chega aqui quando a finalização vai de fato acontecer: nenhum número é gasto em falhas.
  v_proto := public.next_protocol(v_now);

  update public.applications
     set status = 'pending_review', submitted_at = v_now,
         protocol_number = (v_proto->>'number')::integer,
         protocol_year = (v_proto->>'year')::smallint
   where id = p_application_id;

  insert into public.review_tokens (application_id, token_hash, expires_at)
  values (p_application_id, p_review_token_hash, v_now + make_interval(hours => p_ttl_hours));

  insert into public.audit_log (application_id, event, meta)
  values (p_application_id, 'application_submitted', jsonb_build_object('protocol', v_proto->>'protocol'));
  return jsonb_build_object('result', 'ok', 'protocol', v_proto->>'protocol');
end $$;
