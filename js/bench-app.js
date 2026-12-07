// Сторінка "Бенчмарк і продуктивність": вибір експерименту, налаштування, запуск у пулі Worker'ів,
// progress bar, таблиця, графік, збереження результатів і журнал.
//
// Як усе пов'язано:
//   bench-experiments.js - що саме вимірює кожен експеримент і як показати результат
//   worker-pool.js       - пул потоків, між якими розподіляються задачі
//   bench-worker.js      - сам вимір (навчання, точність, час) усередині потоку
//   bench-chart.js       - графіки
//   цей файл             - інтерфейс і "контекст" (ctx), через який експеримент запускає задачі

const ui = {
  fileModeWarning: document.getElementById('fileModeWarning'),
  helpButton: document.getElementById('helpButton'),
  helpDialog: document.getElementById('helpDialog'),
  helpCloseButton: document.getElementById('helpCloseButton'),

  envTable: document.getElementById('envTable'),
  cpuInput: document.getElementById('cpuInput'),
  ramInput: document.getElementById('ramInput'),

  experimentSelect: document.getElementById('experimentSelect'),
  experimentDescription: document.getElementById('experimentDescription'),
  experimentFields: document.getElementById('experimentFields'),

  groupsPanel: document.getElementById('groupsPanel'),
  groupsList: document.getElementById('groupsList'),
  groupsStatus: document.getElementById('groupsStatus'),
  defaultGroupsButton: document.getElementById('defaultGroupsButton'),
  chooseFolderButton: document.getElementById('chooseFolderButton'),
  folderInput: document.getElementById('folderInput'),

  filesPanel: document.getElementById('filesPanel'),
  filesList: document.getElementById('filesList'),
  defaultFilesButton: document.getElementById('defaultFilesButton'),
  chooseFilesButton: document.getElementById('chooseFilesButton'),
  filesInput: document.getElementById('filesInput'),

  runButton: document.getElementById('runButton'),
  stopButton: document.getElementById('stopButton'),
  benchProgress: document.getElementById('benchProgress'),
  progressPercent: document.getElementById('progressPercent'),
  progressDetails: document.getElementById('progressDetails'),
  runStatus: document.getElementById('runStatus'),

  resultsPlaceholder: document.getElementById('resultsPlaceholder'),
  resultsContent: document.getElementById('resultsContent'),
  resultsTitle: document.getElementById('resultsTitle'),
  resultsInfo: document.getElementById('resultsInfo'),
  conclusion: document.getElementById('conclusion'),
  chartSelect: document.getElementById('chartSelect'),
  chartCanvas: document.getElementById('benchCanvas'),
  chartTooltip: document.getElementById('chartTooltip'),
  formatSelect: document.getElementById('formatSelect'),
  saveChartButton: document.getElementById('saveChartButton'),
  resultsTable: document.getElementById('resultsTable'),
  saveCsvButton: document.getElementById('saveCsvButton'),
  saveJsonButton: document.getElementById('saveJsonButton'),
  saveAllButton: document.getElementById('saveAllButton'),
  historySelect: document.getElementById('historySelect'),

  saveLogButton: document.getElementById('saveLogButton'),
  clearLogButton: document.getElementById('clearLogButton')
};

// ---------- Стан ----------

let isRunning = false;
let currentContext = null;
let progressTimer = null;
const allResults = {};          // результати кожного запущеного експерименту (останній запуск)
let shownResultsId = null;
const fieldValues = {};         // введені значення полів для кожного експерименту
let dataGroups = [];            // набори даних для експерименту "Набір даних"
let benchFiles = [];            // файли для експерименту "Розмір файлу"
let defaultDataReady = Promise.resolve();

const MAX_FILE_SIZE = 10 * 1024 * 1024;

// ---------- Допоміжне ----------

function setStatus(element, text, type = '') {
  element.textContent = text;
  element.className = 'status ' + type;
}

function canUseWorker() {
  return window.Worker !== undefined && location.protocol !== 'file:';
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' Б';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' КБ';
  return (bytes / 1024 / 1024).toFixed(2) + ' МБ';
}

function dirName(path) {
  return path.split('/').slice(0, -1).join('/');
}

// ---------- Середовище ----------

