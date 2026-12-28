// Teste de fumaça contra um ambiente REAL (Supabase + Netlify). Usa SOMENTE dados fictícios.
// Uso:  node scripts/smoke.mjs https://SEU-SITE.netlify.app
//       node scripts/smoke.mjs http://localhost:8888      (com `netlify dev`)
// Atenção: cria 1 candidatura fictícia ("Teste Fictício Smoke") no banco e consome o rate limit.
const BASE = (process.argv[2] ?? '').replace(/\/$/, '');
if (!/^https?:\/\//.test(BASE)) {
  console.error('Informe a URL base. Ex.: node scripts/smoke.mjs https://seu-site.netlify.app');
  process.exit(2);
}

// PNG 1x1 fictício
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const KINDS = ['id_document', 'photo_front', 'photo_left', 'photo_right'];
let failures = 0;
const check = (ok, msg, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}${ok ? '' : '  ' + extra}`); if (!ok) failures++; };
const post = (path, body) => fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const body = {
  fullName: 'Teste Fictício Smoke', ageInformed: 20, state: 'PB', city: 'João Pessoa', religion: 'Cristão',
  phone: '(83) 99999-0000', phoneConfirm: '83999990000', docType: 'rg', birthDate: '2005-10-15',
  ministries: [], consent: true,
  files: KINDS.map((kind) => ({ kind, mime: 'image/png', size: PNG.length })),
};

// 1) payload inválido é recusado
let r = await post('/api/applications', { ...body, fullName: 'X' });
check(r.status === 400, 'payload inválido -> 400', `status=${r.status}`);

// 2) criação
r = await post('/api/applications', body);
check(r.status === 201, 'criação -> 201', `status=${r.status} ${await r.clone().text()}`);
if (r.status !== 201) process.exit(1);
const created = await r.json();
check(created.uploads?.length === 4, 'recebeu 4 URLs assinadas de upload');
check(created.uploads.every((u) => u.signedUrl.includes('/object/upload/sign/applications-private/')), 'URLs apontam para o bucket privado');
check(!JSON.stringify(created).match(/service_role|sb_secret/i), 'resposta não contém chaves');

// 3) finalizar SEM enviar nada deve ser recusado
r = await post('/api/applications/finalize', { applicationId: created.applicationId, statusToken: created.statusToken });
check(r.status === 409 && (await r.json()).error === 'files_missing', 'finalize sem arquivos -> 409 files_missing');

// 4) token errado
r = await post('/api/applications/finalize', { applicationId: created.applicationId, statusToken: 'A'.repeat(43) });
check(r.status === 404, 'finalize com token errado -> 404');

// 5) envia só 3 arquivos: continua incompleto
const put = async (u) => {
  const form = new FormData();
  form.append('cacheControl', '3600');
  form.append('', new Blob([PNG], { type: 'image/png' }));
  return fetch(u.signedUrl, { method: 'PUT', body: form });
};
for (const u of created.uploads.slice(0, 3)) check((await put(u)).ok, `upload ${u.kind}`);
r = await post('/api/applications/finalize', { applicationId: created.applicationId, statusToken: created.statusToken });
const incomplete = await r.json();
check(r.status === 409 && incomplete.missing?.length === 1, 'finalize com 3 de 4 -> 409 (incompleta não segue para análise)', JSON.stringify(incomplete));

// 6) envia o último e finaliza
check((await put(created.uploads[3])).ok, `upload ${created.uploads[3].kind}`);
r = await post('/api/applications/finalize', { applicationId: created.applicationId, statusToken: created.statusToken });
check(r.status === 200 && (await r.json()).status === 'pending_review', 'finalize com 4 arquivos -> 200 pending_review');

// 7) idempotência
r = await post('/api/applications/finalize', { applicationId: created.applicationId, statusToken: created.statusToken });
check(r.status === 200 && (await r.json()).alreadySubmitted === true, 'finalize repetido -> 200 alreadySubmitted');

// 8) o arquivo NÃO é público
const publicUrl = created.uploads[0].signedUrl.replace('/object/upload/sign/', '/object/public/').split('?')[0];
r = await fetch(publicUrl);
check(r.status >= 400, 'acesso público ao arquivo é negado', `status=${r.status}`);

console.log(`\n${failures === 0 ? 'SMOKE OK' : failures + ' FALHA(S)'}  (candidatura fictícia: ${created.applicationId})`);
process.exit(failures === 0 ? 0 : 1);
