import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { DocType } from '../../shared/constants';
import type { SniffedMime } from '../../shared/sniff';

/** Arquivo já validado (tipo real detectado pelo conteúdo, não pela extensão). */
export interface FileSlot {
  file: File;
  mime: SniffedMime;
}

export interface FormData {
  // Etapa 1
  fullName: string;
  ageInformed: string;
  state: string;
  city: string;
  religion: string;
  /** Campo-isca anti-robô (invisível para pessoas). */
  website: string;
  // Etapa 2
  phone: string;
  phoneConfirm: string;
  // Etapa 3
  docType: DocType;
  doc: FileSlot | null;
  // Etapa 4
  photoFront: FileSlot | null;
  photoLeft: FileSlot | null;
  photoRight: FileSlot | null;
  // Etapa 5
  birthDay: string;
  birthMonth: string;
  birthYear: string;
  // Etapa 6
  church: string;
  favoriteVerse: string;
  favoritePraise: string;
  ministries: string[];
  // Etapa 7
  consent: boolean;
}

export const INITIAL_DATA: FormData = {
  fullName: '', ageInformed: '', state: '', city: '', religion: '', website: '',
  phone: '', phoneConfirm: '',
  docType: 'rg', doc: null,
  photoFront: null, photoLeft: null, photoRight: null,
  birthDay: '', birthMonth: '', birthYear: '',
  church: '', favoriteVerse: '', favoritePraise: '', ministries: [],
  consent: false,
};

interface FormContextValue {
  data: FormData;
  update: (patch: Partial<FormData>) => void;
  /** Maior etapa já concluída (validada). Impede pular etapas pela URL. */
  reached: number;
  markReached: (step: number) => void;
  submitted: boolean;
  /** Identificação da própria solicitação para consultar o status (tela de espera). Só em memória. */
  applicationId: string | null;
  statusToken: string | null;
  markSubmitted: (applicationId: string, statusToken: string) => void;
}

const FormContext = createContext<FormContextValue | null>(null);

// Dados sensíveis (documentos, fotos) ficam SOMENTE em memória: sem localStorage/sessionStorage.
export function FormProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<FormData>(INITIAL_DATA);
  const [reached, setReached] = useState(0);
  const [submitted, setSubmitted] = useState(false);
  const [applicationId, setApplicationId] = useState<string | null>(null);
  const [statusToken, setStatusToken] = useState<string | null>(null);

  const update = useCallback((patch: Partial<FormData>) => setData((d) => ({ ...d, ...patch })), []);
  const markReached = useCallback((step: number) => setReached((r) => Math.max(r, step)), []);
  const markSubmitted = useCallback((id: string, token: string) => {
    setApplicationId(id);
    setStatusToken(token);
    setSubmitted(true);
  }, []);

  const value = useMemo(
    () => ({ data, update, reached, markReached, submitted, applicationId, statusToken, markSubmitted }),
    [data, update, reached, markReached, submitted, applicationId, statusToken, markSubmitted],
  );
  return <FormContext.Provider value={value}>{children}</FormContext.Provider>;
}

export function useFormState(): FormContextValue {
  const ctx = useContext(FormContext);
  if (!ctx) throw new Error('useFormState fora do FormProvider');
  return ctx;
}
