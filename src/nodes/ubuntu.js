import path from 'node:path';
import { analyzeCrashContent } from '../crash_doctor.js';
import {
  parseJvmRamGb,
  resolveSafeRemotePath,
  updateJvmRamArgs,
  validateInstanceName,
  validateRelativeUploadPath,
  validateSimpleFileName,
} from '../security.js';
import { runSshScript, uploadBufferViaSsh, uploadStreamViaSsh } from './ssh.js';

const CLEARABLE_FOLDERS = new Set([
  'mods',
  'config',
  'kubejs',
  'datapacks',
  'defaultconfigs',
  'local',
  'world',
  'world_nether',
  'world_the_end',
]);

function resolveUbuntuTarget(ubuntuCfg) {
  return {
    host: ubuntuCfg.sshIp,
    port: Number(ubuntuCfg.sshPort) || 22,
    user: ubuntuCfg.sshUser || 'ubuntu',
    keyPath: ubuntuCfg.sshKeyPath || '~/.ssh/id_ed25519',
  };
}

function getServersBaseDir(ubuntuCfg) {
  if (ubuntuCfg.serversBaseDir) {
    return path.posix.resolve('/', ubuntuCfg.serversBaseDir.replace(/\\/g, '/'));
  }
  const serverDir = path.posix.resolve('/', String(ubuntuCfg.serverDir || '/home/ubuntu/mine-server').replace(/\\/g, '/'));
  return path.posix.dirname(serverDir);
}

function getActiveRoot(ubuntuCfg, requestedRoot = '') {
  const baseDir = getServersBaseDir(ubuntuCfg);
  const roots = Array.isArray(ubuntuCfg.allowedRoots) && ubuntuCfg.allowedRoots.length > 0
    ? ubuntuCfg.allowedRoots
    : [ubuntuCfg.serverDir];

  if (!requestedRoot) return ubuntuCfg.serverDir || roots[0];
  const normalized = path.posix.resolve('/', requestedRoot.replace(/\\/g, '/'));

  const inAllowedList = roots.some((r) => path.posix.resolve('/', r.replace(/\\/g, '/')) === normalized);
  const baseName = path.posix.basename(normalized);
  const isSafeMineDir =
    path.posix.dirname(normalized) === baseDir && /^mine-[a-zA-Z0-9][a-zA-Z0-9_-]{1,40}$/.test(baseName);

  if (!inAllowedList && !isSafeMineDir) {
    throw new Error('Pasta raiz nao autorizada na configuracao do no Ubuntu.');
  }
  return normalized;
}

export async function listUbuntuInstances(ubuntuCfg) {
  const target = resolveUbuntuTarget(ubuntuCfg);
  const baseDir = getServersBaseDir(ubuntuCfg);
  const activeDir = path.posix.resolve('/', String(ubuntuCfg.serverDir || '').replace(/\\/g, '/'));

  const script = `
python3 - "$1" "$2" << 'PY_EOF'
import json, subprocess, sys
from pathlib import Path

base = Path(sys.argv[1])
active = sys.argv[2]
items = []
if base.exists():
    for entry in sorted(base.iterdir(), key=lambda p: p.name.lower()):
        if not entry.is_dir():
            continue
        if not (entry.name.startswith("mine-") or str(entry) == active):
            continue
        size_mb = 0.0
        try:
            out = subprocess.check_output(["du", "-sm", str(entry)], text=True, stderr=subprocess.DEVNULL)
            size_mb = float(out.split()[0])
        except Exception:
            pass
        mods_dir = entry / "mods"
        mods_count = sum(1 for f in mods_dir.iterdir() if f.is_file() and f.name.endswith(".jar")) if mods_dir.exists() else 0
        has_world = (entry / "world").exists()
        items.append({
            "name": entry.name,
            "path": str(entry),
            "sizeMb": round(size_mb, 1),
            "modsCount": mods_count,
            "hasWorld": has_world,
            "active": str(entry) == active,
        })

print(json.dumps({"ok": True, "baseDir": str(base), "instances": items}))
PY_EOF
`;

  const res = await runSshScript(target, script, [baseDir, activeDir], 15000);
  if (!res.ok) throw new Error((res.stderr || res.stdout || 'Erro ao listar instancias Ubuntu.').trim());
  return JSON.parse(res.stdout.trim());
}

