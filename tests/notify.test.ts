import { describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../netlify/functions/_lib/env';
import { buildEmail, createNotifier, reviewLink } from '../netlify/functions/_lib/notify';

const BASE = {
  SUPABASE_URL: 'https://fake-project.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key-SEGREDO-0123456789',
  SITE_URL: 'https://the-chosen.example.netlify.app/',
};
const KEY = 're_CHAVE_SECRETA_DE_TESTE';
const TOKEN = 'T'.repeat(43);
const APP = '11111111-1111-4111-8111-111111111111';

function fakeFetch(status = 200) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response('{}', { status }));
}
const sent = (f: ReturnType<typeof fakeFetch>) => ({
  url: String(f.mock.calls[0]![0]),
  init: f.mock.calls[0]![1] as RequestInit,
  body: JSON.parse(String((f.mock.calls[0]![1] as RequestInit).body)),
});

describe('e-mail de notificação ao administrador (Etapa 4)', () => {
  it('monta o link sem barra duplicada', () => {
    expect(reviewLink('https://x.app/', TOKEN)).toBe(`https://x.app/revisar/${TOKEN}`);
    expect(reviewLink('https://x.app', TOKEN)).toBe(`https://x.app/revisar/${TOKEN}`);
  });

  it('envia ao Resend com o link de revisão, autenticação e chave de idempotência', async () => {
    const f = fakeFetch();
    const env = loadEnv({ ...BASE, RESEND_API_KEY: KEY, ADMIN_MAILBOX: 'adm@exemplo.com, outro@exemplo.com' });
    await createNotifier(env, f as unknown as typeof fetch)({ applicationId: APP, reviewToken: TOKEN });
    expect(f).toHaveBeenCalledTimes(1);
    const { url, init, body } = sent(f);
    expect(url).toBe('https://api.resend.com/emails');
    expect((init.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${KEY}`);
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toContain(APP);
    expect(body.to).toEqual(['adm@exemplo.com', 'outro@exemplo.com']);
    expect(body.from).toContain('onboarding@resend.dev');
    expect(body.text).toContain(`https://the-chosen.example.netlify.app/revisar/${TOKEN}`);
    expect(body.html).toContain(`href="https://the-chosen.example.netlify.app/revisar/${TOKEN}"`);
  });

  it('não coloca dados pessoais nem o id da candidatura no conteúdo do e-mail', () => {
    const m = buildEmail(`https://x.app/revisar/${TOKEN}`);
    expect(JSON.stringify(m)).not.toContain(APP);
    expect(m.text).not.toMatch(/vale por|dia\(s\)|hora\(s\)/);
  });

  it('assunto exclusivo com protocolo, protocolo no corpo e sem dados pessoais', () => {
    const m = buildEmail(`https://x.app/revisar/${TOKEN}`, '0001-2026');
    expect(m.subject).toBe('The Chosen | Nova candidatura #0001-2026');
    expect(m.text).toContain('PROTOCOLO: 0001-2026');
    expect(m.html).toContain('PROTOCOLO: 0001-2026');
    expect(m.text).toContain(`https://x.app/revisar/${TOKEN}`);
  });

  it('cada candidatura gera um envio próprio, com assunto e chave de idempotência distintos', async () => {
    const f = fakeFetch();
    const env = loadEnv({ ...BASE, RESEND_API_KEY: KEY, ADMIN_MAILBOX: 'adm@exemplo.com' });
    const notify = createNotifier(env, f as unknown as typeof fetch);
    const apps = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
    for (const [i, id] of apps.entries()) await notify({ applicationId: id, reviewToken: TOKEN, protocol: `000${i + 1}-2026` });
    expect(f).toHaveBeenCalledTimes(3);
    const bodies = f.mock.calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)));
    expect(bodies.map((b) => b.subject)).toEqual([
      'The Chosen | Nova candidatura #0001-2026', 'The Chosen | Nova candidatura #0002-2026', 'The Chosen | Nova candidatura #0003-2026',
    ]);
    expect(new Set(f.mock.calls.map((c) => (c[1] as { headers: Record<string, string> }).headers['Idempotency-Key'])).size).toBe(3);
    // Nenhum cabeçalho de encadeamento (In-Reply-To/References) é enviado: o agrupamento só vem do assunto.
    for (const c of f.mock.calls) expect(JSON.stringify((c[1] as RequestInit).headers)).not.toMatch(/references|in-reply-to/i);
  });

  it('sem RESEND_API_KEY ou ADMIN_MAILBOX: não envia e não lança', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const extra of [{ ADMIN_MAILBOX: 'adm@exemplo.com' }, { RESEND_API_KEY: KEY }, { RESEND_API_KEY: '', ADMIN_MAILBOX: '' }]) {
      const f = fakeFetch();
      await createNotifier(loadEnv({ ...BASE, ...extra }), f as unknown as typeof fetch)({ applicationId: APP, reviewToken: TOKEN });
      expect(f).not.toHaveBeenCalled();
    }
    warn.mockRestore();
  });

  it('endereço de administrador inválido é ignorado (não derruba o loadEnv)', () => {
    const env = loadEnv({ ...BASE, ADMIN_MAILBOX: 'isto-nao-e-email, ok@exemplo.com' });
    expect(env.ADMIN_MAILBOX).toEqual(['ok@exemplo.com']);
  });

  it('falha do Resend (HTTP 4xx/5xx ou rede) não lança e não vaza chave nem link nos logs', async () => {
    const env = loadEnv({ ...BASE, RESEND_API_KEY: KEY, ADMIN_MAILBOX: 'adm@exemplo.com' });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createNotifier(env, fakeFetch(403) as unknown as typeof fetch)({ applicationId: APP, reviewToken: TOKEN });
    await createNotifier(env, (async () => { throw new TypeError(`falhou ${KEY} ${TOKEN}`); }) as unknown as typeof fetch)({ applicationId: APP, reviewToken: TOKEN });
    expect(err).toHaveBeenCalledTimes(2);
    const logged = JSON.stringify(err.mock.calls);
    expect(logged).not.toContain(KEY);
    expect(logged).not.toContain(TOKEN);
    err.mockRestore();
  });
});
