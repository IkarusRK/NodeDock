import crypto from 'node:crypto';

const VALID_LEVELS = new Set(['info', 'warn', 'security', 'error']);

export function sanitizeIngestedEvent(body) {
  const level = VALID_LEVELS.has(body?.level) ? body.level : 'info';
  return {
    id: String(body?.id || `evt_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`).slice(0, 64),
    ts: body?.ts && !Number.isNaN(Date.parse(body.ts)) ? body.ts : new Date().toISOString(),
    bot: String(body?.bot || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'unknown',
    level,
    category: String(body?.category || 'sistema').slice(0, 32),
    event: String(body?.event || 'evento').slice(0, 48),
    userId: body?.userId ? String(body.userId).slice(0, 32) : null,
    userName: body?.userName ? String(body.userName).slice(0, 80) : null,
    summary: String(body?.summary || '').slice(0, 280),
    meta: body?.meta && typeof body.meta === 'object' ? body.meta : undefined,
    live: true,
  };
}

export class EventHub {
  constructor(maxEvents = 400) {
    this.maxEvents = maxEvents;
    this.liveEvents = [];
    this.sseClients = new Set();
  }

  push(rawEvent) {
    const evt = sanitizeIngestedEvent(rawEvent);
    if (!this.liveEvents.some((item) => item.id === evt.id)) {
      this.liveEvents.unshift(evt);
      if (this.liveEvents.length > this.maxEvents) {
        this.liveEvents.length = this.maxEvents;
      }
    }
    const payload = `event: audit\ndata: ${JSON.stringify(evt)}\n\n`;
    for (const res of this.sseClients) {
      try {
        res.write(payload);
      } catch {
        this.sseClients.delete(res);
      }
    }
    return evt;
  }

  attachSse(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    res.write('event: ready\ndata: {"ok":true}\n\n');
    this.sseClients.add(res);
    req.on('close', () => this.sseClients.delete(res));
  }

  mergeAndFilter(remoteEvents = [], { bot = 'all', level = 'all', category = 'all', q = '', limit = 200 } = {}) {
    const byId = new Map();
    for (const evt of [...this.liveEvents, ...remoteEvents]) {
      if (!evt || typeof evt !== 'object') continue;
      const key = evt.id || `${evt.ts}:${evt.bot}:${evt.event}:${evt.summary}`;
      if (!byId.has(key)) byId.set(key, evt);
    }

    let list = Array.from(byId.values());
    list.sort((a, b) => (Date.parse(b.ts || 0) || 0) - (Date.parse(a.ts || 0) || 0));

    const bots = [...new Set(list.map((e) => e.bot).filter(Boolean))].sort();
    const categories = [...new Set(list.map((e) => e.category).filter(Boolean))].sort();

    if (bot && bot !== 'all') list = list.filter((e) => e.bot === bot);
    if (level && level !== 'all') list = list.filter((e) => e.level === level);
    if (category && category !== 'all') list = list.filter((e) => e.category === category);

    const query = String(q || '').trim().toLowerCase();
    if (query) {
      list = list.filter(
        (e) =>
          (e.summary || '').toLowerCase().includes(query) ||
          (e.event || '').toLowerCase().includes(query) ||
          (e.category || '').toLowerCase().includes(query) ||
          (e.userName || '').toLowerCase().includes(query) ||
          (e.bot || '').toLowerCase().includes(query)
      );
    }

    const safeLimit = Math.min(500, Math.max(10, Number(limit) || 200));
    return {
      events: list.slice(0, safeLimit),
      total: list.length,
      bots,
      categories,
    };
  }
}
