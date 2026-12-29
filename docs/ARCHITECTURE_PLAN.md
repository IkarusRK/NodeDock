# Plano de Arquitetura — NodeDock

Este plano organiza a construcao do **NodeDock** em fases pequenas, testaveis e seguras, reaproveitando o que ja funciona no `painel-bots` e expandindo para gerenciar tambem o servidor Ubuntu (Minecraft / ATM10 / arquivos / RAM).

---

## 1. Topologia dos Nos

```mermaid
flowchart LR
    UI["NodeDock Web / PWA<br/>(PC Windows ou Celular na LAN)"] --> API["NodeDock Backend<br/>(HTTP + SSE + API de Eventos)"]

    API -- "SSH (cabo ADB 127.0.0.1:8022 ou LAN)" --> REDMI["No 1: Redmi Note 13 (Termux)<br/>PM2: Bots Discord (Python / Node)<br/>data/audit.jsonl"]
    REDMI -- "POST /api/events/ingest<br/>(X-Painel-Token)" --> API

    API -- "SSH + SFTP (192.168.0.x:22)" --> UBUNTU["No 2: Notebook Ubuntu<br/>Minecraft / ATM10 (tmux + run.sh)<br/>user_jvm_args.txt + mods/ + mcrcon"]
```

### Decisao de onde rodar o NodeDock
- **Modo Padrao (mais seguro):** roda no **PC Windows** em `127.0.0.1:3847` — conecta no Redmi via **cabo USB (ADB forward `tcp:8022`)** ou Wi-Fi, e no Ubuntu via chave SSH na LAN. Apenas `POST /api/events/ingest` (com `X-Painel-Token`) aceita conexoes da LAN.
- **Modo Always-On (opcional, fase futura):** rodar um coletor leve no Redmi (PM2) ou no Ubuntu com login/token nas rotas da UI para nao perder eventos quando o PC principal estiver desligado.

---

## 2. Melhorias no fluxo de `addBot` (No Redmi / Linux)

No `painel-bots` atual, o `addBot` ja clona o repositorio, grava `.painel.json`, instala `requirements.txt` / `package.json` e inicia no PM2. No **NodeDock**, vamos adicionar 3 pontos que eliminam edicao manual no terminal:

1. **Selecao de branch:** campo opcional `branch` (ex.: `bot-discord` no `Idriel-Discord`) usando `git clone -b <branch> --single-branch`.
2. **Editor seguro de `.env`:** preencher variaveis de ambiente direto pelo modal de deploy (valores mascarados na UI, gravados via SSH com `chmod 600 .env`) + botao "Preencher integracao NodeDock" que injeta `BOT_PANEL_NAME`, `PAINEL_API_URL` e `PAINEL_API_TOKEN` automaticamente.
3. **Escolha do no de destino:** permitir escolher se o bot vai rodar no **Redmi (Termux/PM2)** ou no **Ubuntu (PM2/venv)**.

---

## 3. Modulo Ubuntu / Minecraft (ATM10 & Modpacks)

Pensado para substituir completamente o `.bat` manual e evitar editar arquivos no `nano`:

### A. Gestor Visual de Pastas e Mods (SFTP/SSH)
- Navegacao dentro de raizes explicitamente permitidas na config (ex.: `~/mine-atm10`, `~/mine-vanilla`) com validacao estrita de caminho resolvido (*anti path traversal*).
- Upload multiplo de arquivos `.jar` (arrastar e soltar) direto para `mods/` ou `config/`.
- Acoes rapidas com confirmacao: apagar mod individual, limpar pasta `mods` antes de trocar modpack, renomear mod para `.jar.disabled` (desativar sem apagar!) e criar backup compactado (`.tar.gz`).

### B. Seletor Visual de RAM da JVM (`user_jvm_args.txt`)
- Leitura e escrita segura das flags `-Xms` e `-Xmx` no `user_jvm_args.txt` mantendo intactas as flags de GC (`G1GC`, timeouts do NeoForge/FML).
- **Trava de seguranca automatica:** consulta a RAM total do Ubuntu (`15 GB`) e nunca permite alocar mais do que `RAM_TOTAL - 3 GB`, evitando OOM Killer no Linux.
- Presets de 1 clique:
  - **Leve (Vanilla / poucos mods):** `4G`
  - **Medio:** `8G`
  - **Pesado (ATM10):** `12G` (deixa ~4 GB livres pro sistema)

### C. Controle do Servidor, Console e Telemetria
- **Ligar / Parar / Reiniciar** sessao `tmux` (`minecraft_hub`), com aviso se o servidor ja estiver rodando.
- **Console RCON (`mcrcon`):** enviar comandos (`/save-all`, `/say`, `/tps`, `/whitelist add ...`) e visualizar resposta sem abrir SSH.
- **Telemetria ao vivo:** CPU, RAM livre/usada, espaco em disco (`/` com alerta visual se passar de 85%), status do servico `playit` e bateria/carregador do notebook.

---

## 4. Roadmap de Implementacao (Passo a Passo)

- **Fase 1 — Base & Integracao Redmi:**
  - Estrutura do backend (com testes automatizados e CI desde o dia 1), autenticacao por token, configuracao multi-no (`nodes.local.json`), heranca limpa do modulo Redmi (PM2, Git pull/check-updates, `addBot` com branch + `.env`, ADB/scrcpy, SSE + `audit.jsonl`).
- **Fase 2 — Modulo Ubuntu / Minecraft:**
  - Adaptador SSH/SFTP pro Ubuntu, telemetria de sistema/bateria, editor de RAM (`user_jvm_args.txt`), gerenciador visual de arquivos/mods (upload, desativar `.disabled`, apagar, limpar) e controle `tmux` + `mcrcon`.
- **Fase 3 — Interface PWA + Modo Demo para Portfólio:**
  - Interface escura moderna instalavel como aplicativo no Windows/Android (PWA), plus **Modo Demo** com dados simulados para publicar uma previa interativa na Vercel sem expor nenhum servidor real.

---

## 5. Stack sugerida (decisao antes de codar)

Temos duas otimas opcoes pro backend do **NodeDock**:
1. **Node.js (ESM / TypeScript) + React/Vite** — evolucao direta do seu `painel-bots` (muito facil migrar `lib/redmi.js` e rodar no Termux/Redmi se quiser sem compilar nada).
2. **Python (FastAPI) + React/Vite** — alinha ainda mais com vagas Python/FastAPI, mas no Termux Android o Node.js costuma dar menos dor de cabeca pra rodar nativo.

*Recomendacao:* **Backend Node.js (zero bloat, roda liso no Windows, Ubuntu e Termux) + Frontend Web moderno (instalavel como PWA) + testes automatizados.**
