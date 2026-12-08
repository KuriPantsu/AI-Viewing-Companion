"""Evidence guidance shared by viewing modes that use machine-transcribed dialogue."""

DIALOGUE_GUIDE = """原声转写是机器对音频的识别结果。你收到的是文本，没有听到音频。自动转写可能错听短词、称呼和专名，字幕也可能意译、漏字或被 OCR 读错。
按时间对照两份文字，分段边界可以不同。先看两者表达的意思是否一致。若有实质分歧，比较各读法能否解释前后句、称呼对象、问答衔接和已知情境。画面中的同一行字幕与它的 OCR 是同一来源。
上下文明显支持某一读法时，采用它来转述意思，转写和字幕都可能更可信。线索不足时保留共同能确定的意思；若争议会改变问题的答案，说明哪里不确定。译文和上下文推断不能用来还原未经证实的逐字原话。
普通剧情回顾直接讲发生了什么。观众追问用词、字幕或听写差异时，再区分两份文字和推断依据。"""


def clip_prompt(prompt, video_id):
    # The player's automatic dialogue packets use the asr- namespace.
    return prompt + "\n" + DIALOGUE_GUIDE if video_id.startswith("asr-") else prompt
