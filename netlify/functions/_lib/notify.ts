import type { Env } from './env';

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
}

export type NotifyFn = (event: SubmittedEvent) => Promise<void>;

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
 * não pode derrubar a resposta ao candidato. Os logs trazem só o motivo, nunca chaves, links ou dados pessoais.
 */
export function createNotifier(env: Env, fetchFn: typeof fetch = fetch): NotifyFn {
  return async ({ applicationId, reviewToken, protocol }) => {
    if (!env.RESEND_API_KEY || env.ADMIN_MAILBOX.length === 0) {
      console.warn('[notify] e-mail não enviado: RESEND_API_KEY ou ADMIN_MAILBOX não configurado');
      return;
    }
    try {
      const mail = buildEmail(reviewLink(env.SITE_URL, reviewToken), protocol);
      const res = await fetchFn(RESEND_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
          // Evita e-mail duplicado se houver nova tentativa para a mesma candidatura.
          'Idempotency-Key': `application-submitted/${applicationId}`,
        },
        body: JSON.stringify({ from: env.RESEND_FROM, to: env.ADMIN_MAILBOX, ...mail }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) console.error(`[notify] Resend recusou o envio (HTTP ${res.status})`);
    } catch (err) {
      console.error('[notify] falha ao enviar e-mail:', err instanceof Error ? err.name : 'desconhecido');
    }
  };
}
