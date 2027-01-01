const state = {
  currentRelPath: 'mods',
  activeServerDir: '',
  fileEntries: [],
  lastCrashReport: null,
  config: null,
  events: [],
};

const $ = (id) => document.getElementById(id);

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(toast._t);
  toast._t = setTimeout(() => {
    el.style.display = 'none';
  }, 3400);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({ ok: false, error: 'Resposta invalida.' }));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function formatBytes(bytes) {
  if (!bytes) return '--';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function withButtonLoading(btn, loadingText, task) {
  if (!btn) return task();
  const original = btn.textContent;
  btn.disabled = true;
  btn.textContent = loadingText;
  try {
    return await task();
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
}

// === Navegacao de Abas ===
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    $(`tab-${btn.dataset.tab}`).classList.add('active');
  });
});

// === Overview Multi-No ===
async function loadOverview() {
  try {
    const data = await api('/api/overview');
    $('modeSubtitle').textContent =
      data.mode === 'demo' ? 'MODO DEMO INTERATIVO (sem SSH)' : 'MODO LIVE (Multi-No SSH/ADB)';

    renderUbuntu(data.ubuntu);
    renderRedmi(data.redmi);
  } catch (err) {
    toast(`Erro ao carregar overview: ${err.message}`);
  }
}

function renderUbuntu(ub) {
  const pill = $('pillUbuntu');
  if (!ub || !ub.online) {
    pill.textContent = 'Ubuntu: Offline';
    pill.className = 'pill off';
    $('mcStatus').textContent = 'Offline';
    $('mcSub').textContent = ub?.error || 'Sem conexao SSH';
    return;
  }

  pill.textContent = `Ubuntu: ${ub.hostname}`;
  pill.className = 'pill ok';

  const mc = ub.minecraft;
  $('mcStatus').textContent = mc.running ? 'ONLINE' : 'PARADO';
  $('mcStatus').style.color = mc.running ? 'var(--ok)' : 'var(--warn)';
  $('mcSub').textContent = `Mods: ${mc.modsEnabled} ativos / ${mc.modsDisabled} desativados | playit: ${mc.playitActive ? 'ativo' : 'inativo'}`;

  $('ubRam').textContent = `${ub.ram.usedGb} / ${ub.ram.totalGb} GB`;
  $('ubRamSub').textContent = `JVM atual: -Xms${mc.xmsGb ?? '?'}G / -Xmx${mc.xmxGb ?? '?'}G`;
  $('ramSafeBadge').textContent = `Limite seguro: ${mc.maxSafeGb} GB`;

  if (mc.xmxGb) $('inputXmx').value = mc.xmxGb;
  if (mc.xmsGb) $('inputXms').value = mc.xmsGb;

  $('ubDisk').textContent = `${ub.disk.freeGb} GB livres (${ub.disk.usedPct}%)`;
  const bar = $('ubDiskBar');
  bar.style.width = `${Math.min(100, ub.disk.usedPct)}%`;
  bar.className = ub.disk.usedPct >= 80 ? 'progress-bar warn' : 'progress-bar';

  $('ubBattery').textContent = ub.battery ? `${ub.battery.level}% (${ub.battery.status})` : 'Sem bateria';
  $('ubCpuSub').textContent = `${ub.cpu.threads} threads | load ${ub.cpu.load1}`;

  state.activeServerDir = mc.serverDir || '';
  renderInstances(ub.instances || []);
}

function renderInstances(instances) {
  const container = $('instancesList');
  if (!instances.length) {
    container.innerHTML = `<span class="metric-sub">Nenhuma pasta mine-* encontrada ainda.</span>`;
    return;
  }
  container.innerHTML = instances
    .map((inst) => {
      const sizeText = inst.sizeMb >= 1024 ? `${(inst.sizeMb / 1024).toFixed(1)} GB` : `${inst.sizeMb} MB`;
      return `
        <button class="btn sm ${inst.active ? 'primary' : ''}" data-select-inst="${escapeHtml(inst.path)}" title="${escapeHtml(inst.path)}">
          ${inst.active ? '● ' : ''}${escapeHtml(inst.name)} (${sizeText} · ${inst.modsCount} mods)
        </button>`;
    })
    .join('');

  container.querySelectorAll('[data-select-inst]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api('/api/ubuntu/instances/select', {
          method: 'POST',
          body: JSON.stringify({ path: btn.dataset.selectInst }),
        });
        toast(`Instancia ativa alterada para ${btn.dataset.selectInst}`);
        await loadOverview();
        await loadFiles('');
      } catch (err) {
        toast(err.message);
      }
    });
  });
}

