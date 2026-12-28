import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import { newDatabase } from './helpers/fakes';

// Verifica as permissões de EXECUTE das funções do schema `public` depois de TODAS as migrations.
// Roda em Postgres (PGlite) com os papéis do Supabase simulados; nada toca o Supabase real.
let pg: PGlite;
beforeAll(async () => { pg = await newDatabase(); });

interface FnAcl { name: string; secdef: boolean; defaultAcl: boolean; grantees: string[] }

async function functionAcls(): Promise<FnAcl[]> {
  const r = await pg.query<{ name: string; secdef: boolean; default_acl: boolean; grantees: string[] | null }>(`
    select p.proname as name, p.prosecdef as secdef, p.proacl is null as default_acl,
           array_remove(array_agg(distinct case when a.grantee = 0 then 'PUBLIC' else ro.rolname end), null) as grantees
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
      left join lateral aclexplode(p.proacl) a on a.privilege_type = 'EXECUTE'
      left join pg_roles ro on ro.oid = a.grantee
     where not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
     group by p.oid, p.proname, p.prosecdef, p.proacl
     order by 1`);
  return r.rows.map((x) => ({ name: x.name, secdef: x.secdef, defaultAcl: x.default_acl, grantees: x.grantees ?? [] }));
}

const EXPECTED_FUNCTIONS = [
  'audit_log_block_changes', 'claim_admin_notification', 'complete_admin_notification', 'confirm_file_upload',
  'create_application', 'decide_application', 'finalize_application',
  'list_unnotified_applications', 'next_protocol', 'rate_limit_hit', 'review_pin_failed',
  'review_pin_locked_until',
];

describe('permissões de EXECUTE (todas as migrations aplicadas)', () => {
  it('inventário: as 12 funções esperadas existem (e nenhuma outra)', async () => {
    expect((await functionAcls()).map((f) => f.name)).toEqual(EXPECTED_FUNCTIONS);
  });

  it('nenhuma função tem ACL padrão (NULL = EXECUTE para PUBLIC) nem concede EXECUTE a PUBLIC/anon/authenticated', async () => {
    for (const f of await functionAcls()) {
      expect({ fn: f.name, defaultAcl: f.defaultAcl }).toEqual({ fn: f.name, defaultAcl: false });
      expect({ fn: f.name, grantees: f.grantees.filter((g) => ['PUBLIC', 'anon', 'authenticated'].includes(g)) })
        .toEqual({ fn: f.name, grantees: [] });
    }
  });

  it('as SECURITY DEFINER só são executáveis por service_role (e pelo dono)', async () => {
    const definers = (await functionAcls()).filter((f) => f.secdef);
    expect(definers.map((f) => f.name)).toEqual([
      'claim_admin_notification', 'complete_admin_notification', 'confirm_file_upload', 'create_application',
      'decide_application', 'finalize_application', 'list_unnotified_applications', 'next_protocol', 'rate_limit_hit', 'review_pin_failed', 'review_pin_locked_until',
    ]);
    for (const f of definers) {
      expect({ fn: f.name, grantees: f.grantees.filter((g) => g !== 'postgres').sort() })
        .toEqual({ fn: f.name, grantees: ['service_role'] });
    }
  });

  it('o schema ops (uso interno e recuperação manual) é inacessível aos papéis da API, mesmo reaplicando a 0003', async () => {
    await pg.exec(readFileSync(join(__dirname, '..', 'supabase', 'migrations', '0003_security.sql'), 'utf8'));
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await pg.exec(`set role ${role}`);
      try {
        for (const sql of [`select ops.requeue_admin_notification('00000000-0000-4000-8000-000000000000')`, 'select ops.expire_stale_notifications(1)']) {
          await expect(pg.query(sql), `${role} → ${sql}`).rejects.toThrow(/permission denied/);
        }
      } finally { await pg.exec('reset role'); }
    }
  });

  it('PADRÃO FUTURO: uma função criada depois das migrations NÃO nasce executável por PUBLIC/anon/authenticated', async () => {
    await pg.exec(`create function public.zz_future_fn() returns int language sql security definer as $$ select 1 $$`);
    try {
      const f = (await functionAcls()).find((x) => x.name === 'zz_future_fn')!;
      expect(f.defaultAcl).toBe(false);
      expect(f.grantees.filter((g) => ['PUBLIC', 'anon', 'authenticated'].includes(g))).toEqual([]);
      for (const role of ['anon', 'authenticated']) {
        await pg.exec(`set role ${role}`);
        try {
          await expect(pg.query('select public.zz_future_fn()')).rejects.toThrow(/permission denied/);
        } finally { await pg.exec('reset role'); }
      }
    } finally {
      await pg.exec('drop function public.zz_future_fn()');
    }
  });

  it('anon e authenticated não conseguem executar NENHUMA função do schema', async () => {
    const calls: Record<string, string> = {
      audit_log_block_changes: '', // função de trigger: não é chamável diretamente
      claim_admin_notification: `select claim_admin_notification('00000000-0000-4000-8000-000000000000', 60)`,
      complete_admin_notification: `select complete_admin_notification('00000000-0000-4000-8000-000000000000', 1, true)`,
      list_unnotified_applications: `select list_unnotified_applications(1, 1, 1, 1)`,
      confirm_file_upload: `select confirm_file_upload('00000000-0000-4000-8000-000000000000', 'photo_front', 1)`,
      create_application: `select create_application('{}'::jsonb, 'h', '[]'::jsonb)`,
      decide_application: `select decide_application('x', 'approved', null, null, null)`,
      finalize_application: `select finalize_application('00000000-0000-4000-8000-000000000000', 'h', 72)`,
      next_protocol: `select next_protocol()`,
      rate_limit_hit: `select rate_limit_hit('k', 60, 5)`,
      review_pin_failed: `select review_pin_failed('x')`,
      review_pin_locked_until: `select review_pin_locked_until('x')`,
    };
    for (const role of ['anon', 'authenticated']) {
      for (const [name, sql] of Object.entries(calls)) {
        if (!sql) continue;
        await pg.exec(`set role ${role}`);
        try {
          await expect(pg.query(sql), `${role} → ${name}`).rejects.toThrow(/permission denied/);
        } finally { await pg.exec('reset role'); }
      }
    }
  });
});

