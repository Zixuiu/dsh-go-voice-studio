// 语音工坊：把 txt / md / docx 交给本机的 edge-tts 合成 MP3。
//
// 面板里选文件 → 后台跑 lib/synth.py → 进度写进临时文件，面板轮询显示 →
// 完成后音频落到可写目录，可以直接用系统播放器打开。
import { spawn } from 'node:child_process'
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, 'synth.py')

// 输出目录候选，按顺序找第一个可写的：
// 手机下载目录（方便用系统播放器）→ 主机工作目录。
const OUT_CANDIDATES = [
  '/sdcard/Download/DSH-Go/朗读',
  join(homedir(), 'Downloads', 'DSH-Go', '朗读'),
  join(homedir(), 'workspace', '朗读'),
]
const WORK_DIR = join(tmpdir(), 'dsh-go-voice-studio')

// 音色表：值和 edge-tts 的 ShortName 一致。
const VOICES = [
  { value: 'zh-CN-YunxiNeural', label: '云希 · 男 · 阳光' },
  { value: 'zh-CN-YunjianNeural', label: '云健 · 男 · 沉稳' },
  { value: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 女 · 温暖' },
  { value: 'zh-CN-XiaoyiNeural', label: '晓伊 · 女 · 活泼' },
  { value: 'zh-CN-liaoning-XiaobeiNeural', label: '晓北 · 女 · 东北' },
  { value: 'zh-CN-shaanxi-XiaoniNeural', label: '晓妮 · 女 · 陕西' },
]

const DEFAULT_VOICE = 'zh-CN-YunxiNeural'
const DEFAULT_RATE = 3

// 能处理的扩展名。docx 是 zip，靠文件头也能认出来。
const ALLOWED_EXT = new Set(['.txt', '.md', '.markdown', '.docx', '.text', '.log', '.csv', '.json'])

/** 当前任务状态。面板轮询它的快照。 */
let job = { stage: 'idle' }
/** 上次用过的音色和语速，下次默认沿用。 */
let prefs = { voice: DEFAULT_VOICE, rate: DEFAULT_RATE }
let running = null
/** 缓存输出目录，避免每次探测。 */
let outDir = null
/** 依赖检查结果：null 未查，否则 { ok, reason? }。 */
let depsOk = null

const zhOf = (locale) => !String(locale ?? '').startsWith('en')

/** 文件名里去掉路径分隔符和容易出问题的字符，保留中文。 */
function safeName(base) {
  const cleaned = String(base ?? '')
    .replace(/\.[^.]+$/, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return (cleaned || '未命名').slice(0, 60)
}

async function canWrite(dir) {
  try {
    await mkdir(dir, { recursive: true })
    await access(dir, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/** 找到第一个可写的输出目录；都没有就返回 null。 */
async function resolveOutDir() {
  if (outDir) return outDir
  for (const dir of OUT_CANDIDATES) {
    if (await canWrite(dir)) {
      outDir = dir
      return dir
    }
  }
  return null
}

/** 检查 python3 和 edge_tts 是否可用，结果缓存。 */
async function checkDeps() {
  if (depsOk !== null) return depsOk
  const probe = await new Promise((resolve) => {
    const child = spawn('python3', ['-c', 'import edge_tts; print("ok")'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => {
      out += d
    })
    child.stderr.on('data', (d) => {
      err += d
    })
    child.on('error', () => resolve({ ok: false, reason: 'no-python' }))
    child.on('close', (code) => {
      if (code === 0 && out.includes('ok')) resolve({ ok: true })
      else if (/No module named 'edge_tts'/.test(err)) resolve({ ok: false, reason: 'no-edge-tts' })
      else resolve({ ok: false, reason: 'broken' })
    })
  })
  depsOk = probe
  return probe
}

/** 装 edge-tts。只在用户点按时调用。 */
async function installEdgeTts() {
  const pipArgs = ['-m', 'pip', 'install', '--quiet', 'edge-tts']
  const code = await new Promise((resolve) => {
    const child = spawn('python3', pipArgs, { stdio: ['ignore', 'pipe', 'pipe'] })
    let err = ''
    child.stderr.on('data', (d) => {
      err += d
    })
    child.on('error', () => resolve(-1))
    child.on('close', (c) => {
      if (c !== 0) lastInstallError = err.slice(-200)
      resolve(c ?? -1)
    })
  })
  depsOk = null
  return code === 0
}

let lastInstallError = ''

async function readProgress(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return null
  }
}

/** 跑一次合成；返回最后一次进度快照。 */
async function runSynth({ src, base, voice, rate, jobId }) {
  const dir = await resolveOutDir()
  if (!dir) return { code: -2, snapshot: { stage: 'error', message: '找不到能写入的目录' } }

  const mp3 = join(dir, `${base}.mp3`)
  const progressPath = join(WORK_DIR, `${jobId}.json`)
  const rateArg = `${rate >= 0 ? '+' : ''}${rate}%`
  await rm(progressPath, { force: true })

  let stderr = ''
  const code = await new Promise((resolve) => {
    const child = spawn('python3', [SCRIPT, src, mp3, voice, rateArg, progressPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    if (running) running.child = child
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + String(chunk)).slice(-600)
    })
    child.on('error', () => resolve(-1))
    child.on('close', (c) => resolve(c ?? -1))
  })

  const snapshot = (await readProgress(progressPath)) ?? {
    stage: 'error',
    message: `没有拿到合成进度${stderr ? `：${stderr.slice(-160)}` : ''}`,
  }
  await rm(progressPath, { force: true })
  return { code, snapshot, mp3, dir }
}

function fmtSize(bytes) {
  if (!bytes) return '—'
  const mb = bytes / 1024 / 1024
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`
}

function voiceLabel(value) {
  return VOICES.find((v) => v.value === value)?.label ?? String(value ?? '')
}

/** 面板数据：让进度条动起来。 */
function snapshotData() {
  return {
    stage: job.stage,
    done: job.done ?? 0,
    total: job.total ?? 0,
    chars: job.chars ?? 0,
    percent: job.total ? Math.round(((job.done ?? 0) / job.total) * 100) : 0,
  }
}

/** 面板视图。 */
function buildView(caps) {
  const zh = zhOf(caps?.locale)
  const children = []

  // 缺依赖时只显示说明和安装按钮，不显示选文件。
  if (depsOk && !depsOk.ok) {
    const reason =
      depsOk.reason === 'no-python'
        ? zh
          ? '这台主机上没有 python3。语音合成需要在主机上装 Python。'
          : 'python3 is not available on this host.'
        : depsOk.reason === 'no-edge-tts'
          ? zh
            ? '缺少合成引擎 edge-tts（Python 包），点下面的按钮安装。'
            : 'The edge-tts Python package is missing. Install it below.'
          : zh
            ? 'Python 环境有问题，合成引擎加载失败。'
            : 'The Python environment looks broken.'
    children.push({ type: 'callout', tone: 'warn', text: reason })
    if (depsOk.reason === 'no-edge-tts') {
      children.push({
        type: 'actions',
        items: [{ label: zh ? '安装合成引擎' : 'Install engine', action: 'install', style: 'primary' }],
      })
    }
    return { type: 'stack', title: zh ? '语音工坊' : 'Voice Studio', children }
  }

  if (job.stage === 'start' || job.stage === 'running') {
    const total = Math.max(job.total ?? 0, 1)
    const done = Math.min(job.done ?? 0, total)
    children.push({
      type: 'progress',
      label: zh ? `正在合成 ${done}/${total} 段` : `Synthesizing ${done}/${total}`,
      value: Math.round((done / total) * 100),
      max: 100,
      caption: job.name ? `${job.name} · ${job.chars ?? 0} 字` : '',
    })
    children.push({
      type: 'actions',
      items: [{ label: zh ? '取消' : 'Cancel', action: 'cancel', style: 'plain' }],
    })
  } else if (job.stage === 'done') {
    children.push({
      type: 'callout',
      tone: 'good',
      text: zh
        ? `已生成：${job.name}.mp3（${job.chars} 字，${fmtSize(job.bytes)}）`
        : `Done: ${job.name}.mp3 (${job.chars} chars, ${fmtSize(job.bytes)})`,
    })
    children.push({
      type: 'keyValue',
      items: [
        [zh ? '保存位置' : 'Folder', job.dir ?? '—'],
        [zh ? '文件名' : 'File', `${job.name}.mp3`],
        [zh ? '音色' : 'Voice', voiceLabel(job.voice)],
        [zh ? '语速' : 'Rate', `${job.rate > 0 ? '+' : ''}${job.rate}%`],
      ],
    })
  } else if (job.stage === 'error') {
    children.push({
      type: 'callout',
      tone: 'bad',
      text: job.message || (zh ? '合成没有成功' : 'Synthesis failed'),
    })
  }

  const canPick = !running
  children.push({
    type: 'actions',
    items: [
      {
        label: canPick ? (zh ? '选文件合成' : 'Pick a file') : (zh ? '合成中…' : 'Busy…'),
        action: 'pick',
        icon: 'folder-open',
        style: 'primary',
      },
      { label: zh ? '看位置' : 'Folder', action: 'openfolder', style: 'plain' },
    ],
  })

  children.push({
    type: 'text',
    text: zh
      ? '支持 txt、md、docx。合成后是 MP3，退出 App 也能用播放器听。'
      : 'Supports txt, md, docx. Output MP3 plays outside the app.',
    tone: 'muted',
  })

  return { type: 'stack', title: zh ? '语音工坊' : 'Voice Studio', children }
}

/** 后台跑一次合成。 */
async function startJob({ src, base, voice, rate, jobId, name }) {
  job = { stage: 'start', done: 0, total: 0, chars: 0, name, voice, rate }
  running = { jobId, child: null }

  const progressPath = join(WORK_DIR, `${jobId}.json`)
  const poll = setInterval(async () => {
    if (!running || running.jobId !== jobId) {
      clearInterval(poll)
      return
    }
    const snap = await readProgress(progressPath)
    if (snap && (snap.stage === 'running' || snap.stage === 'start')) {
      job = { ...job, ...snap }
    }
  }, 600)

  try {
    const result = await runSynth({ src, base, voice, rate, jobId })
    clearInterval(poll)
    const snap = result.snapshot
    if (result.code === 0 && snap.stage === 'done') {
      job = {
        stage: 'done',
        name: base,
        chars: snap.chars,
        bytes: snap.bytes,
        total: snap.total,
        done: snap.total,
        voice,
        rate,
        dir: result.dir,
      }
    } else if (result.code !== 0) {
      job = {
        stage: 'error',
        name: base,
        message: snap.message ?? `合成失败（退出码 ${result.code}）`,
      }
    }
  } catch (error) {
    clearInterval(poll)
    job = { stage: 'error', message: String(error?.message ?? error).slice(0, 200) }
  } finally {
    running = null
    await rm(src, { force: true })
  }
}

export const name = 'dsh-go-voice-studio'

export function apply(ctx) {
  ctx.inject(['dshGo'], (ctx) => {
    // 输入框上方的胶囊：打开工坊面板。
    ctx.dshGo.on('open-studio', () => ({ open: 'panel:studio' }))

    ctx.dshGo.panel('studio', {
      view: (scope, caps) => buildView(caps),
      data: (scope, emit) => {
        emit(snapshotData())
        const timer = setInterval(() => emit(snapshotData()), 800)
        return () => clearInterval(timer)
      },
      actions: {
        // 由用户点按触发的系统文件选择器。
        pick: () => ({ type: 'pickFile', action: 'picked', maxFiles: 1 }),

        install: async (scope, event) => {
          const zh = zhOf(event?.locale)
          const ok = await installEdgeTts()
          return ok
            ? { toast: zh ? '装好了' : 'Installed', refresh: true }
            : { toast: zh ? `安装失败${lastInstallError ? `：${lastInstallError}` : ''}` : 'Install failed' }
        },

        picked: async (scope, event) => {
          const zh = zhOf(event?.locale)
          const value = event?.value
          if (!value || value.status === 'cancelled') return { toast: zh ? '没有选文件' : 'No file chosen' }
          if (value.status === 'error') return { toast: zh ? '选文件出错了' : 'File picker failed' }

          const file = (value.files ?? [])[0]
          if (!file) return { toast: zh ? '没有选文件' : 'No file chosen' }
          if (running) return { toast: zh ? '上一个还在合成，请等一下' : 'Still working on the last file' }

          const deps = await checkDeps()
          if (!deps.ok) {
            depsOk = deps
            return { toast: zh ? '先安装合成引擎' : 'Install the engine first', refresh: true }
          }

          const ext = extname(String(file.name ?? '')).toLowerCase()

          // 句柄只在这次回调里有效，必须当场把字节读走。
          let bytes
          try {
            bytes = await ctx.dshGo.readPickedFile(file.handle)
          } catch {
            return { toast: zh ? '读不到这个文件' : 'Cannot read that file' }
          }
          const buf = Buffer.from(bytes)
          const isDocx = ext === '.docx' || buf.subarray(0, 2).toString() === 'PK'

          if (!isDocx && ext && !ALLOWED_EXT.has(ext)) {
            return { toast: zh ? '这个格式还不支持，请用 txt 或 docx' : 'Use txt or docx' }
          }

          await mkdir(WORK_DIR, { recursive: true })
          const jobId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
          const staged = join(WORK_DIR, `${jobId}${isDocx ? '.docx' : '.txt'}`)
          await writeFile(staged, buf)

          const base = safeName(file.name)
          // 后台跑，点按立刻返回；面板靠轮询显示进度。
          void startJob({ src: staged, base, voice: prefs.voice, rate: prefs.rate, jobId, name: file.name })
          return { toast: zh ? '开始合成' : 'Started', refresh: true }
        },

        cancel: () => {
          if (running?.child) running.child.kill('SIGTERM')
          running = null
          job = { stage: 'idle' }
          return { toast: '已取消', refresh: true }
        },

        openfolder: async () => {
          const dir = (await resolveOutDir()) ?? '—'
          return { toast: `音频在：${dir}` }
        },
      },
    })
  })
}