function renderRedmi(rm) {
  const pill = $('pillRedmi');
  const grid = $('botsGrid');

  if (!rm || !rm.online) {
    pill.textContent = 'Redmi: Offline';
    pill.className = 'pill off';
    $('redmiSummary').textContent = rm?.error || 'Conecte o cabo USB ou Wi-Fi.';
    grid.innerHTML = `<div class="card metric-sub">Sem conexao SSH com o Redmi.</div>`;
    return;
  }

  pill.textContent = `Redmi: ${rm.bots.length} bots (${rm.transport})`;
  pill.className = 'pill ok';

  const bat = rm.adb?.battery ? ` | Bateria: ${rm.adb.battery.level}% (${rm.adb.battery.temperatureC}°C)` : '';
  $('redmiSummary').textContent = `Transporte: ${rm.transport.toUpperCase()} | ADB USB: ${rm.adb?.connected ? 'Conectado' : 'Desconectado'}${bat}`;

  if (rm.bots.length === 0) {
    grid.innerHTML = `<div class="card metric-sub">Nenhum bot encontrado em ~/bots.</div>`;
    return;
  }

  grid.innerHTML = rm.bots
    .map(
      (b) => `
    <div class="card bot-card">
      <div class="row">
        <strong>${escapeHtml(b.name)}</strong>
        <span class="badge ${b.status === 'online' ? 'online' : 'stopped'}">${escapeHtml(b.status)}</span>
      </div>
      <div class="metric-sub">
        Runtime: <code>${escapeHtml(b.runtime)}</code> (${escapeHtml(b.entryFile || '?')}) |
        RAM: ${b.memoryMb} MB | Restarts: ${b.restarts} | .env: ${b.hasEnv ? 'OK' : 'ausente'}
      </div>
      ${
        b.git
          ? `<div class="metric-sub">Git: <code>${escapeHtml(b.git.branch)}</code> @ <code>${escapeHtml(b.git.hash)}</code> — ${escapeHtml(b.git.subject)}</div>`
          : ''
      }
      <div class="row" style="justify-content:flex-start;">
        <button class="btn sm ok" data-bot-act="start" data-bot="${escapeHtml(b.name)}">Iniciar</button>
        <button class="btn sm" data-bot-act="restart" data-bot="${escapeHtml(b.name)}">Reiniciar</button>
        <button class="btn sm danger" data-bot-act="stop" data-bot="${escapeHtml(b.name)}">Parar</button>
        <button class="btn sm primary" data-bot-pull="${escapeHtml(b.name)}">Git Pull</button>
        <button class="btn sm" data-bot-logs="${escapeHtml(b.name)}">Logs</button>
      </div>
    </div>`
    )
    .join('');

  grid.querySelectorAll('[data-bot-act]').forEach((btn) => {
    btn.addEventListener('click', () =>
      withButtonLoading(btn, 'Executando...', async () => {
        try {
          const res = await api(`/api/bots/${encodeURIComponent(btn.dataset.bot)}/action`, {
            method: 'POST',
            body: JSON.stringify({ action: btn.dataset.botAct }),
          });
          toast(res.output || 'Acao executada.');
          loadOverview();
        } catch (err) {
          toast(err.message);
        }
      })
    );
  });

  grid.querySelectorAll('[data-bot-pull]').forEach((btn) => {
    btn.addEventListener('click', () =>
      withButtonLoading(btn, 'Atualizando...', async () => {
        try {
          toast(`Puxando atualizacoes de ${btn.dataset.botPull}...`);
          const res = await api(`/api/bots/${encodeURIComponent(btn.dataset.botPull)}/pull`, {
            method: 'POST',
            body: JSON.stringify({ installDeps: true }),
          });
          toast(res.output || 'Pull concluido.');
          loadOverview();
        } catch (err) {
          toast(err.message);
        }
      })
    );
  });

  grid.querySelectorAll('[data-bot-logs]').forEach((btn) => {
    btn.addEventListener('click', () =>
      withButtonLoading(btn, 'Buscando...', async () => {
        const botName = btn.dataset.botLogs;
        const card = $('botLogsCard');
        const out = $('botLogsOutput');
        $('botLogsTitle').textContent = `Logs PM2 — ${botName} (carregando...)`;
        out.textContent = `Conectando via SSH ao Redmi e puxando logs de "${botName}"...`;
        out.classList.add('loading');
        card.style.display = 'block';
        card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

        try {
          const res = await api(`/api/bots/${encodeURIComponent(botName)}/logs`);
          const nowStr = new Date().toLocaleTimeString('pt-BR');
          $('botLogsTitle').textContent = `Logs PM2 — ${botName} (atualizado as ${nowStr})`;
          out.textContent = res.logs || '(sem logs recentes no PM2)';
          toast(`Logs de ${botName} carregados!`);
        } catch (err) {
          $('botLogsTitle').textContent = `Logs PM2 — ${botName} (erro)`;
          out.textContent = `Erro ao buscar logs: ${err.message}`;
          toast(err.message);
        } finally {
          out.classList.remove('loading');
        }
      })
    );
  });
}