export async function createUbuntuInstance(ubuntuCfg, name) {
  const safeName = validateInstanceName(name);
  const baseDir = getServersBaseDir(ubuntuCfg);
  const fullPath = resolveSafeRemotePath(baseDir, safeName);
  const target = resolveUbuntuTarget(ubuntuCfg);

  const res = await runSshScript(target, 'mkdir -p "$1/mods"', [fullPath], 10000);
  if (!res.ok) throw new Error(res.stderr || 'Nao foi possivel criar a pasta de servidor.');
  return { ok: true, name: safeName, path: fullPath };
}

export async function deleteUbuntuInstance(ubuntuCfg, name) {
  const safeName = validateInstanceName(name);
  const baseDir = getServersBaseDir(ubuntuCfg);
  const fullPath = resolveSafeRemotePath(baseDir, safeName);
  const target = resolveUbuntuTarget(ubuntuCfg);

  const res = await runSshScript(
    target,
    'if [ ! -d "$1" ]; then echo "Pasta nao existe." >&2; exit 1; fi; rm -rf -- "$1"',
    [fullPath],
    30000
  );
  if (!res.ok) throw new Error((res.stderr || res.stdout || 'Falha ao apagar pasta de servidor.').trim());
  return { ok: true, deleted: fullPath };
}

export async function wipeUbuntuInstanceContents(ubuntuCfg, rootDir = '') {
  const activeRoot = getActiveRoot(ubuntuCfg, rootDir);
  const target = resolveUbuntuTarget(ubuntuCfg);

  const res = await runSshScript(
    target,
    'mkdir -p "$1" && find "$1" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + && mkdir -p "$1/mods"',
    [activeRoot],
    30000
  );
  if (!res.ok) throw new Error((res.stderr || res.stdout || 'Falha ao zerar pasta do servidor.').trim());
  return { ok: true, wiped: activeRoot };
}

