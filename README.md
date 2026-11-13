# 人声分离：听歌与独立 K 歌
当前为源码开发版 0.1.0，听歌核心基于 rRemix/APlayer v2.1.3.1，网页主界面沿用本项目黑绿扁平美术。音乐播放页与K歌页独立，侧边栏开关决定当前歌曲入口打开哪一页。

## 打开开发页
双击“启动开发页.cmd”，浏览器打开 http://127.0.0.1:17897/ 。这是正式前端的手机框开发模式，与安卓 APK 使用同一套 web/app 文件。界面外壳继续复用上级 UI预览 的比例、缩放与手势区设置。
浏览器可真实导入音频播放、管理歌单、导入LRC、切歌、调整音量/速度和定时暂停，音频Blob、标签及歌单保存在当前浏览器；不改写原音频。安卓专属入口在浏览器会说明限制。

检查模式：python tools/start.py --verify-only
接口边界测试：python -m unittest discover -s tests -v
前端语法检查：node --check web/app/native-player.js

## 安卓源码
app 复用 APlayer 的音乐服务、ExoPlayer、Room、歌词来源、封面、媒体通知、耳机与小组件，ComposeActivity 用受限本地 WebView 加载网页主界面。原Compose业务页面保留为参考，主界面不跳入它们。feature_smb 是上游SMB模块，third-party/taglib 是固定提交的子模块。

开发编译：gradlew.bat :app:compileFossDebugKotlin :app:processFossDebugMainManifest :feature_smb:compileFossDebugKotlin
需要 JDK、Android SDK 36、NDK 28.2.13676358、CMake 4.1.2；SDK路径写入不提交的local.properties。默认不配置APK签名。本轮用户明确暂不安装，因此没有创建签名、生成安装交付包或操作手机安装。包名 xyz.karaoke.music，开发变体附加 .debug，不覆盖手机现有 APlayer。

曲库操作栏显示“全部播放(数量)”，从当前列表首曲开始播放；右侧提供筛选、排序、紧凑列表和多选。
曲库顶部不显示扫描和导入按钮；扫描、导入音乐与导入歌单统一从右上角设置进入。

## 功能与状态
具体来源、入口和验证范围见“功能对照.md”。浏览器已验证中文文件导入、真实播放、暂停/切歌、时长、队列、收藏、歌单创建/加入/刷新恢复及歌词安全渲染。安卓源代码和SMB模块开发编译通过；后台、通知、锁屏、耳机、标签写回、真实远程服务器与悬浮歌词均待真机验证，不能当作已验收。

K歌页面保持独立；推理模型、伴奏轨与麦克风录音尚未接入，不能生成实际分离或录音文件。听歌来源接口由上游实现，第三方歌词/封面服务的可用性需要实际网络验证。

## 数据与安全
只在本机回环地址运行开发服务；WebView只加载应用自己的HTTPS虚拟域资源，拒绝外部页面与任意文件访问。远程账号保存在安卓应用私有数据库，不回传网页密码，不进入Git，禁用系统备份。原文件标签/删除通过系统确认授权；歌单删除不删除音频。
正常与错误开发日志分别为 logs/normal.log、logs/error.log；安卓日志标签为“听歌正常”和“听歌错误”。不记录密码或请求正文。浏览器隐藏歌曲不删除原文件。

## 开源来源
复制的上游代码采用GPL-3.0，见 LICENSE 和上游README.md；本项目衍生源码沿用该许可。第三方TagLib、Media3、FFmpeg与字体保留各自许可。来源和精确版本见 THIRD_PARTY.md。源码已经本地管理，不等于已上传、发布或安装。
