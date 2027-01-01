import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function expandTilde(p) {
  if (!p) return '';
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

export function runExec(cmd, args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err ? err.code ?? 1 : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || (err ? err.message : '')),
      });
    });
  });
}

export function buildSshBaseArgs({ host, port = 22, user, keyPath = '~/.ssh/id_ed25519', connectTimeout = 6 }) {
  const args = [
    '-o',
    'BatchMode=yes',
    '-o',
    `ConnectTimeout=${connectTimeout}`,
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-p',
    String(port),
  ];
  const resolvedKey = expandTilde(keyPath);
  if (resolvedKey && fs.existsSync(resolvedKey)) {
    args.push('-i', resolvedKey);
  }
  args.push(`${user}@${host}`);
  return args;
}

export function runSshScript(target, scriptText, positionalArgs = [], timeoutMs = 30000) {
  const remoteCmd = ['bash', '-s', '--', ...positionalArgs.map((a) => `'${String(a).replace(/'/g, `'\\''`)}'`)].join(' ');
  const sshArgs = [...buildSshBaseArgs(target), remoteCmd];

  return new Promise((resolve) => {
    const child = spawn('ssh', sshArgs, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    let finished = false;

    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        child.kill('SIGTERM');
        resolve({ ok: false, code: 124, stdout, stderr: stderr || 'Timeout SSH.' });
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ ok: false, code: 1, stdout, stderr: err.message });
    });
    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, code: code ?? 1, stdout, stderr });
    });

    child.stdin.write(scriptText.replace(/\r\n/g, '\n'));
    child.stdin.end();
  });
}

export function uploadBufferViaSsh(target, remoteFilePath, buffer, timeoutMs = 60000) {
  const quoted = `'${String(remoteFilePath).replace(/'/g, `'\\''`)}'`;
  const sshArgs = [...buildSshBaseArgs(target), `cat > ${quoted}`];

  return new Promise((resolve) => {
    const child = spawn('ssh', sshArgs, { windowsHide: true });
    let stderr = '';
    let finished = false;

    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        child.kill('SIGTERM');
        resolve({ ok: false, stderr: 'Timeout no envio do arquivo.' });
      }
    }, timeoutMs);

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ ok: false, stderr: err.message });
    });
    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, stderr: stderr.trim() });
    });

    child.stdin.write(buffer);
    child.stdin.end();
  });
}

export function uploadStreamViaSsh(
  target,
  remoteFilePath,
  readableStream,
  { maxBytes = 512 * 1024 * 1024, timeoutMs = 300000 } = {}
) {
  const quoted = `'${String(remoteFilePath).replace(/'/g, `'\\''`)}'`;
  const sshArgs = [...buildSshBaseArgs(target), `cat > ${quoted}`];

  return new Promise((resolve) => {
    const child = spawn('ssh', sshArgs, { windowsHide: true });
    let stderr = '';
    let totalBytes = 0;
    let finished = false;
    let abortedError = '';

    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      abortedError = 'Timeout no envio do arquivo via SSH.';
      child.kill('SIGTERM');
      finish({ ok: false, stderr: abortedError, size: totalBytes });
    }, timeoutMs);

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.stdin.on('error', () => {
      // Ignora EPIPE se o ssh encerrar antes
    });
    child.on('error', (err) => {
      finish({ ok: false, stderr: err.message, size: totalBytes });
    });
    child.on('close', (code) => {
      finish({
        ok: code === 0 && !abortedError,
        stderr: abortedError || stderr.trim(),
        size: totalBytes,
      });
    });

    readableStream.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        abortedError = `Arquivo excede o limite de ${Math.round(maxBytes / (1024 * 1024))} MB.`;
        readableStream.destroy();
        child.kill('SIGTERM');
        finish({ ok: false, stderr: abortedError, size: totalBytes });
      }
    });
    readableStream.on('error', (err) => {
      abortedError = err.message || 'Erro ao ler stream de upload.';
      child.kill('SIGTERM');
      finish({ ok: false, stderr: abortedError, size: totalBytes });
    });

    readableStream.pipe(child.stdin);
  });
}
