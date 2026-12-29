import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJvmRamGb, updateJvmRamArgs } from '../src/security.js';

const SAMPLE_ARGS = `-Xms4G
-Xmx8G
-XX:+AlwaysPreTouch
-XX:G1NewSizePercent=30
-Dneoforge.readTimeout=300
`;

test('parseJvmRamGb extrai valores de Xms e Xmx em GB', () => {
  const parsed = parseJvmRamGb(SAMPLE_ARGS);
  assert.equal(parsed.xmsGb, 4);
  assert.equal(parsed.xmxGb, 8);
});

test('updateJvmRamArgs atualiza para ATM10 (12G) preservando flags G1GC e NeoForge', () => {
  const res = updateJvmRamArgs(SAMPLE_ARGS, {
    xmxGb: 12,
    xmsGb: 6,
    totalHostRamGb: 15,
    reserveLinuxRamGb: 3,
  });

  assert.equal(res.xmxGb, 12);
  assert.equal(res.xmsGb, 6);
  assert.equal(res.maxSafeGb, 12);
  assert.match(res.content, /^-Xms6G\n-Xmx12G/m);
  assert.match(res.content, /-XX:\+AlwaysPreTouch/);
  assert.match(res.content, /-Dneoforge\.readTimeout=300/);
});

test('updateJvmRamArgs bloqueia alocacao acima do limite seguro do Linux', () => {
  assert.throws(
    () =>
      updateJvmRamArgs(SAMPLE_ARGS, {
        xmxGb: 14,
        xmsGb: 6,
        totalHostRamGb: 15,
        reserveLinuxRamGb: 3,
      }),
    /limite seguro de 12 GB/i
  );
});
