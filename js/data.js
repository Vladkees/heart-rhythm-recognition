// Генерація навчальних даних і читання/запис файлів CSV та JSON.
//
// Один приклад - це 4 інтервали між ударами серця (в секундах) і клас:
//   { intervals: [0.81, 0.80, 0.83, 0.82], label: 'normal' }

const CLASS_NORMAL = 'normal';
const CLASS_ARRHYTHMIA = 'arrhythmia';

// Як називати класи в інтерфейсі
const CLASS_TITLES = {
  normal: 'Норма',
  arrhythmia: 'Аритмія'
};

// Допустимі значення одного інтервалу: 0.25 с (240 уд/хв) ... 2 с (30 уд/хв)
const MIN_INTERVAL = 0.25;
const MAX_INTERVAL = 2;

// Два типи даних, які вміє генерувати програма:
//   clean - чіткі: норма майже рівна (±3%), аритмія дуже нерівна (різниця від 20%)
//   noisy - з шумом: норма коливається сильніше (±7%), аритмія буває ледь помітною (від 12%)
// У noisy класи частково перекриваються, тому мережі складніше.
const DATA_TYPES = {
  clean: { title: 'Чіткі', normalSpread: 0.03, arrhythmiaSpread: 0.4, minArrhythmiaIrregularity: 0.2 },
  noisy: { title: 'З шумом', normalSpread: 0.07, arrhythmiaSpread: 0.3, minArrhythmiaIrregularity: 0.12 }
};

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function getMean(values) {
  return values.reduce((sum, x) => sum + x, 0) / values.length;
}

// Наскільки нерівномірний ритм: (найдовший інтервал - найкоротший) / середній.
// Для ідеально рівного ритму це 0, а 0.48 означає, що інтервали відрізняються на 48% від середнього.
// Мережа цю формулу не використовує (вона вчиться сама), вона потрібна лише для пояснення результату людині.
function getIrregularity(intervals) {
  return (Math.max(...intervals) - Math.min(...intervals)) / getMean(intervals);
}

// Нерівномірність словами. Межі 10% і 20% узгоджені з генерацією даних (див. DATA_TYPES вище):
// у нормі інтервали відрізняються не більше ніж на 6% (чіткі) або 14% (з шумом),
// при аритмії - щонайменше на 20% (чіткі) або 12% (з шумом).
function describeIrregularity(irregularity) {
  if (irregularity < 0.1) return 'інтервали майже однакові, як у нормальному ритмі';
  if (irregularity < 0.2) return 'інтервали помітно відрізняються — це випадок на межі норми й аритмії';
  return 'інтервали сильно відрізняються, як при аритмії';
}

// 4 інтервали навколо base, кожен відхиляється випадково не більше ніж на spread (частка від base)
function makeIntervals(base, spread) {
  const intervals = [];
  for (let i = 0; i < 4; i++) {
    intervals.push(round2(base * (1 + randomBetween(-spread, spread))));
  }
  return intervals;
}

// Нормальний ритм: пульс 60-100 уд/хв, тобто базовий інтервал 0.6-1 с
function generateNormal(dataType = DATA_TYPES.clean) {
  const base = randomBetween(0.6, 1.0);
  return { intervals: makeIntervals(base, dataType.normalSpread), label: CLASS_NORMAL };
}

// Аритмія: генеруємо інтервали, поки ритм не стане достатньо нерівним
function generateArrhythmia(dataType = DATA_TYPES.clean) {
  const base = randomBetween(0.55, 1.1);
  let intervals;
  do {
    intervals = makeIntervals(base, dataType.arrhythmiaSpread);
  } while (getIrregularity(intervals) < dataType.minArrhythmiaIrregularity);
  return { intervals, label: CLASS_ARRHYTHMIA };
}

// countPerClass прикладів норми і стільки ж аритмії, у випадковому порядку
function generateDataset(countPerClass, dataType) {
  const dataset = [];
  for (let i = 0; i < countPerClass; i++) {
    dataset.push(generateNormal(dataType));
    dataset.push(generateArrhythmia(dataType));
  }
  return shuffle(dataset);
}

