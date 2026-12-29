import path from 'node:path';
import {
  sanitizeEnvPairs,
  validateBotName,
  validateBranchName,
  validateEntryFile,
  validateRepoUrl,
} from '../security.js';
import { runExec, runSshScript } from './ssh.js';

function resolveRedmiTarget(redmiCfg, modeOverride = null) {
  const mode = modeOverride || redmiCfg.connectionMode || 'auto';
  const host = mode === 'usb' ? '127.0.0.1' : redmiCfg.sshIp;
  return {
    host,
    port: Number(redmiCfg.sshPort) || 8022,
    user: redmiCfg.sshUser || 'termux_user',
    keyPath: redmiCfg.sshKeyPath || '~/.ssh/id_ed25519',
  };
}

export async function runRedmiSsh(redmiCfg, scriptText, args = [], modeOverride = null, timeoutMs = 30000) {
  const mode = modeOverride || redmiCfg.connectionMode || 'auto';
  if (mode === 'auto') {
    // tenta cabo USB (127.0.0.1) primeiro; se nao tiver adb forward ativo, vai por LAN
    const usbRes = await runSshScript(resolveRedmiTarget(redmiCfg, 'usb'), scriptText, args, Math.min(timeoutMs, 8000));
    if (usbRes.ok) return { ...usbRes, transport: 'usb' };
    const wifiRes = await runSshScript(resolveRedmiTarget(redmiCfg, 'wifi'), scriptText, args, timeoutMs);
    return { ...wifiRes, transport: 'wifi' };
  }
  const res = await runSshScript(resolveRedmiTarget(redmiCfg, mode), scriptText, args, timeoutMs);
  return { ...res, transport: mode };
}

export async function getAdbTelemetry() {
  const devicesRes = await runExec('adb', ['devices', '-l'], 4000);
  if (!devicesRes.ok) {
    return { installed: false, connected: false, battery: null, sshForwarded: false };
  }
  const lines = devicesRes.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('List of devices attached'));

  const devices = lines.map((line) => {
    const parts = line.split(/\s+/);
    const model = line.match(/model:([^\s]+)/)?.[1]?.replace(/_/g, ' ') || 'Android';
    return { serial: parts[0], state: parts[1] || 'unknown', model };
  });

  const active = devices.find((d) => d.state === 'device');
  if (!active) {
    return { installed: true, connected: false, devices, battery: null, sshForwarded: false };
  }

  const [batRes, fwdRes] = await Promise.all([
    runExec('adb', ['-s', active.serial, 'shell', 'dumpsys', 'battery'], 5000),
    runExec('adb', ['forward', '--list'], 4000),
  ]);

  let battery = null;
  if (batRes.ok) {
    const num = (k) => {
      const m = batRes.stdout.match(new RegExp(`^\\s*${k}:\\s*(\\d+)`, 'm'));
      return m ? Number(m[1]) : null;
    };
    const temp = num('temperature');
    battery = {
      level: num('level'),
      temperatureC: temp !== null ? Number((temp / 10).toFixed(1)) : null,
    };
  }

  return {
    installed: true,
    connected: true,
    device: active,
    battery,
    sshForwarded: fwdRes.ok && fwdRes.stdout.includes('tcp:8022'),
  };
}

export async function adbForwardSsh(redmiCfg) {
  const port = String(redmiCfg.sshPort || 8022);
  const res = await runExec('adb', ['forward', `tcp:${port}`, `tcp:${port}`], 6000);
  return {
    ok: res.ok,
    output: (res.stdout + '\n' + res.stderr).trim() || `Forward tcp:${port} -> tcp:${port} ativo.`,
  };
}