// === Gerenciador de Arquivos, Mundos & Mods (Ubuntu) ===
function renderFilesTable() {
  const tbody = $('filesTbody');
  const query = ($('fileSearch')?.value || '').trim().toLowerCase();
  const filterMode = $('fileModFilter')?.value || 'all';
  const relPath = state.currentRelPath;

  const filtered = state.fileEntries.filter((item) => {
    if (filterMode === 'enabled' && (!item.isMod || item.disabled)) return false;
    if (filterMode === 'disabled' && (!item.isMod || !item.disabled)) return false;
    if (filterMode === 'dirs' && !item.isDir) return false;
    if (query && !item.name.toLowerCase().includes(query)) return false;
    return true;
  });

  $('filesCountBadge').textContent =
    filtered.length === state.fileEntries.length
      ? `${state.fileEntries.length} itens`
      : `${filtered.length} de ${state.fileEntries.length}`;

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="4" class="metric-sub">${state.fileEntries.length ? 'Nenhum item corresponde a busca.' : 'Pasta vazia.'}</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((item) => {
      const itemRel = relPath ? `${relPath}/${item.name}` : item.name;
      const statusBadge = item.isDir
        ? '<span class="badge info">pasta</span>'
        : item.isMod
        ? item.disabled
          ? '<span class="badge stopped">desativado</span>'
          : '<span class="badge online">ativo</span>'
        : '<span class="metric-sub">arquivo</span>';

      const actions = item.isDir
        ? `
          <button class="btn sm" data-open-dir="${escapeHtml(itemRel)}">Abrir</button>
          <button class="btn sm danger" data-del-file="${escapeHtml(itemRel)}" data-is-dir="1">Apagar Pasta</button>
        `
        : `
          ${
            item.isMod
              ? `<button class="btn sm" data-toggle-mod="${escapeHtml(itemRel)}">${item.disabled ? 'Ativar' : 'Desativar'}</button>`
              : ''
          }
          <button class="btn sm danger" data-del-file="${escapeHtml(itemRel)}">Apagar</button>
        `;

      return `
        <tr>
          <td class="${item.disabled ? 'file-disabled' : ''}">${item.isDir ? '📁 ' : ''}${escapeHtml(item.name)}</td>
          <td>${item.isDir ? '--' : formatBytes(item.size)}</td>
          <td>${statusBadge}</td>
          <td style="text-align:right">${actions}</td>
        </tr>`;
    })
    .join('');

  tbody.querySelectorAll('[data-open-dir]').forEach((btn) => {
    btn.addEventListener('click', () => loadFiles(btn.dataset.openDir));
  });
  tbody.querySelectorAll('[data-toggle-mod]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api('/api/ubuntu/files/toggle-mod', {
          method: 'POST',
          body: JSON.stringify({ relPath: btn.dataset.toggleMod }),
        });
        toast('Status do mod alternado.');
        loadFiles();
        loadOverview();
      } catch (err) {
        toast(err.message);
      }
    });
  });
  tbody.querySelectorAll('[data-del-file]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const label = btn.dataset.isDir === '1' ? `a PASTA inteira "${btn.dataset.delFile}"` : `"${btn.dataset.delFile}"`;
      if (!confirm(`Tem certeza que deseja apagar ${label}?`)) return;
      try {
        await api('/api/ubuntu/files/delete', {
          method: 'POST',
          body: JSON.stringify({ relPath: btn.dataset.delFile }),
        });
        toast('Removido com sucesso.');
        loadFiles();
        loadOverview();
      } catch (err) {
        toast(err.message);
      }
    });
  });
}

async function loadFiles(relPath = state.currentRelPath) {
  state.currentRelPath = relPath;
  const tbody = $('filesTbody');
  try {
    const data = await api(`/api/ubuntu/files?path=${encodeURIComponent(relPath)}`);
    $('filesBreadcrumb').textContent = data.path;
    state.fileEntries = data.entries || [];
    renderFilesTable();
  } catch (err) {
    state.fileEntries = [];
    tbody.innerHTML = `<tr><td colspan="4" class="metric-sub">${escapeHtml(err.message)}</td></tr>`;
  }
}

