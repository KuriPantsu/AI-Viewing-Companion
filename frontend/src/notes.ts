import { requestJSON, type AnswerRequest, type Evidence, type MemoryRecord, type Summary } from './api';

type Source = Pick<AnswerRequest, 'video_id' | 'source_version'>;
type Snapshot<T> = { records: T[]; next_update_at: number | null };
type Processed<T> = Snapshot<T> & { imported: boolean; processed_until: number; remaining: number };
export interface Note { label: string; text: string; at: number; evidence?: Evidence[] }

export async function readNotes(source: Source, method: AnswerRequest['method'], cutoff: number, signal: AbortSignal) {
  const query = new URLSearchParams({
    video_id: source.video_id, source_version: source.source_version, cutoff_seconds: String(cutoff),
  });
  if (method === 'B') {
    const data = await requestJSON<Processed<Summary>>(`/api/summaries?${query}`, { signal });
    return {
      notes: data.records.map(row => ({ label: '摘要', text: row.text, at: row.end })),
      next: data.next_update_at, coverage: data.imported ? data.processed_until : null, remaining: data.remaining,
    };
  }
  const labels = { fact: '已知', hypothesis: '推测', unknown: '未知' };
  if (method === 'C') {
    const data = await requestJSON<Processed<MemoryRecord>>(`/api/events?${query}`, { signal });
    return {
      notes: data.records.map(row => ({ label: `${labels[row.status]} · v${row.revision}`, text: row.claim, at: row.available_at, evidence: row.evidence })),
      next: data.next_update_at, coverage: data.imported ? data.processed_until : null, remaining: data.remaining,
    };
  }
  const data = await requestJSON<Snapshot<MemoryRecord>>(`/api/memory?${query}`, { signal });
  return {
    notes: data.records.map(row => ({ label: labels[row.status], text: row.claim, at: row.available_at })),
    next: data.next_update_at, coverage: null, remaining: 0,
  };
}
