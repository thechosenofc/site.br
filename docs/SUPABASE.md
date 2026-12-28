# Configuração do Supabase e do Netlify (Etapa 3)

Nenhum passo abaixo apaga dados. As migrations só **criam** objetos; reaplicar uma migration já aplicada
falha (por exemplo, "type already exists") em vez de sobrescrever.

## 1. Criar o projeto
1. Em supabase.com, crie um projeto. Região sugerida: **South America (São Paulo)**.
2. Guarde a senha do banco em um gerenciador de senhas (ela não é usada pela aplicação).
3. No plano gratuito o projeto **pausa após cerca de 7 dias sem uso**: abra-o um dia antes da demonstração.

## 2. Aplicar as migrations (nesta ordem)
Opção A, pelo painel: **SQL Editor > New query**, cole e execute cada arquivo, um por vez:

| Ordem | Arquivo | O que faz |
|---|---|---|
| 1 | `supabase/migrations/0001_schema.sql` | tabelas, tipos e os 10 motivos de reprovação |
| 2 | `supabase/migrations/0002_functions.sql` | rate limit, finalização, bloqueio de PIN e decisão |
| 3 | `supabase/migrations/0003_security.sql` | RLS ativado, sem políticas; privilégios revogados |
| 4 | `supabase/migrations/0004_storage.sql` | bucket **privado** `applications-private` |
| 5 | `supabase/migrations/0005_submission.sql` | criação atômica e confirmação de arquivo |
| 6 | `supabase/migrations/0006_review_link_no_expiry.sql` | link de revisão sem expiração por tempo |
| 7 | `supabase/migrations/0007_protocol.sql` | protocolo sequencial global (`0001-2026`), contador atômico e numeração retroativa das já enviadas |

Opção B, pela CLI: `supabase link --project-ref SEU_REF` e depois `supabase db push`.

## 3. Conferir a segurança (SQL Editor)
```sql
-- bucket privado (public = false), limite de 8 MB
select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'applications-private';

-- RLS ligado em todas as tabelas (rowsecurity = true) e NENHUMA política criada
select tablename, rowsecurity from pg_tables where schemaname = 'public' order by 1;
select count(*) as politicas_public from pg_policies where schemaname = 'public';   -- esperado: 0

-- papéis públicos sem acesso (esperado: false, false, false)
select has_table_privilege('anon', 'public.applications', 'select');
select has_function_privilege('anon', 'public.create_application(jsonb,text,jsonb)', 'execute');
select has_function_privilege('authenticated', 'public.decide_application(text,text,smallint[],text,text)', 'execute');
```
```sql
-- Nenhuma função do schema public pode ser executável por PUBLIC, anon ou authenticated.
-- esperado: 0 linhas (proacl NULL = padrão do Postgres = EXECUTE para PUBLIC)
select p.proname
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
 where not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
   and (p.proacl is null
        or exists (select 1 from aclexplode(p.proacl) a
                    where a.privilege_type = 'EXECUTE'
                      and (a.grantee = 0 or a.grantee in (select oid from pg_roles where rolname in ('anon', 'authenticated')))));

-- Funções SECURITY DEFINER: quem pode executar (esperado: apenas postgres e service_role)
select p.proname, array_agg(distinct r.rolname order by r.rolname) as executam
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
  cross join lateral aclexplode(p.proacl) a
  join pg_roles r on r.oid = a.grantee
 where p.prosecdef and a.privilege_type = 'EXECUTE'
 group by p.proname order by 1;
```
No painel, **Advisors > Security** não deve apontar "RLS disabled" nas tabelas do projeto.

## 4. Copiar as credenciais (somente servidor)
Em **Project Settings > API**:
- **Project URL** -> `SUPABASE_URL`
- **service_role** (ou *secret key*, formato `sb_secret_...`) -> `SUPABASE_SERVICE_ROLE_KEY`

A `anon key` **não é usada** por este projeto e não precisa ser copiada.

> A service_role ignora o RLS. Nunca a coloque no código, em variáveis com prefixo `VITE_`, em
> capturas de tela ou no GitHub. Se vazar, gere uma nova no painel imediatamente.

## 5. Variáveis no Netlify
**Site configuration > Environment variables**. Crie as variáveis de `.env.example`:
`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SITE_URL` (a URL final do site, sem barra) e os limites, se quiser mudá-los.
- Para `SUPABASE_SERVICE_ROLE_KEY`, marque **Contains secret values** e deixe os escopos **Functions** e **Runtime**
  (desmarque Builds).
- `SITE_URL` precisa ser exatamente a URL pela qual o navegador acessa o site; requisições vindas de outra origem recebem 403.

## 6. Rodar localmente com as Functions
```powershell
copy .env.example .env      # preencha SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY e SITE_URL=http://localhost:8888
npx netlify-cli dev         # site + Functions em http://localhost:8888
```
`npm run dev` sozinho **não** serve a API (somente o front-end).

## 7. Teste de fumaça (dados fictícios)
```powershell
node scripts/smoke.mjs http://localhost:8888
node scripts/smoke.mjs https://SEU-SITE.netlify.app
```
Cria **uma** candidatura fictícia ("Teste Fictício Smoke") e confere: payload inválido (400), finalização sem
arquivos (409), token errado (404), 3 de 4 arquivos (409), 4 de 4 (200), repetição (200) e acesso público ao
arquivo negado. Para remover a candidatura de teste depois, use o SQL Editor
(`delete from applications where full_name = 'Teste Fictício Smoke';`): é uma operação destrutiva,
faça-a conscientemente.

## Limites padrão (por hora)
Criação: 10 por IP e 500 no total. Finalização: 60 por IP. Em uma rede compartilhada (por exemplo, a sala da
reunião), aumente `RATE_LIMIT_CREATE_PER_HOUR` antes da demonstração.
