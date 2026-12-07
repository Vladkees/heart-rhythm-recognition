// Головний файл: зв'язує елементи інтерфейсу з даними, мережею, графіком і журналом.
//
// Як файли пов'язані між собою. У index.html скрипти підключені по черзі:
//   brain.min.js -> data.js -> network.js -> chart.js -> save-file.js -> log.js -> app.js
// Усі функції і константи з попередніх файлів доступні в наступних (наприклад, тут викликаємо
// generateDataset з data.js, trainNetwork і recognize з network.js, drawRhythmChart з chart.js).
// Сам цей файл нічого не рахує: він читає поля, викликає потрібну функцію і показує результат.
//
// Що відбувається при натисканні головних кнопок:
//   "Згенерувати дані" -> onGenerateClick  -> generateDataset (data.js)
//   "Навчити мережу"   -> onTrainClick     -> trainNetwork (network.js) -> пул Worker'ів (worker-pool.js, train-worker.js)
//   "Розпізнати"       -> onRecognizeClick -> recognize (network.js) -> showResult + drawRhythmChart

const ui = {
  helpButton: document.getElementById('helpButton'),
  fileModeWarning: document.getElementById('fileModeWarning'),

  // Крок 1 - дані
  dataInfoButton: document.getElementById('dataInfoButton'),
  dataTypeSelect: document.getElementById('dataTypeSelect'),
  countInput: document.getElementById('countInput'),
  generateButton: document.getElementById('generateButton'),
  dropZone: document.getElementById('dropZone'),
  chooseFilesButton: document.getElementById('chooseFilesButton'),
  fileInput: document.getElementById('fileInput'),
  folderButton: document.getElementById('folderButton'),
  folderInput: document.getElementById('folderInput'),
  dataStatus: document.getElementById('dataStatus'),
  dataPlaceholder: document.getElementById('dataPlaceholder'),
  dataTable: document.getElementById('dataTable'),
  dataTableBody: document.querySelector('#dataTable tbody'),
  saveCsvButton: document.getElementById('saveCsvButton'),
  saveJsonButton: document.getElementById('saveJsonButton'),

  // Крок 2 - навчання
  networkInfoButton: document.getElementById('networkInfoButton'),
  hiddenInput: document.getElementById('hiddenInput'),
  epochsInput: document.getElementById('epochsInput'),
  learningRateInput: document.getElementById('learningRateInput'),
  parallelRunsInput: document.getElementById('parallelRunsInput'),
  parallelRunsHint: document.getElementById('parallelRunsHint'),
  trainButton: document.getElementById('trainButton'),
  stopButton: document.getElementById('stopButton'),
  trainProgress: document.getElementById('trainProgress'),
  progressPercent: document.getElementById('progressPercent'),
  progressDetails: document.getElementById('progressDetails'),
  trainStatus: document.getElementById('trainStatus'),
  saveModelButton: document.getElementById('saveModelButton'),
  loadModelButton: document.getElementById('loadModelButton'),
  modelInput: document.getElementById('modelInput'),

  // Крок 3 - розпізнавання
  intervalInputs: document.querySelectorAll('.interval-input'),
  exampleNormalButton: document.getElementById('exampleNormalButton'),
  exampleArrhythmiaButton: document.getElementById('exampleArrhythmiaButton'),
  clearButton: document.getElementById('clearButton'),
  recognizeButton: document.getElementById('recognizeButton'),
  recognizeStatus: document.getElementById('recognizeStatus'),
  resultPlaceholder: document.getElementById('resultPlaceholder'),
  resultContent: document.getElementById('resultContent'),
  resultLabel: document.getElementById('resultLabel'),
  resultConfidence: document.getElementById('resultConfidence'),
  resultSummary: document.getElementById('resultSummary'),
  scaleMarker: document.getElementById('scaleMarker'),
  resultReasons: document.getElementById('resultReasons'),
  resultDetailsTable: document.getElementById('resultDetailsTable'),
  resultTime: document.getElementById('resultTime'),
  chartInfoButton: document.getElementById('chartInfoButton'),
  chartCanvas: document.getElementById('chartCanvas'),
  formatSelect: document.getElementById('formatSelect'),
  saveChartButton: document.getElementById('saveChartButton'),

  // Журнал
  saveLogButton: document.getElementById('saveLogButton'),
  clearLogButton: document.getElementById('clearLogButton'),

  // Вікна
  infoDialog: document.getElementById('infoDialog'),
  infoTitle: document.getElementById('infoTitle'),
  infoTable: document.getElementById('infoTable'),
  infoCloseButton: document.getElementById('infoCloseButton'),
  helpDialog: document.getElementById('helpDialog'),
  helpCloseButton: document.getElementById('helpCloseButton')
};

