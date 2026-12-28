// Conteúdo extraído do PDF de referência ("the chosen (1).pdf"). Textos originais, sem alteração.

export const REJECTION_REASONS = [
  { code: 1, text: 'Os documentos apresentados não são autênticos ou não condizem com a sua identidade.' },
  { code: 2, text: 'A foto enviada não apresenta a nitidez ou a qualidade necessária.' },
  { code: 3, text: 'Identificamos que, aparentemente, você não é a mesma pessoa que consta no documento.' },
  { code: 4, text: 'Sua idade não atende à faixa etária exigida para ingressar no grupo.' },
  { code: 5, text: 'Identificamos indícios de fraude ou atividade suspeita em seu cadastro.' },
  { code: 6, text: 'A data de nascimento informada não condiz com os documentos apresentados.' },
  { code: 7, text: 'O formulário foi preenchido de forma incompleta ou contém informações inconsistentes.' },
  { code: 8, text: 'O documento enviado está ilegível, cortado ou com dados encobertos.' },
  { code: 9, text: 'Já existe uma solicitação anterior ou um cadastro ativo vinculado aos seus dados.' },
  { code: 10, text: 'O perfil informado não atende aos critérios e às diretrizes estabelecidos para o grupo.' },
] as const;

export const REJECTION_CODES = REJECTION_REASONS.map((r) => r.code);

export const UF_LIST = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA',
  'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
] as const;

// Sugestões do campo "Religião" (Selecione ou digite).
export const RELIGION_SUGGESTIONS = ['Assembleiano(a)', 'Evangélico(a)', 'Cristão', 'Pentecostal'] as const;

export const MINISTRIES = [
  'Louvor', 'Intercessão', 'Ensino', 'Evangelismo',
  'Recepção', 'Mídia', 'Outro', 'Ainda não participo de nenhum',
] as const;

export const DOC_TYPES = ['rg', 'student_card', 'camera'] as const;
export type DocType = (typeof DOC_TYPES)[number];
export const DOC_TYPE_LABELS: Record<DocType, string> = {
  rg: 'Documento de identidade (RG)',
  student_card: 'Carteira de estudante',
  camera: 'Tirar foto agora (Câmera)',
};

export const FILE_KINDS = ['id_document', 'photo_front', 'photo_left', 'photo_right'] as const;
export type FileKind = (typeof FILE_KINDS)[number];
export const FILE_KIND_LABELS: Record<FileKind, string> = {
  id_document: 'Documento',
  photo_front: 'Fotografia frontal',
  photo_left: 'Perfil esquerdo',
  photo_right: 'Perfil direito',
};

export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const DOC_MIMES = ['image/jpeg', 'image/png', 'application/pdf'] as const;
export const PHOTO_MIMES = ['image/jpeg', 'image/png'] as const;

export const MIN_AGE = 5;
export const MAX_AGE = 120;
