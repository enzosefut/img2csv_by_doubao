require('dotenv').config();
const path = require('path');
const fs = require('fs');
const express = require('express');
const multer = require('multer');
const axios = require('axios');
const cors = require('cors');
const { stringify } = require('csv-stringify');
const { stringify: stringifySync } = require('csv-stringify/sync');

const app = express();
const PORT = process.env.PORT || 3000;
// ARK 基础配置（可通过 .env 覆盖）
const ARK_BASE_URL = process.env.ARK_BASE_URL || 'https://ark.cn-beijing.volces.com';
const ARK_COMPLETIONS_PATH = process.env.ARK_COMPLETIONS_PATH || '/api/v3/chat/completions';
const ARK_TIMEOUT_MS = Number(process.env.ARK_TIMEOUT_MS || 180000);
const MODEL_ID = process.env.ARK_MODEL || process.env.DOUABO_VISION_MODEL || 'doubao-1.5-vision-pro-32k-250115';
const ARK_IMAGE_TYPE = (process.env.ARK_IMAGE_TYPE || 'image_url').toLowerCase(); // image_url | input_image
const ARK_IMAGE_SHAPE = (process.env.ARK_IMAGE_SHAPE || 'object').toLowerCase(); // object | string
const ARK_IMAGE_INCLUDE_DETAIL = String(process.env.ARK_IMAGE_INCLUDE_DETAIL || 'false').toLowerCase() === 'true';

function buildAxiosConfig(baseConfig = {}) {
  const cfg = { ...baseConfig };
  cfg.maxBodyLength = Infinity;
  cfg.maxContentLength = Infinity;
  // 1) 显式代理配置（优先）
  const proxyHost = process.env.PROXY_HOST;
  const proxyPort = process.env.PROXY_PORT;
  const proxyProtocol = process.env.PROXY_PROTOCOL || 'http';
  const proxyUsername = process.env.PROXY_USERNAME;
  const proxyPassword = process.env.PROXY_PASSWORD;
  if (proxyHost && proxyPort) {
    cfg.proxy = {
      protocol: proxyProtocol,
      host: proxyHost,
      port: Number(proxyPort),
      auth: proxyUsername ? { username: proxyUsername, password: proxyPassword || '' } : undefined
    };
    return cfg;
  }
  // 2) 解析标准环境变量（HTTPS_PROXY / HTTP_PROXY）
  const envProxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
  if (envProxy) {
    try {
      const u = new URL(envProxy);
      cfg.proxy = {
        protocol: u.protocol.replace(':', ''),
        host: u.hostname,
        port: Number(u.port || (u.protocol === 'https:' ? 443 : 80)),
        auth: u.username ? { username: decodeURIComponent(u.username), password: decodeURIComponent(u.password || '') } : undefined
      };
    } catch {}
  }
  return cfg;
}

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// static files
app.use('/', express.static(path.join(__dirname, 'public')));

// 默认提示词（可通过 .env 的 TABLE_PROMPT 覆盖）
const DEFAULT_PROMPT = process.env.TABLE_PROMPT || '请从图片中识别表格内容，并严格以 CSV 纯文本格式输出：\n- 仅输出 CSV，无需任何解释性文字或 Markdown 代码块；\n- 逗号分隔，必要时对包含逗号或换行的单元格使用双引号；\n- 按图片中的表格原始顺序逐行输出。';

// 默认输出目录（可通过 .env 的 DEFAULT_OUTPUT_DIR 覆盖）
const DEFAULT_OUTPUT_DIR = process.env.DEFAULT_OUTPUT_DIR || path.join(__dirname, 'output');

// ensure default output dir存在
if (!fs.existsSync(DEFAULT_OUTPUT_DIR)) fs.mkdirSync(DEFAULT_OUTPUT_DIR, { recursive: true });

// multer storage (memory)
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