// ---------- Стан програми ----------

let dataset = [];        // навчальні приклади { intervals, label }
let dataSource = null;   // звідки взялися дані (для вікна з інформацією)
let isTraining = false;
let chartData = null;    // що зараз на графіку: { intervals, result } або null; result - відповідь мережі або null

const PREVIEW_ROWS = 6;                  // скільки рядків даних показувати в таблиці
const MAX_FILE_SIZE = 10 * 1024 * 1024;  // 10 МБ

// ---------- Допоміжні функції ----------

// type: '' (звичайне повідомлення), 'error' або 'success'
function setStatus(element, text, type = '') {
  element.textContent = text;
  element.className = 'status ' + type;
}

// Помилку показуємо біля місця, де вона сталась, і записуємо в журнал
function showError(statusElement, text) {
  setStatus(statusElement, text, 'error');
  addLog(text, 'error');
}

// Читає число з поля і перевіряє межі. Якщо значення неправильне - підсвічує поле і кидає помилку.
function readNumber(input, min, max, fieldName) {
  const value = Number(input.value);
  const isValid = input.value !== '' && !isNaN(value) && value >= min && value <= max;
  input.classList.toggle('invalid', !isValid);
  if (!isValid) {
    throw new Error(`${fieldName}: введіть число від ${min} до ${max}.`);
  }
  return value;
}

// 1 мережу, 2 мережі, 5 мереж
function networksText(n) {
  const mod10 = n % 10, mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return n + ' мережу';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return n + ' мережі';
  return n + ' мереж';
}

function formatPercent(value) {
  return (value * 100).toFixed(1) + '%';
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' Б';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' КБ';
  return (bytes / 1024 / 1024).toFixed(2) + ' МБ';
}

// Вмикає і вимикає кнопки залежно від того, що вже зроблено
function updateButtons() {
  const hasData = dataset.length > 0;
  const hasNetwork = network !== null;

  ui.generateButton.disabled = isTraining;
  ui.chooseFilesButton.disabled = isTraining;
  ui.folderButton.disabled = isTraining;
  ui.dropZone.classList.toggle('disabled', isTraining);
  ui.saveCsvButton.disabled = !hasData;
  ui.saveJsonButton.disabled = !hasData;

  ui.trainButton.disabled = !hasData || isTraining;
  ui.stopButton.disabled = !isTraining || !canUseWorker();
  ui.saveModelButton.disabled = !hasNetwork || isTraining;
  ui.loadModelButton.disabled = isTraining;

  ui.recognizeButton.disabled = !hasNetwork || isTraining;
  ui.saveChartButton.disabled = chartData === null;
}

// ---------- Крок 1: дані ----------

function onGenerateClick() {
  let count;
  try {
    count = Math.round(readNumber(ui.countInput, 50, 5000, 'Прикладів кожного класу'));
  } catch (error) {
    showError(ui.dataStatus, error.message);
    return;
  }
  const dataType = DATA_TYPES[ui.dataTypeSelect.value];

  const startTime = performance.now();
  const generated = generateDataset(count, dataType);
  const time = performance.now() - startTime;

  setDataset(generated, { type: 'generated', dataTypeTitle: dataType.title, time });

  const text = `Згенеровано ${generated.length} прикладів (${dataType.title.toLowerCase()}, по ${count} кожного класу) за ${formatTime(time)}`;
  setStatus(ui.dataStatus, text, 'success');
  addLog(text, 'success');
}

// Читає один файл і повертає приклади з нього. У тексті помилки - шлях до файлу.
async function readDataFile(file) {
  const path = file.webkitRelativePath || file.name;
  if (file.size > MAX_FILE_SIZE) {
    throw new Error(`Файл «${path}» завеликий (${formatBytes(file.size)}), максимум — ${formatBytes(MAX_FILE_SIZE)}.`);
  }
  try {
    return parseDataFile(file.name, await file.text());
  } catch (error) {
    throw new Error(`Помилка у файлі «${path}»: ${error.message}`);
  }
}