// Роздільна здатність таймера: найменша ненульова різниця двох викликів performance.now()
function measureTimerResolution() {
  let best = Infinity;
  let last = performance.now();
  for (let i = 0; i < 200000 && best > 0.001; i++) {
    const now = performance.now();
    if (now !== last) {
      best = Math.min(best, now - last);
      last = now;
    }
  }
  return best;
}

// Повна версія браузера: у рядку userAgent Chrome показує лише "158.0.0.0", точну версію дає userAgentData
let highEntropy = null;

function requestFullBrowserVersion() {
  if (!navigator.userAgentData || !navigator.userAgentData.getHighEntropyValues) return;
  navigator.userAgentData.getHighEntropyValues(['fullVersionList', 'platformVersion'])
    .then(values => {
      highEntropy = values;
      renderEnvironment();
    })
    .catch(() => {});
}

function detectBrowser() {
  const ua = navigator.userAgent;
  const headless = /HeadlessChrome/.test(ua) ? ' (headless)' : '';
  if (highEntropy && highEntropy.fullVersionList) {
    for (const name of ['Google Chrome', 'Microsoft Edge', 'Opera', 'Chromium', 'HeadlessChrome']) {
      const brand = highEntropy.fullVersionList.find(b => b.brand === name);
      if (brand) return `${name === 'HeadlessChrome' ? 'Google Chrome' : name} ${brand.version}${headless}`;
    }
  }
  let match;
  if ((match = ua.match(/Edg\/([\d.]+)/))) return 'Microsoft Edge ' + match[1];
  if ((match = ua.match(/HeadlessChrome\/([\d.]+)/))) return 'Google Chrome ' + match[1] + ' (headless)';
  if ((match = ua.match(/Chrome\/([\d.]+)/))) return 'Google Chrome ' + match[1];
  if ((match = ua.match(/Firefox\/([\d.]+)/))) return 'Mozilla Firefox ' + match[1];
  return ua;
}

function detectPlatform() {
  const platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform;
  // Windows 11 повідомляє platformVersion 13.0.0 і більше, Windows 10 - менше
  if (platform === 'Windows' && highEntropy && highEntropy.platformVersion) {
    return Number(highEntropy.platformVersion.split('.')[0]) >= 13 ? 'Windows 11' : 'Windows 10';
  }
  return platform;
}

let timerResolution = null;

function getEnvironment() {
  if (timerResolution === null) timerResolution = measureTimerResolution();
  return {
    browser: detectBrowser(),
    userAgent: navigator.userAgent,
    platform: detectPlatform(),
    logicalCores: getCoreCount(),
    deviceMemoryGb: navigator.deviceMemory || null,
    cpu: ui.cpuInput.value.trim(),
    ram: ui.ramInput.value.trim(),
    library: 'brain.js 1.6.1',
    crossOriginIsolated: window.crossOriginIsolated === true,
    timerResolutionMs: timerResolution,
    date: new Date().toISOString()
  };
}

function renderEnvironment() {
  const env = getEnvironment();
  const rows = [
    ['Браузер', env.browser],
    ['Платформа', env.platform],
    ['Логічних ядер (потоків)', env.logicalCores],
    ['Пам\'ять (оцінка браузера)', env.deviceMemoryGb ? `≥ ${env.deviceMemoryGb} ГБ` : 'невідомо'],
    ['Бібліотека', env.library],
    ['Точність таймера', `${(env.timerResolutionMs * 1000).toFixed(1)} мкс` + (env.crossOriginIsolated ? ' (cross-origin isolated)' : '')]
  ];
  ui.envTable.innerHTML = '';
  for (const [name, value] of rows) {
    const row = ui.envTable.insertRow();
    row.insertCell().textContent = name;
    row.insertCell().textContent = value;
  }
}

// Процесор і ОЗП браузер не повідомляє, їх можна вписати вручну - вони потраплять у збережені результати
function restoreMachineInfo() {
  try {
    ui.cpuInput.value = localStorage.getItem('bench-cpu') || '';
    ui.ramInput.value = localStorage.getItem('bench-ram') || '';
  } catch (error) {
    // localStorage може бути недоступний (приватний режим) - це не заважає роботі
  }
}

function saveMachineInfo() {
  try {
    localStorage.setItem('bench-cpu', ui.cpuInput.value.trim());
    localStorage.setItem('bench-ram', ui.ramInput.value.trim());
  } catch (error) {
    // див. вище
  }
}

