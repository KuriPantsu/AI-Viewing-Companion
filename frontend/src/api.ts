export interface Evidence { evidence_id: string; start_seconds: number; end_seconds: number; text: string; origin?: string }
export interface MemoryRecord { record_id: string; event_id: string; revision: number; available_at: number; claim: string; status: 'fact' | 'hypothesis' | 'unknown'; evidence: Evidence[] }
export interface Demo { video_id: string; source_version: string; title: string; media_url: string; duration_seconds: number; suggestions: string[]; comment_cue?: {id: string; at: number} }
export interface SceneComment { cue_id: string; available_at: number; text: string; emotion: string }
export type Method = 'mock' | 'B' | 'C' | 'V';
export interface CompanionPersona { name: string; appearance: string; personality: string; style: string }
export interface RoleSelection { name: string; overrides: Partial<CompanionPersona> }
export interface AnswerRequest { request_id: string; video_id: string; source_version: string; cutoff_seconds: number; timeline_revision: number; question: string; method: Method; persona?: CompanionPersona; role?: RoleSelection }
export interface AnswerResponse extends Omit<AnswerRequest, 'question' | 'persona' | 'role'> {
  answer: string; answerability: 'answerable' | 'uncertain' | 'unknown' | 'unprocessed' | 'unsupported';
  evidence: Evidence[]; emotion: string; memory_record_ids: string[]; latency_ms: number;
  processed_until?: number; provider?: string; model?: string; retrieved_chars?: number;
}

export interface ServiceStatus { api_key_configured: boolean; api_key_from_env?: boolean; model: string; ffmpeg_available: boolean; daily_call_limit: number }
export interface Summary { clip_id: string; start: number; end: number; text: string }

export class ResponseError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function responseError(response: Response): Promise<ResponseError> {
  let message = `服务请求失败（${response.status}）。`;
  try { const data = await response.json(); if (typeof data.detail === 'string') message = data.detail; } catch { /* non-JSON error */ }
  return new ResponseError(response.status, message);
}

export async function requestJSON<T>(url: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(url, options);
  if (!response.ok) throw await responseError(response);
  return response.json() as Promise<T>;
}

export function ask(request: AnswerRequest, signal: AbortSignal): Promise<AnswerResponse> {
  return requestJSON('/api/answer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal });
}
