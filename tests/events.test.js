import assert from 'node:assert/strict';
import test from 'node:test';
import { EventHub } from '../src/events.js';

test('EventHub deduplica eventos live e remotos e aplica filtros corretamente', () => {
  const hub = new EventHub(100);
  hub.push({
    id: 'evt_1',
    bot: 'idriel-discord',
    level: 'security',
    category: 'auth',
    event: 'permission_denied',
    summary: 'Cargo insuficiente para comando admin',
  });

  const merged = hub.mergeAndFilter(
    [
      {
        id: 'evt_1',
        ts: new Date().toISOString(),
        bot: 'idriel-discord',
        level: 'security',
        category: 'auth',
        event: 'permission_denied',
        summary: 'Duplicado do JSONL',
      },
      {
        id: 'evt_2',
        ts: new Date(Date.now() - 10_000).toISOString(),
        bot: 'bot-novatv',
        level: 'info',
        category: 'sistema',
        event: 'bot_ready',
        summary: 'Bot online',
      },
    ],
    { level: 'security' }
  );

  assert.equal(merged.total, 1);
  assert.equal(merged.events[0].id, 'evt_1');
  assert.deepEqual(merged.bots, ['bot-novatv', 'idriel-discord']);
});
