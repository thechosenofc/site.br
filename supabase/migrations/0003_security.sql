-- Segurança: negar tudo por padrão. Somente service_role (Functions no servidor) acessa.
-- service_role possui BYPASSRLS no Supabase; anon/authenticated NÃO têm política alguma.
-- (Sem FORCE RLS de propósito: as funções SECURITY DEFINER rodam como dono da tabela.)

alter table public.rejection_reasons  enable row level security;
alter table public.applications       enable row level security;
alter table public.application_files  enable row level security;
alter table public.review_tokens      enable row level security;
alter table public.audit_log          enable row level security;
alter table public.rate_limits        enable row level security;

-- Defesa em profundidade: sem privilégio de tabela para os papéis públicos.
revoke all on all tables    in schema public from public, anon, authenticated;
revoke all on all sequences in schema public from public, anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;

alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
-- Funções FUTURAS: o Postgres concede EXECUTE a PUBLIC por padrão a toda função nova, e anon/authenticated
-- herdam de PUBLIC. `ALTER DEFAULT PRIVILEGES IN SCHEMA ... REVOKE` NÃO remove esse padrão global;
-- só a forma SEM `IN SCHEMA` remove. Vale para objetos criados pelo papel que executa a migration
-- (postgres, no SQL Editor e na CLI do Supabase). Com isso, nenhuma função SECURITY DEFINER futura
-- fica executável por usuários públicos por esquecimento de um REVOKE.
alter default privileges revoke execute on functions from public;
alter default privileges in schema public revoke all on functions from public, anon, authenticated;

grant usage on schema public to service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
