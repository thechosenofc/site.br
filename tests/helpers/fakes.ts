import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { FileKind } from '../../shared/constants';
import type { CreateApplicationData } from '../../shared/schema';
import { loadEnv, type Env } from '../../netlify/functions/_lib/env';
import type { DecideOutcome, Db, Deps, FinalizeInfo, FinalizeOutcome, ReviewContext, StatusInfo, Storage } from '../../netlify/functions/_lib/types';
import type { SubmittedEvent } from '../../netlify/functions/_lib/notify';

export const TEST_ENV: Env = loadEnv({
  SUPABASE_URL: 'https://fake-project.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key-SEGREDO-0123456789',
  SITE_URL: 'https://the-chosen.example.netlify.app',
});

export async function newDatabase(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  `);
  const dir = join(__dirname, '..', '..', 'supabase', 'migrations');
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(join(dir, f), 'utf8'));
  }
  return db;
}

/** Implementação de Db sobre PGlite: executa as MESMAS funções SQL das migrations. */
export function pgliteDb(pg: PGlite): Db {
  return {
    async rateLimitHit(key, windowSeconds, max) {
      const r = await pg.query<{ v: boolean }>('select rate_limit_hit($1, $2, $3) as v', [key, windowSeconds, max]);
      return r.rows[0]!.v;
    },
    async createApplication(d: CreateApplicationData, statusTokenHash) {
      const { files, consent: _c, website: _w, phoneConfirm: _p, turnstileToken: _t, ...data } = d;
      const r = await pg.query<{ v: { id: string; files: Array<{ kind: FileKind; path: string; mime: string }> } }>(
        'select create_application($1::jsonb, $2, $3::jsonb) as v',
        [JSON.stringify(data), statusTokenHash, JSON.stringify(files)],
      );
      return r.rows[0]!.v;
    },
    async getFinalizeInfo(id): Promise<FinalizeInfo | null> {
      const a = await pg.query<{ id: string; status: FinalizeInfo['status']; status_token_hash: string }>(
        'select id, status, status_token_hash from applications where id = $1', [id]);
      if (!a.rows[0]) return null;
      const f = await pg.query<{ kind: FileKind; storage_path: string; mime: string; size_bytes: number }>(
        'select kind, storage_path, mime, size_bytes from application_files where application_id = $1', [id]);
      return {
        id, status: a.rows[0].status, statusTokenHash: a.rows[0].status_token_hash,
        files: f.rows.map((x) => ({ kind: x.kind, path: x.storage_path, mime: x.mime, sizeBytes: x.size_bytes })),
      };
    },
    async confirmFileUpload(id, kind, size) {
      const r = await pg.query<{ v: boolean }>('select confirm_file_upload($1, $2::file_kind, $3) as v', [id, kind, size]);
      return r.rows[0]!.v;
    },
    async finalize(id, hash, ttl) {
      const r = await pg.query<{ v: { result: FinalizeOutcome['result']; protocol?: string | null } }>('select finalize_application($1, $2, $3) as v', [id, hash, ttl]);
      return { result: r.rows[0]!.v.result, protocol: r.rows[0]!.v.protocol ?? null };
    },
    async getReviewContext(tokenHash): Promise<ReviewContext | null> {
      const t = await pg.query<{ application_id: string }>(
        'select application_id from review_tokens where token_hash = $1', [tokenHash]);
      if (!t.rows[0]) return null;
      const id = t.rows[0].application_id;
      const a = (await pg.query<Record<string, any>>('select * from applications where id = $1', [id])).rows[0]!; // eslint-disable-line
      const protocol = a['protocol_number'] ? `${String(a['protocol_number']).padStart(4, '0')}-${a['protocol_year']}` : null;
      const f = await pg.query<{ kind: FileKind; storage_path: string; mime: string; size_bytes: number }>(
        'select kind, storage_path, mime, size_bytes from application_files where application_id = $1', [id]);
      return {
        applicationId: id,
        protocol,
        status: a['status'],
        rejectionCodes: a['rejection_codes'] ?? null,
        application: {
          fullName: a['full_name'], ageInformed: a['age_informed'], birthDate: String(a['birth_date']).slice(0, 10),
          state: a['state'], city: a['city'], religion: a['religion'], phone: a['phone'], docType: a['doc_type'],
          church: a['church'], favoriteVerse: a['favorite_verse'], favoritePraise: a['favorite_praise'],
          ministries: a['ministries'] ?? [], submittedAt: a['submitted_at'] ? new Date(a['submitted_at']).toISOString() : null,
        },
        files: f.rows.map((x) => ({ kind: x.kind, path: x.storage_path, mime: x.mime, sizeBytes: x.size_bytes })),
      };
    },
    async reviewPinLockedUntil(h) {
      const r = await pg.query<{ v: Date | null }>('select review_pin_locked_until($1) as v', [h]);
      return r.rows[0]!.v ? new Date(r.rows[0]!.v).toISOString() : null;
    },
    async reviewPinFailed(h) {
      const r = await pg.query<{ v: Date | null }>('select review_pin_failed($1) as v', [h]);
      return r.rows[0]!.v ? new Date(r.rows[0]!.v).toISOString() : null;
    },
    async decide(h, decision, codes, ip, ua): Promise<DecideOutcome> {
      const r = await pg.query<{ v: { result: DecideOutcome['result']; status?: DecideOutcome['status']; decision?: 'approved' | 'rejected' } }>(
        'select decide_application($1, $2, $3::smallint[], $4, $5) as v', [h, decision, codes, ip, ua]);
      return { result: r.rows[0]!.v.result, status: r.rows[0]!.v.status ?? r.rows[0]!.v.decision };
    },
    async countPhoneDuplicates(phone, excludeId) {
      const r = await pg.query<{ status: any; submitted_at: Date | null; decided_at: Date | null }>( // eslint-disable-line
        'select status, submitted_at, decided_at from applications where phone = $1 and id <> $2 and submitted_at is not null order by submitted_at desc', [phone, excludeId]);
      const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
      const n = (s: string) => r.rows.filter((x) => x.status === s).length;
      return {
        total: r.rows.length, approved: n('approved'), rejected: n('rejected'), pending: n('pending_review'),
        previous: r.rows.slice(0, 10).map((x) => ({ submittedAt: iso(x.submitted_at), status: x.status, decidedAt: iso(x.decided_at) })),
      };
    },
    async getStatusInfo(id): Promise<StatusInfo | null> {
      const r = await pg.query<{ status: StatusInfo['status']; status_token_hash: string; rejection_codes: number[] | null }>(
        'select status, status_token_hash, rejection_codes from applications where id = $1', [id]);
      return r.rows[0] ? { status: r.rows[0].status, statusTokenHash: r.rows[0].status_token_hash, rejectionCodes: r.rows[0].rejection_codes } : null;
    },
    async claimNotification(id, opts) {
      const r = await pg.query<{ v: { claimed: boolean; attempt?: number; protocol?: string | null; reason?: string } }>(
        'select claim_admin_notification($1, $2, $3, $4, $5, $6, $7) as v',
        [id, opts.leaseSeconds, opts.tokenHash ?? null, opts.ttlHours ?? null, opts.recover ?? false, opts.maxAttempts ?? null,
          opts.retryAfterSeconds ?? null]);
      const v = r.rows[0]!.v;
      return v.claimed ? { claimed: true, attempt: v.attempt ?? 1, protocol: v.protocol ?? null } : { claimed: false, reason: v.reason ?? 'unknown' };
    },
    async completeNotification(id, attempt, result) {
      const r = await pg.query<{ v: boolean }>('select complete_admin_notification($1, $2, $3, $4, $5) as v',
        [id, attempt, result.ok, result.ok ? null : result.error, result.ok ? result.providerId ?? null : null]);
      return r.rows[0]!.v;
    },
    async listUnnotified(opts) {
      const r = await pg.query<{ v: string[] }>('select list_unnotified_applications($1, $2, $3, $4) as v',
        [opts.olderThanSeconds, opts.retryAfterSeconds, opts.maxAttempts, opts.limit]);
      return r.rows[0]!.v;
    },
    async audit(event, applicationId, ip, ua, meta = {}) {
      await pg.query('insert into audit_log (event, application_id, ip, user_agent, meta) values ($1, $2, $3, $4, $5::jsonb)',
        [event, applicationId, ip, ua, JSON.stringify(meta)]);
    },
  };
}

export class FakeStorage implements Storage {
  readonly objects = new Map<string, Uint8Array>();
  readonly issued: string[] = [];

  async createSignedUploadUrl(path: string) {
    this.issued.push(path);
    return { signedUrl: `https://fake-project.supabase.co/storage/v1/object/upload/sign/applications-private/${path}?token=t` };
  }
  async list(folder: string) {
    return [...this.objects.entries()]
      .filter(([p]) => p.startsWith(`${folder}/`))
      .map(([p, b]) => ({ name: p.slice(folder.length + 1), size: b.length }));
  }
  async readHead(path: string, bytes: number) {
    const b = this.objects.get(path);
    if (!b) throw new Error('objeto inexistente');
    return b.slice(0, bytes);
  }
  async createSignedDownloadUrl(path: string, seconds: number) {
    return `https://fake-project.supabase.co/storage/v1/object/sign/applications-private/${path}?token=dl&exp=${seconds}`;
  }
  async remove(paths: string[]) {
    for (const p of paths) this.objects.delete(p);
  }
  /** Simula o upload feito pelo navegador na URL assinada. */
  put(path: string, bytes: Uint8Array) {
    this.objects.set(path, bytes);
  }
}

