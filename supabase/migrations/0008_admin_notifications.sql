-- Notificações aos administradores: registro durável, reivindicação atômica (lease) e recuperação.
--
-- Problema (A1): a candidatura pode ser finalizada no banco e o e-mail nunca sair (falha do Resend, configuração
-- ausente, resposta perdida entre o Supabase e o Netlify seguida de nova tentativa do candidato). O token de revisão
-- em claro existe só na memória, então não há como "reenviar o mesmo link".
--
-- Solução: uma linha por candidatura em admin_notifications, com estado (queued/sending/sent/failed), tentativas e lease.
--  * Quem vai enviar primeiro REIVINDICA (claim) a candidatura, de forma atômica. Duas execuções simultâneas nunca
--    enviam ao mesmo tempo; um lease expirado devolve a candidatura à fila.
--  * Na recuperação, um token de revisão NOVO é criado na mesma transação da reivindicação (só o HASH é gravado).
--    Os tokens antigos continuam válidos (a revogação é outro assunto).
--  * Entrega "ao menos uma vez": se o e-mail for aceito pelo Resend mas a confirmação se perder, o lease expira e
--    pode haver um reenvio. O protocolo no assunto permite reconhecer a duplicata.
--
--  * Esgotadas as tentativas, a linha fica 'failed' (inclusive se o lease expirou no meio do envio) e só volta por
--    decisão humana: ops.requeue_admin_notification, executável apenas pelo dono do banco (SQL Editor).
--
-- ORDEM DE IMPLANTAÇÃO: publique o código primeiro e só depois aplique esta migration (ver docs/SUPABASE.md).
--
-- NÃO altera finalize_application, decide_application, protocolos nem nenhuma tabela/dado existente
-- (a única escrita em tabela existente é applications.notified_at, preenchida quando o envio é confirmado).
-- NÃO marca candidaturas existentes como notificadas e NÃO envia nada: ver admin_notification_settings.recover_since.
--
-- Atenção ao aplicar: a chave estrangeira para applications exige um lock breve nessa tabela. O script falha rápido
-- (lock_timeout) em vez de travar o site; se isso ocorrer, repita em horário de baixo tráfego.

begin;
set local lock_timeout = '5s';

