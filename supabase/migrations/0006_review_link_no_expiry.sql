-- O link de revisão não expira mais pela passagem do tempo.
-- A segurança continua em: token de 256 bits (só o hash no banco), PIN administrativo, bloqueio por tentativas
-- (review_pin_failed) e "a primeira decisão vence" (candidaturas já decididas devolvem 'already_decided').
--
-- Só substitui a função de decisão (remove a checagem de expires_at). Mantém a assinatura, a ordem das
-- verificações e os privilégios (create or replace preserva o EXECUTE só para service_role).
-- A coluna review_tokens.expires_at continua existindo, mas nada mais a lê: links já emitidos com prazo
-- passam a valer sem prazo assim que esta migration for aplicada.

create or replace function public.decide_application(
  p_token_hash text,
  p_decision text,
  p_codes smallint[],
  p_ip text,
  p_user_agent text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_app_id uuid;
  v_status public.application_status;
  v_decided timestamptz;
  v_codes smallint[];
begin
  if p_decision not in ('approved', 'rejected') then
    raise exception 'decisão inválida';
  end if;

  select application_id into v_app_id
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