export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0, 1, 2, 3]);
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
export const HTML = new TextEncoder().encode('<html><script>alert(1)</script></html>');

export const validBody = () => ({
  fullName: 'João Silva Santos', ageInformed: 20, state: 'PB', city: 'João Pessoa', religion: 'Cristão',
  phone: '(83) 99999-9999', phoneConfirm: '83999999999', docType: 'rg', birthDate: '2005-10-15',
  church: 'Comunidade Batista', ministries: ['Louvor', 'Mídia'], consent: true,
  files: [
    { kind: 'id_document', mime: 'image/jpeg', size: JPEG.length },
    { kind: 'photo_front', mime: 'image/jpeg', size: JPEG.length },
    { kind: 'photo_left', mime: 'image/png', size: PNG.length },
    { kind: 'photo_right', mime: 'image/png', size: PNG.length },
  ],
});

export function makeDeps(pg: PGlite, overrides: Partial<Env> = {}) {
  const storage = new FakeStorage();
  const events: SubmittedEvent[] = [];
  const deps: Deps = {
    db: pgliteDb(pg),
    storage,
    env: { ...TEST_ENV, ...overrides },
    notify: async (e) => { events.push(e); },
  };
  return { deps, storage, events };
}

export const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://the-chosen.example.netlify.app${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