// ---------- Поля експерименту ----------

function commonFields(experiment) {
  const fields = [{ key: 'repeats', label: 'Повторів кожного заміру', type: 'number', min: 1, max: 30, default: 5 }];
  if (!experiment.ownPools) {
    const cores = getCoreCount();
    fields.push({ key: 'poolSize', label: `Потоків (Worker'ів), 1–${cores}`, type: 'number', min: 1, max: cores, default: experiment.poolDefault === 'cores' ? cores : experiment.poolDefault });
    fields.push({ key: 'warmUp', label: 'Розігрів перед замірами', type: 'select', default: 'yes', options: [['yes', 'Так (не враховується)'], ['no', 'Ні']] });
  }
  return fields;
}

function allFields(experiment) {
  return experiment.fields.concat(commonFields(experiment));
}

function renderFields() {
  const id = ui.experimentSelect.value;
  const experiment = EXPERIMENTS[id];
  ui.experimentDescription.textContent = experiment.description;
  ui.experimentFields.innerHTML = '';
  const values = fieldValues[id] || {};

  for (const field of allFields(experiment)) {
    const wrapper = document.createElement('div');
    wrapper.className = 'field' + (field.type === 'list' ? ' wide' : '');
    const label = document.createElement('label');
    label.textContent = field.label;
    label.htmlFor = 'field-' + field.key;
    let input;
    if (field.type === 'select') {
      input = document.createElement('select');
      for (const [value, title] of field.options) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = title;
        input.appendChild(option);
      }
    } else {
      input = document.createElement('input');
      input.type = field.type === 'number' ? 'number' : 'text';
      if (field.type === 'number') {
        input.min = field.min;
        input.max = field.max;
        if (field.step) input.step = field.step;
        input.placeholder = `${field.min}–${field.max}`;
      } else {
        input.placeholder = 'напр. ' + field.default;
      }
    }
    input.id = 'field-' + field.key;
    input.dataset.key = field.key;
    input.value = values[field.key] !== undefined ? values[field.key] : field.default;
    input.addEventListener('input', () => {
      fieldValues[id] = fieldValues[id] || {};
      fieldValues[id][field.key] = input.value;
      input.classList.remove('invalid');
    });
    wrapper.append(label, input);
    ui.experimentFields.appendChild(wrapper);
  }

  ui.groupsPanel.hidden = !experiment.needsGroups;
  ui.filesPanel.hidden = id !== 'fileSize';
}

// Читає і перевіряє значення полів. overrides - значення, передані з benchApi (автоматичний запуск)
function readParams(experiment, overrides = {}) {
  const params = {};
  for (const field of allFields(experiment)) {
    const input = document.getElementById('field-' + field.key);
    const raw = overrides[field.key] !== undefined ? overrides[field.key] : (input ? input.value : field.default);
    const fail = message => {
      if (input) input.classList.add('invalid');
      throw new Error(`${field.label}: ${message}`);
    };

    if (field.type === 'select') {
      params[field.key] = String(raw);
    } else if (field.type === 'number') {
      const value = Number(raw);
      if (raw === '' || isNaN(value) || value < field.min || value > field.max) fail(`введіть число від ${field.min} до ${field.max}.`);
      params[field.key] = field.step && field.step < 1 ? value : Math.round(value);
    } else {
      const list = Array.isArray(raw) ? raw : String(raw).split(/[\s;,]+/).filter(Boolean).map(Number);
      if (list.length === 0) fail('введіть хоча б одне значення.');
      for (const value of list) {
        if (isNaN(value)) fail('усі значення мають бути числами.');
        if (field.integer && !Number.isInteger(value)) fail('значення мають бути цілими.');
        if (value < field.min || value > field.max) fail(`значення мають бути від ${field.min} до ${field.max}.`);
      }
      // Без повторів і за зростанням (у такому порядку їх зручно показувати на графіку)
      params[field.key] = [...new Set(list)].sort((a, b) => a - b);
    }
  }
  if (experiment === EXPERIMENTS.dataParallel) {
    // Тут порядок важливий: n-те значення епох відповідає n-му набору
    const toList = key => (Array.isArray(overrides[key]) ? overrides[key] : String(overrides[key] !== undefined ? overrides[key] : document.getElementById('field-' + key).value).split(/[\s;,]+/).filter(Boolean).map(Number));
    params.sizes = toList('sizes');
    params.epochsList = toList('epochsList');
  }
  return params;
}

