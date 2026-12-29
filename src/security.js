import crypto from 'node:crypto';
import path from 'node:path';

export function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function isLoopbackAddress(addr) {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export function validateBotName(name) {
  const clean = String(name || '').trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,39}$/.test(clean)) {
    throw new Error('Nome do bot invalido. Use 2-40 caracteres: letras, numeros, "-" ou "_".');
  }
  return clean;
}

export function validateRepoUrl(url) {
  const clean = String(url || '').trim();
  if (!clean) return '';
  if (!/^(https:\/\/|git@)[a-zA-Z0-9._:/@-]+(\.git)?$/.test(clean)) {
    throw new Error('URL de repositorio Git invalida. Use HTTPS ou SSH (git@...).');
  }
  return clean;
}

export function validateBranchName(branch) {
  const clean = String(branch || '').trim();
  if (!clean) return '';
  if (!/^[a-zA-Z0-9._/-]{1,80}$/.test(clean) || clean.includes('..') || clean.startsWith('-')) {
    throw new Error('Nome de branch invalido.');
  }
  return clean;
}

export function validateEntryFile(entryFile) {
  const clean = String(entryFile || 'bot.py').trim();
  if (!/^[a-zA-Z0-9._/-]{1,80}$/.test(clean) || clean.includes('..') || clean.startsWith('/')) {
    throw new Error('Arquivo principal invalido.');
  }
  return clean;
}

export function validateSimpleFileName(name) {
  const clean = String(name || '').trim();
  if (!clean || clean.includes('/') || clean.includes('\\') || clean === '.' || clean === '..') {
    throw new Error('Nome de arquivo invalido.');
  }
  if (/[\x00-\x1f]/.test(clean) || clean.length > 160) {
    throw new Error('Nome de arquivo contem caracteres nao permitidos.');
  }
  return clean;
}

export function validateRelativeUploadPath(relPath) {
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!clean || clean.length > 400 || /[\x00-\x1f]/.test(clean)) {
    throw new Error('Caminho relativo de upload invalido.');
  }
  const segments = clean.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((s) => s === '.' || s === '..')) {
    throw new Error('Caminho relativo nao pode conter ".." ou segmentos vazios.');
  }
  return segments.join('/');
}

export function validateInstanceName(name) {
  const clean = String(name || '').trim();
  if (!/^mine-[a-zA-Z0-9][a-zA-Z0-9_-]{1,40}$/.test(clean)) {
    throw new Error('Nome da pasta de servidor deve comecar com "mine-" (ex.: mine-atm10).');
  }
  return clean;
}

export function sanitizeEnvPairs(rawEnv) {
  const lines = [];
  if (typeof rawEnv === 'string') {
    for (const rawLine of rawEnv.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim();
      if (!/^[A-Z_][A-Z0-9_]{0,63}$/i.test(key)) {
        throw new Error(`Variavel .env invalida: ${key}`);
      }
      lines.push(`${key}=${val}`);
    }
  } else if (rawEnv && typeof rawEnv === 'object') {
    for (const [key, val] of Object.entries(rawEnv)) {
      if (!/^[A-Z_][A-Z0-9_]{0,63}$/i.test(key)) {
        throw new Error(`Variavel .env invalida: ${key}`);
      }
      lines.push(`${key}=${String(val ?? '').replace(/\r?\n/g, '')}`);
    }
  }
  return lines.join('\n') + (lines.length ? '\n' : '');
}

/**
 * Resolve caminho POSIX remoto garantindo que fique estritamente dentro de uma raiz autorizada.
 */
export function resolveSafeRemotePath(rootDir, relativePath = '') {
  const normalizedRoot = path.posix.resolve('/', String(rootDir || '').replace(/\\/g, '/'));
  const relClean = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const resolved = path.posix.resolve(normalizedRoot, relClean);

  if (resolved !== normalizedRoot && !resolved.startsWith(normalizedRoot + '/')) {
    throw new Error('Acesso bloqueado: tentativa de sair do diretorio autorizado (path traversal).');
  }
  return resolved;
}

export function parseJvmRamGb(content) {
  const text = String(content || '');
  const xmxMatch = text.match(/^\s*-Xmx(\d+)\s*([GgMm])\b/m);
  const xmsMatch = text.match(/^\s*-Xms(\d+)\s*([GgMm])\b/m);

  const toGb = (match) => {
    if (!match) return null;
    const num = Number(match[1]);
    return match[2].toUpperCase() === 'M' ? Number((num / 1024).toFixed(2)) : num;
  };

  return {
    xmxGb: toGb(xmxMatch),
    xmsGb: toGb(xmsMatch),
  };
}

/**
 * Atualiza -Xms e -Xmx preservando demais flags da JVM (G1GC, NeoForge/FML timeouts).
 * Impede alocar mais do que (totalHostRamGb - reserveLinuxRamGb) para evitar OOM no Linux.
 */
export function updateJvmRamArgs(currentContent, { xmxGb, xmsGb, totalHostRamGb, reserveLinuxRamGb = 3 }) {
  const maxSafeGb = Math.max(2, Math.floor(Number(totalHostRamGb || 16) - Number(reserveLinuxRamGb || 3)));
  const targetXmx = Math.round(Number(xmxGb));
  const targetXms = Math.round(Number(xmsGb ?? Math.min(targetXmx, Math.max(2, Math.floor(targetXmx / 2)))));

  if (!Number.isFinite(targetXmx) || targetXmx < 2) {
    throw new Error('RAM maxima (-Xmx) deve ser pelo menos 2 GB.');
  }
  if (targetXmx > maxSafeGb) {
    throw new Error(
      `RAM solicitada (${targetXmx} GB) excede o limite seguro de ${maxSafeGb} GB ` +
        `(reservando ${reserveLinuxRamGb} GB para o Linux de ${totalHostRamGb} GB totais).`
    );
  }
  if (!Number.isFinite(targetXms) || targetXms < 1 || targetXms > targetXmx) {
    throw new Error('RAM inicial (-Xms) deve estar entre 1 GB e o valor de -Xmx.');
  }

  const lines = String(currentContent || '')
    .split(/\r?\n/)
    .filter((line) => !/^\s*-Xm[sx]\d+[GgMm]\b/.test(line));

  const headerFlags = [`-Xms${targetXms}G`, `-Xmx${targetXmx}G`];
  const merged = [...headerFlags, ...lines].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';

  return {
    xmsGb: targetXms,
    xmxGb: targetXmx,
    maxSafeGb,
    content: merged,
  };
}