export async function getUbuntuOverview(ubuntuCfg) {
  const target = resolveUbuntuTarget(ubuntuCfg);
  const serverDir = getActiveRoot(ubuntuCfg);
  const session = ubuntuCfg.tmuxSession || 'minecraft_hub';

  const script = `
SERVER_DIR="$1"
TMUX_SESSION="$2"
python3 - "$SERVER_DIR" "$TMUX_SESSION" << 'PY_EOF'
import json, os, shutil, subprocess, sys
from pathlib import Path

server_dir = Path(sys.argv[1])
tmux_session = sys.argv[2]

def read_text(p):
    try:
        return Path(p).read_text(encoding="utf-8").strip()
    except Exception:
        return ""

mem = {}
for line in read_text("/proc/meminfo").splitlines():
    if ":" in line:
        k, v = line.split(":", 1)
        mem[k.strip()] = int(v.strip().split()[0])
total_gb = round(mem.get("MemTotal", 0) / 1024 / 1024, 2)
avail_gb = round(mem.get("MemAvailable", 0) / 1024 / 1024, 2)
used_gb = round(max(0.0, total_gb - avail_gb), 2)

du = shutil.disk_usage("/")
disk_total_gb = round(du.total / (1024**3), 2)
disk_used_gb = round(du.used / (1024**3), 2)
disk_free_gb = round(du.free / (1024**3), 2)
disk_pct = round((du.used / du.total) * 100, 1) if du.total else 0.0

load1, load5, load15 = os.getloadavg()
cpu_threads = os.cpu_count() or 1
cpu_model = ""
for line in read_text("/proc/cpuinfo").splitlines():
    if line.startswith("model name"):
        cpu_model = line.split(":", 1)[1].strip()
        break

battery = None
ps_dir = Path("/sys/class/power_supply")
if ps_dir.exists():
    for bat in sorted(ps_dir.glob("BAT*")):
        cap = read_text(bat / "capacity")
        st = read_text(bat / "status")
        if cap:
            battery = {"device": bat.name, "level": int(cap), "status": st or "Desconhecido"}
            break

tmux_running = subprocess.run(["tmux", "has-session", "-t", tmux_session], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
playit_active = subprocess.run(["systemctl", "is-active", "--quiet", "playit"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0

mods_dir = server_dir / "mods"
mods_enabled = 0
mods_disabled = 0
if mods_dir.exists():
    for f in mods_dir.iterdir():
        if f.is_file():
            if f.name.endswith(".jar"):
                mods_enabled += 1
            elif f.name.endswith(".jar.disabled"):
                mods_disabled += 1

jvm_args = read_text(server_dir / "user_jvm_args.txt")

print(json.dumps({
    "ok": True,
    "hostname": os.uname().nodename,
    "cpu": {"model": cpu_model, "threads": cpu_threads, "load1": round(load1, 2), "load5": round(load5, 2)},
    "ram": {"totalGb": total_gb, "usedGb": used_gb, "availableGb": avail_gb},
    "disk": {"totalGb": disk_total_gb, "usedGb": disk_used_gb, "freeGb": disk_free_gb, "usedPct": disk_pct},
    "battery": battery,
    "minecraft": {
        "serverDir": str(server_dir),
        "tmuxSession": tmux_session,
        "running": tmux_running,
        "playitActive": playit_active,
        "modsEnabled": mods_enabled,
        "modsDisabled": mods_disabled,
        "jvmArgsRaw": jvm_args,
    }
}))
PY_EOF
`;

  const res = await runSshScript(target, script, [serverDir, session], 12000);
  if (!res.ok) {
    return {
      ok: false,
      online: false,
      error: (res.stderr || res.stdout || 'Ubuntu indisponivel via SSH.').trim(),
    };
  }

  try {
    const parsed = JSON.parse(res.stdout.trim());
    const ramFlags = parseJvmRamGb(parsed.minecraft?.jvmArgsRaw || '');
    const reserveGb = Number(ubuntuCfg.reserveLinuxRamGb ?? 3);
    const maxSafeGb = Math.max(2, Math.floor((parsed.ram?.totalGb || 16) - reserveGb));

    let instances = [];
    try {
      const inst = await listUbuntuInstances(ubuntuCfg);
      instances = inst.instances || [];
    } catch {
      instances = [];
    }

    return {
      ok: true,
      online: true,
      hostname: parsed.hostname,
      cpu: parsed.cpu,
      ram: parsed.ram,
      disk: parsed.disk,
      battery: parsed.battery,
      minecraft: {
        ...parsed.minecraft,
        xmsGb: ramFlags.xmsGb,
        xmxGb: ramFlags.xmxGb,
        maxSafeGb,
        reserveLinuxRamGb: reserveGb,
      },
      instances,
      allowedRoots: ubuntuCfg.allowedRoots || [serverDir],
    };
  } catch (err) {
    return { ok: false, online: false, error: `Falha ao ler telemetria Ubuntu: ${err.message}` };
  }
}

export async function updateUbuntuRam(ubuntuCfg, { xmxGb, xmsGb, rootDir }) {
  const overview = await getUbuntuOverview(ubuntuCfg);
  if (!overview.ok) throw new Error(overview.error || 'Ubuntu offline.');

  const activeRoot = getActiveRoot(ubuntuCfg, rootDir);
  const jvmPath = resolveSafeRemotePath(activeRoot, 'user_jvm_args.txt');
  const updated = updateJvmRamArgs(overview.minecraft.jvmArgsRaw || '', {
    xmxGb,
    xmsGb,
    totalHostRamGb: overview.ram.totalGb,
    reserveLinuxRamGb: ubuntuCfg.reserveLinuxRamGb ?? 3,
  });

  const target = resolveUbuntuTarget(ubuntuCfg);
  const upload = await uploadBufferViaSsh(target, jvmPath, Buffer.from(updated.content, 'utf8'), 15000);
  if (!upload.ok) {
    throw new Error(upload.stderr || 'Falha ao gravar user_jvm_args.txt no Ubuntu.');
  }
  return { ok: true, ...updated, path: jvmPath };
}

