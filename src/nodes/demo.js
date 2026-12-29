import { analyzeCrashContent } from '../crash_doctor.js';
import {
  parseJvmRamGb,
  updateJvmRamArgs,
  validateBotName,
  validateInstanceName,
  validateSimpleFileName,
} from '../security.js';

export class DemoCluster {
  constructor() {
    this.bots = [
      {
        name: 'idriel-discord',
        status: 'online',
        cpu: 0.4,
        memoryMb: 42.6,
        restarts: 1,
        uptimeMs: 36 * 3600 * 1000,
        entryFile: 'bot.py',
        runtime: 'python3',
        hasEnv: true,
        git: { branch: 'bot-discord', hash: 'e96f853', subject: 'feat: codigos S.O.C e agenda paginada' },
      },
      {
        name: 'discord-ai-sheets',
        status: 'online',
        cpu: 0.2,
        memoryMb: 38.1,
        restarts: 0,
        uptimeMs: 14 * 3600 * 1000,
        entryFile: 'bot.py',
        runtime: 'python3',
        hasEnv: true,
        git: { branch: 'main', hash: 'f7f79b7', subject: 'feat: tool calling com RBAC e auditoria' },
      },
      {
        name: 'bot-novatv',
        status: 'online',
        cpu: 1.1,
        memoryMb: 31.4,
        restarts: 2,
        uptimeMs: 72 * 3600 * 1000,
        entryFile: 'index.js',
        runtime: 'node',
        hasEnv: true,
        git: { branch: 'main', hash: 'a41bc90', subject: 'chore: ajuste de reconnect' },
      },
    ];

    this.ubuntu = {
      hostname: 'ubuntu-homelab-demo',
      cpu: { model: 'Intel Core i5-13420H', threads: 12, load1: 1.42, load5: 1.18 },
      ram: { totalGb: 15.0, usedGb: 4.8, availableGb: 10.2 },
      disk: { totalGb: 29.3, usedGb: 19.8, freeGb: 9.5, usedPct: 67.6 },
      battery: { device: 'BAT1', level: 94, status: 'Charging' },
      running: true,
      playitActive: true,
      activeInstance: 'mine-serve-atm10',
      instances: [
        { name: 'mine-serve-atm10', path: '/home/demo/mine-serve-atm10', sizeMb: 1840, hasWorld: true },
        { name: 'mine-serve-vanilla', path: '/home/demo/mine-serve-vanilla', sizeMb: 920, hasWorld: true },
      ],
      hasWorld: true,
      jvmArgsRaw:
        '-Xms6G\n-Xmx12G\n-XX:+AlwaysPreTouch\n-XX:G1NewSizePercent=30\n-XX:G1MaxNewSizePercent=40\n-Dneoforge.readTimeout=300\n',
      mods: [
        { name: 'ae2-applied-energistics-19.2.jar', size: 8421000, disabled: false },
        { name: 'create-1.21.1-6.0.jar', size: 15920000, disabled: false },
        { name: 'mekanism-10.7.8.jar', size: 11250000, disabled: false },
        { name: 'journeymap-1.21.1.jar', size: 6120000, disabled: false },
        { name: 'distant-horizons-beta.jar.disabled', size: 4210000, disabled: true },
      ],
      consoleLogs: [
        '[14:55:02] [Server thread/INFO]: Preparing spawn area: 100%',
        '[14:55:19] [Server thread/INFO]: Done (17.412s)! For help, type "help"',
        '[14:56:04] [Server thread/INFO]: ATM10 modpack carregado com 12G de heap G1GC.',
        '[14:58:40] [playit/INFO]: Tunnel online -> ready for players.',
      ],
    };

    this.remoteEvents = [
      {
        id: 'evt_demo_1',
        ts: new Date(Date.now() - 180_000).toISOString(),
        bot: 'idriel-discord',
        level: 'info',
        category: 'sistema',
        event: 'bot_ready',
        userId: null,
        userName: 'system',
        summary: 'Bot conectado ao Discord e sincronizado com NodeDock.',
      },
      {
        id: 'evt_demo_2',
        ts: new Date(Date.now() - 95_000).toISOString(),
        bot: 'discord-ai-sheets',
        level: 'security',
        category: 'rbac',
        event: 'permission_denied',
        userId: '10042',
        userName: 'visitante.demo',
        summary: 'Tentativa de append_row bloqueada (papel viewer < admin).',
      },
      {
        id: 'evt_demo_3',
        ts: new Date(Date.now() - 35_000).toISOString(),
        bot: 'idriel-discord',
        level: 'info',
        category: 'agenda',
        event: 'contato_criado',
        userId: '77812',
        userName: 'daniel',
        summary: 'Novo contato registrado com codigo S.O.C ARK-042.',
      },
    ];
  }

