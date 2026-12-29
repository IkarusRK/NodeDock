# Guia de Integracao de Bots (Humanos e Agentes de IA)

Este documento define o contrato tecnico para conectar qualquer bot (Python ou Node.js) ao **NodeDock**.
Se voce e um **agente de IA** ajudando a criar ou adaptar um bot neste ecossistema, siga exatamente esta especificacao para que o bot funcione com deploy automatico, logs estruturados e auditoria em tempo real no painel.

---

## 1. Estrutura esperada no repositorio do bot

Para o deploy automatico do NodeDock (`addBot` + `pullAndRestart`) funcionar sem ajuste manual:

```text
meu-bot/
├── .env.example          # Lista todas as variaveis necessarias (sem segredos reais)
├── .gitignore            # Deve ignorar .env, data/*.jsonl, .venv/, node_modules/
├── bot.py                # ou main.py (Python) / index.js (Node.js)
├── requirements.txt      # (se Python) ou package.json (se Node.js)
└── data/
    └── audit.jsonl       # Gerado em runtime pelo proprio bot (auditoria local)
```

Arquivos principais detectados automaticamente pelo painel (nesta ordem):
`main.py`, `bot.py`, `app.py`, `run.py`, `index.js`, `bot.js`.

O NodeDock tambem grava um arquivo `.painel.json` na pasta do bot (e o adiciona em `.git/info/exclude` para nao aparecer no `git status`) com o `entryFile`, `runtime` e `branch` escolhidos.

---

## 2. Variaveis de ambiente (`.env`)

Adicione estas 3 variaveis opcionais no `.env.example` de todo bot integrado ao NodeDock:

```env
# Nome exibido na aba de logs e auditoria do NodeDock
BOT_PANEL_NAME=meu-bot

# Endpoint de ingestao ao vivo do NodeDock (opcional; se vazio, grava apenas JSONL local)
PAINEL_API_URL=http://192.168.0.X:3847/api/events/ingest

# Token gerado pelo NodeDock (.api-token) — nunca commitar este valor
PAINEL_API_TOKEN=
```

Regra de ouro: **o bot NUNCA pode travar ou falhar se o NodeDock estiver offline.**
O envio HTTP deve ser assincrono/em background, com timeout curto (`<= 1.5s`) e backoff de erro (`15s`), enquanto o arquivo `data/audit.jsonl` local continua funcionando como fonte persistente.

---

## 3. Contrato da API de Eventos (`POST /api/events/ingest`)

### Requisicao HTTP
- **Metodo e rota:** `POST /api/events/ingest`
- **Headers:**
  - `Content-Type: application/json`
  - `X-Painel-Token: <valor de PAINEL_API_TOKEN>`
- **Respostas esperadas:**
  - `202 Accepted` → `{"ok": true, "id": "evt_..."}`
  - `401 Unauthorized` → token ausente ou invalido
  - `400 Bad Request` → JSON invalido ou corpo > 256 KB

### Schema do Evento (HTTP e `data/audit.jsonl`)

Cada linha do `data/audit.jsonl` e o corpo enviado no `POST` seguem o mesmo formato:

```json
{
  "id": "evt_1767020000000_a1b2c3",
  "ts": "2026-12-29T18:00:00.000Z",
  "bot": "idriel-discord",
  "level": "info",
  "category": "economia",
  "event": "transferencia",
  "userId": "123456789012345678",
  "userName": "daniel",
  "summary": "Transferencia de 500 creditos concluida.",
  "meta": {
    "guildId": "987654321",
    "amount": 500
  }
}
```