// ---------- Дані для експериментів ----------

// Групи (набори) з файлів: кожна підпапка окремо, усі файли однієї якості, уся папка
function buildGroups(files, rootName) {
  const groups = [];
  const seen = new Set();
  const add = (id, title, list, selected) => {
    if (list.length === 0) return;
    const key = list.map(f => f.path).sort().join('|');
    if (seen.has(key)) return;   // така сама група вже є
    seen.add(key);
    const samples = list.flatMap(f => f.samples);
    const counts = countByClass(samples);
    if (counts.normal === 0 || counts.arrhythmia === 0) return;   // для навчання потрібні обидва класи
    groups.push({ id, title, files: list.map(f => f.path), count: samples.length, packed: packSamples(samples), loadMs: sum(list.map(f => f.loadMs)), selected });
  };
  const dirs = [...new Set(files.map(f => dirName(f.path)))].sort();
  for (const dir of dirs) add(dir.split('/').slice(1).join('/') || dir, `Папка ${dir}`, files.filter(f => dirName(f.path) === dir), true);
  const withPart = part => files.filter(f => f.path.toLowerCase().split('/').includes(part));
  add('clean (усі формати)', 'Усі чіткі (clean)', withPart('clean'), true);
  add('noisy (усі формати)', 'Усі з шумом (noisy)', withPart('noisy'), true);
  add('csv (уся якість)', 'Усі CSV', withPart('csv'), false);
  add('json (уся якість)', 'Усі JSON', withPart('json'), false);
  add(`${rootName} (усе)`, `Уся папка ${rootName}`, files, true);
  return groups;
}

function setGroups(groups, sourceText) {
  dataGroups = groups;
  ui.groupsList.innerHTML = '';
  for (const group of groups) {
    const label = document.createElement('label');
    label.className = 'check-row';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = group.selected;
    box.addEventListener('change', () => {
      group.selected = box.checked;
    });
    const text = document.createElement('span');
    text.textContent = `${group.title} — файлів: ${group.files.length}, прикладів: ${group.count}`;
    label.append(box, text);
    ui.groupsList.appendChild(label);
  }
  setStatus(ui.groupsStatus, sourceText, groups.length ? 'success' : 'error');
}

function setBenchFiles(files) {
  benchFiles = files.slice().sort((a, b) => (a.format === b.format ? a.bytes - b.bytes : a.format.localeCompare(b.format)));
  ui.filesList.innerHTML = '';
  for (const file of benchFiles) {
    const item = document.createElement('li');
    item.textContent = `${file.name} — ${file.format.toUpperCase()}, ${formatBytes(file.bytes)}`;
    ui.filesList.appendChild(item);
  }
  if (benchFiles.length === 0) {
    const item = document.createElement('li');
    item.textContent = 'Файлів немає';
    ui.filesList.appendChild(item);
  }
}

// Набори з папки assets і файли bench-data, перелічені в data-manifest.json
async function loadDefaultData() {
  if (!canUseWorker()) return;
  try {
    const startTime = performance.now();
    const manifest = await (await fetch('data-manifest.json', { cache: 'no-store' })).json();
    const files = [];
    for (const path of manifest.assets) {
      const fileStart = performance.now();
      const text = await (await fetch(path, { cache: 'no-store' })).text();
      files.push({ path, samples: parseDataFile(path, text), loadMs: performance.now() - fileStart });
    }
    setGroups(buildGroups(files, 'assets'), `Завантажено папку assets програми: ${files.length} файли, ${sum(files.map(f => f.samples.length))} прикладів за ${formatTime(performance.now() - startTime)}`);
    setBenchFiles(manifest.benchmark.map(f => ({
      name: f.path.split('/').pop(), format: getExtension(f.path), bytes: f.bytes, url: new URL(f.path, location.href).href
    })));
    addLog(`Завантажено набори з папки assets (${files.length} файли) і перелік файлів для заміру розміру (${manifest.benchmark.length})`);
  } catch (error) {
    setStatus(ui.groupsStatus, 'Не вдалося завантажити папку assets: ' + error.message, 'error');
    addLog('Не вдалося завантажити data-manifest.json: ' + error.message, 'error');
  }
}

