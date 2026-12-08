"""The keys demo's authored reaction point, backed by its original timed clip."""
from typing import Literal

from pydantic import Field, ValidationError

from .deepseek import ProviderError
from .models import Contract

KEYS_CUE_CLIP = "clip-037-040"
COMMENT_PROMPT = """你在和观众一起看视频。观众没有提问，刚看完的片段在 clip 里。
挑一句听到的话或一个看得见的细节，顺着这一刻的节奏，用角色自己的口吻随口接一句。可以有感受、比喻或笑点；平静的镜头也可以轻轻应一句。
片中的事实只取自给出的对白和画面。分清是谁说的、谁做的，以及这件事是亲眼可见、有人转述，还是仍在猜。揭晓的可以说准，未揭晓的就保留悬念。
说出口前核对整句话，包括玩笑里暗含的前提。人物的心思、前情、因果、后续结果和观众的想法都需要出处；拿不准就把话落回眼前的细节或你此刻的感受。
只说一句能自然念出来的中文，通常十到三十个字。不报幕、不追问，不向观众解释这套规则。
输出 JSON {"text":"一句台词","emotion":"idle或happy或surprised或doubtful或sad"}。"""


class Reaction(Contract):
    text: str = Field(min_length=1, max_length=100)
    emotion: Literal["idle", "happy", "surprised", "doubtful", "sad"]


async def render_comment(request, clip, persona, provider):
    usage_ids = []
    if request.method == "mock":
        line = Reaction(text="甲就路过一下，差点把这口锅背走了。", emotion="surprised")
    else:
        result, usage = await provider.json_completion("comment", COMMENT_PROMPT,
            {"cutoff_seconds": request.cutoff_seconds, "clip": clip.model_dump()}, persona=persona)
        try:
            line = Reaction.model_validate(result)
        except ValidationError:
            raise ProviderError("主动评论格式无效，已跳过这次发言。") from None
        usage_ids.append(usage)
    return dict(cue_id=clip.clip_id, available_at=clip.end_seconds, **line.model_dump(),
                provider="mock" if request.method == "mock" else "deepseek", usage_ids=usage_ids)
