import { DOC_MIMES, MAX_FILE_BYTES, PHOTO_MIMES } from '../../shared/constants';
import { sniffMime } from '../../shared/sniff';
import type { FileSlot } from './state';

export type FileCheck = { ok: true; slot: FileSlot } | { ok: false; error: string };

/**
 * Valida o arquivo pelo CONTEÚDO (assinatura), tamanho e tipos permitidos.
 * `allowPdf` só vale para o documento enviado por arquivo (não para foto/câmera).
 */
export async function checkFile(file: File, allowPdf: boolean): Promise<FileCheck> {
  if (file.size === 0) return { ok: false, error: 'O arquivo está vazio.' };
  if (file.size > MAX_FILE_BYTES) return { ok: false, error: 'O arquivo é maior que 8 MB.' };

  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const mime = sniffMime(head);
  const allowed: readonly string[] = allowPdf ? DOC_MIMES : PHOTO_MIMES;
  if (!mime || !allowed.includes(mime)) {
    return {
      ok: false,
      error: allowPdf ? 'Formato não aceito. Use JPG, PNG ou PDF.' : 'Formato não aceito. Use JPG ou PNG.',
    };
  }
  return { ok: true, slot: { file, mime } };
}