export async function listUbuntuFiles(ubuntuCfg, relPath = '', rootDir = '') {
  const activeRoot = getActiveRoot(ubuntuCfg, rootDir);
  const safePath = resolveSafeRemotePath(activeRoot, relPath);
  const target = resolveUbuntuTarget(ubuntuCfg);

  const script = `
python3 - "$1" << 'PY_EOF'
import json, sys
from pathlib import Path

p = Path(sys.argv[1])
if not p.exists():
    print(json.dumps({"ok": False, "error": f"Pasta nao encontrada: {p}"}))
    sys.exit(0)

entries = []
for item in p.iterdir():
    try:
        st = item.stat()
        entries.append({
            "name": item.name,
            "isDir": item.is_dir(),
            "size": 0 if item.is_dir() else st.st_size,
            "mtime": int(st.st_mtime * 1000),
            "isMod": item.is_file() and (item.name.endswith(".jar") or item.name.endswith(".jar.disabled")),
            "disabled": item.is_file() and item.name.endswith(".jar.disabled"),
        })
    except Exception:
        pass

entries.sort(key=lambda e: (not e["isDir"], e["name"].lower()))
print(json.dumps({"ok": True, "path": str(p), "entries": entries}))
PY_EOF
`;

  const res = await runSshScript(target, script, [safePath], 12000);
  if (!res.ok) throw new Error((res.stderr || res.stdout || 'Erro ao listar pasta no Ubuntu.').trim());
  const parsed = JSON.parse(res.stdout.trim());
  if (!parsed.ok) throw new Error(parsed.error);
  return { ...parsed, rootDir: activeRoot, relPath };
}

export async function uploadUbuntuFile(ubuntuCfg, { relDir = 'mods', filename, relFilePath = '', buffer, rootDir = '' }) {
  const activeRoot = getActiveRoot(ubuntuCfg, rootDir);
  const targetSubPath = relFilePath
    ? validateRelativeUploadPath(relFilePath)
    : path.posix.join(relDir || '', validateSimpleFileName(filename));

  const fullPath = resolveSafeRemotePath(activeRoot, targetSubPath);
  const parentDir = path.posix.dirname(fullPath);
  const target = resolveUbuntuTarget(ubuntuCfg);

  const mk = await runSshScript(target, 'mkdir -p "$1"', [parentDir], 10000);
  if (!mk.ok) throw new Error(mk.stderr || 'Nao foi possivel criar subpasta destino.');

  const up = await uploadBufferViaSsh(target, fullPath, buffer, 180000);
  if (!up.ok) throw new Error(up.stderr || 'Falha no upload do arquivo.');
  return { ok: true, path: fullPath, size: buffer.length };
}

export async function uploadUbuntuFileStream(
  ubuntuCfg,
  { relDir = 'mods', filename, relFilePath = '', stream, rootDir = '', maxBytes = 512 * 1024 * 1024 }
) {
  const activeRoot = getActiveRoot(ubuntuCfg, rootDir);
  const targetSubPath = relFilePath
    ? validateRelativeUploadPath(relFilePath)
    : path.posix.join(relDir || '', validateSimpleFileName(filename));

  const fullPath = resolveSafeRemotePath(activeRoot, targetSubPath);
  const parentDir = path.posix.dirname(fullPath);
  const target = resolveUbuntuTarget(ubuntuCfg);

  const mk = await runSshScript(target, 'mkdir -p "$1"', [parentDir], 10000);
  if (!mk.ok) throw new Error(mk.stderr || 'Nao foi possivel criar subpasta destino.');

  const up = await uploadStreamViaSsh(target, fullPath, stream, { maxBytes, timeoutMs: 300000 });
  if (!up.ok) throw new Error(up.stderr || 'Falha no upload do arquivo.');
  return { ok: true, path: fullPath, size: up.size || 0 };
}

