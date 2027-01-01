import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getLocalLanIp, loadConfig, loadOrCreateToken, saveConfig } from './config.js';
import { EventHub } from './events.js';
import { DemoCluster } from './nodes/demo.js';
import * as redmiNode from './nodes/redmi.js';
import * as ubuntuNode from './nodes/ubuntu.js';
import { isLoopbackAddress, safeEqual } from './security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Corpo da requisicao excede o limite permitido.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('JSON invalido.'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(res, reqPath) {
  const clean = reqPath === '/' ? '/index.html' : reqPath;
  const resolved = path.resolve(PUBLIC_DIR, '.' + clean);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(resolved, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(resolved);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(content);
  });
}

export function createNodeDockServer({
  demoMode = false,
  configPath = path.join(ROOT_DIR, 'config.local.json'),
  tokenPath = path.join(ROOT_DIR, '.api-token'),
} = {}) {
  const eventHub = new EventHub();
  const demo = demoMode ? new DemoCluster() : null;
  const apiToken = loadOrCreateToken(tokenPath);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;
      const config = loadConfig(configPath);
      const isLocal = isLoopbackAddress(req.socket.remoteAddress);

      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          service: 'nodedock',
          mode: demoMode ? 'demo' : 'live',
          timestamp: new Date().toISOString(),
        });
      }

      // Ingestao de eventos de bots na LAN (sempre exige X-Painel-Token)
      if (req.method === 'POST' && pathname === '/api/events/ingest') {
        const provided = req.headers['x-painel-token'] || '';
        if (!safeEqual(provided, apiToken)) {
          return sendJson(res, 401, { ok: false, error: 'X-Painel-Token ausente ou invalido.' });
        }
        const body = await readJsonBody(req);
        const evt = eventHub.push(body);
        return sendJson(res, 202, { ok: true, id: evt.id });
      }

      // Rotas administrativas: loopback por padrao, ou LAN somente se allowLanUi=true + token
      if (!isLocal) {
        const provided = req.headers['x-painel-token'] || url.searchParams.get('token') || '';
        if (!config.allowLanUi || !safeEqual(provided, apiToken)) {
          return sendJson(res, 403, { ok: false, error: 'Acesso permitido apenas em 127.0.0.1.' });
        }
      }

      // === SSE & Eventos ===
      if (req.method === 'GET' && pathname === '/api/events/stream') {
        eventHub.attachSse(req, res);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/events') {
        const bot = url.searchParams.get('bot') || 'all';
        const level = url.searchParams.get('level') || 'all';
        const category = url.searchParams.get('category') || 'all';
        const q = url.searchParams.get('q') || '';
        const limit = url.searchParams.get('limit') || '200';

        const remote = demo
          ? { ok: true, events: demo.remoteEvents }
          : await redmiNode.getBotAuditEvents(config.redmi, bot, limit);

        const merged = eventHub.mergeAndFilter(remote.events, { bot, level, category, q, limit });
        return sendJson(res, 200, {
          ok: true,
          mode: demoMode ? 'demo' : 'live',
          remoteConnected: remote.ok,
          ingestUrl: `http://${getLocalLanIp(config.redmi.sshIp)}:${Number(config.port) || 3847}/api/events/ingest`,
          ...merged,
        });
      }

      // === Overview Multi-No ===
      if (req.method === 'GET' && pathname === '/api/overview') {
        const mode = url.searchParams.get('mode') || config.redmi.connectionMode || 'auto';
        const [redmi, ubuntu] = demo
          ? [demo.getRedmiOverview(), demo.getUbuntuOverview()]
          : await Promise.all([
              redmiNode.getRedmiOverview(config.redmi, mode),
              ubuntuNode.getUbuntuOverview(config.ubuntu),
            ]);

        return sendJson(res, 200, {
          ok: true,
          mode: demoMode ? 'demo' : 'live',
          timestamp: Date.now(),
          ingestUrl: `http://${getLocalLanIp(config.redmi.sshIp)}:${Number(config.port) || 3847}/api/events/ingest`,
          redmi,
          ubuntu,
        });
      }

      // === Config ===
      if (req.method === 'GET' && pathname === '/api/config') {
        return sendJson(res, 200, {
          ok: true,
          mode: demoMode ? 'demo' : 'live',
          config: {
            ...config,
            apiToken,
            ingestUrl: `http://${getLocalLanIp(config.redmi.sshIp)}:${Number(config.port) || 3847}/api/events/ingest`,
          },
        });
      }

      if (req.method === 'POST' && pathname === '/api/config') {
        const body = await readJsonBody(req);
        const updated = {
          ...config,
          allowLanUi: typeof body.allowLanUi === 'boolean' ? body.allowLanUi : config.allowLanUi,
          redmi: { ...config.redmi, ...(body.redmi || {}) },
          ubuntu: { ...config.ubuntu, ...(body.ubuntu || {}) },
        };
        saveConfig(configPath, updated);
        return sendJson(res, 200, { ok: true, config: updated });
      }

      // === No Redmi (Bots Discord / PM2 / ADB) ===
      if (req.method === 'POST' && pathname === '/api/adb/forward') {
        const result = demo ? { ok: true, output: '[DEMO] adb forward tcp:8022 ativo.' } : await redmiNode.adbForwardSsh(config.redmi);
        return sendJson(res, result.ok ? 200 : 500, result);
      }

      if (req.method === 'POST' && pathname === '/api/bots') {
        const body = await readJsonBody(req);
        const result = demo ? demo.addBot(body) : await redmiNode.addBot(config.redmi, body, body.mode);
        if (result.ok) {
          eventHub.push({
            bot: body.name || 'nodedock',
            level: 'info',
            category: 'deploy',
            event: 'bot_added',
            summary: `Bot '${body.name}' adicionado ao painel.`,
          });
        }
        return sendJson(res, result.ok ? 201 : 400, {
          ok: result.ok,
          output: result.output || [result.stdout, result.stderr].filter(Boolean).join('\n').trim(),
        });
      }

      const botActionMatch = pathname.match(/^\/api\/bots\/([^/]+)\/action$/);
      if (req.method === 'POST' && botActionMatch) {
        const name = decodeURIComponent(botActionMatch[1]);
        const body = await readJsonBody(req);
        const result = demo
          ? demo.runBotAction(name, body.action)
          : await redmiNode.runBotAction(config.redmi, name, body.action, body.mode);
        return sendJson(res, result.ok ? 200 : 400, {
          ok: result.ok,
          output: result.output || [result.stdout, result.stderr].filter(Boolean).join('\n').trim(),
        });
      }

      const botPullMatch = pathname.match(/^\/api\/bots\/([^/]+)\/pull$/);
      if (req.method === 'POST' && botPullMatch) {
        const name = decodeURIComponent(botPullMatch[1]);
        const body = await readJsonBody(req);
        const result = demo
          ? demo.pullBot(name)
          : await redmiNode.pullAndRestartBot(config.redmi, name, body.installDeps !== false, body.mode);
        return sendJson(res, result.ok ? 200 : 400, {
          ok: result.ok,
          output: result.output || [result.stdout, result.stderr].filter(Boolean).join('\n').trim(),
        });
      }

      const botLogsMatch = pathname.match(/^\/api\/bots\/([^/]+)\/logs$/);
      if (req.method === 'GET' && botLogsMatch) {
        const name = decodeURIComponent(botLogsMatch[1]);
        const lines = url.searchParams.get('lines') || '100';
        const result = demo
          ? demo.getBotLogs(name)
          : await redmiNode.getBotLogs(config.redmi, name, lines);
        return sendJson(res, result.ok ? 200 : 500, {
          ok: result.ok,
          logs: result.logs || result.stdout || result.stderr,
        });
      }

      // === No Ubuntu (Instancias / Arquivos / Upload Pasta & ZIP / RAM / RCON) ===
      if (req.method === 'GET' && pathname === '/api/ubuntu/instances') {
        const result = demo
          ? { ok: true, instances: demo.getUbuntuOverview().instances }
          : await ubuntuNode.listUbuntuInstances(config.ubuntu);
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/ubuntu/instances/create') {
        const body = await readJsonBody(req);
        const result = demo
          ? demo.createInstance(body.name)
          : await ubuntuNode.createUbuntuInstance(config.ubuntu, body.name);
        if (!demo && result.ok) {
          const roots = new Set([...(config.ubuntu.allowedRoots || []), result.path]);
          config.ubuntu.serverDir = result.path;
          config.ubuntu.allowedRoots = [...roots];
          saveConfig(configPath, config);
        }
        return sendJson(res, 201, result);
      }

      if (req.method === 'POST' && pathname === '/api/ubuntu/instances/select') {
        const body = await readJsonBody(req);
        if (demo) {
          return sendJson(res, 200, demo.selectInstance(body.path || body.name));
        }
        const instances = await ubuntuNode.listUbuntuInstances(config.ubuntu);
        const found = instances.instances.find((i) => i.path === body.path || i.name === body.name);
        if (!found) return sendJson(res, 404, { ok: false, error: 'Instancia nao encontrada no Ubuntu.' });
        const roots = new Set([...(config.ubuntu.allowedRoots || []), found.path]);
        config.ubuntu.serverDir = found.path;
        config.ubuntu.allowedRoots = [...roots];
        saveConfig(configPath, config);
        return sendJson(res, 200, { ok: true, serverDir: found.path });
      }

      if (req.method === 'POST' && pathname === '/api/ubuntu/instances/delete') {
        const body = await readJsonBody(req);
        const result = demo
          ? demo.deleteInstance(body.name)
          : await ubuntuNode.deleteUbuntuInstance(config.ubuntu, body.name);
        if (!demo && result.ok) {
          config.ubuntu.allowedRoots = (config.ubuntu.allowedRoots || []).filter((r) => r !== result.deleted);
          if (config.ubuntu.serverDir === result.deleted) {
            const rest = await ubuntuNode.listUbuntuInstances(config.ubuntu).catch(() => ({ instances: [] }));
            if (rest.instances?.[0]?.path) {
              config.ubuntu.serverDir = rest.instances[0].path;
            }
          }
          saveConfig(configPath, config);
        }
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/ubuntu/files/wipe-all') {
        const body = await readJsonBody(req);
        const result = demo
          ? demo.wipeInstance()
          : await ubuntuNode.wipeUbuntuInstanceContents(config.ubuntu, body.rootDir || '');
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/ubuntu/ram') {
        const body = await readJsonBody(req);
        const result = demo ? demo.updateRam(body) : await ubuntuNode.updateUbuntuRam(config.ubuntu, body);
        return sendJson(res, 200, result);
      }

      if (req.method === 'GET' && pathname === '/api/ubuntu/files') {
        const relPath = url.searchParams.get('path') || '';
        const rootDir = url.searchParams.get('root') || '';
        const result = demo ? demo.listFiles(relPath) : await ubuntuNode.listUbuntuFiles(config.ubuntu, relPath, rootDir);
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/ubuntu/files/upload') {
        const contentType = String(req.headers['content-type'] || '').toLowerCase();
        if (contentType.includes('application/octet-stream')) {
          const relDir = url.searchParams.get('relDir') || '';
          const filename = url.searchParams.get('filename') || '';
          const relFilePath = url.searchParams.get('relFilePath') || '';
          const rootDir = url.searchParams.get('rootDir') || '';
          if (demo) {
            let size = 0;
            for await (const chunk of req) size += chunk.length;
            return sendJson(res, 201, demo.uploadFile({ filename: filename || relFilePath.split('/').pop(), size }));
          }
          const result = await ubuntuNode.uploadUbuntuFileStream(config.ubuntu, {
            relDir,
            filename,
            relFilePath,
            rootDir,
            stream: req,
            maxBytes: 512 * 1024 * 1024,
          });
          return sendJson(res, 201, result);
        }

        // Compatibilidade retroativa: JSON base64 (ate 200 MB)
        const body = await readJsonBody(req, 200 * 1024 * 1024);
        const buffer = Buffer.from(String(body.contentBase64 || ''), 'base64');
        const result = demo
          ? demo.uploadFile({ filename: body.filename || (body.relFilePath || '').split('/').pop(), size: buffer.length })
          : await ubuntuNode.uploadUbuntuFile(config.ubuntu, {
              relDir: body.relDir || '',
              filename: body.filename || '',
              relFilePath: body.relFilePath || '',
              buffer,
              rootDir: body.rootDir || '',
            });
        return sendJson(res, 201, result);
      }

      if (req.method === 'POST' && pathname === '/api/ubuntu/files/upload-zip') {
        const contentType = String(req.headers['content-type'] || '').toLowerCase();
        if (contentType.includes('application/octet-stream')) {
          const relDir = url.searchParams.get('relDir') || '';
          const rootDir = url.searchParams.get('rootDir') || '';
          if (demo) {
            for await (const _chunk of req) {
              // drena stream
            }
            return sendJson(res, 201, demo.extractZip());
          }
          const result = await ubuntuNode.uploadAndExtractZip(config.ubuntu, {
            relDir,
            rootDir,
            stream: req,
            maxBytes: 512 * 1024 * 1024,
          });
          return sendJson(res, 201, result);
        }

        // Compatibilidade retroativa: JSON base64 (ate 350 MB)
        const body = await readJsonBody(req, 350 * 1024 * 1024);
        const buffer = Buffer.from(String(body.contentBase64 || ''), 'base64');
        const result = demo
          ? demo.extractZip()
          : await ubuntuNode.uploadAndExtractZip(config.ubuntu, {
              relDir: body.relDir || '',
              buffer,
              rootDir: body.rootDir || '',
            });
        return sendJson(res, 201, result);
      }

      if (req.method === 'POST' && pathname === '/api/ubuntu/files/toggle-mod') {
        const body = await readJsonBody(req);
        const result = demo
          ? demo.toggleMod(body.relPath)
          : await ubuntuNode.toggleUbuntuMod(config.ubuntu, body);
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/ubuntu/files/delete') {
        const body = await readJsonBody(req);
        const result = demo
          ? demo.deleteFile(body.relPath)
          : await ubuntuNode.deleteUbuntuFile(config.ubuntu, body);
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/ubuntu/files/clear') {
        const body = await readJsonBody(req);
        const result = demo
          ? demo.clearFolder(body.folderName)
          : await ubuntuNode.clearUbuntuFolder(config.ubuntu, body);
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/ubuntu/server') {
        const body = await readJsonBody(req);
        const result = demo
          ? demo.controlServer(body.action)
          : await ubuntuNode.controlUbuntuServer(config.ubuntu, body.action);
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (req.method === 'POST' && pathname === '/api/ubuntu/rcon') {
        const body = await readJsonBody(req);
        const result = demo
          ? demo.sendRcon(body.command)
          : await ubuntuNode.sendUbuntuRcon(config.ubuntu, body.command);
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (req.method === 'GET' && pathname === '/api/ubuntu/crash-doctor') {
        const crashFile = url.searchParams.get('file') || '';
        const rootDir = url.searchParams.get('root') || '';
        const result = demo
          ? demo.runCrashDoctor()
          : await ubuntuNode.runUbuntuCrashDoctor(config.ubuntu, { crashFile, rootDir });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/ubuntu/crash-doctor/quarantine') {
        const body = await readJsonBody(req);
        const result = demo
          ? demo.quarantineMods(body.jars)
          : await ubuntuNode.quarantineUbuntuMods(config.ubuntu, body);
        return sendJson(res, 200, result);
      }

      if (req.method === 'GET') {
        return serveStatic(res, pathname);
      }

      return sendJson(res, 404, { ok: false, error: 'Rota nao encontrada.' });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message || 'Erro interno.' });
    }
  });

  return { server, apiToken, eventHub };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const demoMode = process.argv.includes('--demo') || process.env.NODEDOCK_DEMO === '1';
  const configPath = path.join(ROOT_DIR, 'config.local.json');
  const cfg = loadConfig(configPath);
  const port = Number(process.env.PORT || cfg.port || 3847);
  const { server } = createNodeDockServer({ demoMode, configPath });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\n[NodeDock] A porta ${port} ja esta em uso!`);
      console.error(`Provavelmente o NodeDock (ou o painel-bots antigo) ja esta aberto em http://127.0.0.1:${port}`);
      console.error('Feche a outra janela ou abra diretamente no navegador.\n');
      process.exit(1);
    }
    throw err;
  });

  server.listen(port, '0.0.0.0', () => {
    const modeLabel = demoMode ? 'MODO DEMO (simulado)' : 'MODO LIVE (SSH)';
    console.log(`NodeDock [${modeLabel}] -> http://127.0.0.1:${port}`);
    console.log(`Ingestao LAN -> http://${getLocalLanIp(cfg.redmi.sshIp)}:${port}/api/events/ingest`);
  });
}