  getRedmiOverview() {
    return {
      ok: true,
      online: true,
      transport: 'demo',
      adb: {
        installed: true,
        connected: true,
        device: { serial: 'DEMO-USB-01', state: 'device', model: 'Redmi Note 13 (Demo)' },
        battery: { level: 88, temperatureC: 31.4 },
        sshForwarded: true,
      },
      bots: this.bots,
    };
  }

  runBotAction(name, action) {
    const bot = this.bots.find((b) => b.name === name);
    if (!bot) throw new Error(`Bot '${name}' nao encontrado.`);
    if (action === 'stop') bot.status = 'stopped';
    if (action === 'start') bot.status = 'online';
    if (action === 'restart') {
      bot.status = 'online';
      bot.restarts += 1;
    }
    return { ok: true, output: `[DEMO] pm2 ${action} ${name} executado com sucesso.` };
  }

  addBot(payload) {
    const name = validateBotName(payload.name);
    if (this.bots.some((b) => b.name === name)) {
      throw new Error(`Bot '${name}' ja existe.`);
    }
    this.bots.push({
      name,
      status: payload.autoStart !== false ? 'online' : 'stopped',
      cpu: 0.1,
      memoryMb: 28.0,
      restarts: 0,
      uptimeMs: 1000,
      entryFile: payload.entryFile || 'bot.py',
      runtime: payload.runtime === 'node' ? 'node' : 'python3',
      hasEnv: Boolean(payload.envText && payload.envText.trim()),
      git: {
        branch: payload.branch || 'main',
        hash: 'demo123',
        subject: 'deploy via NodeDock',
      },
    });
    return { ok: true, output: `[DEMO] Bot '${name}' clonado, configurado (.env) e registrado no PM2.` };
  }

  pullBot(name) {
    const bot = this.bots.find((b) => b.name === name);
    if (!bot) throw new Error(`Bot '${name}' nao encontrado.`);
    bot.restarts += 1;
    return { ok: true, output: `[DEMO] git pull --ff-only + pm2 restart ${name} concluido.` };
  }

  getBotLogs(name) {
    return {
      ok: true,
      logs: `[DEMO PM2] ${name} | Connected to gateway\n[DEMO PM2] ${name} | Heartbeat OK (42ms)\n[DEMO PM2] ${name} | Audit client active`,
    };
  }

  getUbuntuOverview() {
    const flags = parseJvmRamGb(this.ubuntu.jvmArgsRaw);
    const enabled = this.ubuntu.mods.filter((m) => !m.disabled).length;
    const disabled = this.ubuntu.mods.filter((m) => m.disabled).length;
    const activePath = `/home/demo/${this.ubuntu.activeInstance}`;
    return {
      ok: true,
      online: true,
      hostname: this.ubuntu.hostname,
      cpu: this.ubuntu.cpu,
      ram: this.ubuntu.ram,
      disk: this.ubuntu.disk,
      battery: this.ubuntu.battery,
      minecraft: {
        serverDir: activePath,
        tmuxSession: 'minecraft_hub',
        running: this.ubuntu.running,
        playitActive: this.ubuntu.playitActive,
        modsEnabled: enabled,
        modsDisabled: disabled,
        jvmArgsRaw: this.ubuntu.jvmArgsRaw,
        xmsGb: flags.xmsGb,
        xmxGb: flags.xmxGb,
        maxSafeGb: 12,
        reserveLinuxRamGb: 3,
      },
      instances: this.ubuntu.instances.map((i) => ({
        ...i,
        modsCount: i.name === this.ubuntu.activeInstance ? enabled : 42,
        active: i.name === this.ubuntu.activeInstance,
      })),
      allowedRoots: this.ubuntu.instances.map((i) => i.path),
    };
  }