// Завантажує всі CSV і JSON зі списку файлів (вибрані файли або вміст папки).
// sourceName - як назвати джерело в повідомленнях, напр. "Папка «assets»"
async function loadDataFiles(fileList, sourceName) {
  const allFiles = Array.from(fileList);
  const files = allFiles.filter(file => isSupportedFile(file.name));
  const skippedCount = allFiles.length - files.length;

  if (files.length === 0) {
    showError(ui.dataStatus, `${sourceName}: немає файлів CSV або JSON.`);
    return;
  }

  const startTime = performance.now();
  const loaded = [];
  const fileInfos = [];
  try {
    for (const file of files) {
      const samples = await readDataFile(file);
      loaded.push(...samples);
      fileInfos.push({ path: file.webkitRelativePath || file.name, size: file.size, count: samples.length });
    }
    const counts = countByClass(loaded);
    if (counts.normal === 0 || counts.arrhythmia === 0) {
      throw new Error('У вибраних даних є приклади лише одного класу, а для навчання потрібні обидва.');
    }
  } catch (error) {
    showError(ui.dataStatus, error.message);
    return;
  }
  const time = performance.now() - startTime;

  setDataset(shuffle(loaded), { type: 'files', name: sourceName, files: fileInfos, time });

  let text = `${sourceName}: завантажено ${loaded.length} прикладів (файлів: ${files.length}) за ${formatTime(time)}`;
  if (skippedCount > 0) {
    text += `. Пропущено файлів інших форматів: ${skippedCount}`;
  }
  setStatus(ui.dataStatus, text, 'success');
  addLog(text, 'success');
}

function setDataset(newDataset, source) {
  dataset = newDataset;
  dataSource = source;
  renderDataTable();
  updateButtons();
  setStatus(ui.trainStatus, 'Дані готові, можна навчати мережу.');
}

// Показує перші кілька прикладів, щоб було видно, як виглядають дані
function renderDataTable() {
  const hasData = dataset.length > 0;
  ui.dataTable.hidden = !hasData;
  ui.dataPlaceholder.hidden = hasData;
  ui.dataTableBody.innerHTML = '';

  dataset.slice(0, PREVIEW_ROWS).forEach((sample, index) => {
    const row = ui.dataTableBody.insertRow();
    row.insertCell().textContent = index + 1;
    for (const interval of sample.intervals) {
      row.insertCell().textContent = interval.toFixed(2);
    }
    const classCell = row.insertCell();
    classCell.textContent = CLASS_TITLES[sample.label];
    classCell.className = sample.label;
  });

  if (dataset.length > PREVIEW_ROWS) {
    const cell = ui.dataTableBody.insertRow().insertCell();
    cell.colSpan = 6;
    cell.className = 'more';
    cell.textContent = `... і ще ${dataset.length - PREVIEW_ROWS} прикладів`;
  }
}

function onSaveDataClick(format) {
  const text = format === 'csv' ? datasetToCsv(dataset) : datasetToJson(dataset);
  const mimeType = format === 'csv' ? 'text/csv' : 'application/json';
  const fileName = `heart-rhythms-${dataset.length}.${format}`;
  downloadText(text, fileName, mimeType);
  addLog(`Дані збережено у файл ${fileName}`);
}

// ---------- Крок 2: навчання ----------

// Оновлює progress bar і рядок під ним. Викликається після епох (не частіше ніж раз на кадр).
// progress = { epoch, error, finishedRuns, runCount }; epoch - середня епоха по всіх мережах, що навчаються
function setProgress(progress, maxEpochs, elapsedTime) {
  const percent = progress.epoch / maxEpochs * 100;
  ui.trainProgress.value = percent;
  ui.progressPercent.textContent = Math.floor(percent) + '%';
  let text = `Епоха ${Math.floor(progress.epoch)} з ${maxEpochs}`;
  if (progress.runCount > 1) {
    text += ` (середня по ${progress.runCount} мережах) · навчено мереж: ${progress.finishedRuns} з ${progress.runCount} · найменша помилка`;
  } else {
    text += ' · помилка';
  }
  text += ` ${progress.error.toFixed(4)} · минуло ${formatTime(elapsedTime)}`;
  ui.progressDetails.textContent = text;
}