async function onFolderSelected() {
  const all = Array.from(ui.folderInput.files);
  ui.folderInput.value = '';
  const files = all.filter(f => isSupportedFile(f.name));
  if (files.length === 0) {
    setStatus(ui.groupsStatus, 'У вибраній папці немає файлів CSV або JSON.', 'error');
    return;
  }
  const loaded = [];
  for (const file of files) {
    const path = file.webkitRelativePath || file.name;
    if (file.size > MAX_FILE_SIZE) {
      addLog(`Файл «${path}» пропущено: більший за 10 МБ`, 'error');
      continue;
    }
    try {
      const start = performance.now();
      loaded.push({ path, samples: parseDataFile(file.name, await file.text()), loadMs: performance.now() - start });
    } catch (error) {
      addLog(`Файл «${path}» пропущено: ${error.message}`, 'error');
    }
  }
  const root = (files[0].webkitRelativePath || 'папка').split('/')[0];
  const groups = buildGroups(loaded, root);
  setGroups(groups, `Папка «${root}»: файлів ${loaded.length}, наборів ${groups.length}`);
  addLog(`Для бенчмарку вибрано папку «${root}»: файлів ${loaded.length}, наборів ${groups.length}`);
}

function onFilesSelected() {
  const files = Array.from(ui.filesInput.files).filter(f => isSupportedFile(f.name));
  ui.filesInput.value = '';
  const accepted = files.filter(f => f.size <= MAX_FILE_SIZE);
  if (accepted.length < files.length) addLog(`Пропущено файлів більших за 10 МБ: ${files.length - accepted.length}`, 'error');
  setBenchFiles(accepted.map(file => ({ name: file.name, format: getExtension(file.name), bytes: file.size, file })));
  addLog(`Для заміру розміру вибрано файлів: ${accepted.length}`);
}

// ---------- Контекст запуску (через нього експеримент запускає задачі) ----------

function createContext(params) {
  const ctx = {
    params,
    coreCount: getCoreCount(),
    data: { groups: dataGroups, benchFiles },
    pool: null,
    pools: new Set(),
    stopped: false,
    totalUnits: 1,
    doneUnits: 0,
    partial: new Map(),
    tasksDone: 0,
    startTime: performance.now(),

    plan(units) {
      this.totalUnits = Math.max(units, 1e-9);
    },
    async createPool(size) {
      this.checkStopped();
      const pool = new WorkerPool('js/bench-worker.js', size);
      this.pools.add(pool);
      const startupMs = await pool.start();
      return { pool, startupMs };
    },
    closePool(pool) {
      pool.terminate();
      this.pools.delete(pool);
    },
    // Задача в пулі. units - її частка в загальному прогресі; поки Worker навчає, прогрес росте з кожною епохою
    task(pool, message, units, transfer = []) {
      this.checkStopped();
      const key = {};
      return pool.run(message, progress => {
        if (message.epochs) {
          this.partial.set(key, units * Math.min(1, progress.epoch / message.epochs));
        }
      }, transfer).then(result => {
        this.partial.delete(key);
        this.doneUnits += units;
        this.tasksDone++;
        return result;
      });
    },
    advance(units) {
      this.doneUnits += units;
    },
    checkStopped() {
      if (this.stopped) throw makeStoppedError();
    },
    log(text, type = 'info') {
      addLog(text, type);
    },
    fraction() {
      let partial = 0;
      for (const value of this.partial.values()) partial += value;
      return Math.min(1, (this.doneUnits + partial) / this.totalUnits);
    },
    stop() {
      this.stopped = true;
      for (const pool of this.pools) pool.terminate();
      this.pools.clear();
    }
  };
  return ctx;
}

// Оновлення progress bar 4 рази на секунду: відсоток виконаної роботи (з урахуванням пройдених епох),
// кількість завершених задач, скільки минуло і скільки приблизно залишилось
function updateProgress() {
  const ctx = currentContext;
  if (!ctx) return;
  const fraction = ctx.fraction();
  const elapsed = performance.now() - ctx.startTime;
  ui.benchProgress.value = fraction * 100;
  ui.progressPercent.textContent = Math.floor(fraction * 100) + '%';
  let text = `Виконано задач: ${ctx.tasksDone} · минуло ${formatTime(elapsed)}`;
  if (fraction > 0.02 && fraction < 1) {
    text += ` · залишилось ≈ ${formatTime(elapsed * (1 - fraction) / fraction)}`;
  }
  ui.progressDetails.textContent = text;
}

