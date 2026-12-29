import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CONFIG = {
  port: 3847,
  allowLanUi: false,
  redmi: {
    enabled: true,
    sshHostAlias: 'redmi',
    sshIp: '192.168.0.10',
    sshPort: 8022,
    sshUser: 'termux_user',
    sshKeyPath: '~/.ssh/id_ed25519',
    botsDir: '~/bots',
    connectionMode: 'auto',
  },
  ubuntu: {
    enabled: true,
    sshIp: '192.168.0.20',
    sshPort: 22,
    sshUser: 'ubuntu',
    sshKeyPath: '~/.ssh/id_ed25519',
    serverDir: '/home/ubuntu/mine-server',
    allowedRoots: ['/home/ubuntu/mine-server'],
    tmuxSession: 'minecraft_hub',
    startScript: '/home/ubuntu/iniciar_servidor.sh',
    rconHost: '127.0.0.1',
    rconPort: 25575,
    rconPassword: '',
    mcrconBin: '/home/ubuntu/mcrcon/mcrcon',
    reserveLinuxRamGb: 3,
  },
};

export function loadOrCreateToken(tokenPath) {
  try {
    const existing = fs.readFileSync(tokenPath, 'utf8').trim();
    if (existing.length >= 24) return existing;
  } catch {
    // gera abaixo
  }
  const generated = crypto.randomBytes(24).toString('hex');
  try {
    fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
    fs.writeFileSync(tokenPath, generated + '\n', { encoding: 'utf8', mode: 0o600 });
  } catch {
    // ignora em filesystem somente leitura
  }
  return generated;
}

export function loadConfig(configPath) {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return {
      ...DEFAULT_CONFIG,
      ...raw,
      redmi: { ...DEFAULT_CONFIG.redmi, ...(raw.redmi || {}) },
      ubuntu: { ...DEFAULT_CONFIG.ubuntu, ...(raw.ubuntu || {}) },
    };
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

export function saveConfig(configPath, nextConfig) {
  const clean = structuredClone(nextConfig);
  delete clean.apiToken;
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(clean, null, 2) + '\n', 'utf8');
  return clean;
}

export function getLocalLanIp(targetIp = '') {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const [ifaceName, list] of Object.entries(nets)) {
    for (const info of list || []) {
      if (info.family === 'IPv4' && !info.internal) {
        candidates.push({ ifaceName, address: info.address });
      }
    }
  }
  if (candidates.length === 0) return '127.0.0.1';

  const parts = String(targetIp || '').split('.');
  if (parts.length === 4) {
    const prefix = `${parts[0]}.${parts[1]}.${parts[2]}.`;
    const sameSubnet = candidates.find((c) => c.address.startsWith(prefix));
    if (sameSubnet) return sameSubnet.address;
  }

  const isPrivate = (ip) =>
    ip.startsWith('192.168.') || ip.startsWith('10.') || /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip);
  const physicalLan = candidates.find(
    (c) => isPrivate(c.address) && !/radmin|vpn|zerotier|tailscale|hamachi|vbox|vmware/i.test(c.ifaceName)
  );
  return physicalLan?.address || candidates.find((c) => isPrivate(c.address))?.address || candidates[0].address;
}