  createInstance(name) {
    const safeName = validateInstanceName(name);
    if (!this.ubuntu.instances.some((i) => i.name === safeName)) {
      this.ubuntu.instances.push({ name: safeName, path: `/home/demo/${safeName}`, sizeMb: 1, hasWorld: false });
    }
    this.ubuntu.activeInstance = safeName;
    return { ok: true, name: safeName, path: `/home/demo/${safeName}` };
  }

  selectInstance(pathOrName) {
    const found = this.ubuntu.instances.find((i) => i.path === pathOrName || i.name === pathOrName);
    if (!found) throw new Error('Instancia nao encontrada.');
    this.ubuntu.activeInstance = found.name;
    return { ok: true, serverDir: found.path };
  }

  deleteInstance(name) {
    const safeName = validateInstanceName(name);
    this.ubuntu.instances = this.ubuntu.instances.filter((i) => i.name !== safeName);
    if (this.ubuntu.activeInstance === safeName && this.ubuntu.instances.length > 0) {
      this.ubuntu.activeInstance = this.ubuntu.instances[0].name;
    }
    return { ok: true, deleted: `/home/demo/${safeName}` };
  }

  wipeInstance() {
    this.ubuntu.mods = [];
    this.ubuntu.hasWorld = false;
    return { ok: true, wiped: `/home/demo/${this.ubuntu.activeInstance}` };
  }

  extractZip() {
    this.ubuntu.mods.push({ name: 'extracted-pack-mod.jar', size: 2400000, disabled: false });
    return { ok: true, extracted: 12, dest: `/home/demo/${this.ubuntu.activeInstance}` };
  }

  updateRam({ xmxGb, xmsGb }) {
    const updated = updateJvmRamArgs(this.ubuntu.jvmArgsRaw, {
      xmxGb,
      xmsGb,
      totalHostRamGb: this.ubuntu.ram.totalGb,
      reserveLinuxRamGb: 3,
    });
    this.ubuntu.jvmArgsRaw = updated.content;
    return { ok: true, ...updated };
  }

  listFiles(relPath = '') {
    const clean = String(relPath || '').replace(/^\/+|\/+$/g, '');
    const base = `/home/demo/${this.ubuntu.activeInstance}`;
    if (!clean) {
      const entries = [
        { name: 'mods', isDir: true, size: 0, mtime: Date.now(), isMod: false, disabled: false },
        { name: 'config', isDir: true, size: 0, mtime: Date.now(), isMod: false, disabled: false },
      ];
      if (this.ubuntu.hasWorld) {
        entries.push({ name: 'world', isDir: true, size: 0, mtime: Date.now(), isMod: false, disabled: false });
      }
      entries.push(
        { name: 'user_jvm_args.txt', isDir: false, size: this.ubuntu.jvmArgsRaw.length, mtime: Date.now(), isMod: false, disabled: false },
        { name: 'run.sh', isDir: false, size: 420, mtime: Date.now(), isMod: false, disabled: false }
      );
      return { ok: true, path: base, relPath: '', entries };
    }
    if (clean === 'mods') {
      return {
        ok: true,
        path: `${base}/mods`,
        relPath: 'mods',
        entries: this.ubuntu.mods.map((m) => ({
          name: m.name,
          isDir: false,
          size: m.size,
          mtime: Date.now(),
          isMod: true,
          disabled: m.disabled,
        })),
      };
    }
    return { ok: true, path: `${base}/${clean}`, relPath: clean, entries: [] };
  }

