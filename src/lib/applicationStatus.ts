import { postJson } from './api';

export type CandidateStatus =
  | { status: 'pending_review' }
  | { status: 'approved'; groupUrl: string | null }
  | { status: 'rejected'; reasons: Array<{ code: number; text: string }> };

/** O candidato consulta a PRÓPRIA solicitação (id + token que só ele recebeu). */
export const fetchApplicationStatus = (applicationId: string, statusToken: string) =>
  postJson<CandidateStatus>('/api/applications/status', { applicationId, statusToken }, 15_000);

/** Só abre links https (o link do grupo vem do servidor, mas nunca confiamos em esquemas como javascript:). */
export const isSafeHttpsUrl = (u: string | null | undefined): u is string => {
  try { return !!u && new URL(u).protocol === 'https:'; } catch { return false; }
};
