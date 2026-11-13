# 开源来源
- APlayer：https://github.com/rRemix/APlayer ，v2.1.3.1，9aa7ea2，GPL-3.0。保留上游作者与LICENSE、README_CN.md、上游README.md。
- TagLib Android：https://github.com/rRemix/taglib ，ec356054ae0289966310d6582dea9025b06bad58；C++ TagLib子模块固定为78298769de7485850613b0589d70503b8a8fc81c。许可随子模块保留。
- Media3：https://github.com/rRemix/media ，上游引用96e8e9681c8f2524d74da6edbada8bd94b3199b1；此目录为构建解码器时的可选源码，常规开发编译使用版本目录中的1.8.0 Maven依赖。
- FFmpeg解码器AAR：原样来自APlayer app/libs/lib-decoder-ffmpeg-release.aar；对应构建入口为scripts内的上游解码器脚本及上述Media3仓库。未重编译或修改此二进制。
- 思源黑体简体中文：沿用本项目原界面资产，许可见web/assets/LICENSE.txt。
- 网页主界面：来自上级UI预览当前黑绿界面，本轮接入播放功能后以web/app为正式唯一来源。旧静态预览保留用于历史对照。
