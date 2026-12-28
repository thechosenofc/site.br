-- Funções atômicas. Todas SECURITY DEFINER, executáveis só por service_role (ver 0003).

-- true = permitido; false = limite excedido na janela corrente.
create function public.rate_limit_hit(p_key text, p_window_seconds integer, p_max integer)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_start timestamptz;
  v_hits integer;
begin
  v_start := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);

  insert into public.rate_limits as r (key, window_start, hits)
  values (p_key, v_start, 1)
  on conflict (key, window_start) do update set hits = r.hits + 1
  returning r.hits into v_hits;

  -- limpeza oportunista
  if random() < 0.01 then
    delete from public.rate_limits where window_start < now() - interval '1 day';
  end if;

  return v_hits <= p_max;
end $$;

-- Conclui o envio: exige os 4 arquivos enviados, move para pending_review e cria o token de revisão.
create function public.finalize_application(
  p_application_id uuid,
  p_review_token_hash text,
  p_ttl_hours integer
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_status public.application_status;
  v_uploaded integer;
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

  update public.applications
     set status = 'pending_review', submitted_at = now()
   where id = p_application_id;

  insert into public.review_tokens (application_id, token_hash, expires_at)
  values (p_application_id, p_review_token_hash, now() + make_interval(hours => p_ttl_hours));

  insert into public.audit_log (application_id, event) values (p_application_id, 'application_submitted');
  return jsonb_build_object('result', 'ok');
end $$;

-- Retorna o instante até o qual o PIN está bloqueado, ou null se livre.
create function public.review_pin_locked_until(p_token_hash text)
returns timestamptz
language sql security definer set search_path = public stable as $$
  select case when locked_until > now() then locked_until else null end
  from public.review_tokens where token_hash = p_token_hash;
$$;

-- Registra uma falha de PIN; ao atingir p_max falhas bloqueia por p_lock_minutes.
create function public.review_pin_failed(
  p_token_hash text,
  p_max integer default 5,
  p_lock_minutes integer default 15
) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare
  v_locked timestamptz;
begin
  update public.review_tokens
     set locked_until = case when failed_attempts + 1 >= p_max
                             then now() + make_interval(mins => p_lock_minutes)
                             else locked_until end,
         failed_attempts = case when failed_attempts + 1 >= p_max then 0 else failed_attempts + 1 end
   where token_hash = p_token_hash
   returning locked_until into v_locked;
  return case when v_locked > now() then v_locked else null end;
end $$;

-- DECISÃO. A primeira decisão válida vence; as seguintes recebem 'already_decided'.
-- O FOR UPDATE na linha da candidatura serializa decisões concorrentes.
create function public.decide_application(
  p_token_hash text,
  p_decision text,
  p_codes smallint[],
  p_ip text,
  p_user_agent text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_app_id uuid;
  v_expires timestamptz;
  v_status public.application_status;
  v_decided timestamptz;
  v_codes smallint[];
begin
  if p_decision not in ('approved', 'rejected') then
    raise exception 'decisão inválida';
  end if;

  select application_id, expires_at into v_app_id, v_expires
  from public.review_tokens where token_hash = p_token_hash;
  if not found then
    return jsonb_build_object('result', 'invalid_token');
  end if;

  select status, decided_at into v_status, v_decided
  from public.applications where id = v_app_id for update;

  if v_status in ('approved', 'rejected') then
    insert into public.audit_log (application_id, event, ip, user_agent, meta)
    values (v_app_id, 'decision_rejected_already_decided', p_ip, p_user_agent,
            jsonb_build_object('attempted', p_decision));
    return jsonb_build_object('result', 'already_decided', 'status', v_status, 'decided_at', v_decided);
  end if;

  if v_expires < now() then
    return jsonb_build_object('result', 'expired');
  end if;
  if v_status <> 'pending_review' then
    return jsonb_build_object('result', 'not_ready');
  end if;

  if p_decision = 'rejected' then
    if p_codes is null or cardinality(p_codes) = 0
       or exists (select 1 from unnest(p_codes) c where c not in (select code from public.rejection_reasons)) then
      return jsonb_build_object('result', 'invalid_reasons');
    end if;
    select array_agg(distinct c order by c) into v_codes from unnest(p_codes) c;
  end if;

  update public.applications
     set status = p_decision::public.application_status,
         decided_at = now(),
         rejection_codes = v_codes
   where id = v_app_id;

  update public.review_tokens set failed_attempts = 0, locked_until = null where token_hash = p_token_hash;

  insert into public.audit_log (application_id, event, ip, user_agent, meta)
  values (v_app_id, 'decision_' || p_decision, p_ip, p_user_agent,
          jsonb_build_object('reason_codes', v_codes));

  return jsonb_build_object('result', 'ok', 'decision', p_decision);
end $$;
