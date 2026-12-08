"""Choose a spoken social reply or ask the same evidence-checked question as the player."""
from typing import Literal

from pydantic import Field, TypeAdapter, ValidationError

from .call_app import ConversationTurn, SpokenReply
from .deepseek import ProviderError
from .models import AnswerRequest, Contract


class ViewingCallRequest(Contract):
    playback: AnswerRequest
    notes_ready: bool = True
    history: list[ConversationTurn] = Field(default_factory=list, max_length=3)


class Chat(SpokenReply):
    action: Literal["chat"]


class Lookup(Contract):
    action: Literal["lookup"]
    question: str = Field(min_length=1, max_length=1000)


choice = TypeAdapter(Chat | Lookup)
PROMPT = """你和用户边看影片边打电话。根据当前发言、最近对话和角色卡，用 JSON 选择一种回复。
问候、闲聊或单纯分享心情，可以直接以角色口吻接话，返回 {"action":"chat","answer":"可朗读的一两句中文","emotion":"idle/happy/sad/doubtful/surprised 选一项"}。
如果回应需要知道片中人物、对白、动作、原因或刚才发生了什么，包括紧接上一轮剧情的代词追问，返回 {"action":"lookup","question":"给观影笔记的完整问题"}。
用最近对话还原指代，保留原问题和用户强调的时间，不添加对话里没有的剧情前提。看不出指谁时可以简短澄清。
资料在 lookup 后才提供。不要自行补全影片内容，也不要把自己的猜测当成事实。"""


async def viewing_reply(body, provider, persona, answer):
    playback = body.playback
    context = {**playback.question_context(), "history": [t.model_dump(exclude_none=True) for t in body.history],
               "persona": persona.model_dump()}
    data, _ = await provider.json_completion("call_reply", PROMPT, context)
    try:
        result = choice.validate_python(data)
    except ValidationError:
        raise ProviderError("通话回复格式有误，请再说一次。") from None
    if isinstance(result, Chat):
        return SpokenReply(answer=result.answer, emotion=result.emotion)
    if not body.notes_ready:
        return SpokenReply(answer="这段影片的资料还没准备好，等小记出来我们再看看。", emotion="doubtful")
    return await answer(playback.model_copy(update={"question": result.question, "role": None, "persona": persona}))
