import { createClient } from '@supabase/supabase-js';
import type { FileKind } from '../../../shared/constants';
import type { CreateApplicationData } from '../../../shared/schema';
import { formatProtocol } from '../../../shared/code';
import type { Env } from './env';
import { DbError } from './errors';
import type { ClaimOutcome, DecideOutcome, Db, Deps, FinalizeInfo, FinalizeOutcome, PhoneDuplicates, ReviewContext, StatusInfo, Storage } from './types';

export const BUCKET = 'applications-private';

/**
 * Cliente com a service_role key. Só pode existir no servidor (Netlify Functions):
 * esta key ignora RLS e NUNCA vai para o navegador nem para variáveis com prefixo VITE_.
 */
export function createSupabaseDeps(
  env: Env,
  extraOrigins: Array<string | undefined> = [],
  fetchImpl?: typeof fetch,
): Deps {
  const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    ...(fetchImpl ? { global: { fetch: fetchImpl } } : {}),
  });

  const fail = (op: string, error: { message?: string; code?: string } | null, status?: number): never => {
    const code = error?.code || (status === undefined ? 'unknown' : status === 0 ? 'network' : `http_${status}`);
    throw new DbError(op, error?.message ?? 'erro', code);
  };

  const db: Db = {
    async rateLimitHit(key, windowSeconds, max) {
      const { data, error } = await sb.rpc('rate_limit_hit', { p_key: key, p_window_seconds: windowSeconds, p_max: max });
      if (error) fail('rate_limit_hit', error);
      return data === true;
    },

    async createApplication(d: CreateApplicationData, statusTokenHash) {
      const { files, ...rest } = d;
      const { consent: _c, website: _w, phoneConfirm: _p, turnstileToken: _t, ...data } = rest;
      const { data: out, error } = await sb.rpc('create_application', {
        p_data: data,
        p_status_token_hash: statusTokenHash,
        p_files: files,
      });
      if (error) fail('create_application', error);
      return out as { id: string; files: Array<{ kind: FileKind; path: string; mime: string }> };
    },

    async getFinalizeInfo(applicationId): Promise<FinalizeInfo | null> {
      const { data, error } = await sb
        .from('applications')
        .select('id, status, status_token_hash, application_files(kind, storage_path, mime, size_bytes)')
        .eq('id', applicationId)
        .maybeSingle();
      if (error) fail('get_application', error);
      if (!data) return null;
      return {
        id: data.id,
        status: data.status,
        statusTokenHash: data.status_token_hash,
        files: data.application_files.map((f) => ({
          kind: f.kind as FileKind, path: f.storage_path, mime: f.mime, sizeBytes: f.size_bytes,
        })),
      };
    },

    async confirmFileUpload(applicationId, kind, size) {
      const { data, error } = await sb.rpc('confirm_file_upload', { p_application_id: applicationId, p_kind: kind, p_size: size });
      if (error) fail('confirm_file_upload', error);
      return data === true;
    },

    async finalize(applicationId, reviewTokenHash, ttlHours) {
      const { data, error } = await sb.rpc('finalize_application', {
        p_application_id: applicationId, p_review_token_hash: reviewTokenHash, p_ttl_hours: ttlHours,
      });
      if (error) fail('finalize_application', error);
      const out = data as { result: FinalizeOutcome['result']; protocol?: string | null };
      return { result: out.result, protocol: out.protocol ?? null };
    },

    async getReviewContext(tokenHash): Promise<ReviewContext | null> {
      const { data, error } = await sb
        .from('review_tokens')
        .select(
          'applications(id, status, protocol_number, protocol_year, full_name, age_informed, state, city, religion, phone, doc_type, birth_date, ' +
            'church, favorite_verse, favorite_praise, ministries, submitted_at, rejection_codes, ' +
            'application_files(kind, storage_path, mime, size_bytes))',
        )
        .eq('token_hash', tokenHash)
        .maybeSingle();
      if (error) fail('get_review_context', error);
      if (!data) return null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const row = data as any;
      const a = Array.isArray(row.applications) ? row.applications[0] : row.applications;
      if (!a) return null;
      return {
        applicationId: a.id,
        protocol: formatProtocol(a.protocol_number, a.protocol_year),
        status: a.status,
        rejectionCodes: a.rejection_codes ?? null,
        application: {
          fullName: a.full_name, ageInformed: a.age_informed, birthDate: a.birth_date, state: a.state, city: a.city,
          religion: a.religion, phone: a.phone, docType: a.doc_type, church: a.church, favoriteVerse: a.favorite_verse,
          favoritePraise: a.favorite_praise, ministries: a.ministries ?? [], submittedAt: a.submitted_at,
        },
        files: (a.application_files ?? []).map((f: { kind: FileKind; storage_path: string; mime: string; size_bytes: number }) => ({
          kind: f.kind, path: f.storage_path, mime: f.mime, sizeBytes: f.size_bytes,
        })),
      };
    },

    async reviewPinLockedUntil(tokenHash) {
      const { data, error } = await sb.rpc('review_pin_locked_until', { p_token_hash: tokenHash });
      if (error) fail('review_pin_locked_until', error);
      return (data as string | null) ?? null;
    },

    async reviewPinFailed(tokenHash) {
      const { data, error } = await sb.rpc('review_pin_failed', { p_token_hash: tokenHash });
      if (error) fail('review_pin_failed', error);
      return (data as string | null) ?? null;
    },

    async decide(tokenHash, decision, codes, ip, userAgent): Promise<DecideOutcome> {
      const { data, error } = await sb.rpc('decide_application', {
        p_token_hash: tokenHash, p_decision: decision, p_codes: codes, p_ip: ip, p_user_agent: userAgent?.slice(0, 300) ?? null,
      });
      if (error) fail('decide_application', error);
      const out = data as { result: DecideOutcome['result']; status?: DecideOutcome['status']; decision?: 'approved' | 'rejected' };
      return { result: out.result, status: out.status ?? out.decision };
    },

    async countPhoneDuplicates(phone, excludeApplicationId): Promise<PhoneDuplicates> {
      const { data, error } = await sb
        .from('applications')
        .select('status, submitted_at, decided_at')
        .eq('phone', phone)
        .neq('id', excludeApplicationId)
        .not('submitted_at', 'is', null)
        .order('submitted_at', { ascending: false })
        .limit(1000);
      if (error) fail('count_phone_duplicates', error);
      const rows = data ?? [];
      const n = (s: string) => rows.filter((r) => r.status === s).length;
      return {
        total: rows.length, approved: n('approved'), rejected: n('rejected'), pending: n('pending_review'),
        previous: rows.slice(0, 10).map((r) => ({ submittedAt: r.submitted_at, status: r.status, decidedAt: r.decided_at })),
      };
    },

    async getStatusInfo(applicationId): Promise<StatusInfo | null> {
      const { data, error } = await sb
        .from('applications')
        .select('status, status_token_hash, rejection_codes')
        .eq('id', applicationId)
        .maybeSingle();
      if (error) fail('get_status', error);
      if (!data) return null;
      return { status: data.status, statusTokenHash: data.status_token_hash, rejectionCodes: data.rejection_codes ?? null };
    },

    async claimNotification(applicationId, opts): Promise<ClaimOutcome> {
      const { data, error, status } = await sb.rpc('claim_admin_notification', {
        p_application_id: applicationId,
        p_lease_seconds: opts.leaseSeconds,
        p_token_hash: opts.tokenHash ?? null,
        p_ttl_hours: opts.ttlHours ?? null,
        p_recover: opts.recover ?? false,
        p_max_attempts: opts.maxAttempts ?? null,
        p_retry_after_seconds: opts.retryAfterSeconds ?? null,
      });
      if (error) fail('claim_admin_notification', error, status);
      const out = data as { claimed: boolean; attempt?: number; protocol?: string | null; reason?: string };
      return out.claimed
        ? { claimed: true, attempt: out.attempt ?? 1, protocol: out.protocol ?? null }
        : { claimed: false, reason: out.reason ?? 'unknown' };
    },

    async completeNotification(applicationId, attempt, result) {
      const { data, error, status } = await sb.rpc('complete_admin_notification', {
        p_application_id: applicationId,
        p_attempt: attempt,
        p_ok: result.ok,
        p_error: result.ok ? null : result.error,
        p_provider_id: result.ok ? result.providerId ?? null : null,
      });
      if (error) fail('complete_admin_notification', error, status);
      return data === true;
    },

    async listUnnotified(opts) {
      const { data, error, status } = await sb.rpc('list_unnotified_applications', {
        p_older_than_seconds: opts.olderThanSeconds,
        p_retry_after_seconds: opts.retryAfterSeconds,
        p_max_attempts: opts.maxAttempts,
        p_limit: opts.limit,
      });
      if (error) fail('list_unnotified_applications', error, status);
      return (data as string[] | null) ?? [];
    },

    async audit(event, applicationId, ip, userAgent, meta = {}) {
      const { error } = await sb.from('audit_log').insert({
        event, application_id: applicationId, ip, user_agent: userAgent?.slice(0, 300) ?? null, meta,
      });
      if (error) fail('audit', error);
    },
  };

  const bucket = () => sb.storage.from(BUCKET);
  const storage: Storage = {
    async createSignedUploadUrl(path) {
      const { data, error } = await bucket().createSignedUploadUrl(path);
      if (error || !data) fail('signed_upload_url', error);
      return { signedUrl: data!.signedUrl };
    },

    async list(folder) {
      const { data, error } = await bucket().list(folder, { limit: 100 });
      if (error) fail('storage_list', error);
      return (data ?? []).map((o) => ({ name: o.name, size: Number(o.metadata?.['size'] ?? 0) }));
    },

    async readHead(path, bytes) {
      const { data, error } = await bucket().createSignedUrl(path, 60);
      if (error || !data) fail('signed_url', error);
      const res = await fetch(data!.signedUrl, { headers: { Range: `bytes=0-${bytes - 1}` } });
      if (!res.ok) throw new Error(`supabase:read_head: HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer()).slice(0, bytes);
    },

    async createSignedDownloadUrl(path, seconds) {
      const { data, error } = await bucket().createSignedUrl(path, seconds);
      if (error || !data) fail('signed_download_url', error);
      return data!.signedUrl;
    },

    async remove(paths) {
      const { error } = await bucket().remove(paths);
      if (error) fail('storage_remove', error);
    },
  };

  return { db, storage, env, extraOrigins };
}
