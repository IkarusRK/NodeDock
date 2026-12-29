import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveSafeRemotePath,
  safeEqual,
  sanitizeEnvPairs,
  validateBotName,
  validateBranchName,
  validateInstanceName,
  validateRelativeUploadPath,
  validateRepoUrl,
  validateSimpleFileName,
} from '../src/security.js';

test('resolveSafeRemotePath permite subpastas validas e bloqueia path traversal', () => {
  const root = '/home/ubuntu/mine-server';
  assert.equal(resolveSafeRemotePath(root, 'mods/create.jar'), '/home/ubuntu/mine-server/mods/create.jar');
  assert.equal(resolveSafeRemotePath(root, ''), '/home/ubuntu/mine-server');

  assert.throws(() => resolveSafeRemotePath(root, '../../etc/passwd'), /path traversal/i);
  assert.throws(() => resolveSafeRemotePath(root, '../mine-server-2/secret'), /path traversal/i);
});

test('validadores de bot, branch, repo e arquivo bloqueiam entradas perigosas', () => {
  assert.equal(validateBotName('idriel-discord'), 'idriel-discord');
  assert.throws(() => validateBotName('bot; rm -rf /'));

  assert.equal(validateBranchName('bot-discord'), 'bot-discord');
  assert.throws(() => validateBranchName('--upload-pack=sh'));

  assert.equal(validateRepoUrl('https://github.com/IkarusRK/NodeDock.git'), 'https://github.com/IkarusRK/NodeDock.git');
  assert.throws(() => validateRepoUrl('http://inseguro.local/repo'));

  assert.equal(validateSimpleFileName('ae2-19.2.jar'), 'ae2-19.2.jar');
  assert.throws(() => validateSimpleFileName('../hack.jar'));
});

test('sanitizeEnvPairs normaliza pares e ignora comentarios', () => {
  const out = sanitizeEnvPairs('# comentario\nDISCORD_TOKEN=abc123\nPAINEL_API_URL=http://127.0.0.1:3847/api/events/ingest\n');
  assert.match(out, /DISCORD_TOKEN=abc123/);
  assert.match(out, /PAINEL_API_URL=http:\/\/127\.0\.0\.1:3847\/api\/events\/ingest/);
  assert.throws(() => sanitizeEnvPairs('123INVALIDO=valor'));
});

test('safeEqual faz comparacao exata e recusa vazio', () => {
  assert.equal(safeEqual('token_abc', 'token_abc'), true);
  assert.equal(safeEqual('token_abc', 'token_abd'), false);
  assert.equal(safeEqual('', ''), false);
});

test('validateInstanceName e validateRelativeUploadPath bloqueiam pastas perigosas', () => {
  assert.equal(validateInstanceName('mine-atm10'), 'mine-atm10');
  assert.throws(() => validateInstanceName('.ssh'));
  assert.throws(() => validateInstanceName('bots'));

  assert.equal(validateRelativeUploadPath('config/ae2/client.json'), 'config/ae2/client.json');
  assert.throws(() => validateRelativeUploadPath('../.ssh/authorized_keys'));
});
