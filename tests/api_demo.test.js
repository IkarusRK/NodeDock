import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createNodeDockServer } from '../src/server.js';

async function startTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedock-test-'));
  const { server, apiToken } = createNodeDockServer({
    demoMode: true,
    configPath: path.join(tmpDir, 'config.local.json'),
    tokenPath: path.join(tmpDir, '.api-token'),
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    apiToken,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          fs.rmSync(tmpDir, { recursive: true, force: true });
          resolve();
        });
      }),
  };
}

test('API NodeDock (Modo Demo): health, auth de ingestao, RAM ATM10, mods e addBot', async () => {
  const srv = await startTestServer();
  try {
    // 1. Health
    const health = await fetch(`${srv.baseUrl}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.mode, 'demo');

    // 2. Ingestao sem token -> 401; com token -> 202
    const unauth = await fetch(`${srv.baseUrl}/api/events/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bot: 'teste', summary: 'sem token' }),
    });
    assert.equal(unauth.status, 401);

    const okIngest = await fetch(`${srv.baseUrl}/api/events/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Painel-Token': srv.apiToken,
      },
      body: JSON.stringify({ bot: 'idriel-discord', level: 'info', summary: 'evento teste' }),
    });
    assert.equal(okIngest.status, 202);

    // 3. Seletor de RAM (12GB passa, 14GB falha)
    const ramOk = await fetch(`${srv.baseUrl}/api/ubuntu/ram`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ xmxGb: 12, xmsGb: 6 }),
    });
    assert.equal(ramOk.status, 200);

    const ramBlocked = await fetch(`${srv.baseUrl}/api/ubuntu/ram`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ xmxGb: 14, xmsGb: 6 }),
    });
    assert.equal(ramBlocked.status, 400);

    // 4. Upload e toggle de mod
    const upload = await fetch(`${srv.baseUrl}/api/ubuntu/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        relDir: 'mods',
        filename: 'sodium-test.jar',
        contentBase64: Buffer.from('fake-jar-bytes').toString('base64'),
      }),
    });
    assert.equal(upload.status, 201);

    const toggle = await fetch(`${srv.baseUrl}/api/ubuntu/files/toggle-mod`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relPath: 'mods/sodium-test.jar' }),
    }).then((r) => r.json());
    assert.equal(toggle.disabled, true);

    // 5. Add bot com branch e .env
    const addBot = await fetch(`${srv.baseUrl}/api/bots`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'novo-bot',
        repoUrl: 'https://github.com/IkarusRK/discord-ai-sheets-agent.git',
        branch: 'main',
        entryFile: 'bot.py',
        runtime: 'python3',
        envText: 'BOT_PANEL_NAME=novo-bot\n',
      }),
    });
    assert.equal(addBot.status, 201);

    // 6. Instancias (criar, extrair zip, apagar mundo, limpa geral e apagar instancia)
    const createdInst = await fetch(`${srv.baseUrl}/api/ubuntu/instances/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'mine-neoforge-test' }),
    });
    assert.equal(createdInst.status, 201);

    const zipRes = await fetch(`${srv.baseUrl}/api/ubuntu/files/upload-zip`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relDir: '', contentBase64: Buffer.from('PK').toString('base64') }),
    });
    assert.equal(zipRes.status, 201);

    const wipeRes = await fetch(`${srv.baseUrl}/api/ubuntu/files/wipe-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(wipeRes.status, 200);

    const delInst = await fetch(`${srv.baseUrl}/api/ubuntu/instances/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'mine-neoforge-test' }),
    });
    assert.equal(delInst.status, 200);
  } finally {
    await srv.close();
  }
});
