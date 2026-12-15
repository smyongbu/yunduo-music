# 开源来源
- APlayer：https://github.com/rRemix/APlayer ，v2.1.3.1，9aa7ea2，GPL-3.0。保留上游作者与LICENSE、README_CN.md、上游README.md。
- TagLib Android：https://github.com/rRemix/taglib ，ec356054ae0289966310d6582dea9025b06bad58；C++ TagLib子模块固定为78298769de7485850613b0589d70503b8a8fc81c。许可随子模块保留。
- Media3：https://github.com/rRemix/media ，上游引用96e8e9681c8f2524d74da6edbada8bd94b3199b1；此目录为构建解码器时的可选源码，常规开发编译使用版本目录中的1.8.0 Maven依赖。
- FFmpeg解码器AAR：原样来自APlayer app/libs/lib-decoder-ffmpeg-release.aar；对应构建入口为scripts内的上游解码器脚本及上述Media3仓库。未重编译或修改此二进制。
- 思源黑体简体中文：沿用本项目原界面资产，许可见web/assets/LICENSE.txt。
- 网页主界面：来自上级UI预览当前黑绿界面，本轮接入播放功能后以web/app为正式唯一来源。旧静态预览保留用于历史对照。

网页导入歌曲时使用 jsmediatags 3.9.7 读取内嵌封面及标签。浏览器构建来自同版本 npm 包，BSD-3-Clause 许可证随附于 web/app/vendor/jsmediatags/LICENSE.md。

## 手机离线分离
- sherpa-onnx v2.0.1：Apache-2.0，https://github.com/k2-fsa/sherpa-onnx/tree/v2.0.1 。C API头文件及许可证保留在app/src/main/cpp/separation；Android预编译SDK归档SHA-256为39003753ec293425ed56723ea9b972b98841a490af3311670c3060548d654330，由准备脚本下载校验，不提交二进制。
- ONNX Runtime：MIT，随上述官方SDK提供，https://github.com/microsoft/onnxruntime 。
- Spleeter：MIT，https://github.com/deezer/spleeter 。ONNX FP16模型由sherpa-onnx官方source-separation-models release提供，精确大小、SHA-256和来源写入web/app/separation-model.json，模型随包提供，规范权重不提交Git。
未复用无明确许可证的Demucs-Studio源码。

- UVR-MDX-NET-Voc_FT：来自sherpa-onnx官方source-separation-models发行资源（已补充运行时元数据），SHA-256 e411182ce2c53541fefdcc99a8f46f2fe03978eb22038b9497c1d9d95a00fad4。模型来自Ultimate Vocal Remover，署名UVR及开发者Anjok07、TRvlvr及其团队；上游明确要求第三方使用模型遵循MIT并保留署名，见 https://github.com/Anjok07/ultimatevocalremovergui/blob/master/README.md 。运行接口参见 https://k2-fsa.github.io/sherpa/onnx/source-separation/models.html 。

- HTDemucs：Meta AI Research 与 Alexandre Défossez 等，MIT，https://github.com/facebookresearch/demucs 。安卓按需使用 StemSplit 发布的固定版本 ONNX 导出，https://huggingface.co/StemSplitio/htdemucs-onnx 。分离桥接使用 Microsoft ONNX Runtime 1.20.0 Android SDK 的 MIT 接口头文件。

## 手机录音修音和格式导出

- [WORLD](https://github.com/mmorise/World/tree/c794856b537758a3d300757db2e5e31685a822c2) 用于人声的基频分析与重合成。取该提交的处理源码，原许可证保留于 `app/src/main/cpp/work-audio/vendor/world/LICENSE.txt`。
- [LAME](https://github.com/lameproject/lame/tree/1f5cc9487284d5950343aa5d4f70de433468070a) 用于 MP3 编码和标签。随附编码源码及 GNU Library GPL v2 许可证，见 `app/src/main/cpp/work-audio/vendor/lame/COPYING` 和 `LICENSE`。Android 构建入口位于 `app/src/main/cpp/Android.mk`。
- FLAC 编码使用 Android `MediaCodec`。
- [Navidrome](https://navidrome.org/docs/developers/subsonic-api/) 通过公开的 Subsonic 1.16.1 HTTP API 连接。

- 神经修音使用 [Diff-Pitcher](https://github.com/haidog-yaqub/DiffPitcher) 的音高控制器和 BigVGAN 声码器。开发资源从[固定版本权重](https://huggingface.co/Higobeatz/Diff-Pitcher/tree/704569e1c55d472c0c2e2410c916dcabae278b9c)导出，转换入口为 `tools/export_diff_pitcher_android.py`，普通开发 APK 包含调用代码与校验清单，完整离线 APK 另内置固定版本的两份 ONNX 权重。
- 多语种 Whisper Small 使用 [sherpa-onnx INT8 模型](https://huggingface.co/csukuangfj/sherpa-onnx-whisper-small/tree/8f3c18b358db4d1f2fc1eae49d75cd20989e4309)，曾用于旧版 Android 的可选歌词识别。
