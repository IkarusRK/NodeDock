import path from 'node:path';

/**
 * Extrai o nome do arquivo .jar principal na pasta mods/, tratando inclusive Jar-in-Jar
 * (ex.: /home/.../mods/create-aeronautics-1.3.2.jar#410!/META-INF/jarjar/foo.jar -> create-aeronautics-1.3.2.jar).
 */
export function extractOuterJarName(rawPath) {
  const cleaned = String(rawPath || '').trim().replace(/\\/g, '/');
  if (!cleaned) return null;
  const beforeBang = cleaned.split('#')[0].split('!')[0];
  const base = path.posix.basename(beforeBang);
  if (base.endsWith('.jar') || base.endsWith('.jar.disabled')) {
    return base.replace(/\.disabled$/, '');
  }
  return null;
}

function classifyFailure(message, exceptionText = '') {
  const combined = `${message}\n${exceptionText}`;

  if (
    /Invalid dist DEDICATED_SERVER|PhysicalSide\.CLIENT|Dist\.CLIENT|Attempted to load class net\/minecraft\/client|net\.minecraft\.client\./i.test(
      combined
    )
  ) {
    return {
      type: 'client_only_mod',
      severity: 'high',
      title: 'Mod apenas Client-Side rodando no servidor',
      recommendation: 'Coloque este mod em quarentena (.jar.disabled) no servidor — ele so deve ficar no Minecraft do jogador.',
    };
  }

  if (/requires\s+[a-z0-9_.-]+/i.test(combined) || /Missing or unsupported mandatory dependencies/i.test(combined)) {
    return {
      type: 'missing_dependency',
      severity: 'high',
      title: 'Dependencia obrigatoria faltando ou versao incorreta',
      recommendation: 'Instale a dependencia exigida na versao correta ou coloque este mod em quarentena (.jar.disabled).',
    };
  }

  if (/is incompatible with/i.test(combined)) {
    return {
      type: 'incompatible_mod',
      severity: 'high',
      title: 'Incompatibilidade entre mods',
      recommendation: 'Atualize o mod conflitante ou desative um dos dois em quarentena.',
    };
  }

  if (/MixinApplyError|InvalidInjectionException|MixinTransformerError/i.test(combined)) {
    return {
      type: 'mixin_conflict',
      severity: 'high',
      title: 'Conflito de Mixin ao carregar mod',
      recommendation: 'Desative temporariamente o mod culpado (.jar.disabled) e teste subir o servidor novamente.',
    };
  }

  return {
    type: 'mod_loading_error',
    severity: 'medium',
    title: 'Falha ao carregar mod',
    recommendation: 'Verifique a mensagem de erro ou coloque o mod em quarentena para isolar o problema.',
  };
}

/**
 * Analisa texto de crash-report (NeoForge/Forge/Fabric) e/ou trecho do latest.log,
 * cruzando os arquivos .jar culpados com o estado atual da pasta mods/.
 */
