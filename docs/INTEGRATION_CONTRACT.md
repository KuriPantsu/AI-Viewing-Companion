# 视频处理与陪看端接口 · v0.2

更新于 2026-11-18。陪看端已实现以下接口，阶段 4 增加可选的人设字段。与 Chenglu 的身份、切片及时间定义仍待联调。

## 视频资料输入（已实现）

`POST /api/clips/import`，Content-Type 为 `application/json`：

```json
{
  "video_id": "my-original-film",
  "source_version": "1",
  "title": "我的原创片段",
  "duration_seconds": 20,
  "clips": [
    {
      "clip_id": "clip-000-010",
      "start_seconds": 0,
      "end_seconds": 10,
      "transcript": "人物甲：我把书放在桌上了。",
      "visual_description": "甲把书放在桌上，随后离开。"
    },
    {
      "clip_id": "clip-010-020",
      "start_seconds": 10,
      "end_seconds": 20,
      "transcript": "",
      "visual_description": "镜头停留在桌面，书仍在原处。"
    }
  ]
}
```

这个 JSON 是格式示例，并未绑定实际媒体。真实资料必须来自匹配的视频剪辑，不能输入参考答案、未来剧情标签或整片总结。所有时间均为距媒体起点的秒，可用小数；没有精确对白对齐时只能保留片段粒度。

约束由 `backend/models.py::ClipPacket` 验证：

- 一次导入一个视频版本的完整资料包，可覆盖整片或从 0 秒开始的已处理前缀。片段连续、无重叠，每段长度 `(0,120]` 秒；不得超出视频总时长。
- 1–300 段，`clip_id` 不重复，文件不超过 2 MiB。每段的 `transcript` / `visual_description` 各最多 8,000 字符，至少一项非空。
- 相同 `video_id + source_version` 的资料不可变。重复导入相同内容幂等；内容变化返回 409，须更换版本。当前不提供同版本追加或覆盖操作。
- `demo-keys` 为内置演示保留 ID，导入时返回 409。
- 目前不接收 `frames`、文件路径、词级时间戳或 `processed_intervals`；未知字段返回 422。真实帧引用和增量处理接口在后续联调时扩展。

浏览器选择本地视频后可以导入此 JSON，自动绑定返回的视频身份。页面仅校验时长误差不超过 1 秒；最终文件身份需双方采用统一哈希或素材清单来确认。

## 摘要与时间边界

`POST /api/summaries/prepare`：

```json
{"video_id":"my-original-film","source_version":"1","cutoff_seconds":20}
```

仅处理 `clip.end_seconds <= cutoff_seconds` 的片段，逐段调用 DeepSeek 生成摘要。每次调用只输入该片段的资料，不发送整片或评测标签。结果保存在 SQLite，并按视频、版本、片段和模型复用。单次准备最多 12 段，返回 `created`、`remaining`、`processed_until`、`usage_ids`。

`GET /api/summaries?video_id=...&source_version=...&cutoff_seconds=...` 返回已生成且当前可用的摘要。`processed_until` 是从 0 秒开始连续的已摘要覆盖位置，完整片段之外的部分不会送给回答模型。导入前缀短于视频时长时，问答仍可使用已有摘要，并明确标示覆盖位置。

先在数据库按时间过滤，再执行词项相关性检索，不能先检索完整视频再隐藏显示。回退后数据库仍可保存后段摘要，但任何当前问答或页面读接口都必须重新应用 cutoff。

`GET /api/memory` 和 `GET /api/summaries` 还返回 `next_update_at`。模拟模式给出下一条记录的可见时间，摘要模式给出导入资料中下一个片段的结束时间。这个字段只包含秒数，到末尾为 `null`。播放器跨过该边界、跳转、导入资料或完成摘要操作时重新读取小记。

B、C 的小记快照都返回 `remaining`，统计截止时间内已完整播放但该方法尚未处理的片段。C 按已处理片段计数，包括没有产生事件的片段。页面在准备期间约每秒更新一次进度。导入资料只覆盖影片前缀时，到达末尾会标明最后覆盖位置。

## 问答请求和响应

`POST /api/answer`：

```json
{
  "request_id": "unique-request-id",
  "video_id": "demo-keys",
  "source_version": "1",
  "cutoff_seconds": 20,
  "timeline_revision": 1,
  "question": "是谁拿走了钥匙？",
  "method": "B"
}
```

`method` 支持 `mock`、`B`（摘要）与 `C`（事件修订）。B 自动准备缺失摘要；超过本次准备上限返回 409，页面提示再次准备。未导入的影片返回 `unprocessed`，没有完整片段时返回 `unknown`，两者都不调用问答模型。

`GET /api/roles` 返回从本地 `roles/*.md` 读取的可用角色、默认角色名和文件读取错误。浏览器在问答请求中携带 `"role": {"name":"肥宅鱼","overrides":{}}`。服务端在每次提问开始时读取所选文件，并应用当前标签页修改过的字段。文件已更名或移走时返回 404。

旧客户端仍可发送内联 `persona`，也可省略人设。一次请求只选一种来源。内联卡和临时覆盖沿用原字段限制：`name` 最多 32 字符，`appearance` 最多 600 字符，`personality` 和 `style` 各最多 1,000 字符。B 的回答、C 的初答与补读均使用当次请求的人设。人设不参与片段处理、检索排序或引用校验。独立的角色姓名、外形与自我介绍问题直接读取当前卡，响应的 `provider` 为 `persona`，引用、记忆与模型用量列表均为空。

响应保留请求 ID、来源、cutoff、观看分支、方法，并包含：

