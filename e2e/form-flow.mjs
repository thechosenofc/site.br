// Teste ponta a ponta do formulário (etapas 1–8) em navegador real (Edge/Chrome headless).
// Uso: node e2e/form-flow.mjs [pasta-de-capturas]
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import puppeteer from 'puppeteer-core';

const PORT = 5199;
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.argv[2] ?? join(tmpdir(), 'the-chosen-shots');
mkdirSync(SHOTS, { recursive: true });

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];
const executablePath = BROWSERS.find(existsSync);
if (!executablePath) throw new Error('Edge/Chrome não encontrado');

// Arquivos fictícios (1x1 px). O conteúdo real é verificado pela assinatura, não pela extensão.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const dir = join(SHOTS, 'fixtures');
mkdirSync(dir, { recursive: true });
const png = (n) => { const p = join(dir, n); writeFileSync(p, PNG); return p; };
const fakeJpg = join(dir, 'malicioso.jpg');
writeFileSync(fakeJpg, '<html><script>alert(1)</script></html>');
const docPng = png('documento.png');
const photos = { photoFront: png('frente.png'), photoLeft: png('esquerda.png'), photoRight: png('direita.png') };

let failures = 0;
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!cond) failures++;
};

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--bypass-lock'], { stdio: 'ignore' });
const stop = () => server.kill();
process.on('exit', stop);
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(BASE)).ok) break; } catch { /* aguardando */ }
  await new Promise((r) => setTimeout(r, 500));
}

const browser = await puppeteer.launch({ executablePath, headless: true, args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });

