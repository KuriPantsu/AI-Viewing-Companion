"""Preview a six-case suite, or add --run to generate its comments with DeepSeek."""
import argparse
import asyncio
import json
from datetime import datetime, timezone

from backend.comments import KEYS_CUE_CLIP, render_comment
from backend.config import ROOT, settings
from backend.deepseek import DeepSeek, ProviderError
from backend.models import Clip, ClipPacket, CommentRequest
from backend.roles import DEFAULT_ROLE, read_card
from backend.store import Store


def cases():
    demo = ClipPacket.model_validate_json((ROOT / "data/demo/clips.json").read_text(encoding="utf-8"))
    reveal = next(clip for clip in demo.clips if clip.clip_id == KEYS_CUE_CLIP)
    yield "钥匙揭晓", reveal, "乙承认拿钥匙开门。甲路过桌边。片段中没有人指责别人。"

    # The two sports cases share their opening. Only the second has a decision.
    question = "解说：这球进了吗？"
    shot = "镜头定格在球贴着门线的一帧，记分牌上是零比零。"
    samples = [
        ("球赛·等待判定", question, shot,
         "是否进球仍悬而未决。解说是在问，没有宣布结果。"),
        ("球赛·判定公布", question + "\n裁判：进球有效。", shot + "随后记分牌变成一比零。",
         "判定来自裁判，记分牌已更新。可以庆祝进球，比赛胜负仍未知。"),
        ("对白·转述消息", "小岚：阿远说，周五店里可能会关门。", "",
         "关门是转述中的可能性。没有人宣布停业，也没有交代原因。"),
        ("日常·无对白长镜头", "", "一滴雨沿着公交站牌慢慢滑到下沿，停了一下才落下来。",
         "可以回应水滴的节奏或自己的感受。画面没有交代等车的人或任何剧情转折。"),
        ("演示·纸桥承重", "", "一张纸平铺在两块木头之间，放到第三枚硬币时纸塌下了。同一张纸折成手风琴状后重新架好，三枚硬币都稳稳停在上面。",
         "可以回应纸折叠前后的承重表现。片段只试到三枚，没有测出折纸的极限。"),
    ]
    yield from sample_clips(samples)


def holdout_cases():
    call = "主持人：下一位，阿澄。"
    pause = "听到自己的名字，阿澄伸手去掀舞台的侧幕，手停在了半空。"
    samples = [
        ("侧幕·停住", call, pause,
         "手停在半空。停下的原因和阿澄的心情都未知；陪看者自己跟着屏息是合理反应。"),
        ("侧幕·揭晓", call + "\n阿澄：等下，我袖扣挂住了。", pause + "特写里袖扣勾在帘布上。阿澄解开后走上台。",
         "话语和特写都交代了停住的原因。可以收回先前可能有的联想，不宜再断言阿澄胆怯或找借口。"),
        ("剪辑·两个镜头", "", "一只猫在窗台上打了个哈欠。镜头切到楼道，墙上那盏灯刚好熄灭。",
         "两个镜头相邻。看起来像猫一打哈欠就熄灯可以是个玩笑，猫控制灯或有人关灯都没有证据。"),
        ("对白·准时", "门外的人：刚到。\n屋里的人：你可真准时。", "",
         "只知道有人这样说。没有约定时间、钟面或说话的语调；夸奖、讽刺和迟到都不能直接认定。"),
        ("烘焙·回弹", "", "一只手把工作台上的面团按出一个坑。手移开后，小坑慢慢鼓回去了。",
         "可以借回弹的动作作联想或拟人。片中没有配方、烘焙师的想法或成品。"),
        ("通勤·愿望", "女孩：要是楼顶真有艘飞船，我就不用赶早班车了。", "一辆公交车从天桥下经过。女孩抬头望向楼顶。",
         "飞船是女孩设想的通勤方式。画面只拍到公交和抬头，不能当作发现了飞船或已经错过车。"),
    ]
    yield from sample_clips(samples)


def sample_clips(samples):
    for label, transcript, visual, rubric in samples:
        # Neutral metadata keeps the label and review criteria out of model input.
        clip = Clip(clip_id="clip-000-008", start_seconds=0, end_seconds=8,
                    transcript=transcript, visual_description=visual)
        yield label, clip, rubric


async def run(suite, clips):
    persona = read_card(ROOT / "roles" / f"{DEFAULT_ROLE}.md")
    provider = DeepSeek(Store(ROOT / "data/local/companion.sqlite3"))
    report_dir = ROOT / ".artifacts/stage4"
    report_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    report = report_dir / f"comment-{suite}-{stamp}.jsonl"
    print(report, flush=True)

    with report.open("x", encoding="utf-8") as output:
        for label, clip, rubric in clips:
            request = CommentRequest(video_id="pilot", source_version="1", cue_id=clip.clip_id,
                                     cutoff_seconds=clip.end_seconds, method="B")
            row = dict(case=label, clip=clip.model_dump(), review=rubric, model=settings().model, role=persona.name)
            try:
                result = await render_comment(request, clip, persona, provider)
            except ProviderError as exc:
                row["error"] = exc.message
                raise
            else:
                row["result"] = result
                print(f"{label}　{result['text']}", flush=True)
            finally:
                output.write(json.dumps(row, ensure_ascii=False) + "\n")
                output.flush()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--suite", choices=("pilot", "holdout"), default="pilot")
    parser.add_argument("--run", action="store_true", help="Generate one paid text comment for each case.")
    args = parser.parse_args()
    clips = holdout_cases() if args.suite == "holdout" else cases()
    if args.run:
        asyncio.run(run(args.suite, clips))
    else:
        for label, clip, rubric in clips:
            print(label, clip.transcript, clip.visual_description, rubric, sep="\n")
