import { FILE_KINDS, type FileKind } from '../../shared/constants';
import { createApplicationSchema, type CreateApplicationInput } from '../../shared/schema';

/**
 * Envio da solicitação, em 3 passos (nenhuma chave secreta passa pelo navegador):
 *   1. POST /api/applications           -> cria a candidatura e devolve 4 URLs assinadas de upload
 *   2. PUT  <URL assinada> (x4)         -> envio direto ao Storage PRIVADO do Supabase
 *   3. POST /api/applications/finalize  -> o servidor confere os 4 arquivos e só então abre a análise
 */
export interface SubmissionResult {
  applicationId: string;
  /** Token do candidato para consultar o próprio status (tela de espera, Etapa 6). */
  statusToken: string;
}

export class SubmissionInvalidError extends Error {
  constructor(message: string) { super(message); this.name = 'SubmissionInvalidError'; }
}
export class SubmissionRateLimitedError extends Error {
  constructor() { super('Muitas tentativas. Aguarde um pouco e tente novamente.'); this.name = 'SubmissionRateLimitedError'; }
}
export class SubmissionFailedError extends Error {
  constructor(message = 'Não foi possível enviar sua solicitação. Tente novamente.') {
    super(message); this.name = 'SubmissionFailedError';
  }
}

interface CreateResponse {
  applicationId: string;
  statusToken: string;
  uploads: Array<{ kind: FileKind; mime: string; signedUrl: string }>;
}

const MAX_ROUNDS = 3;

async function request(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } catch {
    throw new SubmissionFailedError('Falha de conexão. Verifique sua internet e tente novamente.');
  } finally {
    clearTimeout(timer);
  }
}

const postJson = (url: string, body: unknown) =>
  request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'same-origin',
  }, 30_000);

/** Mesmo formato que o cliente oficial do Supabase usa em `uploadToSignedUrl`. */
async function putFile(signedUrl: string, file: File, mime: string): Promise<void> {
  const form = new FormData();
  form.append('cacheControl', '3600');
  form.append('', new Blob([file], { type: mime })); // tipo = o detectado pelo conteúdo, não o do navegador
  const res = await request(signedUrl, { method: 'PUT', body: form }, 120_000);
  if (!res.ok) throw new SubmissionFailedError();
}

export async function submitApplication(
  input: CreateApplicationInput,
  files: Partial<Record<FileKind, File>>,
): Promise<SubmissionResult> {
  // Mesmo schema que o servidor usa: o que sai do navegador já é válido.
  if (!createApplicationSchema.safeParse(input).success) {
    throw new SubmissionInvalidError('Alguns dados são inválidos. Revise as etapas anteriores.');
  }
  if (FILE_KINDS.some((k) => !files[k])) {
    throw new SubmissionInvalidError('Documento e fotografias são obrigatórios.');
  }

  // 1) Cria a candidatura
  const created = await postJson('/api/applications', input);
  if (created.status === 429) throw new SubmissionRateLimitedError();
  if (created.status === 400) {
    const err = (await created.json().catch(() => ({}))) as { error?: string };
    throw new SubmissionInvalidError(
      err.error === 'bot_check_failed'
        ? 'Não foi possível confirmar a verificação de segurança. Tente novamente.'
        : 'Alguns dados são inválidos. Revise as etapas anteriores.',
    );
  }
  if (!created.ok) throw new SubmissionFailedError();
  const { applicationId, statusToken, uploads } = (await created.json()) as CreateResponse;

  // 2) Envia os arquivos e 3) finaliza; se o servidor apontar arquivos faltando/inválidos, reenvia só esses.
  let pending: FileKind[] = [...FILE_KINDS];
  for (let round = 0; round < MAX_ROUNDS; round++) {
    await Promise.all(
      uploads
        .filter((u) => pending.includes(u.kind))
        .map((u) => putFile(u.signedUrl, files[u.kind]!, u.mime)),
    );

    const done = await postJson('/api/applications/finalize', { applicationId, statusToken });
    if (done.ok) return { applicationId, statusToken };
    if (done.status === 429) throw new SubmissionRateLimitedError();

    const body = (await done.json().catch(() => ({}))) as { error?: string; missing?: FileKind[]; invalid?: FileKind[] };
    const retry = body.error === 'files_missing' ? body.missing : body.error === 'file_invalid' ? body.invalid : undefined;
    if (!retry) throw new SubmissionFailedError();
    pending = retry.length > 0 ? retry : [...FILE_KINDS];
  }
  throw new SubmissionFailedError('Não foi possível concluir o envio dos arquivos. Tente novamente.');
}
