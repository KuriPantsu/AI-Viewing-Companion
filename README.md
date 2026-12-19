# AI Viewing Companion

**English** · [简体中文](README.zh-CN.md)

[Watch the demo on YouTube](https://youtu.be/S4986FyEFXg) · [Read the final report (PDF)](docs/AI_Viewing_Companion_Final_Report.pdf)

## Project Overview

“Why is she upset?” The answer may be a mystery at the start of a scene and obvious thirty seconds later. AI Viewing Companion uses your playback position to decide which parts of a video it can draw on when you ask a question.

The app runs in a browser on macOS. Open a local video or a Bilibili link and chat with Feizhaiyu (肥宅鱼), a Live2D companion, by text or voice.

## Key Features

- **Ask about a scene.** The companion draws on video frames, dialogue, and subtitles. Expand the evidence under a reply to check the relevant timestamps.
- **Follow the story as it unfolds.** Viewing notes appear as you finish each segment. Rewind and later notes drop out of the context for your next question.
- **Talk while you watch.** Start a voice call from the player or call the companion on her own.
- **Customize the companion.** Switch between two Live2D models or add a Markdown character card to change the persona.

## System Architecture

The player sends the question and playback time together. In the default visual mode, DeepSeek creates a note for each 15-second segment using sampled frames and available transcripts or subtitles. The app saves these notes locally for replay.

```mermaid
flowchart TD
    A["Local video or Bilibili link"] --> B["Sampled frames, transcripts and subtitles"]
    B --> C["Time-stamped viewing notes"]
    C --> D["Select notes from completed segments"]
    Q["Question and playback time"] --> D
    D --> E["DeepSeek generates a reply with references"]
    E --> F["Live2D companion · Text or voice"]
```

For example, at 00:20, only the first 15-second segment is eligible. At 00:32, the second segment is eligible too. This filter helps reduce spoilers, though the model can still make guesses. Two other modes use text summaries or track how events change as new details emerge.

## Quick Start

Install Python 3.11 or later, uv, Node.js 24 or later, and FFmpeg. From the project root, run the following commands.

```sh
uv sync --frozen
npm ci
npm run build
./Start-Viewing-Companion.command
```

Your browser opens automatically. Click **EN** to switch the interface to English. Some content remains in Chinese.

Keep the terminal window open while you use the app. Press `Ctrl+C` to stop the service. For future sessions, double-click `Start-Viewing-Companion.command`.

A built-in demo with scripted responses lets you try the interface without an API key.

## Usage

1. Open **Settings** in the upper-right corner. Under **Companion settings**, paste your **DeepSeek API Key** and click **Save**. Once the status reads **Configured**, you can use AI chat and voice calls. Click **Change** to replace the key.
2. Click **Open video** to select a local file, or choose **Video link** and enter a Bilibili URL or BV ID.
3. Type a question during playback or click the phone icon next to the message box to talk. Allow microphone access when your browser prompts you.

For a standalone voice call, double-click `Start-Whale-Call.command` and click **Call**. You can also add or change your API key in **Call settings**.

### Customize your companion

Feizhaiyu is the default persona. To add your own, place a Markdown character card in `roles/` and select it under **Companion settings → Companion persona**.

With Feizhaiyu selected, click **Live2D** next to her name to switch between V2 and the original model. Adding a custom Live2D model requires changes to the frontend.

## Data and Privacy

The viewing and calling features share an API key stored in the project’s local `.env` file, which Git ignores. DeepSeek bills API usage to your account.

Visual mode sends selected frames and relevant text to DeepSeek to create notes. When you ask a question, the app sends your question and the selected context to DeepSeek. Voice calls send microphone audio to DeepSeek. If you select DeepSeek for video audio recognition, the app also sends the relevant audio clips from the video.

## Credits

Feizhaiyu’s design is based on the three-view character sheet 《大肥鱼人设图》. See the [artist’s Bilibili profile (UID 23315338)](https://space.bilibili.com/23315338) and the [character models and previews](art/feizhaiyu/README.md).

The video player uses [Video.js](https://github.com/videojs/video.js) under the Apache 2.0 license.