export async function uploadAndExtractZip(ubuntuCfg, { relDir = '', buffer, stream = null, rootDir = '', maxBytes = 512 * 1024 * 1024 }) {
  const activeRoot = getActiveRoot(ubuntuCfg, rootDir);
  const targetDir = resolveSafeRemotePath(activeRoot, relDir);
  const tempZip = `/tmp/nodedock_upload_${Date.now()}.zip`;
  const target = resolveUbuntuTarget(ubuntuCfg);

  const up = stream
    ? await uploadStreamViaSsh(target, tempZip, stream, { maxBytes, timeoutMs: 300000 })
    : await uploadBufferViaSsh(target, tempZip, buffer, 180000);
  if (!up.ok) throw new Error(up.stderr || 'Falha ao enviar arquivo .zip.');

  // Extrai com protecao contra Zip-Slip e remove o temporario
  const extractScript = `
python3 - "$1" "$2" << 'PY_EOF'
import json, os, sys, zipfile
from pathlib import Path

zip_path = Path(sys.argv[1])
dest = Path(sys.argv[2]).resolve()
dest.mkdir(parents=True, exist_ok=True)
count = 0
try:
    with zipfile.ZipFile(zip_path, "r") as zf:
        for member in zf.infolist():
            out_path = (dest / member.filename).resolve()
            if out_path != dest and dest not in out_path.parents:
                raise ValueError(f"Zip-Slip bloqueado: {member.filename}")
        zf.extractall(dest)
        count = len(zf.infolist())
    print(json.dumps({"ok": True, "extracted": count, "dest": str(dest)}))
finally:
    if zip_path.exists():
        zip_path.unlink()
PY_EOF
`;

  const ex = await runSshScript(target, extractScript, [tempZip, targetDir], 120000);
  if (!ex.ok) throw new Error((ex.stderr || ex.stdout || 'Erro ao extrair arquivo .zip.').trim());
  return JSON.parse(ex.stdout.trim());
}

export async function toggleUbuntuMod(ubuntuCfg, { relPath, rootDir = '' }) {
  const activeRoot = getActiveRoot(ubuntuCfg, rootDir);
  const fullPath = resolveSafeRemotePath(activeRoot, relPath);
  if (!fullPath.endsWith('.jar') && !fullPath.endsWith('.jar.disabled')) {
    throw new Error('Somente arquivos .jar ou .jar.disabled podem ser alternados.');
  }
  const nextPath = fullPath.endsWith('.jar.disabled')
    ? fullPath.slice(0, -'.disabled'.length)
    : `${fullPath}.disabled`;

  const target = resolveUbuntuTarget(ubuntuCfg);
  const res = await runSshScript(target, 'mv -n "$1" "$2"', [fullPath, nextPath], 10000);
  if (!res.ok) throw new Error(res.stderr || 'Erro ao renomear mod.');
  return { ok: true, from: fullPath, to: nextPath, disabled: nextPath.endsWith('.disabled') };
}

export async function deleteUbuntuFile(ubuntuCfg, { relPath, rootDir = '' }) {
  const activeRoot = getActiveRoot(ubuntuCfg, rootDir);
  const fullPath = resolveSafeRemotePath(activeRoot, relPath);
  if (fullPath === path.posix.resolve('/', activeRoot)) {
    throw new Error('Nao e permitido apagar a pasta raiz por esta rota. Use "Apagar Instancia".');
  }
  const target = resolveUbuntuTarget(ubuntuCfg);
  const res = await runSshScript(target, 'rm -rf -- "$1"', [fullPath], 25000);
  if (!res.ok) throw new Error(res.stderr || 'Falha ao remover item.');
  return { ok: true, deleted: fullPath };
}