// ---------- Запуск експерименту ----------

async function runExperiment(id, overrides = {}) {
  if (isRunning) throw new Error('бенчмарк уже виконується');
  if (!canUseWorker()) throw new Error('бенчмарк потребує Web Workers: запустіть програму через start.bat');
  const experiment = EXPERIMENTS[id];
  if (!experiment) throw new Error('невідомий експеримент ' + id);
  if (ui.experimentSelect.value !== id) {
    ui.experimentSelect.value = id;
    renderFields();
  }
  const params = readParams(experiment, overrides);
  showParamsInFields(experiment, params);
  await defaultDataReady;

  isRunning = true;
  updateButtons();
  const ctx = createContext(params);
  currentContext = ctx;
  ui.benchProgress.value = 0;
  ui.progressPercent.textContent = '0%';
  setStatus(ui.runStatus, 'Йде бенчмарк...');
  progressTimer = setInterval(updateProgress, 250);
  addLog(`Початок: «${experiment.title}». Параметри: ${describeParams(params)}`);

  let warmUp = null;
  try {
    if (!experiment.ownPools) {
      const { pool, startupMs } = await ctx.createPool(params.poolSize);
      ctx.pool = pool;
      addLog(`Запущено пул з ${params.poolSize} Worker'ів за ${formatTime(startupMs)}`);
      if (params.warmUp === 'yes' && experiment.warmUp) {
        const warmStart = performance.now();
        const warm = await Promise.all(Array.from({ length: params.poolSize }, (_, i) => pool.runOn(i, experiment.warmUp(params))));
        warmUp = { startupMs, wallMs: performance.now() - warmStart, trainTimeMs: warm.map(w => w.trainTimeMs) };
        addLog(`Розігрів потоків (не враховується): ${formatTime(warmUp.wallMs)}`);
      }
    }
    const results = await experiment.run(ctx, params);
    Object.assign(results, {
      experimentId: id,
      title: experiment.title,
      params,
      warmUp,
      totalTimeMs: performance.now() - ctx.startTime,
      tasks: ctx.tasksDone,
      environment: getEnvironment(),
      finishedAt: new Date().toISOString()
    });
    allResults[id] = results;
    updateProgress();
    ui.benchProgress.value = 100;
    ui.progressPercent.textContent = '100%';
    showResults(id);
    const text = `Завершено «${experiment.title}» за ${formatTime(results.totalTimeMs)} (задач: ${results.tasks}). ${experiment.conclusion(results)}`;
    setStatus(ui.runStatus, `Завершено за ${formatTime(results.totalTimeMs)}, задач: ${results.tasks}.`, 'success');
    addLog(text, 'success');
    return results;
  } catch (error) {
    if (error.isStopped || ctx.stopped) {
      setStatus(ui.runStatus, 'Бенчмарк зупинено. Попередні результати не змінились.');
      addLog('Бенчмарк зупинено користувачем');
    } else {
      setStatus(ui.runStatus, 'Помилка: ' + error.message, 'error');
      addLog('Помилка бенчмарку: ' + error.message, 'error');
    }
    throw error;
  } finally {
    clearInterval(progressTimer);
    ctx.stop();
    currentContext = null;
    isRunning = false;
    updateButtons();
  }
}

// Значення, з якими реально запущено експеримент (у т.ч. передані через benchApi), видно в полях
function showParamsInFields(experiment, params) {
  for (const field of allFields(experiment)) {
    const input = document.getElementById('field-' + field.key);
    if (!input || params[field.key] === undefined) continue;
    const value = Array.isArray(params[field.key]) ? params[field.key].join(', ') : params[field.key];
    input.value = value;
    fieldValues[ui.experimentSelect.value] = fieldValues[ui.experimentSelect.value] || {};
    fieldValues[ui.experimentSelect.value][field.key] = String(value);
  }
}

function describeParams(params) {
  return Object.entries(params).map(([key, value]) => `${key}=${Array.isArray(value) ? value.join(',') : value}`).join('; ');
}

function onRunClick() {
  saveMachineInfo();
  runExperiment(ui.experimentSelect.value).catch(() => {
    // помилку вже показано в статусі і журналі
  });
}

