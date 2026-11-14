# 开源来源
- APlayer：https://github.com/rRemix/APlayer ，v2.1.3.1，9aa7ea2，GPL-3.0。保留上游作者与LICENSE、README_CN.md、上游README.md。
- TagLib Android：https://github.com/rRemix/taglib ，ec356054ae0289966310d6582dea9025b06bad58；C++ TagLib子模块固定为78298769de7485850613b0589d70503b8a8fc81c。许可随子模块保留。
- Media3：https://github.com/rRemix/media ，上游引用96e8e9681c8f2524d74da6edbada8bd94b3199b1；此目录为构建解码器时的可选源码，常规开发编译使用版本目录中的1.8.0 Maven依赖。
- FFmpeg解码器AAR：原样来自APlayer app/libs/lib-decoder-ffmpeg-release.aar；对应构建入口为scripts内的上游解码器脚本及上述Media3仓库。未重编译或修改此二进制。
- 思源黑体简体中文：沿用本项目原界面资产，许可见web/assets/LICENSE.txt。
- 网页主界面：来自上级UI预览当前黑绿界面，本轮接入播放功能后以web/app为正式唯一来源。旧静态预览保留用于历史对照。

## 手机离线分离
- sherpa-onnx v2.0.1：Apache-2.0，https://github.com/k2-fsa/sherpa-onnx/tree/v2.0.1 。C API头文件及许可证保留在app/src/main/cpp/separation；Android预编译SDK归档SHA-256为39003753ec293425ed56723ea9b972b98841a490af3311670c3060548d654330，由准备脚本下载校验，不提交二进制。
- ONNX Runtime：MIT，随上述官方SDK提供，https://github.com/microsoft/onnxruntime 。
- Spleeter：MIT，https://github.com/deezer/spleeter 。ONNX FP16模型由sherpa-onnx官方source-separation-models release提供，精确大小、SHA-256和来源写入web/app/separation-model.json，模型按需下载。
- Apache Commons Compress 1.27.1：Apache-2.0，用于安全白名单解包，https://commons.apache.org/proper/commons-compress/ 。
未复用无明确许可证的Demucs-Studio源码。