| Campo | Tipo | Obrigatorio | Limites / Valores aceitos |
| :--- | :--- | :---: | :--- |
| `id` | `string` | Recomendado | Ate 64 chars (usado para deduplicar live vs JSONL) |
| `ts` | `string` (ISO-8601 UTC) | Recomendado | Ex.: `2026-12-29T18:00:00Z` |
| `bot` | `string` | Sim | `[a-zA-Z0-9_-]`, ate 40 chars |
| `level` | `string` | Sim | `"info"`, `"warn"`, `"security"`, `"error"` |
| `category` | `string` | Sim | Ate 32 chars (ex.: `sistema`, `comando`, `auth`, `financeiro`) |
| `event` | `string` | Sim | Ate 48 chars (ex.: `bot_ready`, `permission_denied`, `command_error`) |
| `userId` | `string \| null` | Nao | Ate 32 chars (Discord User ID) |
| `userName` | `string \| null` | Nao | Ate 80 chars |
| `summary` | `string` | Sim | Resumo legivel, ate 280 chars |
| `meta` | `object` | Nao | Dados estruturados extras (sem tokens ou senhas!) |

### Rotacao do `data/audit.jsonl`
Para nao encher o armazenamento do servidor (especialmente celular/Termux):
- Quando `data/audit.jsonl` atingir **1 MB**, manter apenas as **500 linhas mais recentes** escrevendo em arquivo temporario e fazendo `os.replace` atomico.

---

## 4. Implementacao pronta (copiar e colar)

### Python (zero dependencias externas — apenas stdlib)

```python
from __future__ import annotations

import json
import os
import secrets
import threading
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

MAX_FILE_BYTES = 1024 * 1024
KEEP_LINES_ON_ROTATE = 500
PUSH_BACKOFF_SECONDS = 15.0
PUSH_TIMEOUT_SECONDS = 1.5


class NodeDockAuditClient:
    def __init__(self, audit_path: Path = Path("data/audit.jsonl"), default_bot_name: str = "meu-bot"):
        self.audit_path = audit_path
        self.bot_name = os.getenv("BOT_PANEL_NAME", "").strip() or default_bot_name
        self.panel_api_url = os.getenv("PAINEL_API_URL", "").strip()
        self.panel_api_token = os.getenv("PAINEL_API_TOKEN", "").strip()
        self._lock = threading.Lock()
        self._last_push_fail = 0.0

    def _rotate_if_needed(self) -> None:
        if not self.audit_path.exists() or self.audit_path.stat().st_size < MAX_FILE_BYTES:
            return
        lines = [ln for ln in self.audit_path.read_text(encoding="utf-8").splitlines() if ln.strip()]
        tmp = self.audit_path.with_suffix(".jsonl.tmp")
        tmp.write_text("\n".join(lines[-KEEP_LINES_ON_ROTATE:]) + "\n", encoding="utf-8")
        os.replace(tmp, self.audit_path)

    def _push_live(self, entry: dict[str, Any]) -> None:
        if not self.panel_api_url:
            return
        if time.monotonic() - self._last_push_fail < PUSH_BACKOFF_SECONDS:
            return

        payload = json.dumps(entry, ensure_ascii=False).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if self.panel_api_token:
            headers["X-Painel-Token"] = self.panel_api_token

        def worker() -> None:
            try:
                req = urllib.request.Request(self.panel_api_url, data=payload, headers=headers, method="POST")
                with urllib.request.urlopen(req, timeout=PUSH_TIMEOUT_SECONDS) as resp:
                    if resp.status >= 400:
                        self._last_push_fail = time.monotonic()
            except Exception:
                self._last_push_fail = time.monotonic()

        threading.Thread(target=worker, daemon=True).start()

    def log_event(
        self,
        *,
        level: str = "info",
        category: str = "sistema",
        event: str = "evento",
        user_id: int | str | None = None,
        user_name: str | None = None,
        summary: str = "",
        meta: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        entry: dict[str, Any] = {
            "id": f"evt_{int(time.time() * 1000)}_{secrets.token_hex(3)}",
            "ts": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "bot": self.bot_name,
            "level": level if level in ("info", "warn", "security", "error") else "info",
            "category": str(category or "sistema")[:32],
            "event": str(event or "evento")[:48],
            "userId": str(user_id)[:32] if user_id is not None else None,
            "userName": str(user_name)[:80] if user_name else None,
            "summary": str(summary or "")[:280],
        }
        if isinstance(meta, dict) and meta:
            entry["meta"] = meta

        with self._lock:
            self.audit_path.parent.mkdir(parents=True, exist_ok=True)
            with self.audit_path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
            self._rotate_if_needed()

        self._push_live(entry)
        return entry
```

