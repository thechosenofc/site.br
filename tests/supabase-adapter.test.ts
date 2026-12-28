import { describe, expect, it } from 'vitest';
import { createSupabaseDeps } from '../netlify/functions/_lib/supabase';
import { createApplicationSchema } from '../shared/schema';
import { TEST_ENV, validBody } from './helpers/fakes';

type Call = { method: string; url: URL; headers: Headers; body: string };

/** `fetch` falso que se comporta como Supabase (PostgREST + Storage) e registra o que o adaptador envia. */
function fakeSupabase(routes: (c: Call) => unknown) {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const req = new Request(input as string | URL | Request, init);
    const call: Call = { method: req.method, url: new URL(req.url), headers: req.headers, body: await req.text() };
    calls.push(call);
    const out = routes(call);
    return new Response(JSON.stringify(out ?? null), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, deps: createSupabaseDeps(TEST_ENV, [], fetchImpl) };
}

describe('adaptador do Supabase (chamadas HTTP)', () => {
  it('usa a service_role no servidor e chama as RPCs certas com os parâmetros certos', async () => {
    const { calls, deps } = fakeSupabase((c) => {
      if (c.url.pathname.endsWith('/rpc/create_application')) return { id: 'abc', files: [] };
      if (c.url.pathname.endsWith('/rpc/rate_limit_hit')) return true;
      if (c.url.pathname.endsWith('/rpc/finalize_application')) return { result: 'ok', protocol: '0001-2026' };
      if (c.url.pathname.endsWith('/rpc/confirm_file_upload')) return true;
    });

    expect(await deps.db.rateLimitHit('k', 3600, 5)).toBe(true);
    const data = createApplicationSchema.parse(validBody());
    await deps.db.createApplication(data, 'hash-status');
    expect(await deps.db.finalize('11111111-1111-4111-8111-111111111111', 'hash-review', 72)).toEqual({ result: 'ok', protocol: '0001-2026' });
    expect(await deps.db.confirmFileUpload('11111111-1111-4111-8111-111111111111', 'photo_front', 99)).toBe(true);

    for (const c of calls) {
      expect(c.url.origin).toBe('https://fake-project.supabase.co');
      expect(c.method).toBe('POST');
      expect(c.headers.get('authorization')).toBe(`Bearer ${TEST_ENV.SUPABASE_SERVICE_ROLE_KEY}`);
    }
    const create = JSON.parse(calls[1]!.body);
    expect(Object.keys(create).sort()).toEqual(['p_data', 'p_files', 'p_status_token_hash']);
    expect(create.p_status_token_hash).toBe('hash-status');
    expect(create.p_files).toHaveLength(4);
    // Não envia ao banco: consentimento, confirmação de telefone nem o campo-isca.
    expect(create.p_data).not.toHaveProperty('consent');
    expect(create.p_data).not.toHaveProperty('phoneConfirm');
    expect(create.p_data).not.toHaveProperty('website');
    expect(create.p_data).toMatchObject({ fullName: 'João Silva Santos', phone: '83999999999', birthDate: '2005-10-15' });
    expect(JSON.parse(calls[2]!.body)).toEqual({ p_application_id: '11111111-1111-4111-8111-111111111111', p_review_token_hash: 'hash-review', p_ttl_hours: 72 });
    expect(JSON.parse(calls[3]!.body)).toEqual({ p_application_id: '11111111-1111-4111-8111-111111111111', p_kind: 'photo_front', p_size: 99 });
  });

  it('lê a candidatura com os arquivos embutidos e mapeia os campos', async () => {
    const { calls, deps } = fakeSupabase(() => ({
      id: 'app-1', status: 'pending_upload', status_token_hash: 'h',
      application_files: [{ kind: 'photo_front', storage_path: 'app-1/photo_front.jpg', mime: 'image/jpeg', size_bytes: 10 }],
    }));
    const info = await deps.db.getFinalizeInfo('app-1');
    expect(info).toEqual({
      id: 'app-1', status: 'pending_upload', statusTokenHash: 'h',
      files: [{ kind: 'photo_front', path: 'app-1/photo_front.jpg', mime: 'image/jpeg', sizeBytes: 10 }],
    });
    expect(calls[0]!.url.pathname).toBe('/rest/v1/applications');
    expect(calls[0]!.url.searchParams.get('id')).toBe('eq.app-1');
    expect(calls[0]!.url.searchParams.get('select')).toContain('application_files');
  });

  it('Storage: URL assinada de upload, listagem, leitura parcial e remoção, sempre no bucket privado', async () => {
    const { calls, deps } = fakeSupabase((c) => {
      if (c.url.pathname.includes('/object/upload/sign/')) return { url: '/object/upload/sign/applications-private/app-1/photo_front.jpg?token=TOK' };
      if (c.url.pathname.includes('/object/list/')) return [{ name: 'photo_front.jpg', metadata: { size: 1234 } }];
      if (c.url.pathname.includes('/object/sign/')) return { signedURL: '/object/sign/applications-private/app-1/photo_front.jpg?token=LEITURA' };
      if (c.method === 'DELETE') return [];
    });

    const up = await deps.storage.createSignedUploadUrl('app-1/photo_front.jpg');
    expect(up.signedUrl).toBe('https://fake-project.supabase.co/storage/v1/object/upload/sign/applications-private/app-1/photo_front.jpg?token=TOK');
    expect(await deps.storage.list('app-1')).toEqual([{ name: 'photo_front.jpg', size: 1234 }]);
    await deps.storage.remove(['app-1/photo_front.jpg']);

    expect(calls.every((c) => c.url.pathname.includes('applications-private'))).toBe(true);
    expect(calls.some((c) => c.url.pathname.includes('/object/public/'))).toBe(false); // nunca URL pública
    expect(JSON.parse(calls.find((c) => c.url.pathname.includes('/object/list/'))!.body).prefix).toBe('app-1');
  });
});