async function onTrainClick() {
  let settings;
  try {
    settings = {
      hiddenNeurons: Math.round(readNumber(ui.hiddenInput, 2, 50, 'Нейронів у прихованому шарі')),
      epochs: Math.round(readNumber(ui.epochsInput, 10, 50000, 'Кількість епох')),
      // brain.js приймає швидкість навчання лише менше за 1 (з 1 він кидає помилку) - знайдено під час бенчмарку
      learningRate: readNumber(ui.learningRateInput, 0.01, 0.99, 'Швидкість навчання'),
      parallelRuns: Math.round(readNumber(ui.parallelRunsInput, 1, getCoreCount(), 'Мереж одночасно'))
    };
  } catch (error) {
    showError(ui.trainStatus, error.message);
    return;
  }

  isTraining = true;
  updateButtons();
  hideResult();
  ui.trainProgress.value = 0;
  ui.progressPercent.textContent = '0%';
  ui.progressDetails.textContent = 'Підготовка до навчання...';
  setStatus(ui.trainStatus, 'Йде навчання...');
  addLog(`Початок навчання: прикладів ${dataset.length}, нейронів ${settings.hiddenNeurons}, епох ${settings.epochs}, ` +
    `швидкість ${settings.learningRate}, мереж одночасно ${canUseWorker() ? settings.parallelRuns : 1}`);

  const startTime = performance.now();
  try {
    const stats = await trainNetwork(dataset, settings, progress => {
      setProgress(progress, settings.epochs, performance.now() - startTime);
    });

    // Якщо помилка стала достатньо малою раніше, ніж закінчились епохи, - навчання все одно завершене
    ui.trainProgress.value = 100;
    ui.progressPercent.textContent = '100%';

    let text;
    if (stats.parallelRuns > 1) {
      text = `Навчено ${networksText(stats.parallelRuns)} одночасно за ${formatTime(stats.trainingTime)} ` +
        `(кожна мережа в середньому ${formatTime(stats.meanRunTime)}). Вибрано мережу №${stats.bestRun}: ` +
        `точність на перевірочних ${formatPercent(stats.validationAccuracy)}, на тестових ${formatPercent(stats.testAccuracy)} ` +
        `(усі мережі: ${formatPercent(stats.allTestMin)}–${formatPercent(stats.allTestMax)}), епох ${stats.epochs}, помилка ${stats.error.toFixed(4)}`;
    } else {
      text = `Мережу навчено за ${formatTime(stats.trainingTime)}: епох ${stats.epochs}, помилка ${stats.error.toFixed(4)}, ` +
        `точність на тестових даних ${formatPercent(stats.testAccuracy)}`;
    }
    if (stats.epochs < settings.epochs) {
      text += ` (зупинено раніше, бо помилка менша за ${ERROR_THRESHOLD})`;
    }
    setStatus(ui.trainStatus, text, 'success');
    addLog(text, 'success');
    setStatus(ui.recognizeStatus, 'Мережа готова. Введіть інтервали і натисніть «Розпізнати».');
  } catch (error) {
    if (error.isStopped) {
      setStatus(ui.trainStatus, 'Навчання зупинено. Попередня мережа (якщо була) не змінилась.');
      addLog('Навчання зупинено користувачем');
    } else {
      showError(ui.trainStatus, 'Помилка під час навчання: ' + error.message);
    }
  } finally {
    isTraining = false;
    updateButtons();
  }
}

function onSaveModelClick() {
  const fileName = 'heart-rhythm-model.json';
  downloadText(networkToJson(), fileName, 'application/json');
  addLog(`Модель збережено у файл ${fileName}`);
}

async function onModelFileSelected() {
  const file = ui.modelInput.files[0];
  ui.modelInput.value = '';
  if (!file) return;

  try {
    loadNetworkFromJson(await file.text(), file.name);
  } catch (error) {
    showError(ui.trainStatus, `Не вдалося завантажити модель «${file.name}»: ${error.message}`);
    return;
  }

  hideResult();
  updateButtons();
  const text = `Модель завантажено з файлу «${file.name}», можна розпізнавати`;
  setStatus(ui.trainStatus, text, 'success');
  addLog(text, 'success');
}

// ---------- Крок 3: розпізнавання ----------

