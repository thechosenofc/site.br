import { z } from 'zod';

const schema = z.object({
  SUPABASE_URL: z.url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20),
  SITE_URL: z.url(),
  // Etapa 4: e-mail ao administrador. Sem elas a candidatura funciona, só não há notificação.
  RESEND_API_KEY: z.string().optional().transform((v) => v?.trim() || undefined),
  RESEND_FROM: z.string().optional().transform((v) => v?.trim() || 'The Chosen <onboarding@resend.dev>'),
  // Lista separada por vírgula. Endereços inválidos são ignorados (não derrubam a API do formulário).
  ADMIN_MAILBOX: z.string().optional().transform((v) => (v ?? '').split(',').map((x) => x.trim()).filter((x) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(x)).slice(0, 10)),
  // PIN compartilhado dos administradores (6 a 12 caracteres). Sem ele a página de revisão fica desativada.
  ADMIN_PIN: z.string().optional().transform((v) => { const t = v?.trim() ?? ''; return t.length >= 6 && t.length <= 12 ? t : undefined; }),
  // Link do grupo exibido ao candidato aprovado (somente https).
  WHATSAPP_GROUP_URL: z.string().optional().transform((v) => { const t = v?.trim() ?? ''; return /^https:\/\/[^\s]+$/.test(t) ? t : undefined; }),
  // Cloudflare Turnstile (gratuito). Sem a chave secreta a verificação fica desligada.
  TURNSTILE_SECRET_KEY: z.string().optional().transform((v) => v?.trim() || undefined),
  // Notificações (A1). Valores padrão seguros; a recuperação automática pode ser desligada com NOTIFY_RECOVERY_ENABLED=false.
  NOTIFY_RECOVERY_ENABLED: z.string().optional().transform((v) => (v ?? 'true').trim().toLowerCase() !== 'false'),
  NOTIFY_LEASE_SECONDS: z.coerce.number().int().min(30).max(900).default(120),
  NOTIFY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(10),
  NOTIFY_RECOVERY_GRACE_SECONDS: z.coerce.number().int().min(30).max(3600).default(120),
  NOTIFY_RETRY_AFTER_SECONDS: z.coerce.number().int().min(30).max(86_400).default(300),
  NOTIFY_RECOVERY_BATCH: z.coerce.number().int().min(1).max(10).default(3),
  RATE_LIMIT_CREATE_PER_HOUR: z.coerce.number().int().min(1).max(10_000).default(10),
  RATE_LIMIT_FINALIZE_PER_HOUR: z.coerce.number().int().min(1).max(10_000).default(60),
  RATE_LIMIT_STATUS_PER_HOUR: z.coerce.number().int().min(1).max(100_000).default(1500),
  RATE_LIMIT_REVIEW_PER_HOUR: z.coerce.number().int().min(1).max(10_000).default(60),
  RATE_LIMIT_GLOBAL_CREATE_PER_HOUR: z.coerce.number().int().min(1).max(100_000).default(500),
});

export type Env = z.infer<typeof schema>;

/** Falha listando SOMENTE os nomes das variáveis inválidas (nunca os valores). */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((i) => String(i.path[0])))];
    throw new Error(`Variáveis de ambiente ausentes ou inválidas: ${names.join(', ')}`);
  }
  return parsed.data;
}
