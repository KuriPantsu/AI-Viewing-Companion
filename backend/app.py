from pathlib import Path

from fastapi import HTTPException, Query, Request
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from .config import ROOT, settings
from .comments import KEYS_CUE_CLIP, render_comment
from .characters import ViewID, ViewRequest, Watched
from .deepseek import DeepSeek
from .events import EventMemory
from .media_routes import media_router
from .models import RoleSelection, AnswerRequest, AnswerResponse, ClipPacket, CommentRequest, PrepareRequest
from .playback_notes import Edition, FilmID, PlaybackNotes, PlayingWindow
from .retrieval import SummaryService
from .roles import DEFAULT_ROLE, read_card, role_files, selected_persona
from .call_app import SpokenReply, voice_service, while_connected
from .viewing_call import ViewingCallRequest, viewing_reply
from .store import Store
from .story import STORY, answer_question, next_record_time, snapshot
from .vision_trial import TRIAL, VisionTrial


def create_app(db_path: Path | None = None, transport=None, *, roles_dir: Path = ROOT / "roles"):
    store = Store(db_path or ROOT / "data/local/companion.sqlite3")
    demo_packet = ClipPacket.model_validate_json((ROOT / "data/demo/clips.json").read_text())
    store.import_packet(demo_packet)
    comment_clip = next(clip for clip in demo_packet.clips if clip.clip_id == KEYS_CUE_CLIP)
    provider = DeepSeek(store, transport)
    vision = VisionTrial(ROOT / "data/local/vision" / TRIAL, provider)
    playback = PlaybackNotes(store.path.parent / "playback-notes", provider, store)
    service = SummaryService(store, provider)
    events = EventMemory(store, provider)
    app = voice_service(provider, roles_dir, title="AI Viewing Companion")
    app.include_router(media_router(store.path.parent, provider))
    app.state.store, app.state.provider = store, provider
    @app.get("/api/health")
    def health():
        return {"status": "ok", "mode": "mock+summary+events", "api_version": "0.2.0"}

    @app.get("/api/demo")
    def demo():
        return {**{key: STORY[key] for key in ("video_id", "source_version", "title", "duration_seconds")},
            "media_url": "/media/demo.mp4", "suggestions": ["是谁拿走了钥匙？", "钥匙在哪里？", "目前发生了什么？"],
            "comment_cue": {"id": comment_clip.clip_id, "at": comment_clip.end_seconds}}

    @app.get("/api/roles")
    def roles(response: Response):
        response.headers["Cache-Control"] = "no-store"
        cards, errors = [], []
        for name, path in role_files(roles_dir).items():
            try:
                cards.append(read_card(path))
            except (OSError, ValueError):
                errors.append(f"{name}.md 无法读取，请检查文件内容和 UTF-8 编码。")
        names = [card.name for card in cards]
        default = DEFAULT_ROLE if DEFAULT_ROLE in names else next(iter(names), None)
        return {"cards": cards, "default": default, "errors": errors}

    def validate_cutoff(video_id, version, cutoff):
        info = store.video(video_id, version)
        if info and cutoff > info["duration"] + 0.01:
            raise HTTPException(422, "播放时间超过视频长度")

    @app.get("/api/memory")
    def memory(video_id: str, source_version: str, cutoff_seconds: float = Query(ge=0, le=86400, allow_inf_nan=False)):
        validate_cutoff(video_id, source_version, cutoff_seconds)
        return {"cutoff_seconds": cutoff_seconds, "records": snapshot(video_id, source_version, cutoff_seconds),
                "next_update_at": next_record_time(video_id, source_version, cutoff_seconds)}

    @app.post("/api/clips/import")
    async def import_clips(request: Request):
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > 2 * 1024 * 1024:
                raise HTTPException(413, "资料文件最大为 2 MiB")
        try:
            packet = ClipPacket.model_validate_json(bytes(body))
        except ValueError:
            raise HTTPException(422, "片段资料格式无效，请按 docs/INTEGRATION_CONTRACT.md 检查。") from None
        if packet.video_id == STORY["video_id"]:
            raise HTTPException(409, "示例视频 ID 已保留，请为自己的视频使用其他 ID。")
        try:
            store.import_packet(packet)
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from None
        return {"video_id": packet.video_id, "source_version": packet.source_version, "title": packet.title, "duration_seconds": packet.duration_seconds, "clips": len(packet.clips)}

    @app.post("/api/summaries/prepare")
    async def prepare(request: PrepareRequest):
        validate_cutoff(request.video_id, request.source_version, request.cutoff_seconds)
        return await service.prepare(request.video_id, request.source_version, request.cutoff_seconds)

    @app.get("/api/summaries")
    def summaries(video_id: str, source_version: str, cutoff_seconds: float = Query(ge=0, le=86400, allow_inf_nan=False)):
        validate_cutoff(video_id, source_version, cutoff_seconds)
        return store.summary_snapshot(video_id, source_version, cutoff_seconds, settings().model)

    @app.post("/api/comments")
    async def comment(request: CommentRequest):
        if (request.video_id, request.source_version, request.cue_id) != (
                demo_packet.video_id, demo_packet.source_version, comment_clip.clip_id):
            raise HTTPException(404, "当前视频没有这个评论节点。")
        validate_cutoff(request.video_id, request.source_version, request.cutoff_seconds)
        if request.cutoff_seconds < comment_clip.end_seconds:
            raise HTTPException(409, "尚未播完这个片段。")
        persona = selected_persona(roles_dir, request.role) if request.role else None
        return await render_comment(request, comment_clip, persona, provider)

    @app.post("/api/answer", response_model=AnswerResponse)
    async def answer(request: AnswerRequest):
        validate_cutoff(request.video_id, request.source_version, request.cutoff_seconds)
        if request.role:
            request = request.model_copy(update={"role": None, "persona": selected_persona(roles_dir, request.role)})
        if request.persona:
            # Only standalone questions about the companion can bypass film retrieval.
            question = request.question.rstrip("？?。！!～~ ").strip()
            name = f"我叫{request.persona.name}。"
            appearance = request.persona.appearance
            if question in {"你是谁", "你是谁呀", "你叫什么", "你叫什么名字", "你叫什么名字呀"}:
                introduction = name
            elif question in {"你长什么样", "你长什么样子", "你是什么形象", "你长什么样啊"}:
                introduction = appearance or "我的外形还没设定。"
            elif question in {"介绍一下自己", "介绍一下你自己", "自我介绍一下"}:
                introduction = name + appearance
            else:
                introduction = None
            if introduction:
                return AnswerResponse(**request.response_fields(), answer=introduction, answerability="answerable",
                    emotion="idle", evidence=[], memory_record_ids=[], provider="persona", latency_ms=0)
        if request.method == "V":
            return await playback.answer(request)
        if request.video_id == TRIAL:
            return await vision.answer(request)
        if request.method == "C":
            return await events.answer(request)
        return answer_question(request) if request.method == "mock" else await service.answer(request)

    @app.post("/api/call/viewing-reply", response_model=AnswerResponse | SpokenReply)
    async def call_with_film(body: ViewingCallRequest, request: Request):
        playback_request = body.playback
        validate_cutoff(playback_request.video_id, playback_request.source_version, playback_request.cutoff_seconds)
        persona = playback_request.persona or selected_persona(roles_dir, playback_request.role or RoleSelection(name=DEFAULT_ROLE))
        return await while_connected(request, viewing_reply(body, provider, persona, answer))

    @app.get("/api/playback/notes")
    def playback_notes(video_id: FilmID, source_version: Edition,
                       cutoff_seconds: float = Query(ge=0, le=86400, allow_inf_nan=False), view_id: ViewID | None = None):
        return playback.snapshot(video_id, source_version, cutoff_seconds, view_id)

    @app.post("/api/playback/view")
    def open_view(req: ViewRequest):
        return playback.cast.register(req)

    @app.get("/api/playback/view/{view_id}/profiles")
    async def profiles(view_id: ViewID):
        return [p for p, _ in await playback.cast.profiles(playback.cast.view(view_id))]

    @app.post("/api/playback/watched")
    def watched(req: Watched):
        playback.cast.watched(req)
        return {"saved": True}

    @app.post("/api/playback/window")
    async def process_window(window: PlayingWindow):
        return await playback.prepare(window)

    @app.post(f"/api/screenings/{TRIAL}/start")
    async def start_vision():
        vision.start()
        return {"accepted": True}

    @app.get(f"/api/screenings/{TRIAL}/notes")
    def vision_notes(cutoff_seconds: float = Query(ge=0, le=90.1, allow_inf_nan=False)):
        return vision.snapshot(cutoff_seconds)

    @app.get("/api/events")
    def event_records(video_id: str, source_version: str, cutoff_seconds: float = Query(ge=0, le=86400, allow_inf_nan=False),
                      event_id: str | None = None):
        validate_cutoff(video_id, source_version, cutoff_seconds)
        return events.snapshot(video_id, source_version, cutoff_seconds, event_id)

    @app.post("/api/events/prepare")
    async def prepare_events(request: PrepareRequest):
        validate_cutoff(request.video_id, request.source_version, request.cutoff_seconds)
        return await events.prepare(request.video_id, request.source_version, request.cutoff_seconds)

    @app.get("/api/usage")
    def usage():
        return store.usage_report()

    @app.get("/media/demo.mp4")
    def demo_media():
        path = ROOT / "data/demo/demo.mp4"
        if not path.exists():
            raise HTTPException(503, "请先运行 python3 scripts/generate_demo.py")
        return FileResponse(path, media_type="video/mp4")

    screenings = ROOT / "data/local/screenings"
    if screenings.is_dir():
        app.mount("/screenings", StaticFiles(directory=screenings), name="screenings")
    if (ROOT / "dist").is_dir():
        app.mount("/", StaticFiles(directory=ROOT / "dist", html=True), name="frontend")
    return app


app = create_app()