function setUploadUi(visible, text = '', pct = 0) {
  const wrap = $('uploadProgressWrap');
  const textEl = $('uploadProgress');
  const pctEl = $('uploadProgressPct');
  const barEl = $('uploadProgressBar');
  if (!wrap) return;
  wrap.style.display = visible ? 'block' : 'none';
  if (textEl) textEl.textContent = text;
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  if (pctEl) pctEl.textContent = `${clamped}%`;
  if (barEl) barEl.style.width = `${clamped}%`;
}

function uploadBinaryWithProgress(url, file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.timeout = 300000;

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && typeof onProgress === 'function') {
        onProgress(evt.loaded, evt.total);
      }
    };
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        data = { ok: false, error: `Resposta invalida (HTTP ${xhr.status}).` };
      }
      if (xhr.status >= 200 && xhr.status < 300 && data.ok !== false) {
        resolve(data);
      } else {
        reject(new Error(data.error || `Falha no envio (HTTP ${xhr.status}).`));
      }
    };
    xhr.onerror = () => reject(new Error('Falha de rede durante o envio.'));
    xhr.ontimeout = () => reject(new Error('Tempo limite excedido ao enviar arquivo.'));
    xhr.send(file);
  });
}

async function uploadSelectedFiles(fileList, { preserveFolder = false } = {}) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  // Se o usuario arrastar um unico .zip, oferece extrair direto no servidor
  if (!preserveFolder && files.length === 1 && files[0].name.toLowerCase().endsWith('.zip')) {
    if (confirm(`Extrair o arquivo "${files[0].name}" diretamente na pasta atual (${state.currentRelPath || 'raiz'})?`)) {
      return uploadZipFile(files[0]);
    }
  }

  const baseRel = state.currentRelPath || '';
  const totalBytes = files.reduce((acc, f) => acc + (f.size || 0), 0) || 1;
  let uploadedBefore = 0;

  try {
    for (let idx = 0; idx < files.length; idx += 1) {
      const file = files[idx];
      const displayName = file.webkitRelativePath || file.name;
      const params = new URLSearchParams();
      if (preserveFolder && file.webkitRelativePath) {
        const parts = file.webkitRelativePath.replace(/\\/g, '/').split('/').filter(Boolean);
        const innerPath = parts.length > 1 ? parts.slice(1).join('/') : parts[0];
        const fullRel = baseRel ? `${baseRel}/${innerPath}` : innerPath;
        params.set('relFilePath', fullRel);
      } else {
        params.set('relDir', baseRel || 'mods');
        params.set('filename', file.name);
      }

      setUploadUi(
        true,
        `Enviando ${idx + 1}/${files.length}: ${displayName} (${formatBytes(file.size)})...`,
        (uploadedBefore / totalBytes) * 100
      );

      await uploadBinaryWithProgress(`/api/ubuntu/files/upload?${params.toString()}`, file, (loaded, fileTotal) => {
        const filePct = fileTotal ? Math.round((loaded / fileTotal) * 100) : 0;
        const globalPct = ((uploadedBefore + loaded) / totalBytes) * 100;
        const stage = filePct >= 100 ? 'finalizando gravacao no Ubuntu...' : `${formatBytes(loaded)} / ${formatBytes(fileTotal)}`;
        setUploadUi(true, `Enviando ${idx + 1}/${files.length}: ${displayName} (${stage})`, globalPct);
      });

      uploadedBefore += file.size || 0;
      setUploadUi(true, `Concluido ${idx + 1}/${files.length}: ${displayName}`, (uploadedBefore / totalBytes) * 100);
    }

    toast(`${files.length} arquivo(s) enviado(s)!`);
    loadFiles(state.currentRelPath);
    loadOverview();
  } finally {
    setUploadUi(false);
  }
}

async function uploadZipFile(file) {
  if (!file) return;
  try {
    const params = new URLSearchParams({ relDir: state.currentRelPath || '' });
    setUploadUi(true, `Enviando ${file.name} (${formatBytes(file.size)})...`, 0);
    const res = await uploadBinaryWithProgress(`/api/ubuntu/files/upload-zip?${params.toString()}`, file, (loaded, total) => {
      const pct = total ? (loaded / total) * 100 : 0;
      const stage = pct >= 100 ? 'extraindo ZIP no Ubuntu...' : `${formatBytes(loaded)} / ${formatBytes(total)}`;
      setUploadUi(true, `${file.name} — ${stage}`, pct);
    });
    toast(`ZIP extraido: ${res.extracted} arquivos em ${res.dest}`);
    loadFiles(state.currentRelPath);
    loadOverview();
  } catch (err) {
    toast(err.message);
  } finally {
    setUploadUi(false);
  }
}