// Зчитує 4 поля з інтервалами.
// Повертає { intervals, isComplete, errorMessage }. errorMessage - якщо в якомусь полі неправильне значення.
function readIntervals() {
  const intervals = [];
  let isComplete = true;
  let errorMessage = null;

  ui.intervalInputs.forEach((input, index) => {
    const text = input.value.trim().replace(',', '.');
    const value = Number(text);
    const isEmpty = text === '';
    const isValid = !isEmpty && !isNaN(value) && value >= MIN_INTERVAL && value <= MAX_INTERVAL;

    input.classList.toggle('invalid', !isEmpty && !isValid);
    if (isEmpty) {
      isComplete = false;
    } else if (!isValid && errorMessage === null) {
      errorMessage = `Інтервал ${index + 1}: введіть число від ${MIN_INTERVAL} до ${MAX_INTERVAL} с.`;
    }
    intervals.push(value);
  });

  return { intervals, isComplete, errorMessage };
}

// Викликається при кожній зміні полів: перевіряє значення і одразу перемальовує графік
function onIntervalsInput() {
  hideResult();
  const { intervals, isComplete, errorMessage } = readIntervals();

  if (errorMessage) {
    setStatus(ui.recognizeStatus, errorMessage, 'error');
  } else {
    setStatus(ui.recognizeStatus, '');
  }

  if (isComplete && errorMessage === null) {
    chartData = { intervals, result: null };
    drawRhythmChart(ui.chartCanvas, intervals, null);
  } else {
    chartData = null;
    drawEmptyChart(ui.chartCanvas);
  }
  updateButtons();
}

function fillIntervals(intervals) {
  ui.intervalInputs.forEach((input, index) => {
    input.value = intervals[index].toFixed(2);
  });
  onIntervalsInput();
}

function onClearClick() {
  ui.intervalInputs.forEach(input => {
    input.value = '';
  });
  onIntervalsInput();
}

function onRecognizeClick() {
  const { intervals, isComplete, errorMessage } = readIntervals();
  if (errorMessage) {
    showError(ui.recognizeStatus, errorMessage);
    return;
  }
  if (!isComplete) {
    showError(ui.recognizeStatus, 'Заповніть усі 4 інтервали.');
    return;
  }

  const startTime = performance.now();
  const result = recognize(intervals);
  const time = performance.now() - startTime;

  showResult(intervals, result, time);
  chartData = { intervals, result };
  drawRhythmChart(ui.chartCanvas, intervals, result);
  updateButtons();
  setStatus(ui.recognizeStatus, '');

  addLog(`Розпізнано [${intervals.map(x => x.toFixed(2)).join('; ')}]: ${CLASS_TITLES[result.label]}, ` +
    `впевненість ${formatPercent(result.confidence)} (${getConfidenceLevel(result.confidence)}), час ${formatTime(time)}`, 'success');
}

