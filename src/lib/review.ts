import { postJson } from './api';

export interface ReviewApplication {
  fullName: string; ageInformed: number; birthDate: string; state: string; city: string; religion: string;
  phone: string; docType: string; church: string | null; favoriteVerse: string | null;
  favoritePraise: string | null; ministries: string[]; submittedAt: string | null;
}
export interface PhoneInfo { type: 'mobile' | 'fixed' | 'unknown'; ddd: string | null; international: string | null }
export interface PreviousApplication {
  submittedAt: string | null;
  status: 'pending_upload' | 'pending_review' | 'approved' | 'rejected';
  decidedAt: string | null;
}
export interface PhoneDuplicates { total: number; approved: number; rejected: number; pending: number; previous: PreviousApplication[] }
export interface ReviewFile { kind: string; mime: string; size: number; url: string }
export interface Reason { code: number; text: string }

export interface OpenReview {
  status: 'pending_review';
  protocol: string | null;
  code: string;
  application: ReviewApplication;
  phoneInfo: PhoneInfo;
  phoneDuplicates?: PhoneDuplicates;
  files: ReviewFile[];
  reasons: Reason[];
}
export type OpenResult = OpenReview | { status: 'approved' | 'rejected'; protocol?: string | null; rejectionCodes?: number[] };

/** `refresh`: só renova as URLs temporárias; o servidor reconfere link + PIN como em qualquer abertura. */
export const openReview = (token: string, pin: string, refresh = false) =>
  postJson<OpenResult>('/api/review/open', refresh ? { token, pin, refresh: true } : { token, pin });

export const decideReview = (token: string, pin: string, decision: 'approved' | 'rejected', codes: number[]) =>
  postJson<{ status: 'approved' | 'rejected'; alreadyDecided?: boolean }>('/api/review/decide', { token, pin, decision, codes });
