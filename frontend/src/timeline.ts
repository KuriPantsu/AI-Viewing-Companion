import type { AnswerRequest, AnswerResponse } from './api.ts';

export interface PlaybackView {
  video_id: string;
  source_version: string;
  timeline_revision: number;
  current_time: number;
}

/** A response is usable only in the source and playback branch that requested it. */
export function acceptsAnswer(request: AnswerRequest, response: AnswerResponse, view: PlaybackView, aborted: boolean): boolean {
  return !aborted
    && request.method === response.method
    && request.request_id === response.request_id
    && request.video_id === response.video_id && request.video_id === view.video_id
    && request.source_version === response.source_version && request.source_version === view.source_version
    && request.timeline_revision === response.timeline_revision && request.timeline_revision === view.timeline_revision
    && request.cutoff_seconds === response.cutoff_seconds
    && view.current_time >= request.cutoff_seconds;
}