// Перемішування масиву (алгоритм Фішера-Єйтса). Повертає новий масив.
function shuffle(array) {
  const result = array.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function countByClass(dataset) {
  let normal = 0;
  let arrhythmia = 0;
  for (const sample of dataset) {
    if (sample.label === CLASS_NORMAL) {
      normal++;
    } else {
      arrhythmia++;
    }
  }
  return { normal, arrhythmia };
}

// ---------- Запис у файл ----------

// CSV: перший рядок - заголовок, далі "r1,r2,r3,r4,class"
function datasetToCsv(dataset) {
  const lines = ['r1,r2,r3,r4,class'];
  for (const sample of dataset) {
    lines.push(sample.intervals.join(',') + ',' + sample.label);
  }
  return lines.join('\n');
}

// JSON: масив об'єктів { intervals, label }, кожен приклад в окремому рядку
function datasetToJson(dataset) {
  const lines = dataset.map(sample => '  ' + JSON.stringify(sample));
  return '[\n' + lines.join(',\n') + '\n]';
}

// ---------- Читання з файлу ----------

function getExtension(fileName) {
  return fileName.split('.').pop().toLowerCase();
}

function isSupportedFile(fileName) {
  return ['csv', 'json'].includes(getExtension(fileName));
}

// Клас у файлі можна писати англійською або українською
function parseLabel(text) {
  const value = String(text).trim().toLowerCase();
  if (value === 'normal' || value === 'норма') return CLASS_NORMAL;
  if (value === 'arrhythmia' || value === 'аритмія') return CLASS_ARRHYTHMIA;
  return null;
}

// Перевіряє один приклад. where - де він у файлі (для тексту помилки)
function checkSample(intervals, labelText, where) {
  if (intervals.length !== 4) {
    throw new Error(`${where}: має бути 4 інтервали, а знайдено ${intervals.length}.`);
  }
  const hasBadInterval = intervals.some(x => typeof x !== 'number' || isNaN(x) || x < MIN_INTERVAL || x > MAX_INTERVAL);
  if (hasBadInterval) {
    throw new Error(`${where}: інтервали мають бути числами від ${MIN_INTERVAL} до ${MAX_INTERVAL} с.`);
  }
  const label = parseLabel(labelText);
  if (label === null) {
    throw new Error(`${where}: невідомий клас «${labelText}». Має бути normal або arrhythmia.`);
  }
  return { intervals, label };
}

function parseCsv(text) {
  const lines = text.split(/\r?\n/);
  const dataset = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === '') continue;

    // Excel з українськими налаштуваннями зберігає CSV через ";" і з десятковою комою
    const separator = line.includes(';') ? ';' : ',';
    const parts = line.split(separator).map(part => part.trim().replace(',', '.'));

    // Перший рядок може бути заголовком (r1,r2,r3,r4,class) - пропускаємо його
    if (i === 0 && isNaN(parseFloat(parts[0]))) continue;

    const where = `рядок ${i + 1}`;
    if (parts.length !== 5) {
      throw new Error(`${where}: має бути 5 значень (4 інтервали і клас), а знайдено ${parts.length}.`);
    }
    dataset.push(checkSample(parts.slice(0, 4).map(Number), parts[4], where));
  }
  return dataset;
}

function parseJson(text) {
  let items;
  try {
    items = JSON.parse(text);
  } catch (error) {
    throw new Error('файл не є коректним JSON.');
  }
  if (!Array.isArray(items)) {
    throw new Error('у JSON має бути масив прикладів [{ "intervals": [...], "label": "..." }].');
  }

  return items.map((item, index) => {
    const where = `приклад ${index + 1}`;
    if (item === null || !Array.isArray(item.intervals)) {
      throw new Error(`${where}: немає масиву intervals.`);
    }
    return checkSample(item.intervals, item.label, where);
  });
}

// Вибирає потрібний парсер за розширенням файлу
function parseDataFile(fileName, text) {
  const extension = getExtension(fileName);
  if (extension === 'csv') return parseCsv(text);
  if (extension === 'json') return parseJson(text);
  throw new Error('непідтримуваний формат файлу.');
}
