import { z } from 'zod';
import { FILE_KINDS, MAX_FILE_BYTES, REJECTION_CODES, REJECTION_REASONS, type FileKind } from '../../../shared/constants';
import { createApplicationSchema } from '../../../shared/schema';
import { applicationCode } from '../../../shared/code';
import { describePhone } from '../../../shared/phone';
import { sniffMime } from '../../../shared/sniff';
import { assertAllowedOrigin, clientIp, HttpError, ipKey, json, readJson } from './http';
import { deliverNotification, recoverPendingNotifications, REVIEW_LINK_TTL_HOURS } from './delivery';
import { createTurnstileVerifier } from './turnstile';
import { generateToken, hashesEqual, hashToken, isWellFormedToken, pinMatches } from './tokens';
import type { Deps } from './types';

const finalizeSchema = z.object({
  applicationId: z.uuid(),
  statusToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

const statusSchema = z.object({
  applicationId: z.uuid(),
  statusToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

const reviewOpenSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  pin: z.string().min(1).max(64),
  /** true = o navegador só renovou as URLs temporárias (mesma autorização: link + PIN reconferidos). */
  refresh: z.boolean().optional(),
});

const reviewDecideSchema = reviewOpenSchema.extend({
  decision: z.enum(['approved', 'rejected']),
  codes: z.array(z.number().int()).max(REJECTION_CODES.length).default([]),
});

const SIGNED_VIEW_SECONDS = 300;

type Ctx = { ip?: string } | undefined;

/**
 * Fábrica dos handlers HTTP. As dependências (banco/storage) são injetadas:
 * em produção são as do Supabase; nos testes, PGlite + storage em memória.
 */
export function createHandlers(getDeps: () => Deps) {
  let cached: Deps | undefined;
  const deps = () => (cached ??= getDeps());

  /** Camada comum: método, origem, JSON, tamanho, rate limit e mapeamento de erros. */
  async function guarded(
    req: Request,
    ctx: Ctx,
    rate: (d: Deps) => Array<{ key: string; max: number }>,
    run: (d: Deps, body: unknown, ip: string | null) => Promise<Response>,
  ): Promise<Response> {
    try {
      if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
      const d = deps();
      assertAllowedOrigin(req, d.env, d.extraOrigins);
      const body = await readJson(req);
      const ip = clientIp(req, ctx?.ip);

      for (const { key, max } of rate(d)) {
        const allowed = key.includes('{ip}')
          ? await d.db.rateLimitHit(key.replace('{ip}', ipKey(ip)), 3600, max)
          : await d.db.rateLimitHit(key, 3600, max);
        if (!allowed) throw new HttpError(429, 'rate_limited', {});
      }
      return await run(d, body, ip);
    } catch (err) {
      if (err instanceof HttpError) {
        const headers: Record<string, string> = err.status === 429 ? { 'Retry-After': '3600' } : {};
        return json(err.status, { error: err.code, ...err.extra }, headers);
      }
      // Registra só o tipo/mensagem do erro: nunca o corpo da requisição nem dados pessoais.
      console.error('[api] erro interno:', err instanceof Error ? `${err.name}: ${err.message}` : 'desconhecido');
      return json(500, { error: 'internal_error' });
    }
  }

  /** POST /api/applications */
  const create = (req: Request, ctx?: Ctx) =>
    guarded(
      req, ctx,
      (d) => [
        { key: 'create:ip:{ip}', max: d.env.RATE_LIMIT_CREATE_PER_HOUR },
        { key: 'create:global', max: d.env.RATE_LIMIT_GLOBAL_CREATE_PER_HOUR },
      ],
      async (d, body, ip) => {
        const parsed = createApplicationSchema.safeParse(body);
        if (!parsed.success) {
          // Informa apenas QUAIS campos falharam (nunca ecoa valores). O campo-isca não é citado,
          // para um robô não descobrir qual campo o denunciou.
          const fields = [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? '_')))].filter((f) => f !== 'website');
          throw new HttpError(400, 'invalid_request', { fields });
        }

        // Anti-robô (opcional e gratuito): só exigido quando TURNSTILE_SECRET_KEY está configurada.
        if (d.env.TURNSTILE_SECRET_KEY) {
          const human = await (d.verifyHuman ?? createTurnstileVerifier(d.env))(parsed.data.turnstileToken, ip);
          if (!human) throw new HttpError(400, 'bot_check_failed');
        }

        const statusToken = generateToken();
        const created = await d.db.createApplication(parsed.data, hashToken(statusToken));

        const uploads = await Promise.all(
          created.files.map(async (f) => ({
            kind: f.kind,
            mime: f.mime,
            signedUrl: (await d.storage.createSignedUploadUrl(f.path)).signedUrl,
          })),
        );
        await d.db.audit('upload_urls_issued', created.id, ip, req.headers.get('user-agent'));
        return json(201, { applicationId: created.id, statusToken, uploads });
      },
    );

  /** POST /api/applications/finalize: só conclui com os 4 arquivos presentes e válidos. */
  const finalize = (req: Request, ctx?: Ctx) =>
    guarded(
      req, ctx,
      (d) => [{ key: 'finalize:ip:{ip}', max: d.env.RATE_LIMIT_FINALIZE_PER_HOUR }],
      async (d, body, ip) => {
        const parsed = finalizeSchema.safeParse(body);
        if (!parsed.success) throw new HttpError(400, 'invalid_request');
        const { applicationId, statusToken } = parsed.data;
        const ua = req.headers.get('user-agent');

        const info = await d.db.getFinalizeInfo(applicationId);
        // Mesma resposta para "não existe" e "token errado": não revela quais ids existem.
        if (!info || !hashesEqual(info.statusTokenHash, hashToken(statusToken))) {
          throw new HttpError(404, 'not_found');
        }
        if (info.status !== 'pending_upload') {
          // Retry depois de uma resposta perdida: a candidatura já foi finalizada, mas o e-mail pode nunca ter saído.
          // Garante a notificação (no-op se já foi enviada ou se alguém está enviando); a resposta não muda.
          if (info.status === 'pending_review') await deliverNotification(d, { mode: 'recover', applicationId });
          return json(200, { status: info.status, alreadySubmitted: true });
        }

        // 1) Os 4 objetos precisam existir no Storage privado.
        const objects = new Map((await d.storage.list(applicationId)).map((o) => [o.name, o]));
        const missing: FileKind[] = [];
        for (const f of info.files) {
          if (!objects.has(f.path.slice(applicationId.length + 1))) missing.push(f.kind);
        }
        if (missing.length > 0 || info.files.length !== FILE_KINDS.length) {
          throw new HttpError(409, 'files_missing', { missing });
        }

        // 2) Cada objeto precisa ter tamanho válido e conteúdo compatível com o tipo declarado.
        const invalid: FileKind[] = [];
        const sizes = new Map<FileKind, number>();
        for (const f of info.files) {
          const obj = objects.get(f.path.slice(applicationId.length + 1))!;
          let ok = obj.size > 0 && obj.size <= MAX_FILE_BYTES;
          if (ok) ok = sniffMime(await d.storage.readHead(f.path, 16)) === f.mime;
          if (ok) sizes.set(f.kind, obj.size);
          else invalid.push(f.kind);
        }
        if (invalid.length > 0) {
          // Remove os arquivos inválidos: a URL assinada continua válida e permite reenviar.
          await d.storage.remove(info.files.filter((f) => invalid.includes(f.kind)).map((f) => f.path));
          await d.db.audit('file_rejected', applicationId, ip, ua, { kinds: invalid });
          throw new HttpError(422, 'file_invalid', { invalid });
        }

        // 3) Registra os arquivos confirmados e abre a análise (tudo ou nada no banco).
        for (const f of info.files) await d.db.confirmFileUpload(applicationId, f.kind, sizes.get(f.kind)!);

        const reviewToken = generateToken();
        const result = await d.db.finalize(applicationId, hashToken(reviewToken), REVIEW_LINK_TTL_HOURS);
        if (result.result === 'files_missing') throw new HttpError(409, 'files_missing', { missing: [] });
        if (result.result === 'not_found') throw new HttpError(404, 'not_found');
        if (result.result === 'already_finalized') return json(200, { status: 'pending_review', alreadySubmitted: true });

        await deliverNotification(d, { mode: 'first', applicationId, reviewToken, protocol: result.protocol });
        return json(200, { status: 'pending_review' });
      },
    );

  /**
   * Link + PIN. Mesma resposta para link inexistente/malformado; o PIN errado conta tentativas
   * por link e bloqueia (banco: 5 falhas -> 15 min). Devolve o contexto da revisão.
   */
  async function authorizeReviewer(d: Deps, token: string, pin: string, ip: string | null, ua: string | null) {
    if (!d.env.ADMIN_PIN) throw new HttpError(503, 'review_disabled');
    if (!isWellFormedToken(token)) throw new HttpError(404, 'not_found');
    const tokenHash = hashToken(token);
    const ctx = await d.db.getReviewContext(tokenHash);
    if (!ctx) throw new HttpError(404, 'not_found');

    const lockedUntil = await d.db.reviewPinLockedUntil(tokenHash);
    if (lockedUntil) throw new HttpError(429, 'pin_locked', { lockedUntil });

    if (!pinMatches(pin, d.env.ADMIN_PIN)) {
      const nowLocked = await d.db.reviewPinFailed(tokenHash);
      await d.db.audit('review_pin_failed', ctx.applicationId, ip, ua);
      throw new HttpError(401, 'invalid_pin', nowLocked ? { lockedUntil: nowLocked } : {});
    }
    return { ctx, tokenHash };
  }

  /** POST /api/review/open: valida link + PIN e devolve os dados e URLs temporárias dos arquivos. */
  const reviewOpen = (req: Request, ctx?: Ctx) =>
    guarded(
      req, ctx,
      (d) => [{ key: 'review:ip:{ip}', max: d.env.RATE_LIMIT_REVIEW_PER_HOUR }],
      async (d, body, ip) => {
        const parsed = reviewOpenSchema.safeParse(body);
        if (!parsed.success) throw new HttpError(400, 'invalid_request');
        const ua = req.headers.get('user-agent');
        const { ctx: rc } = await authorizeReviewer(d, parsed.data.token, parsed.data.pin, ip, ua);

        if (rc.status === 'approved' || rc.status === 'rejected') {
          return json(200, { status: rc.status, protocol: rc.protocol, rejectionCodes: rc.rejectionCodes ?? [] });
        }
        if (rc.status !== 'pending_review') throw new HttpError(409, 'not_ready');

        const files = await Promise.all(
          rc.files.map(async (f) => ({
            kind: f.kind, mime: f.mime, size: f.sizeBytes,
            url: await d.storage.createSignedDownloadUrl(f.path, SIGNED_VIEW_SECONDS),
          })),
        );
        await d.db.audit(parsed.data.refresh ? 'review_files_refreshed' : 'review_opened', rc.applicationId, ip, ua);
        return json(200, {
          status: 'pending_review',
          protocol: rc.protocol,
          // Código curto para citar a candidatura (o id interno não é exposto).
          code: applicationCode(rc.applicationId),
          application: rc.application,
          // Só informativo (tipo e DDD do número): não reprova nem bloqueia ninguém.
          phoneInfo: describePhone(rc.application.phone),
          // Só informativo: outras solicitações com o mesmo telefone (a decisão continua humana).
          phoneDuplicates: await d.db.countPhoneDuplicates(rc.application.phone, rc.applicationId),
          files,
          reasons: REJECTION_REASONS,
        });
      },
    );

  /** POST /api/review/decide: reconfere link + PIN e grava a decisão (a primeira vence). */
  const reviewDecide = (req: Request, ctx?: Ctx) =>
    guarded(
      req, ctx,
      (d) => [{ key: 'review:ip:{ip}', max: d.env.RATE_LIMIT_REVIEW_PER_HOUR }],
      async (d, body, ip) => {
        const parsed = reviewDecideSchema.safeParse(body);
        if (!parsed.success) throw new HttpError(400, 'invalid_request');
        const { token, pin, decision, codes } = parsed.data;
        if (decision === 'rejected' && codes.length === 0) throw new HttpError(400, 'invalid_reasons');
        const { tokenHash } = await authorizeReviewer(d, token, pin, ip, req.headers.get('user-agent'));

        const out = await d.db.decide(tokenHash, decision, decision === 'rejected' ? codes : [], ip, req.headers.get('user-agent'));
        switch (out.result) {
          case 'ok': return json(200, { status: decision });
          case 'already_decided': return json(200, { status: out.status, alreadyDecided: true });
          // Só ocorre para links antigos enquanto a migration 0006 não foi aplicada.
          case 'expired': throw new HttpError(410, 'expired');
          case 'invalid_reasons': throw new HttpError(400, 'invalid_reasons');
          case 'not_ready': throw new HttpError(409, 'not_ready');
          default: throw new HttpError(404, 'not_found');
        }
      },
    );

  /** POST /api/applications/status: o candidato consulta a PRÓPRIA solicitação (id + token). */
  const status = (req: Request, ctx?: Ctx) =>
    guarded(
      req, ctx,
      (d) => [{ key: 'status:ip:{ip}', max: d.env.RATE_LIMIT_STATUS_PER_HOUR }],
      async (d, body) => {
        const parsed = statusSchema.safeParse(body);
        if (!parsed.success) throw new HttpError(400, 'invalid_request');
        const info = await d.db.getStatusInfo(parsed.data.applicationId);
        if (!info || !hashesEqual(info.statusTokenHash, hashToken(parsed.data.statusToken))) {
          throw new HttpError(404, 'not_found');
        }
        if (info.status === 'approved') {
          // O link do grupo só é revelado a quem foi aprovado.
          return json(200, { status: 'approved', groupUrl: d.env.WHATSAPP_GROUP_URL ?? null });
        }
        if (info.status === 'rejected') {
          const codes = new Set(info.rejectionCodes ?? []);
          return json(200, { status: 'rejected', reasons: REJECTION_REASONS.filter((r) => codes.has(r.code)) });
        }
        // pending_upload e pending_review aparecem igual para o candidato: "em análise".
        return json(200, { status: 'pending_review' });
      },
    );

  /** Rotina agendada de recuperação das notificações (ver delivery.ts). */
  const recoverNotifications = () => recoverPendingNotifications(deps());

  return { create, finalize, reviewOpen, reviewDecide, status, recoverNotifications };
}
