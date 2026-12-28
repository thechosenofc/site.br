import { clean } from '../../shared/text';
import type { FormData } from './state';

/**
 * Linhas do cartão "Perfil pessoal" (etapa 7). Os campos da etapa 6 são voluntários (PDF, página 7):
 * o que o participante não respondeu simplesmente não aparece, sem texto adicional.
 */
export function profileLines(
  d: Pick<FormData, 'church' | 'favoriteVerse' | 'favoritePraise' | 'ministries'>,
): Array<[label: string, value: string]> {
  const lines: Array<[string, string]> = [];
  const add = (label: string, value: string) => {
    const v = clean(value);
    if (v) lines.push([label, v]);
  };
  add('Igreja', d.church);
  add('Versículo', d.favoriteVerse);
  add('Louvor', d.favoritePraise);
  if (d.ministries.length > 0) lines.push(['Ministério', d.ministries.join(', ')]);
  return lines;
}
