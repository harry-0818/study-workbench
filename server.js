import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const IMAGES_DIR = path.join(DATA_DIR, 'images');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const TOKEN_FILE = path.join(DATA_DIR, 'token');
const OCR_BIN = path.join(ROOT, 'bin', 'ocr');

const HOST = process.env.HOST || '0.0.0.0';
const BASE = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
const ENV_KEY = process.env.DEEPSEEK_API_KEY || '';
const DEFAULT_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const VISION_MODELS = ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'];

let ACCESS_TOKEN = '';
let activePort = Number(process.env.PORT) || 8787;
let stateCache = null;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(Object.assign(new Error('JSON 解析失败'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

/* ---------- 访问令牌：本机免密，局域网设备需扫码配对 ---------- */

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function isLoopback(req) {
  const addr = req.socket.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function authorized(req, url) {
  if (isLoopback(req)) return true;
  const provided = req.headers['x-token'] || url.searchParams.get('token') || '';
  return Boolean(ACCESS_TOKEN) && safeEqual(String(provided), ACCESS_TOKEN);
}

function lanAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(nets)) {
    if (/^(utun|bridge|awdl|llw|anpi|lo|gif|stf|p2p)/i.test(name)) continue;
    for (const addr of addrs || []) {
      if (addr.family === 'IPv4' && !addr.internal) out.push({ name, address: addr.address });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/* ---------- 共享数据：状态 + 图片 ---------- */

async function loadStateCache() {
  if (stateCache) return stateCache;
  try {
    stateCache = JSON.parse(await fsp.readFile(STATE_FILE, 'utf8'));
    if (!stateCache || typeof stateCache !== 'object') stateCache = { rev: 0, state: null };
  } catch {
    stateCache = { rev: 0, state: null };
  }
  return stateCache;
}

async function writeState(next) {
  const tmp = `${STATE_FILE}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(next));
  await fsp.rename(tmp, STATE_FILE);
  stateCache = next;
}

async function handleGetState(req, res) {
  const current = await loadStateCache();
  return json(res, 200, { rev: current.rev, state: current.state });
}

async function handlePutState(req, res) {
  const body = await readBody(req, 12 * 1024 * 1024);
  if (!body || typeof body.state !== 'object' || body.state === null) {
    return json(res, 400, { error: 'state 必须是对象' });
  }
  const current = await loadStateCache();
  const next = { rev: current.rev + 1, state: body.state, savedAt: Date.now() };
  await writeState(next);
  return json(res, 200, { rev: next.rev });
}

async function handleImageUpload(req, res) {
  const body = await readBody(req, 16 * 1024 * 1024);
  const raw = String(body.data || '');
  const match = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(raw);
  if (!match) return json(res, 400, { error: '图片格式不支持' });
  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length > 12 * 1024 * 1024) return json(res, 413, { error: '图片太大' });
  const name = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
  const target = path.join(IMAGES_DIR, name);
  await fsp.writeFile(target, buffer);
  return json(res, 200, { url: `/api/images/${name}`, bytes: buffer.length });
}

async function serveImage(req, res, name) {
  if (!/^[a-f0-9]{16,64}\.(jpg|png|webp|gif)$/.test(name)) return json(res, 404, { error: '图片不存在' });
  try {
    const stat = await fsp.stat(path.join(IMAGES_DIR, name));
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(name)] || 'image/jpeg',
      'Content-Length': stat.size,
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
    fs.createReadStream(path.join(IMAGES_DIR, name)).pipe(res);
  } catch {
    json(res, 404, { error: '图片不存在' });
  }
}

function handlePair(req, res) {
  const urls = lanAddresses().map((net) => ({
    name: net.name,
    address: net.address,
    url: `http://${net.address}:${activePort}/?token=${ACCESS_TOKEN}`,
  }));
  return json(res, 200, { urls, token: ACCESS_TOKEN, port: activePort });
}

/* ---------- 静态页面 ---------- */

async function serveStatic(req, res, urlPath) {
  const rel = decodeURIComponent(urlPath === '/' ? '/index.html' : urlPath);
  const file = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PUBLIC_DIR)) return json(res, 403, { error: '禁止访问' });
  try {
    const stat = await fsp.stat(file);
    if (!stat.isFile()) throw new Error('not a file');
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(file).pipe(res);
  } catch {
    json(res, 404, { error: '页面不存在' });
  }
}