function onStopClick() {
  if (currentContext) currentContext.stop();
}

function updateButtons() {
  ui.runButton.disabled = isRunning || !canUseWorker();
  ui.stopButton.disabled = !isRunning;
  ui.experimentSelect.disabled = isRunning;
  ui.experimentFields.querySelectorAll('input, select').forEach(el => {
    el.disabled = isRunning;
  });
  const hasResults = shownResultsId !== null;
  ui.saveChartButton.disabled = !hasResults;
  ui.saveCsvButton.disabled = !hasResults;
  ui.saveJsonButton.disabled = !hasResults;
  ui.saveAllButton.disabled = Object.keys(allResults).length === 0;
  ui.historySelect.hidden = Object.keys(allResults).length === 0;
}

// ---------- Показ результатів ----------

function showResults(id) {
  const results = allResults[id];
  const experiment = EXPERIMENTS[id];
  shownResultsId = id;
  ui.resultsPlaceholder.hidden = true;
  ui.resultsContent.hidden = false;
  ui.resultsTitle.textContent = experiment.title;
  ui.resultsInfo.textContent = `Завершено ${new Date(results.finishedAt).toLocaleString('uk-UA')} · загальний час ${formatTime(results.totalTimeMs)} · ` +
    `задач: ${results.tasks} · повторів: ${results.params.repeats}` + (results.params.poolSize ? ` · потоків: ${results.params.poolSize}` : '') +
    ` · ${results.environment.browser}, ${results.environment.logicalCores} логічних ядер`;
  ui.conclusion.textContent = experiment.conclusion(results);

  // Таблиця
  const table = experiment.table(results);
  ui.resultsTable.innerHTML = '';
  const head = ui.resultsTable.createTHead().insertRow();
  for (const column of table.columns) {
    const th = document.createElement('th');
    th.textContent = column;
    head.appendChild(th);
  }
  const body = ui.resultsTable.createTBody();
  for (const row of table.rows) {
    const tr = body.insertRow();
    for (const cell of row) tr.insertCell().textContent = cell;
  }

  // Графіки
  const charts = experiment.charts(results);
  ui.chartSelect.innerHTML = '';
  charts.forEach((chart, index) => {
    const option = document.createElement('option');
    option.value = index;
    option.textContent = chart.title;
    ui.chartSelect.appendChild(option);
  });
  ui.chartSelect.hidden = charts.length < 2;
  drawBenchChart(ui.chartCanvas, charts[0] ? charts[0].spec : null);

  // Список уже виконаних експериментів
  ui.historySelect.innerHTML = '';
  for (const key of Object.keys(allResults)) {
    const option = document.createElement('option');
    option.value = key;
    option.textContent = EXPERIMENTS[key].title;
    ui.historySelect.appendChild(option);
  }
  ui.historySelect.value = id;
  updateButtons();
}

function onChartSelected() {
  const charts = EXPERIMENTS[shownResultsId].charts(allResults[shownResultsId]);
  drawBenchChart(ui.chartCanvas, charts[Number(ui.chartSelect.value)].spec);
}

// ---------- Збереження ----------