// util: call Doubao Vision
async function callDoubaoVision({ prompt, imageBuffer, filename }) {
  const apiKey = process.env.ARK_API_KEY;
  if (!apiKey) throw new Error('Missing ARK_API_KEY in .env');
  const base64 = imageBuffer.toString('base64');
  const imgMime = filename.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
  // 构建多种兼容格式
  const dataUrl = `data:${imgMime};base64,${base64}`;
  let imagePayload;
  if (ARK_IMAGE_TYPE === 'input_image') {
    if (ARK_IMAGE_SHAPE === 'string') {
      imagePayload = { type: 'input_image', image_url: dataUrl };
    } else {
      imagePayload = { type: 'input_image', image_url: { url: dataUrl } };
    }
  } else { // image_url
    if (ARK_IMAGE_SHAPE === 'string') {
      imagePayload = { type: 'image_url', image_url: dataUrl };
    } else {
      imagePayload = { type: 'image_url', image_url: { url: dataUrl } };
    }
  }
  if (ARK_IMAGE_INCLUDE_DETAIL) {
    imagePayload.detail = 'high';
  }
  const payload = {
    model: MODEL_ID,
    stream: false,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt || DEFAULT_PROMPT },
          imagePayload
        ]
      }
    ]
  };

  try {
    const axiosConfig = buildAxiosConfig({
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      timeout: ARK_TIMEOUT_MS
    });
    const resp = await axios.post(`${ARK_BASE_URL}${ARK_COMPLETIONS_PATH}`, payload, axiosConfig);

    const content = resp?.data?.choices?.[0]?.message?.content;
    if (!content) throw new Error('Empty content from model');
    return typeof content === 'string' ? content : JSON.stringify(content);
  } catch (err) {
    const isAxios = !!(err && err.isAxiosError);
    const status = err?.response?.status;
    const statusText = err?.response?.statusText;
    const dataSnippet = typeof err?.response?.data === 'string'
      ? err.response.data.slice(0, 500)
      : (err?.response?.data ? JSON.stringify(err.response.data).slice(0, 500) : undefined);
    const code = err?.code;
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
      throw new Error(`DNS 解析失败：无法解析 ${ARK_BASE_URL}，请检查本机 DNS 或代理设置`);
    }
    if (code === 'ECONNABORTED' || /timeout/i.test(err?.message || '')) {
      throw new Error(`请求超时（${ARK_TIMEOUT_MS}ms）：可能未能连通 ${ARK_BASE_URL}${ARK_COMPLETIONS_PATH} 或网络过慢`);
    }
    if (isAxios && status) {
      throw new Error(`HTTP ${status} ${statusText || ''}：${dataSnippet || '无响应体'}`.trim());
    }
    throw new Error(err?.message || String(err));
  }
}

// process queue: sequential processing of images
let processing = false;

app.post('/api/process', upload.array('images', 20), async (req, res) => {
  if (processing) return res.status(409).json({ message: 'Processing in progress, try later.' });
  // Early validation: ensure API key exists
  if (!process.env.ARK_API_KEY) {
    return res.status(400).json({ message: '环境未配置：缺少 ARK_API_KEY。请在项目根目录创建 .env 并设置 ARK_API_KEY，然后重启服务。' });
  }
  processing = true;

  try {
    const files = req.files || [];
    // 固定使用服务端配置的提示词
    const prompt = DEFAULT_PROMPT;

    // 解析CSV保存目录
    let outDir = DEFAULT_OUTPUT_DIR;
    const userDirRaw = (req.body.csv_dir || '').toString().trim();
    if (userDirRaw) {
      // 若为绝对路径，直接采用；否则当作相对项目根目录
      const candidate = path.isAbsolute(userDirRaw) ? userDirRaw : path.resolve(__dirname, userDirRaw);
      try {
        fs.mkdirSync(candidate, { recursive: true });
        outDir = candidate;
      } catch (e) {
        // 若创建失败，保持默认目录
      }
    }

    if (files.length === 0) {
      processing = false;
      return res.status(400).json({ message: 'No files uploaded' });
    }

    const results = [];

    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      try {
        const content = await callDoubaoVision({ prompt, imageBuffer: f.buffer, filename: f.originalname });
        results.push({ filename: f.originalname, content });
      } catch (err) {
        results.push({ filename: f.originalname, error: err.message || String(err) });
      }
    }

    // merge to CSV
    const csvRows = [];
    for (const r of results) {
      if (r.error) {
        csvRows.push(['__error__', r.filename, r.error]);
        continue;
      }
      const text = r.content.trim();
      const looksCsv = /[,\t;].*\n/.test(text) || text.split('\n').some(line => line.includes(','));
      if (looksCsv) {
        const lines = text.split(/\r?\n/).filter(Boolean);
        lines.forEach((line) => {
          csvRows.push([r.filename, ...line.split(',')]);
        });
      } else {
        csvRows.push([r.filename, text]);
      }
    }

    const outPath = path.join(outDir, `doubao_tables_${Date.now()}.csv`);
    // Create CSV content in memory as well
    const csvContent = stringifySync(csvRows);
    await new Promise((resolve, reject) => {
      const stringifier = stringify(csvRows);
      const ws = fs.createWriteStream(outPath);
      stringifier.on('error', reject);
      ws.on('error', reject);
      ws.on('finish', resolve);
      stringifier.pipe(ws);
    });

    processing = false;
    res.json({
      message: 'Processed',
      results,
      csv_path: outPath,
      csv_dir: outDir,
      csv_text: csvContent
    });
  } catch (e) {
    processing = false;
    res.status(500).json({ message: 'Server error', error: e.message || String(e) });
  }
});