async function run(name, viewport) {
  console.log(`\n=== ${name} (${viewport.width}x${viewport.height}) ===`);
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport(viewport);
  // Câmera: câmera falsa do navegador (sem pedir permissão). O gancho registra as chamadas e as streams e
  // permite simular permissão negada / ausência de câmera.
  await page.evaluateOnNewDocument(() => {
    const md = navigator.mediaDevices;
    const real = md.getUserMedia.bind(md);
    window.__streams = []; window.__gumCalls = []; window.__gumMode = 'ok';
    md.getUserMedia = async (c) => {
      window.__gumCalls.push(JSON.parse(JSON.stringify(c)));
      if (window.__gumMode === 'denied') throw new DOMException('negado', 'NotAllowedError');
      if (window.__gumMode === 'nocamera') throw new DOMException('sem câmera', 'NotFoundError');
      const st = await real(c).catch((e) => { (window.__gumErrors ||= []).push(`${e.name}: ${e.message}`); throw e; });
      window.__streams.push(st);
      return st;
    };
  });
  const consoleErrors = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  // API e Storage SIMULADOS: valida a coreografia do navegador (o servidor real é coberto em tests/api.test.ts).
  const STORAGE = 'https://fake-project.supabase.co';
  const log = [];
  const state = { createCalls: 0, finalizeCalls: 0, uploaded: new Set() };
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'PUT,OPTIONS', 'access-control-allow-headers': '*' };
  const KINDS = ['id_document', 'photo_front', 'photo_left', 'photo_right'];
  await page.setRequestInterception(true);
  page.on('request', (r) => {
    const u = new URL(r.url());
    const reply = (status, body, headers = {}) =>
      r.respond({ status, contentType: 'application/json', headers: { ...headers }, body: JSON.stringify(body) });
    if (u.origin === STORAGE) {
      if (r.method() === 'OPTIONS') return r.respond({ status: 204, headers: cors });
      log.push({ method: r.method(), url: r.url(), headers: r.headers(), body: r.postData() });
      state.uploaded.add(u.pathname.split('/').pop());
      return r.respond({ status: 200, contentType: 'application/json', headers: cors, body: '{"Key":"ok"}' });
    }
    if (u.pathname === '/api/applications' && r.method() === 'POST') {
      log.push({ method: 'POST', url: u.pathname, headers: r.headers(), body: r.postData() });
      state.createCalls++;
      if (name === 'mobile' && state.createCalls === 1) return reply(429, { error: 'rate_limited' });
      return reply(201, {
        applicationId: '11111111-1111-4111-8111-111111111111',
        statusToken: 'T'.repeat(43),
        uploads: KINDS.map((kind) => ({ kind, mime: 'image/png', signedUrl: `${STORAGE}/storage/v1/object/upload/sign/applications-private/11111111-1111-4111-8111-111111111111/${kind}?token=t` })),
      });
    }
    if (u.pathname === '/api/applications/finalize' && r.method() === 'POST') {
      log.push({ method: 'POST', url: u.pathname, headers: r.headers(), body: r.postData() });
      state.finalizeCalls++;
      // desktop: na 1ª vez o servidor diz que falta a foto direita -> o cliente deve reenviar SÓ ela
      if (name === 'desktop' && state.finalizeCalls === 1) {
        state.uploaded.delete('photo_right');
        return reply(409, { error: 'files_missing', missing: ['photo_right'] });
      }
      return reply(200, { status: 'pending_review' });
    }
    if (u.pathname === '/api/applications/status' && r.method() === 'POST') {
      log.push({ method: 'POST', url: u.pathname, headers: r.headers(), body: r.postData() });
      state.statusCalls = (state.statusCalls ?? 0) + 1;
      if (state.statusCalls === 1) return reply(200, { status: 'pending_review' });
      if (name === 'mobile') return reply(200, { status: 'rejected', reasons: [{ code: 2, text: 'A foto enviada não apresenta a nitidez ou a qualidade necessária.' }, { code: 8, text: 'O documento enviado está ilegível, cortado ou com dados encobertos.' }] });
      return reply(200, { status: 'approved', groupUrl: 'https://chat.whatsapp.com/CONVITE_DE_TESTE' });
    }
    return r.continue();
  });

  const shot = (n) => page.screenshot({ path: join(SHOTS, `${name}-${n}.png`), fullPage: true });
  const path = () => new URL(page.url()).pathname;
  const noOverflow = async (label) => {
    const o = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(o <= 0, `${label}: sem rolagem horizontal (excesso=${o}px)`);
  };
  const next = async () => { await page.click('button[type=submit]'); await new Promise((r) => setTimeout(r, 250)); };
  const text = () => page.evaluate(() => document.body.innerText);
  const clearAndType = async (sel, value) => {
    await page.$eval(sel, (el) => el.select());
    await page.keyboard.press('Backspace');
    await page.type(sel, value);
  };
  const streamsEnded = () => page.evaluate(() => window.__streams.length > 0 && window.__streams.every((st) => st.getTracks().every((t) => t.readyState === 'ended')));
  const streamsLive = () => page.evaluate(() => window.__streams.some((st) => st.getTracks().some((t) => t.readyState === 'live')));
  const snapReady = () => page.waitForFunction(() => { const b = document.querySelector('[data-testid=camera-snap]'); return b && !b.disabled; }, { timeout: 15000 }).catch(async (e) => {
    // Só diagnóstico (a falha continua sendo falha): o que o diálogo mostrava e o erro que o navegador devolveu.
    console.log('CÂMERA', JSON.stringify(await page.evaluate(() => ({
      fase: document.querySelector('[data-testid=camera-problem]')?.dataset.phase ?? null,
      botoes: [...document.querySelectorAll('[data-testid^=camera-]')].map((b) => b.dataset.testid), erros: window.__gumErrors ?? [],
    }))));
    throw e;
  });
  /** Abre a câmera pelo botão, espera a prévia e tira a foto. */
  const openAndSnap = async (selector) => {
    await page.click(selector);
    await page.waitForSelector('[data-testid=camera]');
    await snapReady();
    await page.click('[data-testid=camera-snap]');
    await page.waitForSelector('[data-testid=camera-shot]');
    await shot('camera-captura');
  };
  const upload = async (testid, file) => {
    const el = await page.$(`[data-testid="${testid}"]`);
    await el.uploadFile(file);
    await new Promise((r) => setTimeout(r, 300));
  };

  // Boas-vindas
  await page.goto(BASE, { waitUntil: 'networkidle0' });
  check((await text()).includes('Bem-vindo ao The Chosen!'), 'boas-vindas exibe o título do PDF');
  await shot('00-welcome'); await noOverflow('boas-vindas');
  await page.click('a.btn');
  await page.waitForFunction(() => location.pathname === '/formulario/1');
  // A URL muda antes de o React desenhar a etapa: espera o texto aparecer.
  const header1 = await page.waitForFunction(() => document.body.innerText.includes('ETAPA 01 DE 08'), { timeout: 10000 }).then(() => true, () => false);
  check(header1, 'cabeçalho mostra "ETAPA 01 DE 08"');

  // Não é possível pular etapas pela URL
  await page.goto(`${BASE}/formulario/5`, { waitUntil: 'networkidle0' });
  check(path() === '/formulario/1', 'URL /formulario/5 sem etapas concluídas volta à etapa 1');
  await page.goto(`${BASE}/formulario/8`, { waitUntil: 'networkidle0' });
  check(path() === '/formulario/1', 'URL /formulario/8 sem envio volta à etapa 1');

  // Etapa 1
  await next();
  check(path() === '/formulario/1', 'etapa 1 vazia não avança');
  const t1 = await text();
  check(t1.includes('Informe seu nome completo') && t1.includes('Selecione o estado'), 'etapa 1 mostra erros de validação');
  check(await page.evaluate(() => document.activeElement?.id === 'fullName'), 'foco vai ao primeiro campo com erro');
  await shot('01-erros'); await noOverflow('etapa 1');
  await page.type('#fullName', 'João Silva Santos');
  await page.type('#ageInformed', '2a0');
  check((await page.$eval('#ageInformed', (e) => e.value)) === '20', 'idade aceita somente dígitos');
  await page.select('#state', 'PB');
  await page.type('#city', 'João Pessoa');
  await page.type('#religion', 'Cristão');
  await shot('01-preenchida');
  await next();
  await page.waitForFunction(() => location.pathname === '/formulario/2');

  // Etapa 2
  check((await text()).includes('Vamos verificar seu telefone!'), 'etapa 2 título do PDF');
  check((await text()).includes('Brasil (+55)') && (await page.$$('select')).length === 0, 'país fixo "Brasil (+55)", sem <select> na etapa 2 (sem aparência de seletor)');
  check(await page.$eval('.static-field', (el) => el.getAttribute('tabindex') === null && !el.matches('button,select,input,[role=combobox]')), 'caixa do país não é interativa');
  await page.type('#phone', '83999999999');
  check((await page.$eval('#phone', (e) => e.value)) === '(83) 99999-9999', 'máscara do telefone');
  await page.type('#phoneConfirm', '83988888888');
  check((await text()).includes('números não conferem'), 'análise do telefone acusa divergência');
  await next();
  check(path() === '/formulario/2' && (await text()).includes('Os números não conferem.'), 'telefones divergentes não avançam');
  await clearAndType('#phoneConfirm', '83999999999');
  check((await text()).includes('Número válido: confirmado'), 'análise do telefone confirma números iguais');
  await shot('02-telefone'); await noOverflow('etapa 2');
  await next();
  await page.waitForFunction(() => location.pathname === '/formulario/3');

  // Etapa 3
  await next();
  check(path() === '/formulario/3' && (await text()).includes('Envie uma imagem do seu documento'), 'etapa 3 sem arquivo não avança');
  await upload('doc-input', fakeJpg);
  check((await text()).includes('Formato não aceito'), 'arquivo disfarçado de .jpg é recusado pelo conteúdo');
  // (a) CÂMERA (webcam/celular) para o documento
  check((await page.$$('[data-testid=camera]')).length === 0, 'documento: câmera só abre quando pedida');
  await openAndSnap('[data-testid=doc-camera]');
  check(await page.$eval('[data-testid=camera-video]', (v) => v.hidden), 'documento: prévia substituída pela foto capturada');
  check(await streamsEnded(), 'documento: câmera desligada logo após tirar a foto');
  await page.click('[data-testid=camera-retake]');
  await snapReady();
  check(await streamsLive(), 'documento: "tirar novamente" religa a câmera');
  await page.click('[data-testid=camera-snap]');
  await page.waitForSelector('[data-testid=camera-confirm]');
  await page.click('[data-testid=camera-confirm]');
  await page.waitForFunction(() => document.body.innerText.includes('Arquivo selecionado: documento.jpg'));
  check((await page.$$('[data-testid=camera]')).length === 0 && await streamsEnded(), 'documento: foto da câmera aceita; diálogo fechado e câmera desligada');
  const docCall = await page.evaluate(() => window.__gumCalls[0]);
  check(docCall.video.facingMode.ideal === 'environment', 'documento: usa a câmera traseira por padrão (celular)');
  // (b) SELEÇÃO DE ARQUIVO continua funcionando, separada da câmera
  await upload('doc-input', docPng);
  check((await text()).includes('Arquivo selecionado: documento.png'), 'documento PNG aceito');
  await shot('03-documento'); await noOverflow('etapa 3');
  await next();
  await page.waitForFunction(() => location.pathname === '/formulario/4');

  // Etapa 4
  await next();
  check(path() === '/formulario/4', 'etapa 4 sem fotos não avança');
  check((await page.$$('input[type=file]')).length === 0 && (await page.$$('[capture]')).length === 0, 'fotos do rosto: NENHUM campo de arquivo/galeria na etapa 4');
  check((await text()).includes('ABRIR CÂMERA') && !/ADICIONAR FOTO|TROCAR FOTO|SELECIONAR/i.test(await text()), 'fotos do rosto: só o botão da câmera');
  const shoot = async (key) => {
    await openAndSnap(`[data-testid="${key}-btn"]`);
    await page.click('[data-testid=camera-confirm]');
    await page.waitForFunction(() => !document.querySelector('[data-testid=camera]'));
    // O diálogo fecha antes de o cartão mostrar a foto (a URL blob: nasce num efeito do React e a imagem ainda é
    // decodificada). Espera a imagem daquele cartão estar renderizada; devolve false se isso não acontecer.
    return page.waitForFunction((k) => {
      const img = document.querySelector(`article[aria-labelledby="${k}-t"] img.photo-img`);
      return !!img && img.complete && img.naturalWidth > 0 && img.getBoundingClientRect().height > 0;
    }, { timeout: 10000 }, key).then(() => true, () => false);
  };
  // permissão negada
  await page.evaluate(() => { window.__gumMode = 'denied'; });
  await page.click('[data-testid="photoFront-btn"]');
  await page.waitForSelector('[data-testid=camera-problem]');
  check(await page.$eval('[data-testid=camera-problem]', (el) => el.dataset.phase === 'denied' && el.innerText.includes('permissão da câmera foi negada')), 'câmera: permissão negada mostra orientação');
  check((await page.$$('input[type=file]')).length === 0, 'câmera negada: não há alternativa por arquivo nas fotos do rosto');
  // sem câmera
  await page.click('[data-testid=camera-close]');
  await page.evaluate(() => { window.__gumMode = 'nocamera'; });
  await page.click('[data-testid="photoFront-btn"]');
  await page.waitForSelector('[data-testid=camera-problem]');
  check(await page.$eval('[data-testid=camera-problem]', (el) => el.dataset.phase === 'nocamera' && el.innerText.includes('Nenhuma câmera')), 'câmera: ausência de câmera tratada');
  await page.click('[data-testid=camera-close]');
  // volta ao normal: frente
  await page.evaluate(() => { window.__gumMode = 'ok'; });
  const before = await page.evaluate(() => window.__gumCalls.length);
  const frontShown = await shoot('photoFront');
  const faceCall = await page.evaluate((n) => window.__gumCalls[n], before);
  check(faceCall.video.facingMode.ideal === 'user', 'fotos do rosto: câmera frontal por padrão');
  check(await streamsEnded(), 'fotos do rosto: câmera desligada depois de confirmar');
  check(frontShown && (await text()).includes('Fotografia adicionada') && (await page.$$('.photo-img')).length === 1, 'foto frontal confirmada aparece no cartão');
  // sair da etapa com a câmera aberta desliga a câmera
  await page.click('[data-testid="photoLeft-btn"]');
  await snapReady();
  check(await streamsLive(), 'câmera aberta: prévia ao vivo');
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => location.pathname === '/formulario/3');
  check(!(await streamsLive()) && (await page.$$('[data-testid=camera]')).length === 0, 'sair da etapa encerra o acesso à câmera');
  await next();
  await page.waitForFunction(() => location.pathname === '/formulario/4');
  check((await text()).includes('Fotografia adicionada'), 'voltar à etapa 4 mantém a foto já confirmada');
  check(await shoot('photoLeft'), 'foto esquerda confirmada aparece renderizada no cartão');
  check((await text()).includes('Aguardando fotografia'), 'foto direita ainda aguardando');
  await next();
  check(path() === '/formulario/4', 'etapa 4 com 2 de 3 fotos não avança');
  check(await shoot('photoRight'), 'foto direita confirmada aparece renderizada no cartão');
  await shot('04-fotos'); await noOverflow('etapa 4');
  await next();
  await page.waitForFunction(() => location.pathname === '/formulario/5');

  // Etapa 5
  await page.type('[aria-label=Dia]', '31');
  await page.type('[aria-label=Mês]', '02');
  await page.type('[aria-label=Ano]', '2005');
  await next();
  check(path() === '/formulario/5' && (await text()).includes('data de nascimento válida'), 'data inexistente (31/02) é recusada');
  await clearAndType('[aria-label=Dia]', '15');
  await clearAndType('[aria-label=Mês]', '10');
  check(/\d+ anos/.test(await page.$eval('[data-testid=computed-age]', (e) => e.textContent)), 'idade calculada é exibida');
  await shot('05-idade'); await noOverflow('etapa 5');
  await next();
  await page.waitForFunction(() => location.pathname === '/formulario/6');

  // Etapa 6 (voluntária)
  const checks = await page.$$('input[type=checkbox]');
  await checks[0].click(); await checks[5].click();
  await page.evaluate(() => [...document.querySelectorAll('label.check')].find((l) => l.innerText.includes('Ainda não'))?.querySelector('input').click());
  const checked = await page.$$eval('input[type=checkbox]:checked', (els) => els.length);
  check(checked === 1, '"Ainda não participo de nenhum" exclui as demais opções');
  await page.evaluate(() => [...document.querySelectorAll('label.check')].find((l) => l.innerText.includes('Louvor'))?.querySelector('input').click());
  await page.evaluate(() => [...document.querySelectorAll('label.check')].find((l) => l.innerText.includes('Mídia'))?.querySelector('input').click());
  await page.type('#church', 'Comunidade Batista');
  await page.type('#favoriteVerse', '1 João 2:14');
  await shot('06-perfil'); await noOverflow('etapa 6');
  await next();
  await page.waitForFunction(() => location.pathname === '/formulario/7');

  // Etapa 7
  const t7 = await text();
  check(t7.includes('João Silva Santos') && t7.includes('João Pessoa / PB') && t7.includes('(83) 99999-9999'), 'resumo mostra os dados informados');
  check(t7.includes('Igreja: Comunidade Batista') && t7.includes('Ministério: Louvor, Mídia'), 'resumo mostra o perfil');
  check(!t7.includes('Não informado') && !t7.includes('Louvor: '), 'resumo omite o louvor não respondido, sem texto "Não informado"');
  check(t7.includes('3 fotos enviadas') && t7.includes('Documento: RG (enviado)'), 'resumo mostra documento e fotos');
  check(/Data de Nasc\.: 15\/10\/2005 \(\d+ anos\)/.test(t7), 'resumo mostra data de nascimento e idade');
  await shot('07-resumo'); await noOverflow('etapa 7');
  await next();
  check(path() === '/formulario/7' && (await text()).includes('Marque a declaração'), 'sem a declaração não envia');
  check(log.length === 0, 'nada é enviado ao servidor antes do clique final em ENVIAR SOLICITAÇÃO');
  await page.click('.consent input[type=checkbox]');
  await next();

  if (name === 'mobile') {
    // 1ª tentativa: o servidor responde 429 -> mensagem amigável, continua na etapa 7, sem enviar arquivos
    await page.waitForFunction(() => document.body.innerText.includes('Muitas tentativas'), { timeout: 5000 });
    check(path() === '/formulario/7', '429 do servidor: mostra mensagem e permanece na etapa 7');
    check(!log.some((l) => l.method === 'PUT'), '429: nenhum arquivo foi enviado');
    await next(); // 2ª tentativa
  }
  await page.waitForFunction(() => location.pathname === '/formulario/8', { timeout: 10000 });

  const create = log.find((l) => l.url === '/api/applications');
  const createBody = JSON.parse(create.body);
  check(create.headers['content-type'] === 'application/json', 'criação enviada como JSON');
  check(createBody.fullName === 'João Silva Santos' && createBody.phone === '(83) 99999-9999' && createBody.consent === true, 'payload de criação contém os dados do formulário');
  check(createBody.files.length === 4 && createBody.files.every((f) => f.size > 0 && !('data' in f)) && createBody.files.filter((f) => f.kind !== 'id_document').every((f) => f.mime === 'image/jpeg') && createBody.files.find((f) => f.kind === 'id_document').mime === 'image/png', 'payload descreve os 4 arquivos (tipo/tamanho): fotos da câmera em JPEG, documento por arquivo em PNG, sem enviar o conteúdo à API');
  check(!JSON.stringify(createBody).includes('base64'), 'conteúdo dos arquivos não vai no JSON');
  const puts = log.filter((l) => l.method === 'PUT');
  check(puts.every((p) => p.url.startsWith(STORAGE) && p.headers['content-type']?.startsWith('multipart/form-data')), 'arquivos vão direto ao Storage por URL assinada (multipart/PUT)');
  check(puts.every((p) => !p.headers['authorization'] && !p.headers['apikey']), 'uploads não levam chave/Authorization do Supabase (só o token da URL assinada)');
  check(!log.some((l) => /service_role|apikey/i.test(JSON.stringify(l.headers))), 'nenhuma credencial do Supabase trafega pelo navegador');
  const fins = log.filter((l) => l.url === '/api/applications/finalize');
  check(JSON.parse(fins[0].body).applicationId === '11111111-1111-4111-8111-111111111111' && JSON.parse(fins[0].body).statusToken.length === 43, 'finalize recebe applicationId + statusToken');
  const lastPut = log.map((l) => l.method + l.url).lastIndexOf(puts.at(-1).method + puts.at(-1).url);
  check(log.findIndex((l) => l.url === '/api/applications/finalize') > log.findIndex((l) => l.method === 'PUT') && lastPut > -1, 'finalize só acontece depois dos uploads');
  if (name === 'desktop') {
    check(puts.length === 5 && puts.at(-1).url.includes('photo_right'), 'servidor pediu reenvio: o cliente reenviou SÓ a foto que faltava e finalizou de novo');
    check(fins.length === 2, 'finalize repetido após o reenvio');
  } else {
    check(puts.length === 4 && fins.length === 1, 'mobile: 4 uploads e 1 finalize após a nova tentativa');
  }

  // Etapa 8
  const t8 = await text();
  check(t8.includes('Solicitação enviada!') && t8.includes('REGRAS DO GRUPO'), 'etapa 8 mostra título e regras');
  check(t8.includes('Proibido falar sobre política, sobre namoro'), 'regras completas (coluna direita)');
  check(t8.includes('ETAPA 08 DE 08'), 'cabeçalho mostra "ETAPA 08 DE 08"');
  await shot('08-enviada'); await noOverflow('etapa 8');
  // Depois de enviado, navegar (dentro do app) para uma etapa anterior volta à etapa 8: sem reenvio.
  await page.evaluate(() => { history.pushState({}, '', '/formulario/3'); dispatchEvent(new PopStateEvent('popstate')); });
  await new Promise((r) => setTimeout(r, 300));
  check(path() === '/formulario/8', 'após enviar, voltar a etapas anteriores redireciona para a etapa 8');

  // Tela de espera e resultado (candidato)
  await page.click('[data-testid=finalize]');
  await page.waitForSelector('[data-testid=countdown]', { timeout: 5000 });
  const t9 = await text();
  check(t9.includes('Aguarde') && t9.includes('Nossa equipe já está analisando seu formulário!') && t9.includes('10-15 minutos'), 'espera: textos do PDF');
  check(/1[45]:\d\d/.test(await page.$eval('[data-testid=countdown]', (el) => el.textContent ?? '')), 'espera: relógio regressivo a partir de 15:00');
  await shot('09-espera'); await noOverflow('espera');
  const stReq = () => log.filter((l) => l.url === '/api/applications/status');
  check(stReq().length >= 1 && JSON.parse(stReq()[0].body).statusToken.length === 43, 'consulta o status com id + token do candidato');
  if (name === 'desktop') {
    await page.waitForSelector('[data-testid=approved]', { timeout: 20000 });
    const t10 = await text();
    check(stReq().length === 2, 'continua consultando enquanto está em análise e para ao ser aprovado');
    check(t10.includes('Bem-vindo(a)') && t10.includes('foi aprovada') && t10.includes('Obrigado e que Deus abençoe!'), 'aprovado: textos do PDF');
    const href = await page.$eval('[data-testid=group-link]', (a) => [a.href, a.target, a.rel]);
    check(href[0] === 'https://chat.whatsapp.com/CONVITE_DE_TESTE' && href[1] === '_blank' && href[2].includes('noopener'), 'aprovado: link do grupo abre em nova aba com noopener');
    await shot('10-aprovado'); await noOverflow('aprovado');
  } else {
    await page.waitForSelector('[data-testid=rejected]', { timeout: 10000 });
    const t10 = await text();
    check(t10.includes('Infelizmente você não foi aceito') && t10.includes('Saiba o motivo') && t10.includes('Por que você não foi aceito(a)?'), 'recusado: textos do PDF');
    check(t10.includes('nitidez ou a qualidade necessária') && t10.includes('ilegível, cortado') && !t10.includes('fraude'), 'recusado: mostra só os motivos escolhidos');
    await shot('10-recusado'); await noOverflow('recusado');
  }

  // O navegador registra no console as respostas 409/429 que este teste simula de propósito.
  consoleErrors.splice(0, consoleErrors.length, ...consoleErrors.filter((e) => !/status of (409|429)/.test(e)));
  check(consoleErrors.length === 0, `sem erros no console${consoleErrors.length ? ': ' + consoleErrors.join(' | ') : ''}`);
  await ctx.close();
}