/* ---------- 本机 OCR ---------- */

async function ensureOcrBinary() {
  try {
    await fsp.access(OCR_BIN, fs.constants.X_OK);
    return true;
  } catch { /* 需要编译 */ }
  try {
    const cache = path.join(ROOT, 'bin', 'mc');
    await fsp.mkdir(cache, { recursive: true });
    await new Promise((resolve, reject) => {
      const proc = spawn('swiftc', [
        '-O', '-module-cache-path', cache, '-Xcc', `-fmodules-cache-path=${cache}`,
        '-o', OCR_BIN, path.join(ROOT, 'bin', 'ocr.swift'),
      ], { stdio: 'ignore' });
      proc.on('error', reject);
      proc.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`swiftc 退出码 ${code}`))));
    });
    console.log('[OCR] 已编译本机识别组件');
    return true;
  } catch (err) {
    console.warn('[OCR] 组件不可用，拍照将依赖模型视觉能力：', err.message);
    return false;
  }
}

async function runOcr(buffer, ext) {
  const file = path.join(os.tmpdir(), `sw-ocr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`);
  await fsp.writeFile(file, buffer);
  try {
    const { stdout } = await execFileAsync(OCR_BIN, [file], { timeout: 25000, maxBuffer: 4 * 1024 * 1024 });
    return JSON.parse(String(stdout));
  } finally {
    fsp.unlink(file).catch(() => {});
  }
}

async function handleOcr(req, res) {
  const body = await readBody(req, 16 * 1024 * 1024);
  const raw = String(body.image || '').replace(/\s/g, '');
  const match = /^data:image\/(png|jpe?g|webp|gif|bmp|tiff);base64,([A-Za-z0-9+/=]+)$/.exec(raw);
  if (!match) return json(res, 400, { error: '图片格式不支持，请传 PNG / JPEG / WebP' });
  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length > 20 * 1024 * 1024) return json(res, 413, { error: '图片太大，请压缩后再试' });

  try {
    await fsp.access(OCR_BIN, fs.constants.X_OK);
  } catch {
    return json(res, 501, { error: '本机 OCR 组件未就绪（需要 macOS + Xcode 命令行工具）' });
  }

  try {
    const result = await runOcr(buffer, ext);
    if (!result || typeof result.text !== 'string') throw new Error('识别结果为空');
    return json(res, 200, { text: result.text, lines: result.lines || [], avgConfidence: result.avgConfidence || 0 });
  } catch (err) {
    return json(res, 500, { error: `识别失败：${err.message}` });
  }
}

/* ---------- DeepSeek 转发 ---------- */

async function handleChat(req, res) {
  const started = Date.now();
  const body = await readBody(req, 14 * 1024 * 1024);
  const { messages, model, temperature, tools, thinking } = body || {};
  if (!Array.isArray(messages) || messages.length === 0) {
    return json(res, 400, { error: 'messages 不能为空' });
  }
  const key = (req.headers['x-api-key'] || ENV_KEY || '').trim();
  if (!key) {
    return json(res, 401, { error: '还没有填写 DeepSeek API Key，请在右上角「设置」里填入。' });
  }

  const payload = {
    model: model || DEFAULT_MODEL,
    messages,
    stream: true,
    temperature: typeof temperature === 'number' ? temperature : 0.5,
    max_tokens: 4096,
  };

  // 只放行 DeepSeek 自带的服务端联网工具
  const ALLOWED_TOOLS = new Set(['deepseek_web_search', 'deepseek_read_url']);
  if (Array.isArray(tools)) {
    const safe = tools.filter((t) => t && ALLOWED_TOOLS.has(t.type)).slice(0, 2);
    if (safe.length) payload.tools = safe;
  }
  if (thinking && typeof thinking === 'object' && ['enabled', 'disabled'].includes(thinking.type)) {
    payload.thinking = { type: thinking.type };
  }

  const controller = new AbortController();
  req.on('close', () => controller.abort());

  let upstream;
  try {
    upstream = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, Accept: 'text/event-stream' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (err) {
    return json(res, 502, { error: `连不上 DeepSeek：${err.message}` });
  }

  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '');
    let detail = text;
    try {
      const parsed = JSON.parse(text);
      detail = parsed?.error?.message || text;
    } catch { /* keep raw */ }
    return json(res, upstream.status, { error: detail || `DeepSeek 返回 ${upstream.status}` });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();

  const stream = Readable.fromWeb(upstream.body);
  stream.on('error', () => res.end());
  stream.pipe(res);
  res.on('close', () => stream.destroy());
  console.log(`[讲题] ${payload.model} 完成 ${Date.now() - started}ms`);
}