### Node.js (ESM — zero dependencias externas, Node 18+)

```js
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 1024 * 1024;
const KEEP_LINES = 500;
const BACKOFF_MS = 15_000;

export class NodeDockAuditClient {
  constructor({ auditPath = 'data/audit.jsonl', defaultBotName = 'meu-bot' } = {}) {
    this.auditPath = path.resolve(auditPath);
    this.botName = (process.env.BOT_PANEL_NAME || defaultBotName).trim();
    this.apiUrl = (process.env.PAINEL_API_URL || '').trim();
    this.apiToken = (process.env.PAINEL_API_TOKEN || '').trim();
    this.lastPushFail = 0;
  }

  rotateIfNeeded() {
    if (!fs.existsSync(this.auditPath)) return;
    if (fs.statSync(this.auditPath).size < MAX_BYTES) return;
    const lines = fs.readFileSync(this.auditPath, 'utf8').split(/\r?\n/).filter(Boolean);
    const tmp = `${this.auditPath}.tmp`;
    fs.writeFileSync(tmp, lines.slice(-KEEP_LINES).join('\n') + '\n', 'utf8');
    fs.renameSync(tmp, this.auditPath);
  }

  pushLive(entry) {
    if (!this.apiUrl || Date.now() - this.lastPushFail < BACKOFF_MS) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    fetch(this.apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.apiToken ? { 'X-Painel-Token': this.apiToken } : {}),
      },
      body: JSON.stringify(entry),
      signal: controller.signal,
    })
      .then((res) => {
        if (!res.ok) this.lastPushFail = Date.now();
      })
      .catch(() => {
        this.lastPushFail = Date.now();
      })
      .finally(() => clearTimeout(timer));
  }

  logEvent({ level = 'info', category = 'sistema', event = 'evento', userId = null, userName = null, summary = '', meta } = {}) {
    const entry = {
      id: `evt_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      ts: new Date().toISOString(),
      bot: this.botName,
      level: ['info', 'warn', 'security', 'error'].includes(level) ? level : 'info',
      category: String(category).slice(0, 32),
      event: String(event).slice(0, 48),
      userId: userId ? String(userId).slice(0, 32) : null,
      userName: userName ? String(userName).slice(0, 80) : null,
      summary: String(summary).slice(0, 280),
      ...(meta && typeof meta === 'object' ? { meta } : {}),
    };

    fs.mkdirSync(path.dirname(this.auditPath), { recursive: true });
    fs.appendFileSync(this.auditPath, JSON.stringify(entry) + '\n', 'utf8');
    this.rotateIfNeeded();
    this.pushLive(entry);
    return entry;
  }
}
```

---

## 5. Checklist rapido para agentes de IA ao conectar um bot

1. Confirmar se `.gitignore` ignora `.env` e `data/*.jsonl`.
2. Adicionar `BOT_PANEL_NAME`, `PAINEL_API_URL` e `PAINEL_API_TOKEN` no `.env.example`.
3. Registrar eventos-chave:
   - `level="info"`, `category="sistema"`, `event="bot_ready"` ao iniciar o bot;
   - `level="security"`, `category="auth"`, `event="permission_denied"` quando um usuario sem cargo tentar comando restrito;
   - `level="error"`, `category="comando"`, `event="command_error"` em excecoes nao tratadas.
4. Nunca enviar `DISCORD_TOKEN`, senhas, chaves de API ou dados sensiveis dentro de `summary` ou `meta`.
5. Garantir que o bot inicialize normalmente mesmo se `PAINEL_API_URL` estiver vazio ou inacessivel.
