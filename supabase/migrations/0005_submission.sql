-- Etapa 3: criação atômica da candidatura e confirmação de arquivos.
-- Todas SECURITY DEFINER; executáveis SOMENTE por service_role (revoke explícito abaixo,
-- porque funções novas recebem EXECUTE para PUBLIC por padrão no Postgres).

-- Cria candidatura + 4 registros de arquivo de uma vez (tudo ou nada).
-- p_data usa as chaves do payload da API (camelCase). Os CHECKs das tabelas são a barreira final.
create function public.create_application(
  p_data jsonb,
  p_status_token_hash text,
  p_files jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := gen_random_uuid();
  v_file jsonb;
  v_ext text;
  v_out jsonb := '[]'::jsonb;
  v_path text;
begin
  if jsonb_typeof(p_files) <> 'array' or jsonb_array_length(p_files) <> 4 then
    raise exception 'são necessários exatamente 4 arquivos';
  end if;

  insert into public.applications (
    id, full_name, age_informed, state, city, religion, phone, doc_type, birth_date,
    church, favorite_verse, favorite_praise, ministries, consent_at, status_token_hash
  ) values (
    v_id,
    p_data->>'fullName',
    (p_data->>'ageInformed')::smallint,
    p_data->>'state',
    p_data->>'city',
    p_data->>'religion',
    p_data->>'phone',
    (p_data->>'docType')::public.doc_type,
    (p_data->>'birthDate')::date,
    nullif(p_data->>'church', ''),
    nullif(p_data->>'favoriteVerse', ''),
    nullif(p_data->>'favoritePraise', ''),
    coalesce(array(select jsonb_array_elements_text(coalesce(p_data->'ministries', '[]'::jsonb))), '{}'),
    now(),
    p_status_token_hash
  );

  for v_file in select * from jsonb_array_elements(p_files) loop
    v_ext := case v_file->>'mime'
               when 'image/jpeg' then 'jpg'
               when 'image/png' then 'png'
               when 'application/pdf' then 'pdf'
               else null end;
    if v_ext is null then
      raise exception 'tipo de arquivo não permitido';
    end if;
    v_path := v_id::text || '/' || (v_file->>'kind') || '.' || v_ext;

    insert into public.application_files (application_id, kind, storage_path, mime, size_bytes)
    values (v_id, (v_file->>'kind')::public.file_kind, v_path, v_file->>'mime', (v_file->>'size')::integer);

    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'kind', v_file->>'kind', 'path', v_path, 'mime', v_file->>'mime'));
  end loop;

  -- unique (application_id, kind) garante que não há tipo repetido; aqui garantimos os 4 tipos.
  if (select count(distinct kind) from public.application_files where application_id = v_id) <> 4 then
    raise exception 'os 4 tipos de arquivo são obrigatórios';
  end if;

  insert into public.audit_log (application_id, event) values (v_id, 'application_created');
  return jsonb_build_object('id', v_id, 'files', v_out);
end $$;

-- Confirma que um arquivo foi realmente enviado e verificado (tamanho real vindo do Storage).
-- Só vale enquanto a candidatura está em pending_upload.
create function public.confirm_file_upload(
  p_application_id uuid,
  p_kind public.file_kind,
  p_size integer
) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_rows integer;
begin
  update public.application_files f
     set uploaded_at = now(), size_bytes = p_size
    from public.applications a
   where f.application_id = p_application_id
     and f.kind = p_kind
     and a.id = f.application_id
     and a.status = 'pending_upload';
  get diagnostics v_rows = row_count;
  return v_rows = 1;
end $$;

revoke all on function public.create_application(jsonb, text, jsonb) from public, anon, authenticated;
revoke all on function public.confirm_file_upload(uuid, public.file_kind, integer) from public, anon, authenticated;
grant execute on function public.create_application(jsonb, text, jsonb) to service_role;
grant execute on function public.confirm_file_upload(uuid, public.file_kind, integer) to service_role;
