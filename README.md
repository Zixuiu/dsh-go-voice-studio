# 语音工坊 · dsh-go Voice Studio

在 dsh-go 手机 App 里把 **txt / md / docx** 文件合成为 MP3 音频，存到手机上随时听。

A dsh-go native plugin that turns **txt / md / docx** files into MP3 audio you can play anywhere.

## 这是什么

dsh-go 是运行在 Android 手机上的 DeepSeek Harness。这个插件给它加一个「语音工坊」面板：选一个文档，几秒钟后得到一段可以直接用系统播放器收听的 MP3。

和 App 自带的「朗读」不同，**朗读只在 App 里播放，不留文件**；这里产出的是真实音频文件，退出 App、换播放器、传到别处都行。

## 安装

从 npm 装到 dsh-go 的当前主机：

```sh
dsh plugin --profile web add dsh-go-voice-studio
```

也可以直接从 GitHub 装：

```sh
git clone https://github.com/Zixuiu/dsh-go-voice-studio.git
dsh plugin --profile web add ./dsh-go-voice-studio
```

或在 dsh-go 的插件市场里搜索 `dsh-go-voice-studio`。

装好后重启引擎（App 里 `设置 › 引擎 › 重启`），输入框上方会出现「语音工坊」胶囊。

卸载：

```sh
dsh plugin --profile web remove dsh-go-voice-studio
```

## 用法

1. 输入框上方点「**语音工坊**」胶囊
2. 点「**选文件合成**」，从系统文件选择器里选一个 txt 或 docx
3. 进度条实时显示合成进度，完成后提示文件名

音频保存在（按顺序取第一个可写的位置）：

- `/sdcard/Download/DSH-Go/朗读/`（手机下载目录）
- `~/Downloads/DSH-Go/朗读/`
- `~/workspace/朗读/`

## 音色

内置 6 个中文音色：云希（男·阳光）、云健（男·沉稳）、晓晓（女·温暖）、晓伊（女·活泼）、晓北（女·东北）、晓妮（女·陕西）。

默认云希、语速 +3%。

## 依赖

- 主机上的 `python3`
- Python 包 `edge-tts`

插件会自检；缺少 `edge-tts` 时面板里会出现「安装合成引擎」按钮，点一下即装。

> **注意**：合成使用微软 Edge 的在线语音服务，文字会发送到该服务。它不是稳定的公开 API，可能限流或变更。

## 速度

按约 120 字切段、24 路并发请求。实测数据：

| 输入 | 用时 |
|---|---|
| docx 69 字 | 3.2 s |
| docx 2809 字 | 6.4 s |
| txt 4479 字 | 4.2 s |

早期版本单段 380 字、并发 4，同样 4479 字要 **3 分 48 秒**。瓶颈是每次请求约 1.3 秒的固定开销：请求数少、开销全暴露；缩短分段并提高并发后，开销被摊薄。

## 格式说明

- **docx**：只读正文段落。页眉、页脚、脚注、批注和文本框里的文字不读；表格文字按行读出。
- 文件名沿用原文件名，同名重复合成会覆盖。

## 许可

MIT