// Показує результат так, щоб його було зрозуміло без знання нейронних мереж:
//   1) висновок словами і впевненість у відсотках та словами;
//   2) шкала "норма - аритмія" з маркером;
//   3) пояснення через самі інтервали: наскільки вони відрізняються;
//   4) у розгорнутому блоці - що саме подали на вхід мережі і що вона повернула.
function showResult(intervals, result, time) {
  ui.resultPlaceholder.hidden = true;
  ui.resultContent.hidden = false;
  ui.resultContent.className = 'result-content ' + result.label;

  const level = getConfidenceLevel(result.confidence);

  // 1) Висновок
  ui.resultLabel.textContent = CLASS_TITLES[result.label];
  ui.resultLabel.className = 'result-label ' + result.label;
  ui.resultConfidence.textContent = `Впевненість мережі: ${formatPercent(result.confidence)} (${level})`;

  let summary = result.label === CLASS_NORMAL
    ? 'Ритм рівномірний: проміжки між ударами серця майже однакові.'
    : 'Ритм нерівномірний: проміжки між ударами серця помітно відрізняються.';
  if (level === 'низька') {
    summary += ' Мережа не впевнена — це випадок на межі норми й аритмії.';
  }
  ui.resultSummary.textContent = summary;

  // 2) Маркер на шкалі: 0% - зовсім норма (лівий край), 100% - зовсім аритмія (правий край)
  ui.scaleMarker.style.left = (result.arrhythmiaShare * 100) + '%';

  // 3) Пояснення через інтервали
  const shortest = Math.min(...intervals);
  const longest = Math.max(...intervals);
  const irregularity = getIrregularity(intervals);
  const reasons = [
    `Найкоротший інтервал — ${shortest.toFixed(2)} с, найдовший — ${longest.toFixed(2)} с, різниця ${(longest - shortest).toFixed(2)} с.`,
    `Це ${Math.round(irregularity * 100)}% від середнього інтервалу (${getMean(intervals).toFixed(2)} с): ${describeIrregularity(irregularity)}.`,
    `Середній пульс — ${Math.round(60 / getMean(intervals))} уд/хв.`
  ];
  ui.resultReasons.innerHTML = '';
  for (const text of reasons) {
    const item = document.createElement('li');
    item.textContent = text;
    ui.resultReasons.appendChild(item);
  }

  // 4) Докладно: як із чисел мережі вийшов висновок
  const sum = result.normal + result.arrhythmia;
  const winner = result.label === CLASS_NORMAL ? result.normal : result.arrhythmia;
  const details = [
    ['Входи мережі (інтервал ÷ середній − 0.5)', result.input.map(x => x.toFixed(2)).join('; ')],
    ['Вихід «норма» (від 0 до 1)', result.normal.toFixed(3)],
    ['Вихід «аритмія» (від 0 до 1)', result.arrhythmia.toFixed(3)],
    ['Відповідь', `більший вихід — «${CLASS_TITLES[result.label].toLowerCase()}»`],
    ['Впевненість = більший вихід ÷ сума', `${winner.toFixed(3)} ÷ ${sum.toFixed(3)} = ${formatPercent(result.confidence)}`],
    ['Висока / середня / низька', '≥ 90% / 70–90% / < 70%']
  ];
  ui.resultDetailsTable.innerHTML = '';
  for (const [name, value] of details) {
    const row = ui.resultDetailsTable.insertRow();
    row.insertCell().textContent = name;
    row.insertCell().textContent = value;
  }

  ui.resultTime.textContent = 'Час розпізнавання: ' + formatTime(time);
}

function hideResult() {
  ui.resultPlaceholder.hidden = false;
  ui.resultContent.hidden = true;
}

async function onSaveChartClick() {
  const format = ui.formatSelect.value;
  const fileName = chartData.result ? `rhythm-${chartData.result.label}` : 'rhythm';
  const blob = await saveCanvas(ui.chartCanvas, format, fileName);
  addLog(`Графік збережено у файл ${fileName}.${format} (${formatBytes(blob.size)})`);
}

// ---------- Вікна з інформацією (i) ----------

// rows - масив пар [назва, значення]
function showInfo(title, rows) {
  ui.infoTitle.textContent = title;
  ui.infoTable.innerHTML = '';
  for (const [name, value] of rows) {
    const row = ui.infoTable.insertRow();
    row.insertCell().textContent = name;
    row.insertCell().textContent = value;
  }
  ui.infoDialog.showModal();
}

function showDataInfo() {
  if (dataset.length === 0) {
    showInfo('Інформація про дані', [['Стан', 'Дані ще не підготовлено']]);
    return;
  }

  const counts = countByClass(dataset);
  const allIntervals = dataset.flatMap(sample => sample.intervals);
  const minInterval = allIntervals.reduce((a, b) => Math.min(a, b));
  const maxInterval = allIntervals.reduce((a, b) => Math.max(a, b));
  const rows = [];

  if (dataSource.type === 'generated') {
    rows.push(['Джерело', 'Згенеровано програмою']);
    rows.push(['Тип даних', dataSource.dataTypeTitle]);
    rows.push(['Час генерації', formatTime(dataSource.time)]);
  } else {
    rows.push(['Джерело', dataSource.name]);
    for (const file of dataSource.files) {
      const format = getExtension(file.path).toUpperCase();
      rows.push([file.path, `${format}, ${formatBytes(file.size)}, прикладів: ${file.count}`]);
    }
    rows.push(['Час завантаження', formatTime(dataSource.time)]);
  }

  rows.push(['Усього прикладів', dataset.length]);
  rows.push(['Норма / аритмія', `${counts.normal} / ${counts.arrhythmia}`]);
  rows.push(['Найкоротший інтервал', minInterval.toFixed(2) + ' с']);
  rows.push(['Найдовший інтервал', maxInterval.toFixed(2) + ' с']);
  showInfo('Інформація про дані', rows);
}

