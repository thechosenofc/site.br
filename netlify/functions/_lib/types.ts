import type { FileKind } from '../../../shared/constants';
import type { CreateApplicationData } from '../../../shared/schema';

export interface CreatedApplication {
  id: string;
  files: Array<{ kind: FileKind; path: string; mime: string }>;
}

export interface FinalizeInfo {
  id: string;
  status: 'pending_upload' | 'pending_review' | 'approved' | 'rejected';
  statusTokenHash: string;
  files: Array<{ kind: FileKind; path: string; mime: string; sizeBytes: number }>;
}

export type ApplicationStatus = FinalizeInfo['status'];

/** Dados que o administrador vê ao abrir o link de revisão. */
export interface ReviewContext {
  applicationId: string;
  /** Protocolo sequencial (0001-2026); null só em rascunhos antigos sem envio. */
  protocol: string | null;
  status: ApplicationStatus;
  rejectionCodes: number[] | null;
  application: {
    fullName: string; ageInformed: number; birthDate: string; state: string; city: string; religion: string;
    phone: string; docType: string; church: string | null; favoriteVerse: string | null;
    favoritePraise: string | null; ministries: string[]; submittedAt: string | null;
  };
  files: Array<{ kind: FileKind; path: string; mime: string; sizeBytes: number }>;
}

export type DecideOutcome = {
  result: 'ok' | 'already_decided' | 'invalid_token' | 'expired' | 'not_ready' | 'invalid_reasons';
  status?: ApplicationStatus;
};

export interface StatusInfo {
  status: ApplicationStatus;
  statusTokenHash: string;
  rejectionCodes: number[] | null;
}

/** Outras solicitações enviadas com o MESMO telefone (só contagens: nunca dados de outras pessoas). */
export interface PhoneDuplicates {
  total: number;
  approved: number;
  rejected: number;
  pending: number;
  /** Mais recentes primeiro (até 10): só datas e situação. Sem motivos de recusa nem dados pessoais. */
  previous: Array<{ submittedAt: string | null; status: ApplicationStatus; decidedAt: string | null }>;
}

/** Resultado da reivindicação (lease) da notificação de uma candidatura. */
export type ClaimOutcome =
  | { claimed: true; attempt: number; protocol: string | null }
  | { claimed: false; reason: string };

export type NotificationResult = { ok: true; providerId?: string | null } | { ok: false; error: string };

export interface ClaimOptions {
  leaseSeconds: number;
  /** Recuperação: cria um token de revisão NOVO (só o hash) na mesma transação da reivindicação. */
  tokenHash?: string;
  ttlHours?: number;
  /** Recuperação automática: respeita o corte recover_since e o limite de tentativas. */
  recover?: boolean;
  maxAttempts?: number;
  /** Recuperação: intervalo mínimo desde a última tentativa. */
  retryAfterSeconds?: number;
}

export interface ListUnnotifiedOptions {
  olderThanSeconds: number;
  retryAfterSeconds: number;
  maxAttempts: number;
  limit: number;
}

export type FinalizeResult = 'ok' | 'already_finalized' | 'files_missing' | 'not_found';

export interface FinalizeOutcome {
  result: FinalizeResult;
  /** Protocolo atribuído (ou já existente); null se não finalizou. */
  protocol: string | null;
}

/** Acesso a dados. Implementações: Supabase (produção) e PGlite (testes). */
export interface Db {
  rateLimitHit(key: string, windowSeconds: number, max: number): Promise<boolean>;
  createApplication(data: CreateApplicationData, statusTokenHash: string): Promise<CreatedApplication>;
  getFinalizeInfo(applicationId: string): Promise<FinalizeInfo | null>;
  confirmFileUpload(applicationId: string, kind: FileKind, size: number): Promise<boolean>;
  finalize(applicationId: string, reviewTokenHash: string, ttlHours: number): Promise<FinalizeOutcome>;
  getReviewContext(tokenHash: string): Promise<ReviewContext | null>;
  /** Instante até o qual o PIN deste link está bloqueado (ou null). */
  reviewPinLockedUntil(tokenHash: string): Promise<string | null>;
  /** Registra falha de PIN; devolve o fim do bloqueio se esta falha o ativou. */
  reviewPinFailed(tokenHash: string): Promise<string | null>;
  decide(tokenHash: string, decision: 'approved' | 'rejected', codes: number[], ip: string | null, userAgent: string | null): Promise<DecideOutcome>;
  /** Conta outras solicitações já ENVIADAS com o mesmo telefone. Só sinaliza: nunca bloqueia. */
  countPhoneDuplicates(phone: string, excludeApplicationId: string): Promise<PhoneDuplicates>;
  getStatusInfo(applicationId: string): Promise<StatusInfo | null>;
  /** Reivindica (lease atômico) a notificação ao administrador. Nunca cria e-mail: só decide quem pode enviar. */
  claimNotification(applicationId: string, opts: ClaimOptions): Promise<ClaimOutcome>;
  /** Registra o resultado do envio (enviado/falhou). */
  completeNotification(applicationId: string, attempt: number, result: NotificationResult): Promise<boolean>;
  /** Ids das candidaturas pendentes de notificação (recuperação automática; só as posteriores ao corte). */
  listUnnotified(opts: ListUnnotifiedOptions): Promise<string[]>;
  audit(event: string, applicationId: string | null, ip: string | null, userAgent: string | null, meta?: Record<string, unknown>): Promise<void>;
}

export interface StoredObject {
  name: string;
  size: number;
}

/** Armazenamento PRIVADO. Nunca devolve URL pública. */
export interface Storage {
  createSignedUploadUrl(path: string): Promise<{ signedUrl: string }>;
  /** Lista os objetos de uma "pasta" (o id da candidatura). */
  list(folder: string): Promise<StoredObject[]>;
  /** Lê só os primeiros bytes (para checar a assinatura do arquivo). */
  readHead(path: string, bytes: number): Promise<Uint8Array>;
  remove(paths: string[]): Promise<void>;
  /** URL assinada de LEITURA, de curta duração, para o administrador ver o arquivo. */
  createSignedDownloadUrl(path: string, seconds: number): Promise<string>;
}

export interface Deps {
  db: Db;
  storage: Storage;
  env: import('./env').Env;
  /** Origens extras aceitas (URLs de deploy do Netlify). */
  extraOrigins?: Array<string | undefined>;
  /** Notificação ao administrador; padrão: e-mail via Resend (createNotifier). */
  notify?: import('./notify').NotifyFn;
  /** Verificação anti-robô (Cloudflare Turnstile); padrão: siteverify da Cloudflare (createTurnstileVerifier). */
  verifyHuman?: import('./turnstile').VerifyHumanFn;
}
