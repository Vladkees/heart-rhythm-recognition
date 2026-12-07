// Спільні функції для сторінки і для Web Worker'ів (підключається і через <script>, і через importScripts).
// Тут немає звертань до сторінки (document, кнопок), тому файл працює в будь-якому потоці.
//
// Що тут є:
//   createSeededRandom  - генератор випадкових чисел з seed, щоб кожен запуск бенчмарку можна було повторити
//   splitSamples        - поділ даних на навчальні / перевірочні / тестові (70 / 10 / 20 %)
//   packSamples         - упаковка прикладів у Float32Array для швидкої передачі між потоками
//   evaluateNetwork     - точність і матриця помилок мережі на наборі прикладів
//   getStats            - мінімум, максимум, середнє, медіана і стандартне відхилення
//   flattenWeights      - ваги мережі одним масивом (для паралельного навчання однієї мережі)

// Частки поділу даних: решта (20 %) - тестові приклади, яких мережа не бачить ні під час навчання, ні під час вибору
const TRAIN_SHARE = 0.7;
const VALIDATION_SHARE = 0.1;

// Поріг помилки, при якому програма зупиняє навчання раніше (як у ЛР2)
const DEFAULT_ERROR_THRESHOLD = 0.005;
// brain.js не приймає поріг 0, тому "навчати всі епохи без ранньої зупинки" = дуже малий поріг
const NO_EARLY_STOP = 1e-9;

// ---------- Відтворювані випадкові числа ----------