const dropzone = $('dropzone');
dropzone.addEventListener('click', () => $('fileInput').click());
$('fileInput').addEventListener('change', (e) => {
  uploadSelectedFiles(e.target.files).catch((err) => toast(err.message));
  e.target.value = '';
});
$('btnUploadFolder').addEventListener('click', () => $('folderInput').click());
$('folderInput').addEventListener('change', (e) => {
  uploadSelectedFiles(e.target.files, { preserveFolder: true }).catch((err) => toast(err.message));
  e.target.value = '';
});
$('btnUploadZip').addEventListener('click', () => $('zipInput').click());
$('zipInput').addEventListener('change', (e) => {
  uploadZipFile(e.target.files?.[0]).catch((err) => toast(err.message));
  e.target.value = '';
});
dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('dragover');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  uploadSelectedFiles(e.dataTransfer.files).catch((err) => toast(err.message));
});

$('fileSearch').addEventListener('input', renderFilesTable);
$('fileModFilter').addEventListener('change', renderFilesTable);

$('btnGoUp').addEventListener('click', () => {
  const parts = String(state.currentRelPath || '').split('/').filter(Boolean);
  parts.pop();
  loadFiles(parts.join('/'));
});

$('btnNewInstance').addEventListener('click', async () => {
  const name = prompt('Nome da nova pasta de servidor (deve comecar com "mine-", ex.: mine-atm10):', 'mine-atm10');
  if (!name) return;
  try {
    const res = await api('/api/ubuntu/instances/create', {
      method: 'POST',
      body: JSON.stringify({ name: name.trim() }),
    });
    toast(`Pasta criada e ativada: ${res.path}`);
    await loadOverview();
    await loadFiles('');
  } catch (err) {
    toast(err.message);
  }
});

$('btnWipeServer').addEventListener('click', async () => {
  const activeName = state.activeServerDir.split('/').pop() || 'servidor';
  const typed = prompt(
    `LIMPA GERAL: isso apaga TODOS os arquivos, mods, configs e mundos dentro de "${activeName}" (mantendo a pasta vazia pronta para novo modpack).\n\nDigite "${activeName}" para confirmar:`
  );
  if (typed !== activeName) return;
  try {
    await api('/api/ubuntu/files/wipe-all', { method: 'POST', body: '{}' });
    toast(`Pasta ${activeName} zerada com sucesso.`);
    await loadOverview();
    await loadFiles('');
  } catch (err) {
    toast(err.message);
  }
});

$('btnDeleteInstance').addEventListener('click', async () => {
  const activeName = state.activeServerDir.split('/').pop() || '';
  if (!activeName) return;
  const typed = prompt(
    `APAGAR PASTA INTEIRA "${activeName}" do SSD do Ubuntu?\n\nDigite exatamente "${activeName}" para confirmar:`
  );
  if (typed !== activeName) return;
  try {
    await api('/api/ubuntu/instances/delete', {
      method: 'POST',
      body: JSON.stringify({ name: activeName }),
    });
    toast(`Instancia ${activeName} apagada.`);
    await loadOverview();
    await loadFiles('');
  } catch (err) {
    toast(err.message);
  }
});

// === RAM Presets & Server Control ===
document.querySelectorAll('[data-ram-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const xmx = Number(btn.dataset.ramPreset);
    $('inputXmx').value = xmx;
    $('inputXms').value = Math.max(2, Math.floor(xmx / 2));
  });
});

$('btnSaveRam').addEventListener('click', async () => {
  try {
    const res = await api('/api/ubuntu/ram', {
      method: 'POST',
      body: JSON.stringify({
        xmxGb: Number($('inputXmx').value),
        xmsGb: Number($('inputXms').value),
      }),
    });
    toast(`JVM atualizada: -Xms${res.xmsGb}G / -Xmx${res.xmxGb}G`);
    loadOverview();
  } catch (err) {
    toast(err.message);
  }
});

