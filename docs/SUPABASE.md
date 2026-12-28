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
| 8 | `supabase/migrations/0008_admin_notifications.sql` | registro das notificações aos administradores (claim → send → complete) e recuperação das que falharam. **Aplique só depois do deploy do código** (ver "Implantação da 0008"). **Não** marca candidaturas antigas como notificadas |

Opção B, pela CLI: `supabase link --project-ref SEU_REF` e depois `supabase db push`.

> **0008:** em um projeto que já está no ar, não a aplique antes do deploy do código e não use `supabase db push`
> (ele aplica tudo o que estiver pendente). Siga "Implantação da 0008", no fim deste guia.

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


## Notificações aos administradores (migration 0008)

### Implantação da 0008: a ordem é obrigatória
1. **Primeiro, o deploy do código** (Netlify, deploy de produção). Ele funciona com o banco ainda sem a 0008: o e-mail
   sai como antes, sem registro. Anote o horário do deploy.
2. **Depois, a migration 0008**, pelo **SQL Editor**, com o arquivo inteiro de uma vez (ele tem `begin`/`commit`).
   Aplique logo em seguida ao deploy.
3. Confira no Netlify (**Logs > Functions**) que `notifications-recover` aparece como agendada e executa a cada 10 minutos.

**Nunca inverta a ordem:** com a 0008 aplicada e o código antigo no ar, as candidaturas enviadas nesse intervalo ficam
sem registro e a rotina reenvia todas depois do deploy (e-mails duplicados).

Entre os passos 1 e 2 é normal aparecer nos logs `reivindicação indisponível` e `recuperação falhou`, com
`code=PGRST202` (função ainda inexistente). As candidaturas desse intervalo ficam **antes** do corte e não são
recuperadas automaticamente: confira na caixa de entrada se o e-mail de cada uma chegou (consulta abaixo) e, se faltar,
use a recuperação manual.

### Publicar o código (passo 1, antes da 0008)

**Confirmado no projeto** (`netlify.toml`):
- build: `npm run build` (typecheck + Vite); pasta publicada: `dist`; Node 22;
- Functions em `netlify/functions` (esbuild); a rotina `notifications-recover` declara o próprio agendamento
  (`*/10 * * * *`) no código.

**Depende de configuração externa** (o repositório não define; confira antes):
- qual é o site no Netlify e **como se publica nele**. Quando este guia foi escrito, o repositório não tinha remoto
  Git e a pasta não estava vinculada a um site;
- variáveis de ambiente do site (seção 5) e o plano da conta;
- se já existe uma versão publicada, e qual (é para ela que se volta, se preciso).

**Antes de publicar:** `npm test`, `npm run typecheck`, `npm run build` e `npm run test:e2e` sem falhas. Se a
publicação partir do Git, confirme que os arquivos novos do A1 estão no commit (`netlify/functions/_lib/delivery.ts`,
`netlify/functions/_lib/errors.ts`, `netlify/functions/notifications-recover.ts`); sem eles o build ou a
recuperação não funcionam.

**Depois de publicar, ainda sem a 0008:** faça uma conferência do fluxo (seção 7) e espere o e-mail chegar. O teste
cria uma candidatura fictícia no banco real e envia um e-mail de verdade aos administradores: avise-os antes.
`code=PGRST202` nos logs `[notify]` é esperado neste intervalo.

### Antes de aplicar: situação das candidaturas existentes
Consulta somente de leitura, sem dados pessoais. O sistema antigo não registrava se o e-mail saiu; compare o protocolo
com a caixa de entrada.

```sql
select a.id,
       case when a.protocol_number is null then null
            else (case when a.protocol_number < 10000 then lpad(a.protocol_number::text, 4, '0') else a.protocol_number::text end)
                 || '-' || a.protocol_year end                    as protocolo,
       a.status, a.submitted_at, a.decided_at, a.notified_at,
       (select count(*) from public.review_tokens t where t.application_id = a.id)                       as links_emitidos,
       (select count(*) from public.audit_log l where l.application_id = a.id and l.event = 'application_submitted') as eventos_envio
  from public.applications a
 where a.submitted_at is not null
 order by a.submitted_at;
```
`status = pending_review` com `decided_at` vazio = aguardando decisão. `notified_at` vazio é esperado em todas as antigas.

A 0008 grava `admin_notification_settings.recover_since = now()`: a recuperação automática só alcança candidaturas
enviadas **depois** da aplicação. As antigas não são marcadas como notificadas e nada é enviado para elas. Para reenviar
uma antiga, use a recuperação manual, uma por vez. (Recuar `recover_since` incluiria **todas** as pendentes a partir da
data; evite.)

### Voltar temporariamente ao código anterior (depois da 0008)
**Não desfaça a migration.** Ela só acrescenta objetos, e o código anterior funciona com eles. O cuidado é outro: o
código anterior envia o e-mail **sem registrar**. Ao republicar o novo, a rotina trataria essas candidaturas como não
notificadas e **enviaria os e-mails de novo**. Siga os passos na ordem.

**Ao voltar**
1. Rode a primeira consulta de "Identificar notificações com problema" e guarde o resultado: o código anterior não
   tenta essas de novo.