// Генератор mulberry32: з однаковим seed завжди дає однакову послідовність чисел від 0 до 1.
// У Worker'і ним тимчасово підміняється Math.random, тоді генерація даних, перемішування
// і початкові ваги brain.js стають відтворюваними.
function createSeededRandom(seed) {
  let state = seed >>> 0;
  return function random() {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- Підготовка даних ----------

// Перемішує копію масиву (Фішер-Єйтс) і ділить: 70 % навчальні, 10 % перевірочні, 20 % тестові.
// random - функція випадкових чисел (за замовчуванням Math.random)
function splitSamples(samples, random = Math.random) {
  const shuffled = samples.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const trainCount = Math.round(shuffled.length * TRAIN_SHARE);
  const validationCount = Math.round(shuffled.length * VALIDATION_SHARE);
  return {
    train: shuffled.slice(0, trainCount),
    validation: shuffled.slice(trainCount, trainCount + validationCount),
    test: shuffled.slice(trainCount + validationCount)
  };
}

// Приклади -> Float32Array по 5 чисел на приклад: 4 інтервали і клас (0 - норма, 1 - аритмія).
// Такий масив копіюється між потоками одним блоком пам'яті, це набагато швидше, ніж масив об'єктів.
function packSamples(samples) {
  const packed = new Float32Array(samples.length * 5);
  samples.forEach((sample, i) => {
    packed.set(sample.intervals, i * 5);
    packed[i * 5 + 4] = sample.label === 'arrhythmia' ? 1 : 0;
  });
  return packed;
}

function unpackSamples(packed) {
  const samples = [];
  for (let i = 0; i < packed.length; i += 5) {
    samples.push({
      // Float32 зберігає 0.81 як 0.8100000023841858, тому повертаємо 2 знаки, як у файлах
      intervals: [packed[i], packed[i + 1], packed[i + 2], packed[i + 3]].map(x => Math.round(x * 100) / 100),
      label: packed[i + 4] === 1 ? 'arrhythmia' : 'normal'
    });
  }
  return samples;
}

// Входи мережі - так само, як у network.js: інтервал / середній інтервал - 0.5
function intervalsToInput(intervals) {
  const mean = (intervals[0] + intervals[1] + intervals[2] + intervals[3]) / 4;
  return [intervals[0] / mean - 0.5, intervals[1] / mean - 0.5, intervals[2] / mean - 0.5, intervals[3] / mean - 0.5];
}

// Приклад у форматі brain.js. Виходи масивом [норма, аритмія] (у network.js - об'єктом, результат той самий)
function sampleToTrainingItem(sample) {
  const isArrhythmia = sample.label === 'arrhythmia';
  return { input: intervalsToInput(sample.intervals), output: [isArrhythmia ? 0 : 1, isArrhythmia ? 1 : 0] };
}

// ---------- Оцінка мережі ----------

// Точність і матриця помилок. "Позитивний" клас - аритмія.
//   tp - аритмію розпізнано як аритмію, tn - норму як норму,
//   fp - норму прийнято за аритмію,     fn - аритмію пропущено
function evaluateNetwork(net, samples) {
  let tp = 0, tn = 0, fp = 0, fn = 0;
  for (const sample of samples) {
    const output = net.run(intervalsToInput(sample.intervals));
    // Виходи можуть бути масивом [норма, аритмія] або об'єктом { normal, arrhythmia }
    const normal = output.normal !== undefined ? output.normal : output[0];
    const arrhythmia = output.arrhythmia !== undefined ? output.arrhythmia : output[1];
    const predictedArrhythmia = arrhythmia > normal;
    const isArrhythmia = sample.label === 'arrhythmia';
    if (predictedArrhythmia && isArrhythmia) tp++;
    else if (!predictedArrhythmia && !isArrhythmia) tn++;
    else if (predictedArrhythmia) fp++;
    else fn++;
  }
  const total = samples.length;
  return {
    accuracy: total > 0 ? (tp + tn) / total : 0,
    sensitivity: tp + fn > 0 ? tp / (tp + fn) : 0,   // яку частку аритмій знайдено
    specificity: tn + fp > 0 ? tn / (tn + fp) : 0,   // яку частку норм не сплутано з аритмією
    tp, tn, fp, fn, total
  };
}

// ---------- Статистика повторних запусків ----------

function getStats(values) {
  const list = values.filter(v => typeof v === 'number' && !isNaN(v));
  if (list.length === 0) {
    return { count: 0, min: NaN, max: NaN, mean: NaN, median: NaN, std: NaN };
  }
  const sorted = list.slice().sort((a, b) => a - b);
  const mean = list.reduce((sum, v) => sum + v, 0) / list.length;
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  // Вибіркове стандартне відхилення (ділимо на n - 1)
  const variance = list.length > 1
    ? list.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (list.length - 1)
    : 0;
  return { count: list.length, min: sorted[0], max: sorted[sorted.length - 1], mean, median, std: Math.sqrt(variance) };
}

// Лінійна регресія y = a + b*x і коефіцієнт детермінації R² (наскільки залежність лінійна)
function linearFit(points) {
  const n = points.length;
  const meanX = points.reduce((s, p) => s + p.x, 0) / n;
  const meanY = points.reduce((s, p) => s + p.y, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (const p of points) {
    sxy += (p.x - meanX) * (p.y - meanY);
    sxx += (p.x - meanX) ** 2;
    syy += (p.y - meanY) ** 2;
  }
  const slope = sxx > 0 ? sxy / sxx : 0;
  const intercept = meanY - slope * meanX;
  const r2 = sxx > 0 && syy > 0 ? (sxy * sxy) / (sxx * syy) : 1;
  return { slope, intercept, r2 };
}

// ---------- Ваги мережі одним масивом ----------

// brain.js зберігає ваги як weights[шар][нейрон][вхід] і зсуви як biases[шар][нейрон].
// Для паралельного навчання однієї мережі ваги збираються в один Float64Array і назад.
function flattenWeights(net) {
  let size = 0;
  for (let layer = 1; layer <= net.outputLayer; layer++) {
    size += net.sizes[layer] * (net.sizes[layer - 1] + 1);
  }
  const flat = new Float64Array(size);
  let k = 0;
  for (let layer = 1; layer <= net.outputLayer; layer++) {
    for (let node = 0; node < net.sizes[layer]; node++) {
      const weights = net.weights[layer][node];
      for (let i = 0; i < weights.length; i++) flat[k++] = weights[i];
      flat[k++] = net.biases[layer][node];
    }
  }
  return flat;
}

function setFlatWeights(net, flat) {
  let k = 0;
  for (let layer = 1; layer <= net.outputLayer; layer++) {
    for (let node = 0; node < net.sizes[layer]; node++) {
      const weights = net.weights[layer][node];
      for (let i = 0; i < weights.length; i++) weights[i] = flat[k++];
      net.biases[layer][node] = flat[k++];
    }
  }
}

// Мережа з готових ваг (без навчання): потрібна, щоб перевірити точність після паралельного навчання
function networkFromFlatWeights(flat, hiddenNeurons) {
  const net = new brain.NeuralNetwork({ hiddenLayers: [hiddenNeurons] });
  net.sizes = [4, hiddenNeurons, 2];
  net.initialize();
  setFlatWeights(net, flat);
  return net;
}