// 新增：逐张处理接口，便于前端实时展示进度
app.post('/api/process-one', upload.single('image'), async (req, res) => {
  try {
    if (!process.env.ARK_API_KEY) {
      return res.status(400).json({ message: '环境未配置：缺少 ARK_API_KEY。请在项目根目录创建 .env 并设置 ARK_API_KEY，然后重启服务。' });
    }
    const f = req.file;
    if (!f) return res.status(400).json({ message: 'No file uploaded' });
    const prompt = DEFAULT_PROMPT;
    try {
      const content = await callDoubaoVision({ prompt, imageBuffer: f.buffer, filename: f.originalname });
      return res.json({ filename: f.originalname, content });
    } catch (err) {
      return res.json({ filename: f.originalname, error: err.message || String(err) });
    }
  } catch (e) {
    res.status(500).json({ message: 'Server error', error: e.message || String(e) });
  }
});

// 新增：按前端提供的 results 汇总保存 CSV（与批处理一致的合并逻辑）
app.post('/api/save-csv', async (req, res) => {
  try {
    const results = Array.isArray(req.body?.results) ? req.body.results : [];
    let outDir = DEFAULT_OUTPUT_DIR;
    const userDirRaw = (req.body?.csv_dir || '').toString().trim();
    if (userDirRaw) {
      const candidate = path.isAbsolute(userDirRaw) ? userDirRaw : path.resolve(__dirname, userDirRaw);
      try {
        fs.mkdirSync(candidate, { recursive: true });
        outDir = candidate;
      } catch {}
    }

    const csvRows = [];
    for (const r of results) {
      if (!r) continue;
      if (r.error) {
        csvRows.push(['__error__', r.filename || '', r.error]);
        continue;
      }
      const text = (r.content || '').toString().trim();
      const looksCsv = /[\,\t;].*\n/.test(text) || text.split('\n').some(line => line.includes(','));
      if (looksCsv) {
        const lines = text.split(/\r?\n/).filter(Boolean);
        lines.forEach(line => csvRows.push([r.filename || '', ...line.split(',')]));
      } else {
        csvRows.push([r.filename || '', text]);
      }
    }

    const outPath = path.join(outDir, `doubao_tables_${Date.now()}.csv`);
    const csvContent = stringifySync(csvRows);
    await new Promise((resolve, reject) => {
      const stringifier = stringify(csvRows);
      const ws = fs.createWriteStream(outPath);
      stringifier.on('error', reject);
      ws.on('error', reject);
      ws.on('finish', resolve);
      stringifier.pipe(ws);
    });

    res.json({ ok: true, csv_path: outPath, csv_dir: outDir, csv_text: csvContent });
  } catch (e) {
    res.status(500).json({ ok: false, message: 'Server error', error: e.message || String(e) });
  }
});
// API for directory listing (to support folder browser)
app.get('/api/directories', (req, res) => {
  try {
    const { path: reqPath = '' } = req.query;
    let targetPath;

    if (!reqPath || reqPath === '/') {
      // Return drives on Windows or root directories
      if (process.platform === 'win32') {
        const drives = ['C:', 'D:', 'E:', 'F:', 'G:', 'H:'];
        const validDrives = drives.filter(drive => {
          try {
            fs.accessSync(drive + '\\');
            return true;
          } catch {
            return false;
          }
        });
        return res.json({
          current: '/',
          parent: null,
          directories: validDrives.map(drive => ({ name: drive, path: drive + '\\' }))
        });
      } else {
        targetPath = '/';
      }
    } else {
      targetPath = reqPath;
    }

    if (!fs.existsSync(targetPath)) {
      return res.status(404).json({ error: 'Path not found' });
    }

    const stat = fs.statSync(targetPath);
    if (!stat.isDirectory()) {
      return res.status(400).json({ error: 'Path is not a directory' });
    }

    const items = fs.readdirSync(targetPath);
    const directories = [];

    for (const item of items) {
      try {
        const itemPath = path.join(targetPath, item);
        const itemStat = fs.statSync(itemPath);
        if (itemStat.isDirectory()) {
          directories.push({
            name: item,
            path: itemPath
          });
        }
      } catch {
        // Skip items that can't be accessed
      }
    }

    const parent = targetPath === '/' ? null : path.dirname(targetPath);

    res.json({
      current: targetPath,
      parent,
      directories: directories.sort((a, b) => a.name.localeCompare(b.name))
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to read directory' });
  }
});

// 健康检查：用于快速判断服务端是否可达 ARK 域名
app.get('/api/health', async (req, res) => {
  try {
    // 仅做一次快速握手测试，不要求 200 成功，只要能建立 TLS/返回响应即可视为联通
    const axiosConfig = buildAxiosConfig({ timeout: 5000 });
    await axios.get(ARK_BASE_URL, axiosConfig).catch(() => null);
    res.json({
      ok: true,
      ark_base_url: ARK_BASE_URL,
      ark_path: ARK_COMPLETIONS_PATH,
      model: MODEL_ID,
      timeout_ms: ARK_TIMEOUT_MS
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message || String(e) });
  }
});

// 纯文本连通性测试：验证 POST 到 /chat/completions 是否可用
app.get('/api/test-ark', async (req, res) => {
  try {
    const payload = {
      model: MODEL_ID,
      stream: false,
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'ping' }] }
      ]
    };
    const axiosConfig = buildAxiosConfig({
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.ARK_API_KEY || ''}`
      },
      timeout: Math.min(ARK_TIMEOUT_MS, 15000)
    });
    const t0 = Date.now();
    const resp = await axios.post(`${ARK_BASE_URL}${ARK_COMPLETIONS_PATH}`, payload, axiosConfig);
    const dt = Date.now() - t0;
    res.json({ ok: true, ms: dt, status: resp.status, usage: resp.data?.usage, choice_preview: resp.data?.choices?.[0]?.message?.content?.slice?.(0, 100) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// 极小图片连通性测试：验证带 image 的 Body 是否被网络/代理拦截
app.get('/api/test-ark-image', async (req, res) => {
  try {
    // 1x1 透明 PNG
    const tinyBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAuMBg2c8bN8AAAAASUVORK5CYII=';
    const dataUrl = `data:image/png;base64,${tinyBase64}`;
    let imageContent;
    if (ARK_IMAGE_TYPE === 'input_image') {
      imageContent = (ARK_IMAGE_SHAPE === 'string')
        ? { type: 'input_image', image_url: dataUrl }
        : { type: 'input_image', image_url: { url: dataUrl } };
    } else {
      imageContent = (ARK_IMAGE_SHAPE === 'string')
        ? { type: 'image_url', image_url: dataUrl }
        : { type: 'image_url', image_url: { url: dataUrl } };
    }
    if (ARK_IMAGE_INCLUDE_DETAIL) imageContent.detail = 'high';
    const payload = {
      model: MODEL_ID,
      stream: false,
      messages: [
        { role: 'user', content: [ { type: 'text', text: '请描述图片内容（测试）' }, imageContent ] }
      ]
    };
    const axiosConfig = buildAxiosConfig({
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.ARK_API_KEY || ''}`
      },
      timeout: Math.min(ARK_TIMEOUT_MS, 20000)
    });
    const t0 = Date.now();
    const resp = await axios.post(`${ARK_BASE_URL}${ARK_COMPLETIONS_PATH}`, payload, axiosConfig);
    const dt = Date.now() - t0;
    res.json({ ok: true, ms: dt, status: resp.status, usage: resp.data?.usage, choice_preview: resp.data?.choices?.[0]?.message?.content?.slice?.(0, 100) });
  } catch (err) {
    const status = err?.response?.status;
    const statusText = err?.response?.statusText;
    const body = err?.response?.data;
    res.status(500).json({ ok: false, error: err?.message || String(err), http_status: status, http_status_text: statusText, response_body: body });
  }
});

app.listen(PORT, () => {
  const hasKey = !!process.env.ARK_API_KEY;
  console.log(`Server listening on http://localhost:${PORT}`);
  console.log(`ARK_API_KEY ${hasKey ? '已配置' : '缺失'}（如刚修改 .env，请重启服务器生效）`);
  console.log(`ARK_BASE_URL: ${ARK_BASE_URL}`);
  console.log(`ARK_COMPLETIONS_PATH: ${ARK_COMPLETIONS_PATH}`);
  console.log(`MODEL_ID: ${MODEL_ID}`);
  console.log(`ARK_TIMEOUT_MS: ${ARK_TIMEOUT_MS}`);
});