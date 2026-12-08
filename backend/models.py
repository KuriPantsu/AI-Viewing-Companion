from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, str_strip_whitespace=True)


class Evidence(Contract):
    evidence_id: str
    start_seconds: float = Field(ge=0)
    end_seconds: float = Field(ge=0)
    text: str
    origin: str | None = None

    @model_validator(mode="after")
    def ordered(self):
        if self.end_seconds < self.start_seconds:
            raise ValueError("Evidence interval must be ordered")
        return self


class EventRecord(Contract):
    record_id: str
    event_id: str
    video_id: str
    source_version: str
    revision: int = Field(ge=1)
    supersedes_id: str | None = None
    entities: list[str]
    claim: str
    available_at: float = Field(ge=0)
    status: Literal["fact", "hypothesis", "unknown"]
    evidence: list[Evidence]

    @model_validator(mode="after")
    def supported_at_availability(self):
        if any(item.end_seconds > self.available_at for item in self.evidence):
            raise ValueError("Availability must cover all supporting evidence")
        return self


class CompanionPersona(Contract):
    name: str = Field(min_length=1, max_length=32)
    appearance: str = Field(default="", max_length=600)
    personality: str = Field(default="", max_length=1000)
    style: str = Field(default="", max_length=1000)


class RoleSelection(Contract):
    name: str = Field(min_length=1, max_length=255)
    overrides: dict[Literal["name", "appearance", "personality", "style"], str] = Field(default_factory=dict)

    @model_validator(mode="after")
    def valid_edits(self):
        # The same edit limits apply to browser overrides and legacy inline cards.
        CompanionPersona.model_validate({"name": "_", **self.overrides})
        return self


class AnswerRequest(Contract):
    request_id: str = Field(min_length=1, max_length=80)
    video_id: str = Field(min_length=1, max_length=200)
    source_version: str = Field(min_length=1, max_length=80)
    cutoff_seconds: float = Field(ge=0, le=86400)
    timeline_revision: int = Field(ge=0)
    question: str = Field(min_length=1, max_length=1000)
    speech_start_seconds: float | None = Field(default=None, ge=0, le=86400)
    method: Literal["mock", "B", "C", "V"] = "mock"
    persona: CompanionPersona | None = None
    role: RoleSelection | None = None
    view_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")

    @model_validator(mode="after")
    def one_persona_source(self):
        if self.speech_start_seconds is not None and self.speech_start_seconds > self.cutoff_seconds:
            raise ValueError("开口时间不能晚于取证截止时间")
        if self.role and self.persona:
            raise ValueError("只选择一种人设来源")
        return self

    def question_context(self):
        context = {"question": self.question, "cutoff_seconds": self.cutoff_seconds}
        if self.speech_start_seconds is not None:
            context["speech_start_seconds"] = self.speech_start_seconds
            context["time_guidance"] = "开口时刻定位用户所指的那一幕；可结合截至转写完成时已经播完的材料回答。"
        return context

    def response_fields(self):
        return self.model_dump(exclude={"question", "persona", "role", "view_id", "speech_start_seconds"})


class AnswerResponse(Contract):
    request_id: str
    video_id: str
    source_version: str
    cutoff_seconds: float
    timeline_revision: int
    method: Literal["mock", "B", "C", "V"] = "mock"
    answer: str
    answerability: Literal["answerable", "uncertain", "unknown", "unprocessed", "unsupported"]
    emotion: Literal["idle", "thinking", "happy", "surprised", "doubtful", "sad"]
    evidence: list[Evidence]
    memory_record_ids: list[str]
    latency_ms: float
    processed_until: float | None = None
    provider: str = "mock"
    model: str | None = None
    usage_ids: list[str] = Field(default_factory=list)
    retrieved_chars: int = 0
    reread_chars: int = 0


class Clip(Contract):
    clip_id: str = Field(min_length=1, max_length=120)
    start_seconds: float = Field(ge=0)
    end_seconds: float = Field(gt=0)
    transcript: str = Field(default="", max_length=8000)
    visual_description: str = Field(default="", max_length=8000)

    @model_validator(mode="after")
    def valid_clip(self):
        if self.end_seconds <= self.start_seconds or self.end_seconds - self.start_seconds > 120:
            raise ValueError("片段必须为 0–120 秒长度")
        if not (self.transcript or self.visual_description):
            raise ValueError("片段必须提供对白或画面描述")
        return self


class ClipPacket(Contract):
    video_id: str = Field(min_length=1, max_length=200)
    source_version: str = Field(min_length=1, max_length=80)
    title: str = Field(min_length=1, max_length=200)
    duration_seconds: float = Field(gt=0, le=86400)
    clips: list[Clip] = Field(min_length=1, max_length=300)

    @model_validator(mode="after")
    def valid_packet(self):
        ordered = sorted(self.clips, key=lambda clip: clip.start_seconds)
        if len({c.clip_id for c in ordered}) != len(ordered):
            raise ValueError("clip_id 不能重复")
        previous_end = 0.0
        for clip in ordered:
            if abs(clip.start_seconds - previous_end) > 0.001 or clip.end_seconds > self.duration_seconds:
                raise ValueError("片段需从 0 秒连续覆盖，不能重叠、留空或超过视频长度")
            previous_end = clip.end_seconds
        return self


class PrepareRequest(Contract):
    video_id: str = Field(min_length=1, max_length=200)
    source_version: str = Field(min_length=1, max_length=80)
    cutoff_seconds: float = Field(ge=0, le=86400)


class CommentRequest(PrepareRequest):
    cue_id: str = Field(min_length=1, max_length=120)
    method: Literal["mock", "B", "C"]
    role: RoleSelection | None = None


class SpeechRequest(Contract):
    text: str = Field(min_length=1, max_length=1800)
    voice_id: Literal["stella", "tide"] = "stella"