export async function clearUbuntuFolder(ubuntuCfg, { folderName, rootDir = '' }) {
  const cleanFolder = validateSimpleFileName(folderName);
  if (!CLEARABLE_FOLDERS.has(cleanFolder)) {
    throw new Error(`Limpeza rapida permitida apenas em: ${[...CLEARABLE_FOLDERS].join(', ')}.`);
  }
  const activeRoot = getActiveRoot(ubuntuCfg, rootDir);
  const dirPath = resolveSafeRemotePath(activeRoot, cleanFolder);
  const target = resolveUbuntuTarget(ubuntuCfg);
  const res = await runSshScript(target, 'mkdir -p "$1" && find "$1" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +', [dirPath], 25000);
  if (!res.ok) throw new Error(res.stderr || 'Falha ao limpar pasta.');
  return { ok: true, cleared: dirPath };
}

export async function controlUbuntuServer(ubuntuCfg, action) {
  const target = resolveUbuntuTarget(ubuntuCfg);
  const session = ubuntuCfg.tmuxSession || 'minecraft_hub';
  const serverDir = getActiveRoot(ubuntuCfg);

  if (action === 'logs') {
    const res = await runSshScript(
      target,
      'tmux capture-pane -pt "$1":0.0 -S -120 2>&1 || echo "Sessao tmux nao esta ativa."',
      [session],
      10000
    );
    return { ok: true, logs: res.stdout || res.stderr };
  }

  if (action === 'start') {
    const script = `
set -e
SESSION="$1"
SERVER_DIR="$2"
if tmux has-session -t "$SESSION" 2>/dev/null; then
  echo "Sessao tmux '$SESSION' ja esta em execucao."
  exit 0
fi
tmux new-session -d -s "$SESSION" -n "Console-Minecraft"
tmux send-keys -t "$SESSION:Console-Minecraft" "cd '$SERVER_DIR' && ./run.sh" Enter
echo "Servidor iniciado na sessao tmux '$SESSION' em $SERVER_DIR."
`;
    const res = await runSshScript(target, script, [session, serverDir], 15000);
    return { ok: res.ok, output: (res.stdout + '\n' + res.stderr).trim() };
  }

  if (action === 'stop') {
    const script = `
SESSION="$1"
if ! tmux has-session -t "$SESSION" 2>/dev/null; then
  echo "Sessao tmux '$SESSION' ja esta parada."
  exit 0
fi
tmux send-keys -t "$SESSION:0.0" "stop" Enter
echo "Comando 'stop' enviado ao console do Minecraft."
`;
    const res = await runSshScript(target, script, [session], 15000);
    return { ok: res.ok, output: (res.stdout + '\n' + res.stderr).trim() };
  }

  throw new Error('Acao invalida. Use start, stop ou logs.');
}

export async function sendUbuntuRcon(ubuntuCfg, command) {
  const cleanCmd = String(command || '').trim();
  if (!cleanCmd || cleanCmd.length > 200) {
    throw new Error('Comando RCON invalido.');
  }
  const target = resolveUbuntuTarget(ubuntuCfg);
  const bin = ubuntuCfg.mcrconBin || '/home/ubuntu/mcrcon/mcrcon';
  const host = ubuntuCfg.rconHost || '127.0.0.1';
  const port = String(ubuntuCfg.rconPort || 25575);
  const pass = ubuntuCfg.rconPassword || '';

  if (!pass) {
    const session = ubuntuCfg.tmuxSession || 'minecraft_hub';
    const res = await runSshScript(
      target,
      'tmux has-session -t "$1" && tmux send-keys -t "$1:0.0" "$2" Enter && echo "Enviado via tmux console."',
      [session, cleanCmd],
      10000
    );
    return { ok: res.ok, output: (res.stdout + '\n' + res.stderr).trim() };
  }

  const res = await runSshScript(
    target,
    '"$1" -H "$2" -P "$3" -p "$4" "$5"',
    [bin, host, port, pass, cleanCmd],
    10000
  );
  return { ok: res.ok, output: (res.stdout + '\n' + res.stderr).trim() };
}

