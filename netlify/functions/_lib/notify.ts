import type { Env } from './env';
import { errorCode } from './errors';

/**
 * Notificação administrativa (Etapa 4).
 *
 * É chamada UMA vez, logo depois que a candidatura passa para `pending_review`.
 * `reviewToken` é o token EM CLARO do link de revisão: só existe na memória neste instante
 * (o banco guarda apenas o hash). Montamos o link `${SITE_URL}/revisar/${reviewToken}` e o enviamos
 * por e-mail (Resend) ao administrador.
 *
 * O e-mail NÃO contém dados pessoais do candidato: só o link. Quem abre o link e informa o PIN
 * é que passa a ver os dados (Etapa 5).
 */
export interface SubmittedEvent {
  applicationId: string;
  reviewToken: string;
  /** Protocolo sequencial (0001-2026). Identifica a candidatura no assunto e no corpo. */
  protocol?: string | null;
  /** Número da tentativa (1, 2, ...): entra na chave de idempotência. */
  attempt?: number;
}

export type NotifyResult = { ok: true; id?: string | null } | { ok: false; error: string };

/** Pode devolver o resultado; um retorno vazio (void) é tratado como "enviado" (compatível com notificadores simples). */
export type NotifyFn = (event: SubmittedEvent) => Promise<NotifyResult | void>;

const RESEND_URL = 'https://api.resend.com/emails';
const TIMEOUT_MS = 10_000;

export function reviewLink(siteUrl: string, reviewToken: string): string {
  return `${siteUrl.replace(/\/+$/, '')}/revisar/${reviewToken}`;
}

export function buildEmail(link: string, protocol?: string | null): { subject: string; html: string; text: string } {
  // Assunto único por candidatura: o Gmail agrupa mensagens pelo assunto, então o protocolo evita
  // que todas caiam na mesma conversa. Só o protocolo (número + ano): nenhum dado pessoal.
  const subject = protocol ? `The Chosen | Nova candidatura #${protocol}` : 'The Chosen: nova solicitação para análise';
  return {
    subject,
    text:
      (protocol ? `PROTOCOLO: ${protocol}\n\n` : '') +
      `Uma nova solicitação de entrada no grupo The Chosen aguarda análise.\n\n` +
      `Abra o link, informe o PIN de administrador e decida:\n${link}\n\n` +
      `O link é pessoal e exige o PIN: não o encaminhe a quem não for administrador.`,
    html:
      (protocol ? `<p style="font-size:18px"><strong>PROTOCOLO: ${protocol}</strong></p>` : '') +
      `<p>Uma nova solicitação de entrada no grupo <strong>The Chosen</strong> aguarda análise.</p>` +
      `<p><a href="${link}">Abrir a análise da solicitação</a></p>` +
      `<p>Informe o PIN de administrador para ver os dados e decidir.</p>` +
      `<p style="color:#666;font-size:13px">O link é pessoal e exige o PIN: não o encaminhe a quem não for administrador.</p>`,
  };
}

/**
 * Cria o notificador de produção. Nunca lança: a candidatura já foi concluída e uma falha de e-mail
 * não pode derrubar a resposta ao candidato. Devolve o resultado (com um CÓDIGO de erro, nunca texto livre)
 * para que o fluxo de entrega o registre no banco. Os logs trazem só o motivo, nunca chaves, links ou dados pessoais.
 */
export function createNotifier(env: Env, fetchFn: typeof fetch = fetch): (event: SubmittedEvent) => Promise<NotifyResult> {
  return async ({ applicationId, reviewToken, protocol, attempt }) => {
    if (!env.RESEND_API_KEY || env.ADMIN_MAILBOX.length === 0) {
      console.warn('[notify] e-mail não enviado: RESEND_API_KEY ou ADMIN_MAILBOX não configurado');
      return { ok: false, error: 'not_configured' };
    }
    try {
      const mail = buildEmail(reviewLink(env.SITE_URL, reviewToken), protocol);
      const res = await fetchFn(RESEND_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
          // Evita e-mail duplicado se a MESMA tentativa for repetida (o conteúdo é idêntico). Uma nova tentativa
          // usa um token novo e, por isso, uma chave nova: entrega "ao menos uma vez".
          'Idempotency-Key': `application-notification/${applicationId}/${attempt ?? 1}`,
        },
        body: JSON.stringify({ from: env.RESEND_FROM, to: env.ADMIN_MAILBOX, ...mail }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        console.error(`[notify] Resend recusou o envio: code=http_${res.status}`);
        return { ok: false, error: `http_${res.status}` };
      }
      let id: string | null = null;
      try { id = ((await res.json()) as { id?: unknown }).id as string | null ?? null; } catch { /* corpo opcional */ }
      return { ok: true, id: typeof id === 'string' ? id.slice(0, 100) : null };
    } catch (err) {
      const name = err instanceof Error ? err.name : 'desconhecido';
      const error = name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network';
      // cause: código de rede do Node (ENOTFOUND, ECONNRESET...) ou o tipo do erro.
      console.error(`[notify] falha ao enviar e-mail: code=${error} cause=${errorCode(err)}`);
      return { ok: false, error };
    }
  };
}
