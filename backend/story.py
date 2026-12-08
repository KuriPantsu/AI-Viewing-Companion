"""Deterministic fixture adapter. No LLM, retrieval index, or real video analysis."""
import json
import re
import time
from pathlib import Path

from .models import AnswerRequest, AnswerResponse, EventRecord

DATA = Path(__file__).resolve().parents[1] / "data" / "demo" / "story.json"
STORY = json.loads(DATA.read_text(encoding="utf-8"))
RECORDS = tuple(EventRecord.model_validate(item) for item in STORY["records"])


def next_record_time(video_id: str, source_version: str, cutoff: float) -> float | None:
    return min((item.available_at for item in RECORDS
                if item.video_id == video_id and item.source_version == source_version
                and item.available_at > cutoff), default=None)


def snapshot(video_id: str, source_version: str, cutoff: float) -> list[EventRecord]:
    """Filter first, then select revisions; latest full-film version is never reused."""
    latest: dict[str, EventRecord] = {}
    for item in RECORDS:
        if (item.video_id, item.source_version) != (video_id, source_version):
            continue
        if item.available_at > cutoff:
            continue
        previous = latest.get(item.event_id)
        if previous is None or (item.available_at, item.revision) > (previous.available_at, previous.revision):
            latest[item.event_id] = item
    return sorted(latest.values(), key=lambda item: (item.available_at, item.record_id))


def answer_question(request: AnswerRequest) -> AnswerResponse:
    start = time.perf_counter()
    records = snapshot(request.video_id, request.source_version, request.cutoff_seconds)
    evidence = []
    used: list[str] = []
    emotion = "doubtful"
    q = request.question.lower()
    is_demo = (request.video_id, request.source_version) == (STORY["video_id"], STORY["source_version"])
    if not is_demo:
        text = "这段本地视频还没有剧情分析结果。目前可以播放和同步时间，暂时不能回答它的剧情。你也可以切回示例短片体验问答。"
        status = "unprocessed"
    else:
        location = bool(re.search(r"(钥匙|key).*(哪里|哪儿|位置|where)|where.*key", q))
        taker = bool(re.search(r"谁|拿走|是甲|是乙|who|took|take|确定", q))
        recap = bool(re.search(r"发生|回顾|线索|目前|知道|summary|happened|so far", q))
        if not (location or taker or recap):
            text = "当前是固定剧情的模拟问答，只支持钥匙的位置、谁拿走钥匙和剧情回顾。可以点下方示例问题试试。"
            status = "unsupported"
        else:
            selected = records if recap and not (location or taker) else [
                item for item in records if item.event_id == ("key-location" if location else "key-taker")
            ]
            if not selected:
                text = "看到这里，还没有足够线索判断。我们再看一会儿吧。"
                status = "unknown"
            else:
                status = "uncertain" if any(item.status == "hypothesis" for item in selected) else "answerable"
                text = " ".join(item.claim for item in selected)
                unique = {ev.evidence_id: ev for item in selected for ev in item.evidence}
                evidence = list(unique.values())
                used = [item.record_id for item in selected]
                emotion = "doubtful" if status == "uncertain" else "happy"
    return AnswerResponse(
        **request.response_fields(), answer=text, answerability=status,
        emotion=emotion, evidence=evidence, memory_record_ids=used,
        latency_ms=round((time.perf_counter() - start) * 1000, 3),
    )
