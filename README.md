# NodeDock

![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white)
![Zero Deps](https://img.shields.io/badge/Runtime_Deps-0-blue)
![PWA](https://img.shields.io/badge/Web_App-PWA-5A0FC8)
![Tests](https://img.shields.io/badge/Tests-node%3Atest-brightgreen)
![License](https://img.shields.io/badge/License-MIT-green)

Painel web **multi-no** (instalavel como PWA) feito em **Node.js puro (zero dependencias externas em runtime)** para controlar infraestrutura caseira em um so lugar: **bots de Discord** rodando via SSH/PM2 (Termux Android ou Linux) e **servidores Linux/Minecraft** (gestor visual de instancias/modpacks, seletor de RAM JVM, upload de pastas e `.zip`, RCON e diagnostico automatico de crashes).

---

## Arquitetura

```mermaid
flowchart LR
    UI["NodeDock Web / PWA<br/>(Desktop ou Celular)"] --> API["NodeDock Server (Node.js 20+)<br/>HTTP + SSE + Ingestao de Eventos"]

    API -- "SSH (ADB USB 127.0.0.1:8022 ou LAN)" --> REDMI["No Bots (Termux / Linux + PM2)<br/>Deploy Git + .env + Logs + audit.jsonl"]
    REDMI -- "POST /api/events/ingest<br/>(X-Painel-Token)" --> API

    API -- "SSH / Streams" --> UBUNTU["No Game Server (Ubuntu Linux)<br/>Instancias mine-* + Mods + RAM JVM<br/>tmux + mcrcon + Crash Doctor"]
```

---

## Principais Funcionalidades

### No Ubuntu / Game Server (Minecraft & Modpacks pesados como ATM10)
- **Gerenciador de Instancias (`mine-*`):** alterna entre pastas de modpacks diferentes, cria novas instancias (`+ Nova Pasta`), faz **Limpa Geral** (zera a pasta mantendo pronta para outro NeoForge/modpack) ou **apaga uma instancia inteira** com confirmacao digitada.
- **Gerenciador Visual de Arquivos, Mundos e Mods:**
  - Busca instantanea + filtro (`Todos`, `Mods ativos`, `Mods desativados`, `Apenas pastas`).
  - **Desativar/Ativar mods sem apagar** (alterna `.jar` <-> `.jar.disabled` com 1 clique).
  - Apagar mundos (`world/`) ou qualquer pasta interna (`config/`, `kubejs/`, `libraries/`).
  - **Upload de pasta inteira** (preservando subpastas) e **Upload de `.zip` com extracao automatica** no servidor (com protecao contra *Zip-Slip*).
- **Crash Doctor (Diagnostico de Logs & Auto-Quarentena):**
  - Analisa automaticamente os ultimos `crash-reports/*.txt` e erros de `logs/latest.log`.
  - Detecta **mods client-side**, **dependencias faltando** (incluindo **Jar-in-Jar** do NeoForge), **incompatibilidades**, **conflitos de Mixin** e **OutOfMemoryError**.
  - Cruza com a pasta `mods/` real e permite colocar os `.jar` culpados em **quarentena (`.jar.disabled`)** com 1 clique ou copiar um resumo limpo para analise externa.
- **Seletor Visual de RAM da JVM (`user_jvm_args.txt`):**
  - Presets prontos (`4 GB`, `8 GB`, `12 GB` para ATM10) preservando flags G1GC/NeoForge.
  - **Trava automatica de seguranca:** reserva memoria para o Linux (`RAM_TOTAL - 3 GB`) impedindo travamentos por OOM.
- **Controle & Telemetria:** iniciar/parar sessao `tmux`, logs ao vivo, envio de comandos RCON (`mcrcon`), CPU, RAM, disco e bateria do notebook.

### No Bots Discord (Redmi / Termux / Linux + PM2)
- **Deploy via Git (`+ Adicionar Bot`):** clona repositorio com **escolha de branch**, grava `.env` seguro (`chmod 600`) com injecao automatica das variaveis do NodeDock, instala `requirements.txt` / `package.json` e inicia no PM2.
- **Operacao em 1 clique:** iniciar, parar, reiniciar, `git pull` + restart, visualizador de logs PM2 e atalho **ADB USB (`tcp:8022`)**.
- **Feed de Auditoria Ao Vivo (SSE + JSONL):** unifica eventos recebidos em tempo real (`POST /api/events/ingest` autenticado com `X-Painel-Token`) com o historico persistido em `data/audit.jsonl`.

---

## Como Rodar

### 1. Modo Demo Interativo (sem precisar de SSH)
Ideal para testar todas as abas (Instancias, RAM, Upload, Crash Doctor, RCON, Bots e SSE) sem conectar em nenhum servidor real:

```bash
git clone https://github.com/IkarusRK/NodeDock.git
cd NodeDock
npm run demo
```
Abra `http://127.0.0.1:3847` no navegador (no Edge/Chrome voce pode clicar em **Instalar aplicativo** para usar como janela nativa).

### 2. Modo Live (seus servidores via SSH)
```bash
cp config.example.json config.local.json
# edite config.local.json com seus IPs locais, usuario SSH e pastas permitidas
npm start
```
No Windows, voce tambem pode abrir pelo `iniciar-nodedock.bat`.

### 3. Testes Automatizados
```bash
npm test
```

---

## Seguranca por Padrao

- **Zero segredos no Git:** `config.local.json`, `.api-token` e `.env` ficam no `.gitignore`.
- **Loopback estrito:** a interface administrativa aceita apenas `127.0.0.1` por padrao; na LAN fica aberta apenas `POST /api/events/ingest` validada com `crypto.timingSafeEqual` (`X-Painel-Token`).
- **Filesystem protegido:** todas as rotas de arquivo e extracao `.zip` validam contra *path traversal* / *Zip-Slip*, e exclusao de instancias e restrita a pastas `mine-*`.

---

## Documentacao Extra

- **[docs/BOT_INTEGRATION.md](docs/BOT_INTEGRATION.md)** — Contrato da API de eventos, schema JSONL e snippets prontos em **Python** e **Node.js** para devs e agentes de IA conectarem novos bots ao NodeDock.
- **[docs/ARCHITECTURE_PLAN.md](docs/ARCHITECTURE_PLAN.md)** — Decisoes de arquitetura, topologia multi-no e roadmap.

---

## Estrutura do Projeto

```text
NodeDock/
├── .github/workflows/ci.yml       # Testes automaticos em Node 20 e 22
├── docs/
│   ├── ARCHITECTURE_PLAN.md
│   └── BOT_INTEGRATION.md
├── public/                        # Interface PWA (Dark Mode, zero framework build)
│   ├── app.js
│   ├── icon.svg
│   ├── index.html
│   ├── manifest.webmanifest
│   └── styles.css
├── src/
│   ├── config.js                  # Carregamento seguro de config.local.json e .api-token
│   ├── crash_doctor.js            # Parser de crash-reports NeoForge/Forge + auto-quarentena
│   ├── events.js                  # EventHub (SSE ao vivo + deduplicacao JSONL)
│   ├── security.js                # Anti path-traversal, validadores e trava de RAM JVM
│   ├── server.js                  # Servidor HTTP + API multi-no
│   └── nodes/
│       ├── demo.js                # Backend simulado completo para Modo Demo
│       ├── redmi.js               # Adaptador SSH/ADB/PM2 para bots Discord
│       ├── ssh.js                 # Executor SSH e upload por stream
│       └── ubuntu.js              # Adaptador SSH para Ubuntu/Minecraft/RCON/ZIP
├── tests/                         # Suite node:test (seguranca, RAM, Crash Doctor, API)
├── config.example.json
├── Dockerfile
├── iniciar-nodedock.bat
└── package.json
```

---

## Autor

**Daniel Mata Reis** — [GitHub](https://github.com/IkarusRK) | [LinkedIn](https://www.linkedin.com/in/daniel-reis-6ba189317/)