export function analyzeCrashContent({
  crashText = '',
  latestLogText = '',
  installedMods = [],
  sourceFile = 'latest.log',
} = {}) {
  const issues = [];
  const seenKeys = new Set();

  const modStatusLookup = new Map();
  for (const name of installedMods) {
    if (name.endsWith('.jar.disabled')) {
      modStatusLookup.set(name.slice(0, -'.disabled'.length).toLowerCase(), {
        status: 'disabled',
        currentFile: name,
      });
    } else if (name.endsWith('.jar')) {
      modStatusLookup.set(name.toLowerCase(), {
        status: 'active',
        currentFile: name,
      });
    }
  }

  const pushIssue = (issue) => {
    const key = `${issue.type}|${issue.modId || ''}|${issue.jarFile || ''}|${issue.detail.slice(0, 80)}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    const lookup = issue.jarFile ? modStatusLookup.get(issue.jarFile.toLowerCase()) : null;
    issues.push({
      ...issue,
      modStatus: issue.jarFile ? lookup?.status || 'removed' : 'n/a',
      currentFile: lookup?.currentFile || issue.jarFile || null,
      canQuarantine: Boolean(issue.jarFile && lookup?.status === 'active'),
    });
  };

  // 1. Blocos estruturados do NeoForge / Forge: "-- Mod loading issue for: <id> --"
  const blockRegex = /--\s*Mod loading issue for:\s*([^\s-]+)\s*--([\s\S]*?)(?=\n--\s*(?:Mod loading issue|System Details)|$)/g;
  for (const match of crashText.matchAll(blockRegex)) {
    const modId = match[1].trim();
    const body = match[2] || '';
    const modFileMatch = body.match(/Mod file:\s*(.+)/i);
    const failureMatch = body.match(/Failure message:\s*([\s\S]*?)(?=\n\t?Mod version:|\n\t?Exception message:|$)/i);
    const exceptionMatch = body.match(/Exception message:\s*([\s\S]*?)(?=\n--|$)/i);

    const rawFile = modFileMatch ? modFileMatch[1].trim() : '';
    const jarFile = extractOuterJarName(rawFile);
    const failureMsg = (failureMatch ? failureMatch[1] : '').replace(/\s+/g, ' ').trim();
    const exceptionMsg = (exceptionMatch ? exceptionMatch[1] : '').replace(/\s+/g, ' ').trim();
    const kind = classifyFailure(failureMsg, exceptionMsg);

    pushIssue({
      ...kind,
      modId,
      jarFile,
      detail: failureMsg || exceptionMsg || `Erro ao carregar mod ${modId}.`,
    });
  }

  // 2. Deteccao global em crashText + latestLogText (client-side fora de bloco FML, OOM, Mixin)
  const fullText = `${crashText}\n${latestLogText}`;

  if (/java\.lang\.OutOfMemoryError/i.test(fullText)) {
    pushIssue({
      type: 'out_of_memory',
      severity: 'high',
      title: 'Falta de memoria RAM (OutOfMemoryError)',
      modId: null,
      jarFile: null,
      detail: 'A JVM ficou sem memoria heap durante a execucao. Aumente o limite -Xmx no Seletor de RAM.',
      recommendation: 'Use o preset 8 GB ou 12 GB (ATM10) no Seletor de RAM acima e reinicie o servidor.',
    });
  }

  // Mod client-side em stacktrace generico (ignora a linha normal "runtimedistcleaner PLUGINSERVICE" do System Details)
  const clientClassMatch = fullText.match(
    /(?:Attempted to load class net\/minecraft\/client|Invalid dist DEDICATED_SERVER|Cannot load class net\.minecraft\.client|ClassNotFoundException:\s*net\.minecraft\.client)[^\n]{0,220}/i
  );
  if (clientClassMatch && !issues.some((i) => i.type === 'client_only_mod')) {
    // Tenta localizar um .jar citado proximo ao erro
    const jarHintMatch = fullText.match(/mods[\\/]([^\s#!:()"']+\.jar)/i);
    const jarFile = jarHintMatch ? extractOuterJarName(jarHintMatch[1]) : null;
    pushIssue({
      type: 'client_only_mod',
      severity: 'high',
      title: 'Mod Client-Side detectado no log do servidor',
      modId: null,
      jarFile,
      detail: clientClassMatch[0].trim(),
      recommendation: jarFile
        ? `Coloque "${jarFile}" em quarentena (.jar.disabled).`
        : 'Um mod client-side tentou carregar classes graficas do cliente. Confira o trecho do log abaixo.',
    });
  }

  // Mixin crash fora de bloco FML
  const mixinMatch = fullText.match(/(?:MixinApplyError|InvalidInjectionException)[^\n]{0,240}/i);
  if (mixinMatch && !issues.some((i) => i.type === 'mixin_conflict')) {
    const mixinJarMatch = mixinMatch[0].match(/from mod ([a-z0-9_-]+)/i);
    const hintedMod = mixinJarMatch ? mixinJarMatch[1].toLowerCase() : null;
    let guessedJar = null;
    if (hintedMod) {
      const found = installedMods.find((m) => m.toLowerCase().includes(hintedMod) && m.endsWith('.jar'));
      guessedJar = found || null;
    }
    pushIssue({
      type: 'mixin_conflict',
      severity: 'high',
      title: 'Conflito de Mixin detectado',
      modId: hintedMod,
      jarFile: guessedJar,
      detail: mixinMatch[0].trim(),
      recommendation: guessedJar
        ? `Teste colocar "${guessedJar}" em quarentena (.jar.disabled).`
        : 'Identifique o mod dono do mixin no stacktrace e desative-o temporariamente.',
    });
  }

  const actionableJars = [...new Set(issues.filter((i) => i.canQuarantine && i.jarFile).map((i) => i.jarFile))];

  const aiPromptSummary = [
    `Arquivo analisado: ${sourceFile}`,
    issues.length
      ? `Diagnostico automatico (${issues.length} ocorrencia(s)):`
      : 'Nenhum padrao conhecido detectado automaticamente.',
    ...issues.map(
      (i, idx) =>
        `${idx + 1}. [${i.type}] ${i.title} | mod=${i.modId || '?'} | jar=${i.jarFile || '?'} (${i.modStatus})\n   Detalhe: ${i.detail}`
    ),
    '',
    'Trecho relevante:',
    (crashText || latestLogText).slice(0, 1800),
  ].join('\n');

  return {
    sourceFile,
    healthy: issues.length === 0,
    issuesCount: issues.length,
    issues,
    actionableJars,
    aiPromptSummary,
  };
}
