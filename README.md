# AI Viewing Companion

**English** · [简体中文](README.zh-CN.md)

AI Viewing Companion runs in a browser on macOS. While watching a local video or a Bilibili stream, you can type “What just happened?” or ask out loud. Feizhaiyu (肥宅鱼), a Live2D character, answers using clues from the video up to your current playback position. You can also start a voice call without playing a video.

[Watch the demo on YouTube](https://youtu.be/S4986FyEFXg) · [Read the final report (PDF)](docs/AI_Viewing_Companion_Final_Report.pdf)

## Quick start

Install Python 3.11 or later, uv, Node.js 24 or later, and FFmpeg. From the project root, run the following commands.

```sh
uv sync --frozen
npm ci
npm run build
./Start-Viewing-Companion.command
```

Your browser opens automatically. Click **EN** to switch the interface to English. Some content, including the scripted demo replies, remains in Chinese.

Keep the terminal window open while you use the app. Press `Ctrl+C` to stop the service. For future sessions, double-click `Start-Viewing-Companion.command`.

## Try the demo without an API key

The built-in short film (《钥匙短片》) uses scripted answers to show how playback position affects what the companion knows.

1. Click **00:20 A clue** and ask **“Who took the key?”**
2. Click **00:45 Further along** and ask the same question again.
3. Compare the answers to see which new clues changed the companion’s conclusion.

## Watch your own videos

1. Open **Settings** in the upper-right corner. Under **Companion settings**, paste your **DeepSeek API Key** and click **Save**. Once the status reads **Configured**, you can use AI chat and voice calls. Click **Change** to replace the key.
2. Click **Open video** to select a local file, or choose **Video link** and enter a Bilibili URL or BV ID.
3. Type a question during playback or click the phone icon next to the message box to talk. Allow microphone access when your browser prompts you.

For a standalone voice call, double-click `Start-Whale-Call.command` and click **Call**. You can also add or change your API key in **Call settings**.

### Data and billing

The viewing and calling features share an API key stored in the project’s local `.env` file, which Git ignores. DeepSeek bills API usage to your account.

Visual Q&A sends selected video frames and relevant text to DeepSeek. Voice calls send microphone audio to DeepSeek. If you select DeepSeek for video audio recognition, the app also sends the relevant audio clips from the video.

## Customize your companion

Feizhaiyu is the default persona. To add your own, place a Markdown character card in `roles/` and select it under **Companion settings → Companion persona**.

With Feizhaiyu selected, click **Live2D** next to her name to switch between V2 and the original model. Adding a custom Live2D model requires changes to the frontend.

## Credits

Feizhaiyu’s design is based on the three-view character sheet 《大肥鱼人设图》. See the [artist’s Bilibili profile (UID 23315338)](https://space.bilibili.com/23315338) and the [character models and previews](art/feizhaiyu/README.md).

The video player uses [Video.js](https://github.com/videojs/video.js) under the Apache 2.0 license.