function showNetworkInfo() {
  if (network === null) {
    showInfo('Інформація про мережу', [['Стан', 'Мережу ще не навчено']]);
    return;
  }

  const stats = networkStats;
  const rows = [
    ['Джерело', stats.source],
    ['Бібліотека', 'brain.js 1.6.1 (NeuralNetwork)'],
    ['Структура', `4 входи → ${stats.hiddenNeurons} нейронів → 2 виходи`],
    ['Функція активації', 'sigmoid'],
    ['Швидкість навчання', stats.learningRate]
  ];
  // Для завантаженої з файлу моделі цих даних немає
  if (stats.epochs !== undefined) {
    rows.push(['Виконано епох', `${stats.epochs} з ${stats.maxEpochs}`]);
    rows.push(['Помилка на навчальних даних', stats.error.toFixed(5)]);
    rows.push(['Прикладів навчальних / перевірочних / тестових', `${stats.trainCount} / ${stats.validationCount} / ${stats.testCount}`]);
    if (stats.parallelRuns > 1) {
      rows.push(['Мереж навчено одночасно', stats.parallelRuns]);
      rows.push(['Вибрана мережа', `№${stats.bestRun} (найточніша на перевірочних даних)`]);
      rows.push(['Точність усіх мереж на тестових даних', `${formatPercent(stats.allTestMin)} – ${formatPercent(stats.allTestMax)}`]);
    }
    rows.push(['Точність на перевірочних даних', formatPercent(stats.validationAccuracy)]);
    rows.push(['Точність на тестових даних', formatPercent(stats.testAccuracy)]);
    rows.push(['Час навчання', formatTime(stats.trainingTime)]);
    if (stats.parallelRuns > 1) {
      rows.push(['Середній час однієї мережі в пулі', formatTime(stats.meanRunTime)]);
    }
    rows.push(['Де йшло навчання', stats.thread]);
  }
  showInfo('Інформація про мережу', rows);
}

async function showChartInfo() {
  if (chartData === null) {
    showInfo('Інформація про графік', [['Стан', 'Графік ще не побудовано: введіть 4 інтервали']]);
    return;
  }

  const format = ui.formatSelect.value;
  const blob = await canvasToBlob(ui.chartCanvas, format);
  const intervals = chartData.intervals;
  const duration = intervals.reduce((sum, x) => sum + x, 0);
  const difference = Math.max(...intervals) - Math.min(...intervals);
  const result = chartData.result;

  showInfo('Інформація про графік', [
    ['Розмір зображення', `${ui.chartCanvas.width} × ${ui.chartCanvas.height} px`],
    ['Формат файлу', format.toUpperCase()],
    ['Розмір файлу', formatBytes(blob.size)],
    ['Інтервали', intervals.map(x => x.toFixed(2)).join('; ') + ' с'],
    ['Тривалість 4 інтервалів', duration.toFixed(2) + ' с'],
    ['Середній пульс', Math.round(60 / getMean(intervals)) + ' уд/хв'],
    ['Різниця між найдовшим і найкоротшим інтервалом',
      `${difference.toFixed(2)} с (${Math.round(getIrregularity(intervals) * 100)}% від середнього)`],
    ['Результат', result
      ? `${CLASS_TITLES[result.label]}, впевненість ${formatPercent(result.confidence)}`
      : 'ще не розпізнано']
  ]);
}

// ---------- Події ----------

ui.helpButton.addEventListener('click', () => ui.helpDialog.showModal());
ui.helpCloseButton.addEventListener('click', () => ui.helpDialog.close());
ui.infoCloseButton.addEventListener('click', () => ui.infoDialog.close());

ui.dataInfoButton.addEventListener('click', showDataInfo);
ui.networkInfoButton.addEventListener('click', showNetworkInfo);
ui.chartInfoButton.addEventListener('click', showChartInfo);

ui.generateButton.addEventListener('click', onGenerateClick);

// Кнопки "Вибрати файли" / "Вибрати папку" відкривають сховані стандартні поля вибору файлів
ui.chooseFilesButton.addEventListener('click', () => ui.fileInput.click());
ui.fileInput.addEventListener('change', () => {
  loadDataFiles(ui.fileInput.files, 'Вибрані файли');
  ui.fileInput.value = '';  // щоб можна було вибрати той самий файл ще раз
});