async function runMcControl(action, btn = null) {
  const consoleEl = $('mcConsole');
  const labels = { start: 'Iniciando...', stop: 'Parando...', logs: 'Buscando...' };
  return withButtonLoading(btn, labels[action] || 'Aguarde...', async () => {
    consoleEl.classList.add('loading');
    consoleEl.textContent =
      action === 'logs'
        ? 'Conectando via SSH ao Ubuntu e puxando logs da sessao tmux...'
        : `Executando "${action}" no servidor Ubuntu via SSH...`;
    try {
      const res = await api('/api/ubuntu/server', {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      const nowStr = new Date().toLocaleTimeString('pt-BR');
      if (res.logs !== undefined) {
        consoleEl.textContent = `[Atualizado as ${nowStr}]\n${res.logs || '(sem saida)'}`;
        toast('Logs tmux carregados!');
      } else if (res.output) {
        consoleEl.textContent = `[${nowStr}] ${res.output}`;
        toast(res.output);
      }
      loadOverview();
    } catch (err) {
      consoleEl.textContent = `Erro: ${err.message}`;
      toast(err.message);
    } finally {
      consoleEl.classList.remove('loading');
    }
  });
}

$('btnMcStart').addEventListener('click', (e) => runMcControl('start', e.currentTarget));
$('btnMcStop').addEventListener('click', (e) => runMcControl('stop', e.currentTarget));
$('btnMcLogs').addEventListener('click', (e) => runMcControl('logs', e.currentTarget));
$('btnSendRcon').addEventListener('click', (e) => {
  const command = $('inputRcon').value.trim();
  if (!command) return;
  const consoleEl = $('mcConsole');
  withButtonLoading(e.currentTarget, 'Enviando...', async () => {
    consoleEl.classList.add('loading');
    consoleEl.textContent = `Enviando comando "${command}" via SSH/RCON...`;
    try {
      const res = await api('/api/ubuntu/rcon', {
        method: 'POST',
        body: JSON.stringify({ command }),
      });
      consoleEl.textContent = `> ${command}\n${res.output || '(sem retorno)'}`;
      $('inputRcon').value = '';
      toast('Comando enviado!');
    } catch (err) {
      consoleEl.textContent = `Erro: ${err.message}`;
      toast(err.message);
    } finally {
      consoleEl.classList.remove('loading');
    }
  });
});

$('btnGoRoot').addEventListener('click', () => loadFiles(''));
$('btnGoMods').addEventListener('click', () => loadFiles('mods'));
$('btnClearMods').addEventListener('click', async () => {
  if (!confirm('Apagar TODOS os arquivos dentro de mods/ no servidor Ubuntu?')) return;
  try {
    await api('/api/ubuntu/files/clear', { method: 'POST', body: JSON.stringify({ folderName: 'mods' }) });
    toast('Pasta mods/ limpa.');
    loadFiles('mods');
    loadOverview();
  } catch (err) {
    toast(err.message);
  }
});

// === Eventos & SSE ===
function renderEvents(list) {
  const el = $('eventsList');
  if (!list.length) {
    el.innerHTML = `<div class="metric-sub">Nenhum evento encontrado.</div>`;
    return;
  }
  el.innerHTML = list
    .map(
      (e) => `
    <div class="event-item">
      <div class="row">
        <div>
          <span class="badge ${escapeHtml(e.level)}">${escapeHtml(e.level)}</span>
          <strong>${escapeHtml(e.bot)}</strong> · <code>${escapeHtml(e.category)}/${escapeHtml(e.event)}</code>
        </div>
        <span class="metric-sub">${new Date(e.ts).toLocaleString('pt-BR')}</span>
      </div>
      <div style="margin-top:6px;">${escapeHtml(e.summary)}</div>
    </div>`
    )
    .join('');
}

async function loadEvents() {
  const bot = $('eventBotFilter').value;
  const level = $('eventLevelFilter').value;
  const q = $('eventSearch').value.trim();
  try {
    const data = await api(`/api/events?bot=${encodeURIComponent(bot)}&level=${encodeURIComponent(level)}&q=${encodeURIComponent(q)}`);
    state.events = data.events || [];
    const sel = $('eventBotFilter');
    const prev = sel.value;
    sel.innerHTML =
      `<option value="all">Todos os bots</option>` +
      (data.bots || []).map((b) => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('');
    sel.value = prev;
    renderEvents(state.events);
  } catch (err) {
    toast(err.message);
  }
}

function connectSse() {
  const es = new EventSource('/api/events/stream');
  es.addEventListener('ready', () => {
    $('sseStatus').textContent = 'SSE Conectado';
    $('sseStatus').className = 'pill ok';
  });
  es.addEventListener('audit', (e) => {
    const evt = JSON.parse(e.data);
    state.events.unshift(evt);
    renderEvents(state.events.slice(0, 200));
  });
  es.onerror = () => {
    $('sseStatus').textContent = 'SSE Reconectando...';
    $('sseStatus').className = 'pill warn';
  };
}

// === Config & Modal Add Bot ===
async function loadConfigUi() {
  try {
    const { config } = await api('/api/config');
    state.config = config;
    $('cfgUbuntuIp').value = config.ubuntu.sshIp;
    $('cfgUbuntuUser').value = config.ubuntu.sshUser;
    $('cfgUbuntuDir').value = config.ubuntu.serverDir;
    $('cfgRedmiIp').value = config.redmi.sshIp;
    $('cfgRedmiMode').value = config.redmi.connectionMode;
    $('integrationSnippet').textContent =
      `BOT_PANEL_NAME=meu-bot\nPAINEL_API_URL=${config.ingestUrl}\nPAINEL_API_TOKEN=${config.apiToken}`;
  } catch (err) {
    toast(err.message);
  }
}

$('btnSaveConfig').addEventListener('click', async () => {
  try {
    await api('/api/config', {
      method: 'POST',
      body: JSON.stringify({
        ubuntu: {
          sshIp: $('cfgUbuntuIp').value.trim(),
          sshUser: $('cfgUbuntuUser').value.trim(),
          serverDir: $('cfgUbuntuDir').value.trim(),
        },
        redmi: {
          sshIp: $('cfgRedmiIp').value.trim(),
          connectionMode: $('cfgRedmiMode').value,
        },
      }),
    });
    toast('Configuracao salva.');
    loadOverview();
  } catch (err) {
    toast(err.message);
  }
});

$('btnCopyIntegration').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('integrationSnippet').textContent);
  toast('Bloco .env copiado!');
});