/* ---------- 路由 ---------- */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    const publicImage = req.method === 'GET' && url.pathname.startsWith('/api/images/');
    if (url.pathname.startsWith('/api/') && url.pathname !== '/api/status' && !publicImage && !authorized(req, url)) {
      return json(res, 401, { error: '这台设备还没配对，请在电脑上扫码连接', needPair: true });
    }

    if (req.method === 'GET' && url.pathname === '/api/status') {
      return json(res, 200, {
        hasEnvKey: Boolean(ENV_KEY),
        model: DEFAULT_MODEL,
        visionModels: VISION_MODELS,
        ocr: fs.existsSync(OCR_BIN),
        base: BASE,
        today: new Date().toISOString(),
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/state') return await handleGetState(req, res);
    if (req.method === 'PUT' && url.pathname === '/api/state') return await handlePutState(req, res);
    if (req.method === 'POST' && url.pathname === '/api/images') return await handleImageUpload(req, res);
    if (req.method === 'GET' && url.pathname === '/api/pair') return handlePair(req, res);
    if (req.method === 'POST' && url.pathname === '/api/chat') return await handleChat(req, res);
    if (req.method === 'POST' && url.pathname === '/api/ocr') return await handleOcr(req, res);

    const imageMatch = /^\/api\/images\/([a-f0-9]+\.(?:jpg|png|webp|gif))$/.exec(url.pathname);
    if (req.method === 'GET' && imageMatch) return await serveImage(req, res, imageMatch[1]);

    if (req.method === 'GET' || req.method === 'HEAD') return await serveStatic(req, res, url.pathname);
    json(res, 405, { error: '不支持的请求方法' });
  } catch (err) {
    if (res.headersSent) return res.end();
    json(res, err.status || 500, { error: err.message || '服务器内部错误' });
  }
});

function listen(port, attemptsLeft = 12) {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && attemptsLeft > 0) {
      listen(port + 1, attemptsLeft - 1);
    } else {
      console.error('启动失败：', err.message);
      process.exit(1);
    }
  });
  server.listen(port, HOST, () => {
    activePort = server.address().port;
    const lan = lanAddresses();
    console.log('');
    console.log('  📚 高中学习工作台已启动');
    console.log(`  ➜  本机   http://127.0.0.1:${activePort}`);
    for (const net of lan) {
      console.log(`  ➜  手机   http://${net.address}:${activePort}/?token=${ACCESS_TOKEN}`);
    }
    if (lan.length === 0) console.log('  · 没检测到局域网地址，手机可能连不上');
    console.log('');
    console.log(ENV_KEY ? '  ✓ 已检测到环境变量 DEEPSEEK_API_KEY' : '  · API Key 请在页面右上角「设置」中填写（只存在本机浏览器）');
    console.log('  · 手机和电脑连同一个 Wi-Fi；点页面右上角 📱 可显示配对二维码');
    if (HOST === '0.0.0.0') console.log('  · 若 macOS 弹出防火墙提示，请选择「允许」');
    console.log('  按 Ctrl+C 停止服务');
    console.log('');
    if (process.env.AUTO_OPEN === '1') {
      spawn('open', [`http://127.0.0.1:${activePort}`], { detached: true, stdio: 'ignore' }).unref();
    }
  });
}

async function main() {
  await fsp.mkdir(IMAGES_DIR, { recursive: true });
  try {
    ACCESS_TOKEN = (await fsp.readFile(TOKEN_FILE, 'utf8')).trim();
  } catch { /* 首次启动 */ }
  if (!ACCESS_TOKEN) {
    ACCESS_TOKEN = crypto.randomBytes(18).toString('hex');
    await fsp.writeFile(TOKEN_FILE, ACCESS_TOKEN, { mode: 0o600 });
  }
  await ensureOcrBinary().then((ok) => { if (ok) console.log('[OCR] 本机识别组件就绪'); });
  listen(Number(process.env.PORT) || 8787);
}

main();