ui.folderButton.addEventListener('click', () => ui.folderInput.click());
ui.folderInput.addEventListener('change', () => {
  const files = ui.folderInput.files;
  if (files.length > 0) {
    const folderName = files[0].webkitRelativePath.split('/')[0];
    loadDataFiles(files, `Папка «${folderName}»`);
  }
  ui.folderInput.value = '';
});

// Перетягування файлів на область завантаження
ui.dropZone.addEventListener('dragover', event => {
  event.preventDefault();
  ui.dropZone.classList.add('dragover');
});
ui.dropZone.addEventListener('dragleave', event => {
  // dragleave спрацьовує і тоді, коли курсор переходить на кнопку всередині області, - це не вихід
  if (!ui.dropZone.contains(event.relatedTarget)) {
    ui.dropZone.classList.remove('dragover');
  }
});
ui.dropZone.addEventListener('drop', event => {
  event.preventDefault();
  ui.dropZone.classList.remove('dragover');
  loadDataFiles(event.dataTransfer.files, 'Перетягнуті файли');
});
// Якщо файл кинули повз область, браузер відкрив би його замість програми - забороняємо це
window.addEventListener('dragover', event => event.preventDefault());
window.addEventListener('drop', event => event.preventDefault());

ui.saveCsvButton.addEventListener('click', () => onSaveDataClick('csv'));
ui.saveJsonButton.addEventListener('click', () => onSaveDataClick('json'));

ui.trainButton.addEventListener('click', onTrainClick);
ui.stopButton.addEventListener('click', stopTraining);
ui.saveModelButton.addEventListener('click', onSaveModelClick);
ui.loadModelButton.addEventListener('click', () => ui.modelInput.click());
ui.modelInput.addEventListener('change', onModelFileSelected);

ui.intervalInputs.forEach(input => {
  input.addEventListener('input', onIntervalsInput);
  // Enter у полі = натиснути "Розпізнати"
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !ui.recognizeButton.disabled) {
      onRecognizeClick();
    }
  });
});
ui.exampleNormalButton.addEventListener('click', () => fillIntervals(generateNormal().intervals));
ui.exampleArrhythmiaButton.addEventListener('click', () => fillIntervals(generateArrhythmia().intervals));
ui.clearButton.addEventListener('click', onClearClick);
ui.recognizeButton.addEventListener('click', onRecognizeClick);
ui.saveChartButton.addEventListener('click', onSaveChartClick);

ui.saveLogButton.addEventListener('click', () => {
  downloadText(logToText(), 'log.txt', 'text/plain');
});
ui.clearLogButton.addEventListener('click', clearLog);

// ---------- Початковий стан ----------

ui.fileModeWarning.hidden = canUseWorker();
// Значення за замовчуванням вибрано за результатами бенчмарку ЛР3 (звіт, розділи 9.5 і 10.3):
//   16 нейронів і швидкість 0.05 - найкраща конфігурація за перевірочними даними (у полях index.html);
//   мереж одночасно = половина логічних ядер (≈ фізичні ядра), але не більше 8: далі час однієї мережі
//   помітно зростає, а точність вибраної мережі майже не змінюється
ui.parallelRunsInput.max = getCoreCount();
ui.parallelRunsInput.placeholder = `1–${getCoreCount()}`;
ui.parallelRunsInput.value = Math.max(1, Math.min(8, Math.floor(getCoreCount() / 2)));
ui.parallelRunsHint.textContent = canUseWorker()
  ? `Процесор має ${getCoreCount()} потоків: до ${getCoreCount()} мереж навчаються одночасно, з них береться найточніша.`
  : 'Без сервера (start.bat) навчається лише одна мережа в основному потоці.';
ui.parallelRunsInput.disabled = !canUseWorker();
drawEmptyChart(ui.chartCanvas);
renderDataTable();
updateButtons();
setStatus(ui.trainStatus, 'Спочатку підготуйте дані (крок 1).');
setStatus(ui.recognizeStatus, 'Спочатку навчіть мережу (крок 2). Графік будується і без неї.');
addLog(canUseWorker()
  ? 'Програму запущено'
  : 'Програму відкрито як файл: навчання буде в основному потоці, без Web Worker');