export async function runUbuntuCrashDoctor(ubuntuCfg, { crashFile = '', rootDir = '' } = {}) {
  const activeRoot = getActiveRoot(ubuntuCfg, rootDir);
  const safeCrashFile = crashFile ? validateSimpleFileName(crashFile) : '';
  const target = resolveUbuntuTarget(ubuntuCfg);

  const script = `
python3 - "$1" "$2" << 'PY_EOF'
import json, sys
from pathlib import Path

root = Path(sys.argv[1])
requested_file = sys.argv[2].strip()

cr_dir = root / "crash-reports"
crash_files = []
if cr_dir.exists():
    files = sorted([f for f in cr_dir.iterdir() if f.is_file() and f.suffix == ".txt"], key=lambda p: p.stat().st_mtime, reverse=True)
    for f in files[:15]:
        crash_files.append({"name": f.name, "size": f.stat().st_size, "mtime": int(f.stat().st_mtime * 1000)})

selected = None
crash_text = ""
if requested_file and requested_file != "latest.log":
    cand = cr_dir / requested_file
    if cand.exists() and cand.is_file():
        selected = cand.name
        crash_text = cand.read_text(encoding="utf-8", errors="replace")[:40000]
elif crash_files and requested_file != "latest.log":
    cand = cr_dir / crash_files[0]["name"]
    selected = cand.name
    crash_text = cand.read_text(encoding="utf-8", errors="replace")[:40000]

latest_log_path = root / "logs" / "latest.log"
latest_errors = ""
if latest_log_path.exists():
    lines = latest_log_path.read_text(encoding="utf-8", errors="replace").splitlines()
    picked = [ln for ln in lines if any(tok in ln for tok in ("ERROR", "FATAL", "Exception", "Invalid dist", "Mixin", "OutOfMemory", "Mod loading"))]
    latest_errors = "\\n".join(picked[-80:])[:20000]

mods_dir = root / "mods"
installed_mods = []
if mods_dir.exists():
    installed_mods = [f.name for f in mods_dir.iterdir() if f.is_file() and (f.name.endswith(".jar") or f.name.endswith(".jar.disabled"))]

print(json.dumps({
    "ok": True,
    "serverDir": str(root),
    "selectedFile": selected or "latest.log",
    "crashFiles": crash_files,
    "crashText": crash_text,
    "latestErrors": latest_errors,
    "installedMods": installed_mods,
}))
PY_EOF
`;

  const res = await runSshScript(target, script, [activeRoot, safeCrashFile], 15000);
  if (!res.ok) throw new Error((res.stderr || res.stdout || 'Erro ao ler crash reports no Ubuntu.').trim());

  const payload = JSON.parse(res.stdout.trim());
  const report = analyzeCrashContent({
    crashText: payload.crashText,
    latestLogText: payload.latestErrors,
    installedMods: payload.installedMods,
    sourceFile: payload.selectedFile,
  });

  return {
    ok: true,
    serverDir: payload.serverDir,
    crashFiles: payload.crashFiles,
    ...report,
  };
}

export async function quarantineUbuntuMods(ubuntuCfg, { jars = [], rootDir = '' } = {}) {
  if (!Array.isArray(jars) || jars.length === 0) {
    throw new Error('Nenhum arquivo .jar informado para quarentena.');
  }
  const results = [];
  for (const rawJar of jars) {
    const cleanJar = validateSimpleFileName(rawJar);
    const out = await toggleUbuntuMod(ubuntuCfg, { relPath: `mods/${cleanJar}`, rootDir });
    results.push({ jar: cleanJar, disabled: out.disabled });
  }
  return { ok: true, quarantined: results };
}