$('btnOpenAddBot').addEventListener('click', () => $('addBotModal').classList.add('open'));
$('btnCloseAddBot').addEventListener('click', () => $('addBotModal').classList.remove('open'));
$('btnCloseBotLogs').addEventListener('click', () => ($('botLogsCard').style.display = 'none'));

$('btnInjectPanelEnv').addEventListener('click', () => {
  if (!state.config) return;
  const botName = $('botName').value.trim() || 'meu-bot';
  const block = `BOT_PANEL_NAME=${botName}\nPAINEL_API_URL=${state.config.ingestUrl}\nPAINEL_API_TOKEN=${state.config.apiToken}\n`;
  $('botEnv').value = ($('botEnv').value.trim() ? $('botEnv').value.trim() + '\n' : '') + block;
});

$('btnSubmitAddBot').addEventListener('click', async () => {
  try {
    const res = await api('/api/bots', {
      method: 'POST',
      body: JSON.stringify({
        name: $('botName').value.trim(),
        repoUrl: $('botRepo').value.trim(),
        branch: $('botBranch').value.trim(),
        entryFile: $('botEntry').value.trim(),
        runtime: $('botRuntime').value,
        envText: $('botEnv').value,
      }),
    });
    toast(res.output || 'Bot adicionado!');
    $('addBotModal').classList.remove('open');
    loadOverview();
  } catch (err) {
    toast(err.message);
  }
});

$('btnAdbForward').addEventListener('click', async () => {
  try {
    const res = await api('/api/adb/forward', { method: 'POST', body: '{}' });
    toast(res.output || 'ADB forward ativo.');
    loadOverview();
  } catch (err) {
    toast(err.message);
  }
});

$('btnRefreshAll').addEventListener('click', () => {
  loadOverview();
  loadFiles();
  loadEvents();
});
$('btnReloadEvents').addEventListener('click', loadEvents);

// === Crash Doctor ===
const ISSUE_BADGES = {
  client_only_mod: { label: 'CLIENT-SIDE', cls: 'error' },
  missing_dependency: { label: 'DEPENDENCIA', cls: 'warn' },
  incompatible_mod: { label: 'INCOMPATIVEL', cls: 'error' },
  mixin_conflict: { label: 'MIXIN', cls: 'error' },
  out_of_memory: { label: 'RAM / OOM', cls: 'error' },
  mod_loading_error: { label: 'MOD ERROR', cls: 'warn' },
};

