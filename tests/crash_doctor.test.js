import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeCrashContent, extractOuterJarName } from '../src/crash_doctor.js';

test('extractOuterJarName trata caminhos simples e Jar-in-Jar do NeoForge', () => {
  assert.equal(
    extractOuterJarName('/home/ubuntu/mine/mods/CreateDragonsPlus-1.11.8b.jar'),
    'CreateDragonsPlus-1.11.8b.jar'
  );
  assert.equal(
    extractOuterJarName('/home/ubuntu/mine/mods/create-aeronautics-bundled-1.21.1-1.3.2.jar#410!/META-INF/jarjar/offroad.jar'),
    'create-aeronautics-bundled-1.21.1-1.3.2.jar'
  );
});

test('analyzeCrashContent identifica dependencia faltando, incompatibilidade e status em mods/', () => {
  const sample = `
-- Mod loading issue for: antarchy --
Details:
\tMod file: /home/ubuntu/mine/mods/antarchy-2.1.1+1.21.1-neoforge.jar
\tFailure message: Mod antarchy requires antos 1.2.1 or above
\t\tCurrently, antos is not installed
\tMod version: 2.1.1
-- Mod loading issue for: create_dragons_plus --
Details:
\tMod file: /home/ubuntu/mine/mods/CreateDragonsPlus-1.11.8b.jar
\tFailure message: Mod create_dragons_plus is incompatible with infinity below 2.7.3
\tMod version: 1.11.8b
-- System Details --
`;

  const report = analyzeCrashContent({
    crashText: sample,
    installedMods: ['antarchy-2.1.1+1.21.1-neoforge.jar', 'CreateDragonsPlus-1.11.8b.jar.disabled'],
    sourceFile: 'crash-test.txt',
  });

  assert.equal(report.healthy, false);
  assert.equal(report.issuesCount, 2);
  assert.equal(report.issues[0].type, 'missing_dependency');
  assert.equal(report.issues[0].canQuarantine, true);
  assert.equal(report.issues[1].type, 'incompatible_mod');
  assert.equal(report.issues[1].modStatus, 'disabled');
  assert.equal(report.issues[1].canQuarantine, false);
  assert.deepEqual(report.actionableJars, ['antarchy-2.1.1+1.21.1-neoforge.jar']);
});

test('analyzeCrashContent detecta mod client-side e OutOfMemoryError', () => {
  const sample = `
-- Mod loading issue for: oculus --
Details:
\tMod file: /home/ubuntu/mine/mods/oculus-mc1.21.jar
\tFailure message: Invalid dist DEDICATED_SERVER: Attempted to load class net/minecraft/client/gui/Screen
\tMod version: 1.0
-- System Details --
java.lang.OutOfMemoryError: Java heap space
`;
  const report = analyzeCrashContent({
    crashText: sample,
    installedMods: ['oculus-mc1.21.jar'],
  });

  const types = report.issues.map((i) => i.type);
  assert.ok(types.includes('client_only_mod'));
  assert.ok(types.includes('out_of_memory'));
  assert.deepEqual(report.actionableJars, ['oculus-mc1.21.jar']);
});

test('analyzeCrashContent nao dispara falso positivo com runtimedistcleaner PLUGINSERVICE', () => {
  const cleanHeader = `
-- System Details --
\tFML: 4.0
\truntimedistcleaner PLUGINSERVICE
`;
  const report = analyzeCrashContent({ crashText: cleanHeader, installedMods: ['create.jar'] });
  assert.equal(report.healthy, true);
  assert.equal(report.issuesCount, 0);
});
