# 同看 · AI Viewing Companion

[English](README.md) · **简体中文**

同看是一个在 Mac 浏览器里运行的 AI 陪看助手。播放本地视频或 B 站视频时，你可以打字或开麦问「刚才发生了什么？」。Live2D 角色「肥宅鱼」会根据你已经看到的片段回答。你也可以单独给她打语音电话。

[观看演示视频（YouTube）](https://youtu.be/S4986FyEFXg) · [阅读最终报告（英文 PDF）](docs/AI_Viewing_Companion_Final_Report.pdf)

「肥宅鱼」是默认角色卡。把自己的 Markdown 角色卡放进 `roles/`，就能在「陪看设置 → 陪看人设」里选用。使用肥宅鱼时，点名字旁的「Live2D 角色」可以切换 V2 或初版形象。接入自己的 Live2D 模型需要在前端适配。

## 首次启动

准备好 Python 3.11 或更高版本、uv、Node.js 24 或更高版本，以及 FFmpeg。在项目根目录打开终端，运行以下命令。

```sh
uv sync --frozen
npm ci
npm run build
./Start-Viewing-Companion.command
```

浏览器会自动打开。以后直接双击 `Start-Viewing-Companion.command` 即可。使用时保持终端窗口打开，结束时按 `Ctrl+C` 停止服务。

## 怎么使用

1. **先试一段。** 内置的《钥匙短片》可以直接播放。没有 API Key 也能体验模拟问答。点「00:20 一条线索」，问「是谁拿走了钥匙？」，再点「00:45 继续往后」问一次，看看新出现的线索怎样改变答案。
2. **连接 DeepSeek。** 点右上角的设置按钮，在「陪看设置」的 **DeepSeek API Key** 一栏粘贴自己的 Key，点「保存」。显示「已配置」后即可使用 AI 问答和语音，以后点「更换」可以更新。陪看和独立通话共用本机项目的 `.env` 文件，Git 会忽略它。API 调用由你的 DeepSeek 账户计费。
3. **看自己的视频。** 点「打开视频」选择本地文件，或点「网络视频」粘贴 B 站链接或 BV 号。播放时可以打字提问，也可以点输入框旁的电话图标边看边聊。首次通话时允许浏览器使用麦克风。
4. **只想语音聊天时，** 双击 `Start-Whale-Call.command`，点「拨打电话」。独立页面也可以在「通话设置」里填写或更换 Key。

图文陪看会把选取的视频画面和相关文字发给 DeepSeek。使用语音通话或选择 DeepSeek 原声识别时，对应的录音或影片音频也会发送。

## 致谢

「肥宅鱼」的造型参考了《大肥鱼人设图》三视图。[三视图来源（哔哩哔哩 UID 23315338）](https://space.bilibili.com/23315338) · [角色模型与预览](art/feizhaiyu/README.md)

播放器使用 [Video.js](https://github.com/videojs/video.js)（Apache-2.0）。