| 字段 | 含义 |
| --- | --- |
| `answer` / `answerability` / `emotion` | 文本、证据充分程度、角色状态 |
| `evidence` | 证据 ID、起止秒数及文本。B 与 C 均以原 `clip_id` 定位，B 返回摘要，C 返回原始对白和画面描述 |
| `memory_record_ids` | 实际进入问答上下文的 B 摘要片段 ID 或 C 修订记录 ID |
| `processed_until` | 当前方法已处理的连续片段覆盖位置 |
| `provider` / `model` | 实际路径和请求的模型名 |
| `usage_ids` | 本次摘要、事件提取、回答与补读实际发生的模型调用记录 ID |
| `retrieved_chars` / `reread_chars` | 总检索字符数，以及其中用于 C 补读的字符数 |
| `latency_ms` | 服务端处理总耗时 |

`answerability` 为 `answerable`、`uncertain`、`unknown`、`unprocessed` 或 `unsupported`。最后一项主要供固定规则模拟使用。B 若引用未提供的片段 ID，服务端拦截该回答；非 unknown 的回答缺少引用时降为信息不足。

## 示例主动评论

`GET /api/demo` 的 `comment_cue` 只返回节点标识和开放时间。播放器在连续播放越过该时间时向 `POST /api/comments` 提交 `video_id`、`source_version`、`cue_id`、`cutoff_seconds`、`method` 和可选的 `role`。服务端核对视频版本、片段标识和结束时间。错误来源返回 404，提前请求返回 409，两种情况均不会调用模型。

响应包含 `cue_id`、`available_at`、`text`、`emotion`、`provider` 和 `usage_ids`。B、C 共用这个演示节点的原始片段，使用当前角色卡生成一句评论，用量记作 `comment`。模拟模式直接返回示例台词。播放器按视频、版本和节点去重，回退清理聊天时保留已展示记录。

## 语音与状态接口

| 路由 | 用途 |
| --- | --- |
| `GET /api/health` | 服务版本和模式 |
| `GET /api/status` | 是否配置 Key、模型、FFmpeg、每日调用次数限制和音色；不含 Key |
| `GET /api/demo` | 演示元数据，无完整剧情或事件表 |
| `GET /api/memory` | 阶段 0 的模拟事件快照，遵守 cutoff |
| `POST /api/speech/asr` | 原始音频请求体，最多 8 MiB；后端 FFmpeg 转成单声道 16 kHz PCM WAV，再送 ASR |
| `POST /api/speech/tts` | `{"text":"你好","voice_id":"stella"}`；返回完整 WAV，响应头附用量 ID 和供应商耗时 |
| `GET /api/usage` | 最近 100 条调用元数据及累计用量估计，无密钥/原始音频 |
| `GET /media/demo.mp4` | 支持 Range 的演示视频 |

用户麦克风 ASR 与视频对白转录是不同输入路径。目前只实现前者。DeepSeek ASR 未提供词级时间戳，不能直接生成精确字幕证据。

## 跳转与异步

- 跳转、切换视频或问答方法都会递增 `timeline_revision`，中止前端旧请求、录音和语音播放。
- 收到回答后仍检查请求 ID、视频版本、观看分支及 cutoff；旧分支的结果不得显示或发起朗读。
- 回退删除当前页面中的后续对话；模型不接收聊天历史，也没有答案缓存。
- 已发往供应商的请求可能仍执行并计费。服务器完成的摘要可持久化，后续访问仍按 cutoff 过滤。
- 服务只绑定 `127.0.0.1`，验证 Host 并拒绝来自外部网站的写入 Origin；不是多人或公网部署方案。

## 事件记忆 C

- `POST /api/events/prepare` 使用与摘要准备相同的请求与响应结构。`created` 指本次新处理的片段数，包含无新事件的片段。
- `GET /api/events` 使用与摘要快照相同的三个时间、视频及版本参数。默认每个事件只返回截止时间内的最新版本。附加 `event_id` 可读取该事件截至同一时间的修订历史。两种读法都不调用模型。
- 每个版本包含 `event_id`、`record_id`、`revision`、`supersedes_id`、`topic`、`entities`、`claim`、`status`、`event_time`、`available_at` 和 `evidence`。首次可知时间取当前证据片段的结束时间。事件发生时间仅在能定位时填写。
- 提取输入是当前完整片段和从此前可见版本中检索到的最多 16 条判断。写入一个片段的修订和处理标记使用同一个 SQLite 事务。缓存按视频、资料版本、提取模型和提取配置版本隔离。
- 问答先按 cutoff 选择各事件当时的有效版本，再按主题、实体及判断检索。首轮最多 8 条、3,000 个序列化字符，每条附对应原始片段的前 1,000 个字符。页面引用可展开片段完整文本。
- 首轮为 `uncertain`、`unknown` 或没有可用事件时，C 在同一视频版本内检索 `end <= cutoff` 的原始片段。已给出的完整原文跳过，长文本用重叠窗口检索后文，未形成事件的片段也可命中。有新原文且能连同首轮引用一起放进预算时，最多补问一次。补读只允许引用该轮实际送入的片段。若没有可补充的原文，直接返回已有判断。
- 两轮的证据列表按紧凑 JSON 计字符，合计最多 6,000，重复输入也计入。问题、系统指令和输出的费用体现在实际模型 token 日志。`event_extract`、`event_answer` 和 `event_reread` 分项计量。回答与补读日志固定记录本次请求的 `cutoff_seconds`，C 还记录本轮 `retrieved_chars`。
- C 可处理自行导入的资料。视频帧输入、分词级对齐和自动视频分析仍属后续联调范围。

与 Chenglu 对接前需确认：一致的视频/剪辑版本、片段边界与秒数单位、对白/帧引用的可信定位、增量覆盖协议，以及 A/B/C 的统一输入预算。评测参考答案与未揭示标签只进入评分流程。
