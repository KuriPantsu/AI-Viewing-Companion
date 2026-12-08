# 像素大肥鱼

角色造型参考了《大肥鱼人设图》三视图。三视图来源为[哔哩哔哩 UP 主（UID 23315338）](https://space.bilibili.com/23315338)。

正面全身底稿为 [pixel-front.png](pixel-front.png)，147 × 167 像素。绑定脚本为模型贴图和[加载时的立绘](portrait.png)生成相同的暖色下巴阴影。桌面播放器在视频右侧等高显示全身模型，窄屏时角色移到视频下方。

- [动态预览](preview.gif) 录自陪看播放器的模型画布。
- [表情原画](expressions.png) 上排依次是待机、思考、开心，下排是惊讶、怀疑、难过。待机的眼睛、眉毛和嘴取自初版正面立绘。其余五种表情依据初版绘制，对齐同一双蓝色虹膜和上下两处高光。开心和难过各用一条微弯的闭口唇线。每格为 128 × 128 像素，包含左右眉、左右眼和嘴五个部件。
- [Cubism 编辑工程](Feizhaiyu.cmo3) 由 MINT v1.2.2 从本项目的运行模型重建。已核对工程内的纹理、模型描述与六份表情。Cubism Editor 内打开与回导仍待验证。
- [运行模型包](Feizhaiyu-Live2D.zip) 解压后从 `Feizhaiyu.model3.json` 加载。播放器直接使用[同一组文件](../../frontend/public/models/feizhaiyu/)。
- [绑定脚本](build_model.py) 将每幅画的瞳孔和唇线对齐到共用的网格顶点。切换表情时，顶点移动到新位置，贴图随之淡入。眨眼使用原画的上睫毛。朗读时，WAV 音量驱动嘴部网格张开，露出原画的口腔。

### 重建

在安装 NumPy 和 Pillow 的 Python 环境中运行。二进制写入使用 [live2d-autorig-claude](https://github.com/henceketh/live2d-autorig-claude/tree/9c21423559cd4dafebf4c4304f1b2dacdd9f7d31)，以下命令从项目根目录执行。

```sh
git clone https://github.com/henceketh/live2d-autorig-claude.git /tmp/whale-moc-writer
git -C /tmp/whale-moc-writer checkout 9c21423559cd4dafebf4c4304f1b2dacdd9f7d31
PYTHONPATH=/tmp/whale-moc-writer/src python3 art/feizhaiyu/build_model.py
npm run build
```

网页使用本地打包的 WebGL2 渲染器。官方 Cubism Core 5.1.0 验证了运行包的 14 个参数和六个表情的图层可见性。启动项目的浏览器测试服务后，可以运行[表情切换测试](../../tests/browser/stage4-model-preview.cjs)和[语音口型测试](../../tests/browser/stage4-model.cjs)。

### 肥宅鱼 V2

播放器、播放器桌宠和语音通话默认加载这一版。播放器和独立通话页的「Live2D 角色」按钮可以切回初版。

[第二版原画](v2-preview/)包括九种陪看状态、三张思考手势、五个鱼尾姿势以及眨眼和口型。运行模型位于 [feizhaiyu-v2](../../frontend/public/models/feizhaiyu-v2/)，由[绑定脚本](build_v2.py)构建。鱼尾的五个姿势共用固定根部，抬手使用三张原画和肩、肘、腕、掌、指尖的配准点。九份表情文件分别指定眼睛开合、视线、眉毛和嘴形，也控制歪头和抬手。眼睑、虹膜和唇线使用原画拆出的独立网格。切换时这些网格连续变形，闭口时口腔内部收拢。测试页驱动鱼尾节奏和一次性互动。

在上述写入器环境中另安装 SciPy，然后从项目根目录运行以下命令。运行包和纹理已随项目提供，日常预览直接打开角色动作测试页即可。

```sh
PYTHONPATH=/tmp/whale-moc-writer/src python3 art/feizhaiyu/build_v2.py
npm run build
```