create table public.admin_notifications (
  application_id uuid primary key references public.applications (id) on delete cascade,
  status text not null check (status in ('queued', 'sending', 'sent', 'failed')),
  -- Total de tentativas; só cresce (entra na chave de idempotência do e-mail).
  attempts integer not null default 0 check (attempts >= 0),
  -- Recuperação manual: a cota de tentativas passa a contar a partir de attempts_at_requeue.
  attempts_at_requeue integer not null default 0 check (attempts_at_requeue >= 0),
  -- Preenchido pela recuperação manual: decisão humana que também dispensa o corte recover_since.
  requeued_at timestamptz,
  lease_until timestamptz,
  sent_at timestamptz,
  last_error text check (char_length(last_error) <= 40),
  provider_message_id text check (char_length(provider_message_id) <= 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint admin_notifications_sent_has_time check (status <> 'sent' or sent_at is not null)
);
create index admin_notifications_status_idx on public.admin_notifications (status, updated_at);

-- Linha única. recover_since = instante em que esta migration foi aplicada: a recuperação AUTOMÁTICA só alcança
-- candidaturas enviadas a partir dele. As anteriores não são tocadas. Para incluí-las, decisão humana explícita:
--   update public.admin_notification_settings set recover_since = '<data/hora>';
create table public.admin_notification_settings (
  id boolean primary key default true check (id),
  recover_since timestamptz not null
);
insert into public.admin_notification_settings (id, recover_since) values (true, now());

alter table public.admin_notifications enable row level security;
alter table public.admin_notification_settings enable row level security;
revoke all on public.admin_notifications, public.admin_notification_settings from public, anon, authenticated;
grant select, insert, update, delete on public.admin_notifications, public.admin_notification_settings to service_role;

-- Funções que a aplicação não usa ficam fora do schema public: a API do Supabase não as expõe e reaplicar a 0003
-- (que concede EXECUTE a service_role em tudo que está em public) não as alcança. Sem USAGE para os papéis da API.
create schema ops;
revoke all on schema ops from public, anon, authenticated, service_role;

-- Uso interno das duas funções abaixo (rodam como dono): um envio interrompido (lease vencido) que já gastou todas as
-- tentativas não pode ficar para sempre em 'sending'. Vira 'failed', visível para a recuperação manual.
create function ops.expire_stale_notifications(p_max_attempts integer) returns void
language sql set search_path = public as $$
  with expired as (
    update public.admin_notifications
       set status = 'failed', lease_until = null, last_error = 'lease_expired', updated_at = now()
     where status = 'sending'
       and coalesce(lease_until, '-infinity'::timestamptz) < now()
       and attempts - attempts_at_requeue >= p_max_attempts
    returning application_id, attempts
  )
  insert into public.audit_log (application_id, event, meta)
  select application_id, 'notification_failed', jsonb_build_object('attempt', attempts, 'error', 'lease_expired')
    from expired;
$$;

-- Reivindica a notificação de uma candidatura. Devolve {claimed, attempt, protocol} ou {claimed:false, reason}.
--  p_token_hash/p_ttl_hours: na recuperação, cria o token de revisão novo na MESMA transação (só se reivindicou).
--  p_recover: aplica o corte recover_since (dispensado se a candidatura foi recolocada na fila manualmente).
--  p_max_attempts: depois desse número de tentativas a candidatura fica 'failed' para intervenção.
--  p_retry_after_seconds: intervalo mínimo desde a última tentativa ('queued' não espera).
create function public.claim_admin_notification(
  p_application_id uuid,
  p_lease_seconds integer,
  p_token_hash text default null,
  p_ttl_hours integer default null,
  p_recover boolean default false,
  p_max_attempts integer default null,
  p_retry_after_seconds integer default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_status public.application_status;
  v_submitted timestamptz;
  v_number integer;
  v_year smallint;
  v_since timestamptz;
  v_attempts integer;
  v_protocol text;
begin
  if p_lease_seconds is null or p_lease_seconds < 10 then
    raise exception 'lease inválido';
  end if;
  if p_token_hash is not null and (p_ttl_hours is null or p_ttl_hours < 1) then
    raise exception 'prazo do token obrigatório';
  end if;

  select status, submitted_at, protocol_number, protocol_year
    into v_status, v_submitted, v_number, v_year
    from public.applications where id = p_application_id;
  if not found then
    return jsonb_build_object('claimed', false, 'reason', 'not_found');
  end if;
  if v_status <> 'pending_review' then
    return jsonb_build_object('claimed', false, 'reason', 'not_pending');
  end if;

  if p_recover and not exists (select 1 from public.admin_notifications
                                where application_id = p_application_id and requeued_at is not null) then
    select recover_since into v_since from public.admin_notification_settings where id;
    if v_since is null or v_submitted is null or v_submitted < v_since then
      return jsonb_build_object('claimed', false, 'reason', 'before_cutoff');
    end if;
  end if;

  perform ops.expire_stale_notifications(p_max_attempts);

  v_protocol := case when v_number is null or v_year is null then null
                     else (case when v_number < 10000 then lpad(v_number::text, 4, '0') else v_number::text end)
                          || '-' || v_year end;

  -- O ON CONFLICT trava a linha existente: reivindicações concorrentes se serializam, e só uma passa no WHERE.
  insert into public.admin_notifications as n (application_id, status, attempts, lease_until)
  values (p_application_id, 'sending', 1, now() + make_interval(secs => p_lease_seconds))
  on conflict (application_id) do update
     set status = 'sending',
         attempts = n.attempts + 1,
         lease_until = now() + make_interval(secs => p_lease_seconds),
         updated_at = now()
   where n.status = 'queued'
      or (
        (p_max_attempts is null or n.attempts - n.attempts_at_requeue < p_max_attempts)
        and (p_retry_after_seconds is null or n.updated_at <= now() - make_interval(secs => p_retry_after_seconds))
        and (n.status = 'failed'
             or (n.status = 'sending' and coalesce(n.lease_until, '-infinity'::timestamptz) < now()))
      )
  returning n.attempts into v_attempts;

  if v_attempts is null then
    return jsonb_build_object('claimed', false, 'reason', 'not_eligible');
  end if;

  if p_token_hash is not null then
    insert into public.review_tokens (application_id, token_hash, expires_at)
    values (p_application_id, p_token_hash, now() + make_interval(hours => p_ttl_hours));
  end if;

  return jsonb_build_object('claimed', true, 'attempt', v_attempts, 'protocol', v_protocol);
end $$;

-- Registra o resultado. Sucesso é definitivo, mesmo vindo de uma tentativa antiga (o e-mail saiu de fato).
-- Falha só vale para a tentativa corrente (uma tentativa velha não derruba uma mais nova em andamento).
create function public.complete_admin_notification(
  p_application_id uuid,
  p_attempt integer,
  p_ok boolean,
  p_error text default null,
  p_provider_id text default null
) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_rows integer;
begin
  if p_ok then
    update public.admin_notifications
       set status = 'sent', sent_at = now(), lease_until = null, last_error = null,
           provider_message_id = left(p_provider_id, 100), updated_at = now()
     where application_id = p_application_id and status <> 'sent';
    get diagnostics v_rows = row_count;
    if v_rows = 1 then
      update public.applications set notified_at = now()
       where id = p_application_id and notified_at is null;
      insert into public.audit_log (application_id, event, meta)
      values (p_application_id, 'notification_sent', jsonb_build_object('attempt', p_attempt));
    end if;
  else
    update public.admin_notifications
       set status = 'failed', lease_until = null, last_error = left(coalesce(p_error, 'unknown'), 40), updated_at = now()
     where application_id = p_application_id and status = 'sending' and attempts = p_attempt;
    get diagnostics v_rows = row_count;
    if v_rows = 1 then
      insert into public.audit_log (application_id, event, meta)
      values (p_application_id, 'notification_failed',
              jsonb_build_object('attempt', p_attempt, 'error', left(coalesce(p_error, 'unknown'), 40)));
    end if;
  end if;
  return v_rows = 1;
end $$;

-- Candidaturas a notificar (para a rotina agendada): as enviadas a partir de recover_since e as recolocadas na fila.
-- Devolve um array JSON de ids, no máximo 50. Ordem: menos tentativas primeiro, depois a espera mais longa; assim
-- uma notificação que falha repetidamente não segura as mais novas. Também encerra envios interrompidos e esgotados.
create function public.list_unnotified_applications(
  p_older_than_seconds integer,
  p_retry_after_seconds integer,
  p_max_attempts integer,
  p_limit integer
) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform ops.expire_stale_notifications(p_max_attempts);

  return (
    select coalesce(jsonb_agg(t.id order by t.pos), '[]'::jsonb)
      from (
        select a.id,
               row_number() over (order by coalesce(n.attempts - n.attempts_at_requeue, 0),
                                           coalesce(n.updated_at, a.submitted_at), a.submitted_at, a.id) as pos
          from public.applications a
          left join public.admin_notifications n on n.application_id = a.id
         where a.status = 'pending_review'
           and (n.requeued_at is not null
                or (a.submitted_at >= (select s.recover_since from public.admin_notification_settings s where s.id)
                    and a.submitted_at <= now() - make_interval(secs => p_older_than_seconds)))
           and (
             n.application_id is null
             or n.status = 'queued'
             or (
               (p_max_attempts is null or n.attempts - n.attempts_at_requeue < p_max_attempts)
               and n.updated_at <= now() - make_interval(secs => p_retry_after_seconds)
               and (n.status = 'failed'
                    or (n.status = 'sending' and coalesce(n.lease_until, '-infinity'::timestamptz) < now()))
             )
           )
         order by pos
         limit least(greatest(coalesce(p_limit, 1), 1), 50)
      ) t
  );
end $$;

-- RECUPERAÇÃO MANUAL (SQL Editor): recoloca UMA candidatura pendente na fila, com nova cota de tentativas.
-- Recusa as já enviadas, as decididas e as que estão sendo enviadas agora. O envio é feito pela rotina agendada.
create function ops.requeue_admin_notification(p_application_id uuid) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_status public.application_status;
  v_current text;
  v_attempts integer;
begin
  select status into v_status from public.applications where id = p_application_id;
  if not found then
    return jsonb_build_object('requeued', false, 'reason', 'not_found');
  end if;
  if v_status <> 'pending_review' then
    return jsonb_build_object('requeued', false, 'reason', 'not_pending');
  end if;

  insert into public.admin_notifications as n (application_id, status, requeued_at)
  values (p_application_id, 'queued', now())
  on conflict (application_id) do update
     set status = 'queued', lease_until = null, attempts_at_requeue = n.attempts, requeued_at = now(), updated_at = now()
   where n.status in ('queued', 'failed')
      or (n.status = 'sending' and coalesce(n.lease_until, '-infinity'::timestamptz) < now())
  returning n.attempts into v_attempts;

  if v_attempts is null then
    select status into v_current from public.admin_notifications where application_id = p_application_id;
    return jsonb_build_object('requeued', false, 'reason', case when v_current = 'sent' then 'already_sent' else 'in_progress' end);
  end if;

  insert into public.audit_log (application_id, event, meta)
  values (p_application_id, 'notification_requeued', jsonb_build_object('attempts_before', v_attempts));
  return jsonb_build_object('requeued', true);
end $$;

revoke all on function public.claim_admin_notification(uuid, integer, text, integer, boolean, integer, integer) from public, anon, authenticated;
revoke all on function public.complete_admin_notification(uuid, integer, boolean, text, text) from public, anon, authenticated;
revoke all on function public.list_unnotified_applications(integer, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.claim_admin_notification(uuid, integer, text, integer, boolean, integer, integer) to service_role;
grant execute on function public.complete_admin_notification(uuid, integer, boolean, text, text) to service_role;
grant execute on function public.list_unnotified_applications(integer, integer, integer, integer) to service_role;
-- Só o dono do banco: a aplicação (service_role) não precisa delas. O Supabase concede EXECUTE a service_role por
-- padrão em funções novas, por isso ele entra no revoke.
revoke all on function ops.expire_stale_notifications(integer) from public, anon, authenticated, service_role;
revoke all on function ops.requeue_admin_notification(uuid) from public, anon, authenticated, service_role;

commit;