  uploadFile({ filename, size }) {
    const safeName = validateSimpleFileName(filename);
    const existing = this.ubuntu.mods.find((m) => m.name === safeName);
    if (existing) {
      existing.size = size;
    } else {
      this.ubuntu.mods.push({ name: safeName, size, disabled: safeName.endsWith('.disabled') });
    }
    return { ok: true, path: `/home/demo/mine-serve-atm10/mods/${safeName}`, size };
  }

  toggleMod(relPath) {
    const fname = relPath.split('/').pop();
    const mod = this.ubuntu.mods.find((m) => m.name === fname);
    if (!mod) throw new Error('Mod nao encontrado no modo demo.');
    if (mod.name.endsWith('.disabled')) {
      mod.name = mod.name.slice(0, -'.disabled'.length);
      mod.disabled = false;
    } else {
      mod.name = `${mod.name}.disabled`;
      mod.disabled = true;
    }
    return { ok: true, to: mod.name, disabled: mod.disabled };
  }

  deleteFile(relPath) {
    const clean = String(relPath || '').replace(/^\/+|\/+$/g, '');
    if (clean === 'world') {
      this.ubuntu.hasWorld = false;
      return { ok: true, deleted: relPath };
    }
    const fname = clean.split('/').pop();
    this.ubuntu.mods = this.ubuntu.mods.filter((m) => m.name !== fname);
    return { ok: true, deleted: relPath };
  }

  clearFolder(folderName) {
    if (folderName === 'mods') this.ubuntu.mods = [];
    return { ok: true, cleared: folderName };
  }

  controlServer(action) {
    if (action === 'logs') return { ok: true, logs: this.ubuntu.consoleLogs.join('\n') };
    if (action === 'start') {
      this.ubuntu.running = true;
      this.ubuntu.consoleLogs.push(`[${new Date().toTimeString().slice(0, 8)}] [Server/INFO]: Servidor iniciado via NodeDock.`);
      return { ok: true, output: '[DEMO] Servidor Minecraft iniciado.' };
    }
    if (action === 'stop') {
      this.ubuntu.running = false;
      this.ubuntu.consoleLogs.push(`[${new Date().toTimeString().slice(0, 8)}] [Server/INFO]: Saving worlds... Stopped.`);
      return { ok: true, output: '[DEMO] Comando stop enviado.' };
    }
    throw new Error('Acao invalida.');
  }

  sendRcon(command) {
    const cmd = String(command || '').trim();
    this.ubuntu.consoleLogs.push(`[RCON] > ${cmd}`);
    if (cmd.includes('tps')) return { ok: true, output: 'Mean TPS: 20.00 | Mean tick time: 14.2 ms' };
    if (cmd.includes('list')) return { ok: true, output: 'There are 2 of a max of 20 players online: Ikarus, Marcos' };
    if (cmd.includes('save-all')) return { ok: true, output: 'Saved the game' };
    return { ok: true, output: `[DEMO RCON] Comando executado: ${cmd}` };
  }

  runCrashDoctor() {
    const sampleCrash = `---- Minecraft Crash Report ----
Description: Mod loading failures have occurred

-- Mod loading issue for: distant_horizons --
Details:
\tMod file: /home/demo/mine-serve-atm10/mods/journeymap-1.21.1.jar
\tFailure message: Invalid dist DEDICATED_SERVER: Attempted to load class net/minecraft/client/Minecraft for invalid dist
\tMod version: 1.21.1
\tException message: <No associated exception found>
`;
    const installedMods = this.ubuntu.mods.map((m) => m.name);
    const report = analyzeCrashContent({
      crashText: sampleCrash,
      latestLogText: '',
      installedMods,
      sourceFile: 'crash-2026-12-29_demo-fml.txt',
    });
    return {
      ok: true,
      serverDir: `/home/demo/${this.ubuntu.activeInstance}`,
      crashFiles: [{ name: 'crash-2026-12-29_demo-fml.txt', size: sampleCrash.length, mtime: Date.now() }],
      ...report,
    };
  }

  quarantineMods(jars = []) {
    const quarantined = [];
    for (const j of jars) {
      const res = this.toggleMod(`mods/${j}`);
      quarantined.push({ jar: j, disabled: res.disabled });
    }
    return { ok: true, quarantined };
  }
}
