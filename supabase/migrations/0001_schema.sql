-- THE CHOSEN: esquema base.
-- Acesso SOMENTE via service_role (Netlify Functions). Ver 0002 para RLS/privilégios.

create type public.application_status as enum
  ('pending_upload', 'pending_review', 'approved', 'rejected');
create type public.file_kind as enum
  ('id_document', 'photo_front', 'photo_left', 'photo_right');
create type public.doc_type as enum
  ('rg', 'student_card', 'camera');

-- Os 10 motivos padronizados do PDF de referência (texto original, sem alteração).
create table public.rejection_reasons (
  code smallint primary key check (code between 1 and 10),
  text text not null
);

insert into public.rejection_reasons (code, text) values
  (1,  'Os documentos apresentados não são autênticos ou não condizem com a sua identidade.'),
  (2,  'A foto enviada não apresenta a nitidez ou a qualidade necessária.'),
  (3,  'Identificamos que, aparentemente, você não é a mesma pessoa que consta no documento.'),
  (4,  'Sua idade não atende à faixa etária exigida para ingressar no grupo.'),
  (5,  'Identificamos indícios de fraude ou atividade suspeita em seu cadastro.'),
  (6,  'A data de nascimento informada não condiz com os documentos apresentados.'),
  (7,  'O formulário foi preenchido de forma incompleta ou contém informações inconsistentes.'),
  (8,  'O documento enviado está ilegível, cortado ou com dados encobertos.'),
  (9,  'Já existe uma solicitação anterior ou um cadastro ativo vinculado aos seus dados.'),
  (10, 'O perfil informado não atende aos critérios e às diretrizes estabelecidos para o grupo.');

create table public.applications (
  id uuid primary key default gen_random_uuid(),
  status public.application_status not null default 'pending_upload',

  -- Etapa 1
  full_name text not null check (char_length(full_name) between 3 and 120),
  age_informed smallint not null check (age_informed between 5 and 120),
  state char(2) not null check (state ~ '^[A-Z]{2}$'),
  city text not null check (char_length(city) between 2 and 80),
  religion text not null check (char_length(religion) between 2 and 60),
  -- Etapa 2 (somente dígitos, DDD + número, Brasil +55)
  -- Mesma regra de shared/phone.ts: DDD 11-99 + celular (9 + 8 dígitos) ou fixo (2-5 + 7 dígitos).
  phone text not null check (phone ~ '^(1[1-9]|[2-9][0-9])(9[0-9]{8}|[2-5][0-9]{7})$'),
  -- Etapa 3
  doc_type public.doc_type not null,
  -- Etapa 5
  birth_date date not null check (birth_date <= current_date),
  -- Etapa 6 (todos voluntários)
  church text check (char_length(church) <= 200),
  favorite_verse text check (char_length(favorite_verse) <= 300),
  favorite_praise text check (char_length(favorite_praise) <= 200),
  ministries text[] not null default '{}',
  -- Etapa 7
  consent_at timestamptz not null,

  -- Token do candidato para consultar o próprio status (guardado só como hash)
  status_token_hash text not null unique,

  submitted_at timestamptz,
  notified_at timestamptz,
  decided_at timestamptz,
  rejection_codes smallint[],
  created_at timestamptz not null default now(),

  constraint applications_decided_consistency
    check ((status in ('approved', 'rejected')) = (decided_at is not null)),
  constraint applications_rejection_consistency
    check (
      (status = 'rejected' and rejection_codes is not null and cardinality(rejection_codes) >= 1)
      or (status <> 'rejected' and rejection_codes is null)
    )
);
create index applications_status_idx on public.applications (status);

create table public.application_files (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.applications (id) on delete cascade,
  kind public.file_kind not null,
  storage_path text not null unique,
  mime text not null check (mime in ('image/jpeg', 'image/png', 'application/pdf')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 8388608),
  uploaded_at timestamptz,
  unique (application_id, kind)
);

-- Link de revisão enviado ao e-mail oficial (guardado só como hash).
create table public.review_tokens (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.applications (id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);
create index review_tokens_application_idx on public.review_tokens (application_id);

-- Trilha de auditoria somente-inserção (sem FK de propósito: sobrevive a exclusões).
create table public.audit_log (
  id bigint generated always as identity primary key,
  application_id uuid,
  event text not null,
  ip text,
  user_agent text,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_log_application_idx on public.audit_log (application_id);

create function public.audit_log_block_changes() returns trigger
language plpgsql as $$
begin
  raise exception 'audit_log é somente-inserção';
end $$;

create trigger audit_log_no_update_delete
  before update or delete on public.audit_log
  for each row execute function public.audit_log_block_changes();
create trigger audit_log_no_truncate
  before truncate on public.audit_log
  for each statement execute function public.audit_log_block_changes();

-- Limitador de taxa por janela fixa.
create table public.rate_limits (
  key text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (key, window_start)
);