function csvCell(value) {
  const text = String(value);
  return /[",\n;]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function onSaveCsvClick() {
  const table = EXPERIMENTS[shownResultsId].table(allResults[shownResultsId]);
  const lines = [table.columns.map(csvCell).join(',')].concat(table.rows.map(row => row.map(csvCell).join(',')));
  const fileName = `benchmark-${shownResultsId}.csv`;
  // BOM на початку - щоб Excel правильно показав українські літери
  downloadText('﻿' + lines.join('\r\n'), fileName, 'text/csv');
  addLog(`Таблицю результатів збережено у файл ${fileName}`);
}

function onSaveJsonClick() {
  const fileName = `benchmark-${shownResultsId}.json`;
  downloadText(JSON.stringify(allResults[shownResultsId], null, 1), fileName, 'application/json');
  addLog(`Результати (з усіма окремими запусками) збережено у файл ${fileName}`);
}

function onSaveAllClick() {
  const fileName = 'benchmark-all.json';
  downloadText(JSON.stringify({ environment: getEnvironment(), results: allResults }, null, 1), fileName, 'application/json');
  addLog(`Усі результати збережено у файл ${fileName}`);
}

async function onSaveChartClick() {
  const format = ui.formatSelect.value;
  const fileName = `benchmark-${shownResultsId}-${Number(ui.chartSelect.value) + 1 || 1}`;
  const blob = await saveCanvas(ui.chartCanvas, format, fileName);
  addLog(`Графік збережено у файл ${fileName}.${format} (${formatBytes(blob.size)}, ${ui.chartCanvas.width} × ${ui.chartCanvas.height} px)`);
}

// ---------- Автоматичний запуск (для повторного заміру з консолі або скрипта) ----------
// Приклад у консолі браузера: await benchApi.run('dataSize', { repeats: 5 })

window.benchApi = {
  experiments: () => Object.keys(EXPERIMENTS),
  ready: () => defaultDataReady,
  run: async (id, overrides) => {
    const results = await runExperiment(id, overrides);
    return { id, totalTimeMs: results.totalTimeMs, conclusion: EXPERIMENTS[id].conclusion(results) };
  },
  results: () => allResults,
  table: id => EXPERIMENTS[id].table(allResults[id]),
  conclusion: id => EXPERIMENTS[id].conclusion(allResults[id]),
  environment: getEnvironment,
  // Усі графіки експерименту як PNG (data URL)
  chartImages: id => EXPERIMENTS[id].charts(allResults[id]).map(chart => {
    const canvas = document.createElement('canvas');
    drawBenchChart(canvas, chart.spec);
    return { title: chart.title, dataUrl: canvas.toDataURL('image/png') };
  })
};

// ---------- Події ----------

ui.helpButton.addEventListener('click', () => ui.helpDialog.showModal());
ui.helpCloseButton.addEventListener('click', () => ui.helpDialog.close());
ui.experimentSelect.addEventListener('change', renderFields);
ui.runButton.addEventListener('click', onRunClick);
ui.stopButton.addEventListener('click', onStopClick);
ui.chartSelect.addEventListener('change', onChartSelected);
ui.historySelect.addEventListener('change', () => showResults(ui.historySelect.value));
ui.saveChartButton.addEventListener('click', onSaveChartClick);
ui.saveCsvButton.addEventListener('click', onSaveCsvClick);
ui.saveJsonButton.addEventListener('click', onSaveJsonClick);
ui.saveAllButton.addEventListener('click', onSaveAllClick);
ui.defaultGroupsButton.addEventListener('click', () => {
  defaultDataReady = loadDefaultData();
});
ui.chooseFolderButton.addEventListener('click', () => ui.folderInput.click());
ui.folderInput.addEventListener('change', onFolderSelected);
ui.defaultFilesButton.addEventListener('click', () => {
  defaultDataReady = loadDefaultData();
});
ui.chooseFilesButton.addEventListener('click', () => ui.filesInput.click());
ui.filesInput.addEventListener('change', onFilesSelected);
ui.cpuInput.addEventListener('change', saveMachineInfo);
ui.ramInput.addEventListener('change', saveMachineInfo);
ui.saveLogButton.addEventListener('click', () => downloadText(logToText(), 'benchmark-log.txt', 'text/plain'));
ui.clearLogButton.addEventListener('click', clearLog);
attachChartTooltip(ui.chartCanvas, ui.chartTooltip);

// ---------- Початковий стан ----------

for (const [id, experiment] of Object.entries(EXPERIMENTS)) {
  const option = document.createElement('option');
  option.value = id;
  option.textContent = experiment.title;
  ui.experimentSelect.appendChild(option);
}
ui.fileModeWarning.hidden = canUseWorker();
restoreMachineInfo();
renderEnvironment();
requestFullBrowserVersion();
renderFields();
setBenchFiles([]);
drawBenchChart(ui.chartCanvas, null);
updateButtons();
setStatus(ui.runStatus, canUseWorker() ? 'Виберіть експеримент і натисніть «Запустити бенчмарк».' : 'Бенчмарк працює лише через start.bat (потрібні Web Workers).');
addLog(canUseWorker() ? `Сторінку бенчмарку відкрито: ${detectBrowser()}, логічних ядер ${getCoreCount()}` : 'Сторінку відкрито як файл: бенчмарк недоступний', canUseWorker() ? 'info' : 'error');
defaultDataReady = loadDefaultData();