async function runCrashDoctorUi(btn = null) {
  const bodyEl = $('crashDoctorBody');
  const selectedFile = $('crashFileSelect').value;

  return withButtonLoading(btn, 'Analisando...', async () => {
    bodyEl.innerHTML = `<div class="event-item">Conectando via SSH ao Ubuntu e lendo crash-reports / latest.log...</div>`;
    try {
      const data = await api(`/api/ubuntu/crash-doctor?file=${encodeURIComponent(selectedFile)}`);
      state.lastCrashReport = data;

      // Atualiza lista de crash-reports antigos no dropdown
      const sel = $('crashFileSelect');
      const prev = sel.value;
      sel.innerHTML =
        `<option value="">Ultimo crash-report automatico</option>` +
        `<option value="latest.log">Apenas logs/latest.log</option>` +
        (data.crashFiles || [])
          .map((f) => `<option value="${escapeHtml(f.name)}">${escapeHtml(f.name)} (${formatBytes(f.size)})</option>`)
          .join('');
      if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;

      $('btnCopyCrashSummary').style.display = 'inline-block';
      const qAllBtn = $('btnQuarantineAll');
      if (data.actionableJars && data.actionableJars.length > 0) {
        qAllBtn.style.display = 'inline-block';
        qAllBtn.textContent = `Quarentena em Todos (${data.actionableJars.length})`;
      } else {
        qAllBtn.style.display = 'none';
      }

      if (!data.issues || data.issues.length === 0) {
        bodyEl.innerHTML = `
          <div class="event-item">
            <span class="badge online">LIMPO</span>
            Nenhum erro conhecido encontrado em <code>${escapeHtml(data.sourceFile)}</code>.
          </div>`;
        toast('Analise concluida: nenhum crash conhecido encontrado.');
        return;
      }

      bodyEl.innerHTML =
        `<div class="metric-sub" style="margin-bottom:8px;">Arquivo analisado: <code>${escapeHtml(data.sourceFile)}</code> (${data.issues.length} problema(s) encontrado(s))</div>` +
        `<div class="event-list">` +
        data.issues
          .map((issue) => {
            const b = ISSUE_BADGES[issue.type] || { label: issue.type, cls: 'warn' };
            const statusLabel =
              issue.modStatus === 'active'
                ? '<span class="badge online">ativo em mods/</span>'
                : issue.modStatus === 'disabled'
                ? '<span class="badge stopped">ja em quarentena</span>'
                : issue.modStatus === 'removed'
                ? '<span class="badge info">nao esta mais em mods/</span>'
                : '';

            return `
              <div class="event-item">
                <div class="row">
                  <div>
                    <span class="badge ${b.cls}">${b.label}</span>
                    <strong>${escapeHtml(issue.title)}</strong>
                    ${issue.jarFile ? ` · <code>${escapeHtml(issue.jarFile)}</code>` : ''}
                    ${statusLabel}
                  </div>
                  ${
                    issue.canQuarantine
                      ? `<button class="btn sm danger" data-quarantine-jar="${escapeHtml(issue.jarFile)}">Quarentena (.jar.disabled)</button>`
                      : ''
                  }
                </div>
                <div style="margin-top:6px;">${escapeHtml(issue.detail)}</div>
                <div class="metric-sub" style="margin-top:4px;">Sugestao: ${escapeHtml(issue.recommendation)}</div>
              </div>`;
          })
          .join('') +
        `</div>`;

      bodyEl.querySelectorAll('[data-quarantine-jar]').forEach((qBtn) => {
        qBtn.addEventListener('click', () =>
          withButtonLoading(qBtn, 'Desativando...', async () => {
            try {
              await api('/api/ubuntu/crash-doctor/quarantine', {
                method: 'POST',
                body: JSON.stringify({ jars: [qBtn.dataset.quarantineJar] }),
              });
              toast(`Mod ${qBtn.dataset.quarantineJar} colocado em quarentena!`);
              await loadOverview();
              await loadFiles();
              await runCrashDoctorUi();
            } catch (err) {
              toast(err.message);
            }
          })
        );
      });

      toast(`Crash Doctor encontrou ${data.issues.length} ocorrencia(s).`);
    } catch (err) {
      bodyEl.innerHTML = `<div class="event-item">Erro ao analisar logs: ${escapeHtml(err.message)}</div>`;
      toast(err.message);
    }
  });
}

$('btnRunCrashDoctor').addEventListener('click', (e) => runCrashDoctorUi(e.currentTarget));
$('crashFileSelect').addEventListener('change', () => runCrashDoctorUi($('btnRunCrashDoctor')));

$('btnQuarantineAll').addEventListener('click', (e) => {
  const jars = state.lastCrashReport?.actionableJars || [];
  if (!jars.length) return;
  if (!confirm(`Colocar ${jars.length} mod(s) culpado(s) em quarentena (.jar.disabled)?\n\n${jars.join('\n')}`)) return;
  withButtonLoading(e.currentTarget, 'Desativando...', async () => {
    try {
      await api('/api/ubuntu/crash-doctor/quarantine', {
        method: 'POST',
        body: JSON.stringify({ jars }),
      });
      toast(`${jars.length} mod(s) movido(s) para quarentena!`);
      await loadOverview();
      await loadFiles();
      await runCrashDoctorUi();
    } catch (err) {
      toast(err.message);
    }
  });
});

$('btnCopyCrashSummary').addEventListener('click', async () => {
  if (!state.lastCrashReport?.aiPromptSummary) return;
  await navigator.clipboard.writeText(state.lastCrashReport.aiPromptSummary);
  toast('Resumo do crash copiado! Pode colar direto para uma IA.');
});

// Boot
loadConfigUi();
loadOverview();
loadFiles('mods');
loadEvents();
connectSse();
