import type { CreateApplicationInput } from '../../shared/schema';
import { birthIso } from './validation';
import type { FileSlot, FormData } from './state';

/** Converte o estado do formulário no payload esperado pela API (mesmo schema do servidor). */
export function toCreateInput(d: FormData): CreateApplicationInput {
  const slots: Array<['id_document' | 'photo_front' | 'photo_left' | 'photo_right', FileSlot | null]> = [
    ['id_document', d.doc],
    ['photo_front', d.photoFront],
    ['photo_left', d.photoLeft],
    ['photo_right', d.photoRight],
  ];
  return {
    fullName: d.fullName,
    ageInformed: Number(d.ageInformed),
    state: d.state as CreateApplicationInput['state'],
    city: d.city,
    religion: d.religion,
    phone: d.phone,
    phoneConfirm: d.phoneConfirm,
    docType: d.docType,
    birthDate: birthIso(d) ?? '',
    church: d.church || undefined,
    favoriteVerse: d.favoriteVerse || undefined,
    favoritePraise: d.favoritePraise || undefined,
    ministries: d.ministries as CreateApplicationInput['ministries'],
    consent: d.consent as true,
    website: d.website,
    files: slots.flatMap(([kind, s]) => (s ? [{ kind, mime: s.mime, size: s.file.size }] : [])),
  };
}

export function toFileMap(d: FormData): Partial<Record<'id_document' | 'photo_front' | 'photo_left' | 'photo_right', File>> {
  return {
    ...(d.doc ? { id_document: d.doc.file } : {}),
    ...(d.photoFront ? { photo_front: d.photoFront.file } : {}),
    ...(d.photoLeft ? { photo_left: d.photoLeft.file } : {}),
    ...(d.photoRight ? { photo_right: d.photoRight.file } : {}),
  };
}