2. Publique a versão anterior (commit `53ee9da`, o último antes do A1) pelo método de publicação do site.
3. Enquanto ela estiver no ar não há recuperação automática: confira os e-mails pela caixa de entrada.

**Ao republicar o código novo**
1. No Netlify, defina `NOTIFY_RECOVERY_ENABLED=false` (escopo **Functions**).
2. Publique o código novo com um **deploy novo, feito depois** de salvar a variável.
3. Espere a rotina executar e confirme no log `[notify] recuperação: {"enabled":false,...}`. Sem essa linha, **não
   continue**. O envio imediato de novas candidaturas segue funcionando.
4. No SQL Editor, avance o corte para agora (nunca para uma data anterior):
   ```sql
   update public.admin_notification_settings set recover_since = now() where id;
   ```
5. O avanço também tira da recuperação automática as falhas antigas ainda não resolvidas. Liste o que ficou:
   ```sql
   select a.id, a.protocol_number, a.protocol_year, a.submitted_at, n.status, n.last_error,
          coalesce(n.requeued_at is not null, false) or a.submitted_at >= s.recover_since as automatica
     from public.applications a
    cross join public.admin_notification_settings s
     left join public.admin_notifications n on n.application_id = a.id
    where a.status = 'pending_review' and coalesce(n.status, '') <> 'sent'
    order by a.submitted_at;
   ```
   Para cada linha, compare com a caixa de entrada:
   - **e-mail não chegou:** use a recuperação manual (abaixo);
   - **chegou e `automatica = true`** (recolocada na fila antes, ou enviada depois do passo 4): marque como enviada,
     para não duplicar:
     ```sql
     select public.complete_admin_notification('ID_DA_CANDIDATURA', 0, true);
     ```
   - **chegou e `automatica = false`:** não faça nada.
6. Remova `NOTIFY_RECOVERY_ENABLED` (ou defina `true`), faça um novo deploy e confirme `"enabled":true` no log.

### Identificar notificações com problema (somente leitura)
Rode depois da 0008. Não há alerta automático: faça esta conferência periodicamente.

```sql
-- Não confirmadas. 'esgotada' = não será tentada de novo sem intervenção (10 = NOTIFY_MAX_ATTEMPTS).
select n.application_id, a.protocol_number, a.protocol_year, n.status, n.attempts, n.last_error, n.updated_at,
       (n.status <> 'queued' and n.attempts - n.attempts_at_requeue >= 10) as esgotada
  from public.admin_notifications n
  join public.applications a on a.id = n.application_id
 where n.status <> 'sent' and a.status = 'pending_review'
 order by n.updated_at;

-- Pendentes sem nenhum registro: depois do corte a rotina cuida; antes dele, só a recuperação manual.
select a.id, a.protocol_number, a.protocol_year, a.submitted_at,
       a.submitted_at >= s.recover_since as automatica
  from public.applications a
 cross join public.admin_notification_settings s
  left join public.admin_notifications n on n.application_id = a.id
 where a.status = 'pending_review' and n.application_id is null
 order by a.submitted_at;
```

| `last_error` | O que verificar antes de recuperar |
|---|---|
| `not_configured` | `RESEND_API_KEY` e `ADMIN_MAILBOX` no Netlify |
| `http_401`, `http_403` | chave do Resend; remetente (`RESEND_FROM`) e destinatários permitidos |
| `http_422` | formato de `RESEND_FROM` e `ADMIN_MAILBOX` |
| `http_429` | limite ou cota do Resend: espere liberar |
| `http_5xx`, `timeout`, `network` | indisponibilidade temporária |
| `lease_expired` | a função foi interrompida no meio do envio: o e-mail **pode** ter saído, confira a caixa de entrada |
| `exception` | veja os logs da função |

### Recuperação manual
1. Corrija a causa (tabela acima).
2. No SQL Editor, para cada candidatura:
   ```sql
   select ops.requeue_admin_notification('ID_DA_CANDIDATURA');
   ```
3. Em até 10 minutos a rotina envia um e-mail com um **link novo** (os antigos continuam válidos). Rode de novo a
   consulta de identificação para confirmar.

`{"requeued": true}` = entrou na fila, com nova cota de tentativas. Recusas (`reason`): `already_sent`, `not_pending`
(já decidida), `in_progress` (envio em andamento, tente em alguns minutos), `not_found`. A função só pode ser executada
pelo dono do banco (SQL Editor): fica no schema `ops`, fora da API; nem o site nem a chave `service_role` a alcançam.
Não adicione `ops` aos *Exposed schemas* do projeto. Ela ignora o corte `recover_since`
para a candidatura escolhida, então, numa candidatura sem registro, confirme antes que o e-mail realmente não chegou.
Com `NOTIFY_RECOVERY_ENABLED=false` a fila não é processada.

### Logs
As linhas `[notify]` trazem `code=` (e `op=` quando o erro é do banco) e o id interno da candidatura; nunca token,
link, chave, mensagem de erro ou dado pessoal. Entrega "ao menos uma vez": se o Resend aceitar o e-mail e a confirmação
se perder, pode haver um duplicado (o protocolo no assunto permite reconhecê-lo).