describe('consultas de verificação do guia (docs/SUPABASE.md)', () => {
  const guide = readFileSync(join(__dirname, '..', 'docs', 'SUPABASE.md'), 'utf8');
  const block = guide.split('```sql').map((b) => b.split('```')[0]!).find((b) => b.includes('proacl is null'))!;
  const [exposed, definers] = block.split(/\n\n(?=-- Funções SECURITY DEFINER)/).map((q) => q.trim().replace(/;\s*$/, ''));

  it('a consulta de funções expostas retorna 0 linhas (e detecta uma função exposta de propósito)', async () => {
    expect((await pg.query(exposed!)).rows).toEqual([]);
    await pg.exec(`create function public.zz_leak() returns int language sql as $$ select 1 $$;
                   grant execute on function public.zz_leak() to anon`);
    try {
      expect((await pg.query<{ proname: string }>(exposed!)).rows.map((r) => r.proname)).toEqual(['zz_leak']);
    } finally { await pg.exec('drop function public.zz_leak()'); }
  });

  it('a consulta de SECURITY DEFINER lista apenas postgres e service_role', async () => {
    const rows = (await pg.query<{ proname: string; executam: string[] }>(definers!)).rows;
    expect(rows).toHaveLength(11);
    for (const r of rows) expect({ fn: r.proname, who: [...r.executam].sort() }).toEqual({ fn: r.proname, who: ['postgres', 'service_role'] });
  });
});

describe('compatibilidade entre as migrations', () => {
  it('service_role executa todas as funções de negócio (0002 e 0005)', async () => {
    await pg.exec('set role service_role');
    try {
      expect((await pg.query<{ v: boolean }>(`select rate_limit_hit('perm-test', 60, 5) as v`)).rows[0]!.v).toBe(true);
      expect((await pg.query(`select review_pin_locked_until('x')`)).rows).toHaveLength(1);
      expect((await pg.query(`select review_pin_failed('x')`)).rows).toHaveLength(1);
      expect((await pg.query(`select decide_application('x', 'approved', null, null, null) as v`)).rows[0]).toBeTruthy();
      expect((await pg.query(`select finalize_application('00000000-0000-4000-8000-000000000000', 'h', 72) as v`)).rows[0]).toBeTruthy();
      expect((await pg.query(`select confirm_file_upload('00000000-0000-4000-8000-000000000000', 'photo_front', 1) as v`)).rows[0]).toBeTruthy();
      await expect(pg.query(`select create_application('{}'::jsonb, 'h', '[]'::jsonb)`)).rejects.toThrow(/4 arquivos/); // chegou à função (erro de negócio, não de permissão)
    } finally { await pg.exec('reset role'); }
  });

  it('o trigger de audit_log continua funcionando para service_role (sem exigir EXECUTE na função do trigger)', async () => {
    await pg.exec('set role service_role');
    try {
      await pg.query(`insert into audit_log (event) values ('perm_test')`);
      await expect(pg.query(`update audit_log set event = 'x'`)).rejects.toThrow(/somente-inserção/);
      await expect(pg.query(`delete from audit_log`)).rejects.toThrow(/somente-inserção/);
    } finally { await pg.exec('reset role'); }
  });

  it('a 0003 é reaplicável (idempotente) e não altera o resultado', async () => {
    const before = JSON.stringify(await functionAcls());
    await pg.exec(readFileSync(join(__dirname, '..', 'supabase', 'migrations', '0003_security.sql'), 'utf8'));
    expect(JSON.stringify(await functionAcls())).toBe(before);
  });

  it('as funções da 0005 não dependem da 0003 para estarem protegidas (revoke explícito próprio)', () => {
    const sql = readFileSync(join(__dirname, '..', 'supabase', 'migrations', '0005_submission.sql'), 'utf8');
    expect(sql).toMatch(/revoke all on function public\.create_application\(jsonb, text, jsonb\) from public, anon, authenticated/);
    expect(sql).toMatch(/revoke all on function public\.confirm_file_upload\(uuid, public\.file_kind, integer\) from public, anon, authenticated/);
  });
});