async function runReview(name = 'desktop', viewport = { width: 1280, height: 900 }) {
  const mobile = name === 'mobile';
  console.log(`\n=== revisão do administrador (${name}) ===`);
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport(mobile ? { ...viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : viewport);
  const errs = [];
  page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  page.on('pageerror', (e) => errs.push(String(e)));
  const calls = [];
  const T = 'R'.repeat(43);
  const IMG = 'https://fake-project.supabase.co/storage/v1/object/sign/applications-private/x/';
  await page.setRequestInterception(true);
  page.on('request', (r) => {
    const u = new URL(r.url());
    const reply = (status, body) => r.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (u.origin === 'https://fake-project.supabase.co') return r.respond({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64') });
    if (u.pathname === '/api/review/open') {
      const b = JSON.parse(r.postData());
      calls.push({ url: u.pathname, body: b });
      if (b.pin !== 'pin-ok-123456') return reply(401, { error: 'invalid_pin' });
      return reply(200, {
        status: 'pending_review',
        protocol: '0001-2026',
        code: 'A1B2-C3D4',
        phoneDuplicates: { total: 2, approved: 1, rejected: 1, pending: 0, previous: [
          { submittedAt: '2026-12-01T10:00:00Z', status: 'rejected', decidedAt: '2026-12-01T10:20:00Z' },
          { submittedAt: '2026-11-20T09:00:00Z', status: 'approved', decidedAt: '2026-11-20T09:12:00Z' },
        ] },
        application: { fullName: 'Maria Teste da Silva', ageInformed: 20, birthDate: '2005-10-15', state: 'PB', city: 'João Pessoa', religion: 'Cristão', phone: '83999999999', docType: 'rg', church: 'Igreja X', favoriteVerse: null, favoritePraise: null, ministries: ['Louvor'], submittedAt: '2026-12-14T12:00:00Z' },
        phoneInfo: { type: 'mobile', ddd: '83', international: '+55 83 99999 9999' },
        files: ['id_document', 'photo_front', 'photo_left', 'photo_right'].map((kind) => ({ kind, mime: 'image/png', size: 1536, url: IMG + kind + '?v=' + calls.length })),
        reasons: [{ code: 2, text: 'A foto enviada não apresenta a nitidez ou a qualidade necessária.' }, { code: 3, text: 'Identificamos que, aparentemente, você não é a mesma pessoa que consta no documento.' }, { code: 6, text: 'A data de nascimento informada não condiz com os documentos apresentados.' }, { code: 9, text: 'Já existe uma solicitação anterior ou um cadastro ativo vinculado aos seus dados.' }, { code: 8, text: 'O documento enviado está ilegível, cortado ou com dados encobertos.' }],
      });
    }
    if (u.pathname === '/api/review/decide') {
      calls.push({ url: u.pathname, body: JSON.parse(r.postData()) });
      return reply(200, { status: JSON.parse(r.postData()).decision });
    }
    return r.continue();
  });
  const text = () => page.evaluate(() => document.body.innerText);
  await page.goto(BASE + '/revisar/' + T, { waitUntil: 'networkidle0' });
  check((await text()).includes('Informe o PIN') && !(await text()).includes('Maria'), 'revisão: sem PIN não mostra dados');
  await page.type('[data-testid=pin]', 'errado-0000');
  await page.click('button[type=submit]');
  await page.waitForSelector('[data-testid=review-error]');
  check((await text()).includes('PIN incorreto') && !(await text()).includes('Maria'), 'revisão: PIN errado mostra erro e nenhum dado');
  await page.$eval('[data-testid=pin]', (el) => { el.value = ''; });
  await page.type('[data-testid=pin]', 'pin-ok-123456');
  await page.click('button[type=submit]');
  await page.waitForSelector('[data-testid=review]');
  const t = await text();
  check(t.includes('Maria Teste da Silva') && t.includes('(83) 99999-9999') && t.includes('15/10/2005'), 'revisão: exibe os dados do candidato');
  const lookup = await page.$eval('[data-testid=carrier-lookup]', (el) => ({
    text: el.innerText,
    a: [el.querySelector('a').getAttribute('aria-label'), el.querySelector('a').href, el.querySelector('a').target, el.querySelector('a').rel],
    number: el.querySelector('[data-testid=carrier-name]').textContent,
  }));
  check(lookup.a[0].includes('Consultar operadora') && lookup.a[1] === 'https://consultanumero.abrtelecom.com.br/' && lookup.a[2] === '_blank' && lookup.a[3].includes('noopener'), 'revisão: ícone de consulta abre o site da ABR em nova aba');
  check(lookup.number === 'Não identificada' && lookup.text.includes('Operadora: Não identificada'), 'revisão: mostra "Operadora: Não identificada" sem inventar operadora');
  const ctxPerm = await page.browserContext().overridePermissions(BASE, ['clipboard-read', 'clipboard-write']).then(() => true, () => false);
  await page.click('[data-testid=carrier-copy]');
  const showedCopied = await page.waitForFunction(() => document.querySelector('[data-testid=carrier-copy]').textContent.includes('Copiado'), { timeout: 3000 }).then(() => true, () => false);
  check(showedCopied, 'revisão: botão confirma "Copiado!" (a escrita na área de transferência foi aceita)');
  await page.bringToFront();
  const copied = ctxPerm ? await page.evaluate(() => navigator.clipboard.readText()).catch(() => null) : null;
  check(copied === '83999999999', 'revisão: "Copiar número" copia DDD + número (só dígitos)' + (copied === null ? ' [clipboard indisponível]' : ` [leu: ${JSON.stringify(copied)}]`));
  const grid = await page.$eval('.review-grid', (el) => el.innerText);
  const protoText = await page.$eval('[data-testid="review-protocol"]', (e) => e.textContent).catch(() => '');
  check(protoText === 'PROTOCOLO: 0001-2026', `revisão: protocolo visível no topo ("${protoText}")`);
  check(grid.includes('DDD: 83') && grid.includes('Tipo: Celular') && grid.includes('+55 83 99999 9999'), 'revisão: exibe telefone, DDD e tipo (celular)');
  check((await page.$$('.review-files img')).length === 4, 'revisão: exibe documento + 3 fotos');
  await page.waitForFunction(() => [...document.querySelectorAll('.review-files img')].every((i) => i.complete && i.naturalWidth > 0));

  // --- melhorias da revisão ---
  const top = await page.$eval('[data-testid=review-meta]', (el) => el.innerText);
  check(/A1B2-C3D4/.test(top) && /Enviada há/.test(top) && !/Link válido|expir/i.test(top), 'revisão: mostra código e tempo desde o envio, sem prazo de validade do link');
  const alerts = await page.$eval('[data-testid=review-alerts]', (el) => el.innerText);
  check(alerts.includes('Idade divergente') && alerts.includes('informada 20') && alerts.includes('21 anos'), 'revisão: alerta de idade informada × calculada');
  check(alerts.includes('Telefone em outras candidaturas') && alerts.includes('Recusada') && alerts.includes('Aprovada') && alerts.includes('apenas informativos'), 'revisão: alerta de telefone repetido com datas e situação');
  const body0 = await text();
  check(!/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(body0) && !/motivo/i.test(alerts), 'revisão: sem IP na tela e sem motivos de recusa de terceiros nos alertas');
  const infos = await page.$$eval('[data-testid=file-info]', (els) => els.map((e) => e.textContent.trim()));
  check(infos.length === 4 && infos.every((i) => i === 'PNG · 1,5 KB'), 'revisão: formato e tamanho de cada arquivo');
  check(await page.$eval('[data-testid=review-guide]', (el) => el.innerText.includes('Documento') && el.innerText.includes('Identidade')), 'revisão: orientações de conferência');

  // visualizador
  await page.click('[data-testid=open-viewer]');
  await page.waitForSelector('[data-testid=viewer]');
  check(await page.$eval('[data-testid=viewer]', (el) => el.innerText.includes('Documento (1 de 4)')), 'visualizador: abre no documento (1 de 4)');
  await page.click('[data-testid=viewer-zoom-in]');
  check((await page.$eval('[data-testid=viewer-zoom]', (el) => el.textContent)) === '150%', 'visualizador: zoom 150%');
  await page.click('[data-testid=viewer-next]');
  check(await page.$eval('[data-testid=viewer]', (el) => el.innerText.includes('Fotografia frontal (2 de 4)')), 'visualizador: navega para a foto frontal');
  check((await page.$eval('[data-testid=viewer-zoom]', (el) => el.textContent)) === '100%', 'visualizador: zoom volta a 100% ao trocar de imagem');
  await page.click('[data-testid=viewer-compare]');
  const panes = await page.$$eval('[data-testid=viewer-pane]', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
  check(panes.length === 2 && panes.every((p) => p.w > 100 && p.h > 100), 'visualizador: comparação mostra documento e foto frontal');
  check(mobile ? panes[1].y > panes[0].y : panes[1].x > panes[0].x, mobile ? 'visualizador (mobile): comparação empilhada' : 'visualizador: comparação lado a lado');
  const vr = await page.$eval('[data-testid=viewer]', (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: innerHeight, vv: window.visualViewport ? [visualViewport.offsetTop, visualViewport.height, visualViewport.scale] : null, scrollY }; });
  check(Math.abs(vr.top) <= 1 && Math.abs(vr.bottom - vr.h) <= 1, 'visualizador: ocupa toda a tela (sem deslocamento)');
  await page.screenshot({ path: join(SHOTS, `revisao-comparar-${name}.png`) });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('[data-testid=viewer]'));
  check(true, 'visualizador: fecha com Esc');

  // renovar URLs sem pedir PIN de novo
  const opens = () => calls.filter((c) => c.url === '/api/review/open');
  const before = opens().length;
  await page.click('[data-testid=refresh-files]');
  await page.waitForFunction(() => document.querySelector('[data-testid=refresh-msg]')?.textContent.includes('atualizadas'));
  const last = opens().at(-1);
  check(opens().length === before + 1 && last.body.refresh === true && last.body.pin === 'pin-ok-123456' && last.body.token === T, 'revisão: "Atualizar imagens" renova com link + PIN já informados');
  check(!(await text()).includes('Informe o PIN') && (await page.$('[data-testid=review]')) !== null, 'revisão: renovar não pede o PIN de novo');
  check(await page.$$eval('.review-files img', (is) => is.every((i) => /v=\d+/.test(i.src))), 'revisão: imagens recarregadas com as novas URLs');

  // barra de decisão fixa
  const barVisible = async () => page.$eval('[data-testid=decision-bar]', (el) => { const r = el.getBoundingClientRect(); return r.bottom <= innerHeight + 1 && r.top < innerHeight; });
  await page.evaluate(() => window.scrollTo(0, 0));
  check(await barVisible(), 'revisão: barra de decisão visível sem rolar a página');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  check(await barVisible(), 'revisão: barra de decisão visível ao final');
  if (mobile) {
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(over <= 1, `revisão (mobile): sem rolagem horizontal (excesso=${over}px)`);
    const heights = await page.$$eval('[data-testid=approve],[data-testid=reject]', (bs) => bs.map((b) => b.getBoundingClientRect().height));
    check(heights.every((h) => h >= 40), 'revisão (mobile): botões de decisão com área de toque adequada');
  }
  await page.screenshot({ path: join(SHOTS, `revisao-completa-${name}.png`), fullPage: true });
  await page.screenshot({ path: join(SHOTS, 'revisao-dados.png'), fullPage: true });
  await page.click('[data-testid=reject]');
  check(await page.$eval('[data-testid=confirm-reject]', (b) => b.disabled), 'revisão: recusar exige ao menos um motivo');
  check((await page.$$eval('[data-testid=reason-list] input:checked', (is) => is.length)) === 0, 'revisão: nenhum motivo vem marcado (sugestões não selecionam)');
  const rl = await page.$eval('[data-testid=reason-list]', (el) => el.innerText);
  check(rl.includes('Alerta: a idade informada difere') && rl.includes('Alerta: este telefone consta em outra candidatura') && rl.includes('Compare o rosto do documento'), 'revisão: dicas e alertas junto aos motivos (só orientação)');
  await page.click('[data-testid=reason-8]');
  await page.click('[data-testid=confirm-reject]');
  await page.waitForSelector('[data-testid=review-done]');
  const dec = calls.find((c) => c.url === '/api/review/decide');
  check(dec.body.decision === 'rejected' && dec.body.codes.join() === '8' && dec.body.pin === 'pin-ok-123456' && dec.body.token === T, 'revisão: decisão enviada com link, PIN e motivo');
  check((await text()).includes('Solicitação recusada') && !(await text()).includes('Maria'), 'revisão: após decidir não mantém dados na tela');
  check(errs.filter((e) => !/status of 401/.test(e)).length === 0, 'revisão: sem erros no console ' + errs.join('|'));
  await ctx.close();
}

try {
  await runReview();
  await runReview('mobile', { width: 390, height: 844 });
  await run('desktop', { width: 1280, height: 900 });
  await run('mobile', { width: 390, height: 844 });
} finally {
  await browser.close();
  stop();
}
console.log(`\n${failures === 0 ? 'TODOS OS CHECKS PASSARAM' : failures + ' CHECK(S) FALHARAM'}. Capturas em ${SHOTS}`);
process.exit(failures === 0 ? 0 : 1);
