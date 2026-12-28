import type { PhoneDuplicates } from './review';

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '—';
  const f = (v: number) => v.toFixed(1).replace('.', ',').replace(/,0$/, '');
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${f(n / 1024)} KB`;
  return `${f(n / (1024 * 1024))} MB`;
}

export function formatMime(mime: string): string {
  return ({ 'image/jpeg': 'JPG', 'image/png': 'PNG', 'application/pdf': 'PDF' } as Record<string, string>)[mime] ?? mime;
}

/** "5 min", "2 h 10 min", "3 d 4 h". Sempre arredonda para baixo. */
export function formatDuration(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 1) return 'menos de 1 min';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h${min % 60 ? ` ${min % 60} min` : ''}`;
  const d = Math.floor(h / 24);
  return `${d} d${h % 24 ? ` ${h % 24} h` : ''}`;
}

/** O candidato é avisado de 10 a 15 minutos de espera (tela de espera do PDF). */
export const WAIT_TARGET_MS = 15 * 60_000;

export const STATUS_LABEL: Record<PhoneDuplicates['previous'][number]['status'], string> = {
  pending_upload: 'Incompleta',
  pending_review: 'Em análise',
  approved: 'Aprovada',
  rejected: 'Recusada',
};

/**
 * Orientação por motivo de recusa (código do PDF). É só uma dica do que conferir:
 * nada é selecionado automaticamente e nenhuma decisão é tomada pelo sistema.
 */
export const REASON_HINTS: Record<number, string> = {
  1: 'Confira se o documento parece autêntico e se o nome confere com o informado.',
  2: 'Fotos desfocadas, escuras ou sem o rosto nítido.',
  3: 'Compare o rosto do documento com as três fotografias.',
  4: 'Idade fora da faixa exigida para o grupo.',
  5: 'Sinais de fraude: imagens de tela, montagens ou dados incoerentes.',
  6: 'A data de nascimento do documento deve coincidir com a informada.',
  7: 'Campos incompletos ou informações que se contradizem.',
  8: 'Documento ilegível, cortado ou com dados cobertos.',
  9: 'Já existe outra candidatura com os mesmos dados (veja os alertas no topo).',
  10: 'Perfil fora dos critérios e diretrizes do grupo.',
};

/** Motivos que um ALERTA aponta como ponto de atenção (apenas destaque; nunca marca a caixa). */
export function alertedReasons(opts: { ageDiverges: boolean; duplicates: number }): Record<number, string> {
  const out: Record<number, string> = {};
  if (opts.ageDiverges) {
    out[6] = 'Alerta: a idade informada difere da calculada pela data de nascimento.';
    out[7] = 'Alerta: a idade informada difere da calculada pela data de nascimento.';
  }
  if (opts.duplicates > 0) out[9] = 'Alerta: este telefone consta em outra candidatura.';
  return out;
}