export async function getRedmiOverview(redmiCfg, modeOverride = null) {
  const script = `
mkdir -p "$HOME/bots"
PM2_JSON=$(pm2 jlist 2>/dev/null || echo "[]")
export PM2_JSON
node - << 'NODE_EOF'
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

function safeCmd(cmd, cwd) {
  try {
    return execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

let pm2List = [];
try { pm2List = JSON.parse(process.env.PM2_JSON || '[]'); } catch {}

const processes = pm2List.map((p) => ({
  name: p.name,
  status: p.pm2_env?.status || 'unknown',
  restarts: p.pm2_env?.restart_time ?? 0,
  uptimeMs: p.pm2_env?.pm_uptime ? Math.max(0, Date.now() - p.pm2_env.pm_uptime) : 0,
  cpu: p.monit?.cpu ?? 0,
  memoryMb: p.monit?.memory ? Math.round((p.monit.memory / 1024 / 1024) * 10) / 10 : 0,
}));

const botsRoot = path.join(process.env.HOME, 'bots');
let dirs = [];
try {
  dirs = fs.readdirSync(botsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name);
} catch {}

const bots = dirs.map((name) => {
  const dir = path.join(botsRoot, name);
  const proc = processes.find((p) => p.name === name) || null;
  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, '.painel.json'), 'utf8')); } catch {}

  let entryFile = meta?.entryFile || '';
  if (!entryFile) {
    for (const c of ['main.py', 'bot.py', 'app.py', 'run.py', 'index.js', 'bot.js']) {
      if (fs.existsSync(path.join(dir, c))) { entryFile = c; break; }
    }
  }

  const hasGit = fs.existsSync(path.join(dir, '.git'));
  const git = hasGit ? {
    branch: safeCmd('git rev-parse --abbrev-ref HEAD', dir) || 'main',
    hash: safeCmd('git rev-parse --short HEAD', dir),
    subject: safeCmd('git log -1 --pretty=%s', dir),
  } : null;

  return {
    name,
    status: proc?.status || 'stopped',
    cpu: proc?.cpu ?? 0,
    memoryMb: proc?.memoryMb ?? 0,
    restarts: proc?.restarts ?? 0,
    uptimeMs: proc?.uptimeMs ?? 0,
    entryFile,
    runtime: meta?.runtime || (entryFile.endsWith('.js') ? 'node' : 'python3'),
    hasEnv: fs.existsSync(path.join(dir, '.env')),
    git,
  };
});

console.log(JSON.stringify({ ok: true, bots }));
NODE_EOF
`;

  const [adb, sshRes] = await Promise.all([
    getAdbTelemetry(),
    runRedmiSsh(redmiCfg, script, [], modeOverride, 15000),
  ]);

  if (!sshRes.ok) {
    return {
      ok: false,
      online: false,
      transport: sshRes.transport,
      error: (sshRes.stderr || sshRes.stdout || 'Sem resposta SSH do Redmi.').trim(),
      adb,
      bots: [],
    };
  }

  try {
    const parsed = JSON.parse(sshRes.stdout.trim());
    return {
      ok: true,
      online: true,
      transport: sshRes.transport,
      adb,
      bots: parsed.bots || [],
    };
  } catch (err) {
    return {
      ok: false,
      online: false,
      error: `Falha ao ler overview do Redmi: ${err.message}`,
      adb,
      bots: [],
    };
  }
}

export async function runBotAction(redmiCfg, name, action, modeOverride = null) {
  const safeName = validateBotName(name);
  if (!['start', 'stop', 'restart'].includes(action)) {
    throw new Error('Acao invalida. Use start, stop ou restart.');
  }

  const script = `
set -e
NAME="$1"
ACTION="$2"
BOT_DIR="$HOME/bots/$NAME"

if [ "$ACTION" = "stop" ]; then
  pm2 stop "$NAME" && pm2 save
elif [ "$ACTION" = "restart" ]; then
  pm2 restart "$NAME" && pm2 save
else
  if pm2 describe "$NAME" >/dev/null 2>&1; then
    pm2 start "$NAME" && pm2 save
  else
    cd "$BOT_DIR"
    ENTRY=""
    RUNTIME="python3"
    if [ -f ".painel.json" ]; then
      ENTRY=$(node -e 'const m=JSON.parse(require("fs").readFileSync(".painel.json","utf8")); console.log(m.entryFile||"");')
      RUNTIME=$(node -e 'const m=JSON.parse(require("fs").readFileSync(".painel.json","utf8")); console.log(m.runtime||"python3");')
    fi
    if [ -z "$ENTRY" ]; then
      for cand in main.py bot.py app.py run.py index.js bot.js; do
        [ -f "$cand" ] && ENTRY="$cand" && break
      done
    fi
    [ -n "$ENTRY" ] || { echo "Arquivo principal nao encontrado." >&2; exit 1; }
    case "$ENTRY" in *.js|*.mjs) RUNTIME="node" ;; *.py) RUNTIME="python3" ;; esac
    if [ "$RUNTIME" = "node" ]; then
      pm2 start "$ENTRY" --name "$NAME" && pm2 save
    else
      pm2 start "$ENTRY" --name "$NAME" --interpreter python3 && pm2 save
    fi
  fi
fi
`;
  return runRedmiSsh(redmiCfg, script, [safeName, action], modeOverride, 25000);
}

export async function addBot(redmiCfg, payload, modeOverride = null) {
  const name = validateBotName(payload.name);
  const repoUrl = validateRepoUrl(payload.repoUrl || '');
  const branch = validateBranchName(payload.branch || '');
  const entryFile = validateEntryFile(payload.entryFile || 'bot.py');
  const runtime = payload.runtime === 'node' ? 'node' : 'python3';
  const autoStart = payload.autoStart !== false;
  const envContent = sanitizeEnvPairs(payload.envText || '');
  const envBase64 = Buffer.from(envContent, 'utf8').toString('base64');

  const script = `
set -e
NAME="$1"
REPO_URL="$2"
BRANCH="$3"
ENTRY="$4"
RUNTIME="$5"
AUTO_START="$6"
ENV_B64="$7"
BOT_DIR="$HOME/bots/$NAME"

mkdir -p "$HOME/bots"

if [ -n "$REPO_URL" ]; then
  [ ! -d "$BOT_DIR" ] || { echo "Pasta $BOT_DIR ja existe." >&2; exit 1; }
  if [ -n "$BRANCH" ]; then
    echo ">>> Clonando branch '$BRANCH'..."
    git clone -b "$BRANCH" --single-branch "$REPO_URL" "$BOT_DIR"
  else
    echo ">>> Clonando repositorio..."
    git clone "$REPO_URL" "$BOT_DIR"
  fi
else
  mkdir -p "$BOT_DIR"
fi

cd "$BOT_DIR"
node -e '
const fs = require("fs");
fs.writeFileSync(".painel.json", JSON.stringify({
  entryFile: process.argv[1],
  runtime: process.argv[2],
  branch: process.argv[3] || ""
}, null, 2));
' "$ENTRY" "$RUNTIME" "$BRANCH"

if [ -d ".git/info" ]; then
  grep -qxF ".painel.json" .git/info/exclude 2>/dev/null || echo ".painel.json" >> .git/info/exclude
fi

if [ -n "$ENV_B64" ]; then
  echo "$ENV_B64" | base64 -d > .env
  chmod 600 .env
  echo ">>> Arquivo .env salvo com permissao 600."
fi

if [ -f "requirements.txt" ]; then
  echo ">>> Instalando requirements.txt..."
  pip install -r requirements.txt
fi
if [ -f "package.json" ]; then
  echo ">>> Instalando dependencias npm..."
  npm install --omit=dev
fi

if [ "$AUTO_START" = "1" ] && [ -f "$ENTRY" ]; then
  echo ">>> Iniciando $NAME no PM2..."
  if [ "$RUNTIME" = "node" ]; then
    pm2 start "$ENTRY" --name "$NAME"
  else
    pm2 start "$ENTRY" --name "$NAME" --interpreter python3
  fi
  pm2 save
fi
`;

  return runRedmiSsh(
    redmiCfg,
    script,
    [name, repoUrl, branch, entryFile, runtime, autoStart ? '1' : '0', envBase64],
    modeOverride,
    120000
  );
}

export async function pullAndRestartBot(redmiCfg, name, installDeps = true, modeOverride = null) {
  const safeName = validateBotName(name);
  const script = `
set -e
NAME="$1"
INSTALL="$2"
BOT_DIR="$HOME/bots/$NAME"
[ -d "$BOT_DIR/.git" ] || { echo "Pasta nao e repositorio Git." >&2; exit 1; }
cd "$BOT_DIR"
git pull --ff-only
if [ "$INSTALL" = "1" ]; then
  [ -f "requirements.txt" ] && pip install -r requirements.txt
  [ -f "package.json" ] && npm install --omit=dev
fi
if pm2 describe "$NAME" >/dev/null 2>&1; then
  pm2 restart "$NAME" && pm2 save
fi
`;
  return runRedmiSsh(redmiCfg, script, [safeName, installDeps ? '1' : '0'], modeOverride, 90000);
}

export async function getBotLogs(redmiCfg, name, lines = 100, modeOverride = null) {
  const safeName = validateBotName(name);
  const safeLines = String(Math.min(400, Math.max(20, Number(lines) || 100)));
  return runRedmiSsh(redmiCfg, 'pm2 logs "$1" --lines "$2" --nostream 2>&1 || true', [safeName, safeLines], modeOverride, 12000);
}

export async function getBotAuditEvents(redmiCfg, botName = 'all', limit = 200, modeOverride = null) {
  const isAll = !botName || botName === 'all';
  if (!isAll) validateBotName(botName);
  const safeLimit = String(Math.min(500, Math.max(10, Number(limit) || 200)));

  const script = `
node - "$1" "$2" << 'NODE_EOF'
const fs = require('fs');
const path = require('path');
const target = process.argv[2] || 'all';
const limit = Number(process.argv[3]) || 200;
const root = path.join(process.env.HOME, 'bots');

let names = [];
if (target === 'all') {
  try {
    names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {}
} else {
  names = [target];
}

const events = [];
for (const n of names) {
  const file = path.join(root, n, 'data', 'audit.jsonl');
  if (!fs.existsSync(file)) continue;
  try {
    const lines = fs.readFileSync(file, 'utf8').split(/\\r?\\n/).filter(Boolean).slice(-limit);
    for (const ln of lines) {
      try {
        const obj = JSON.parse(ln);
        if (!obj.bot) obj.bot = n;
        events.push(obj);
      } catch {}
    }
  } catch {}
}
events.sort((a, b) => (Date.parse(b.ts || 0) || 0) - (Date.parse(a.ts || 0) || 0));
console.log(JSON.stringify({ ok: true, events: events.slice(0, limit) }));
NODE_EOF
`;

  const res = await runRedmiSsh(redmiCfg, script, [isAll ? 'all' : botName, safeLimit], modeOverride, 15000);
  if (!res.ok) return { ok: false, events: [], error: (res.stderr || res.stdout).trim() };
  try {
    const parsed = JSON.parse(res.stdout.trim());
    return { ok: true, events: parsed.events || [] };
  } catch {
    return { ok: false, events: [], error: 'Resposta JSONL invalida do Redmi.' };
  }
}

export function getDefaultBotDir(redmiCfg, botName) {
  return path.posix.join(redmiCfg.botsDir || '~/bots', validateBotName(botName));
}
