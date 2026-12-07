// Нейронна мережа (бібліотека brain.js): навчання і розпізнавання.
//
// АЛГОРИТМ ЗАГАЛОМ
//   1. Кожен приклад (4 інтервали) перетворюємо у 4 входи мережі: ділимо на середній інтервал
//      і віднімаємо 0.5 (функція toNetworkInput). Так мережа бачить не пульс, а нерівномірність.
//   2. Клас перетворюємо у 2 виходи: норма -> { normal: 1, arrhythmia: 0 },
//      аритмія -> { normal: 0, arrhythmia: 1 } (функція toTrainingSample).
//   3. Перемішуємо дані і ділимо: 70% навчальні, 10% перевірочні, 20% тестові (splitDataset).
//   4. Навчаємо мережу 4 -> N -> 2 методом зворотного поширення помилки (backpropagation).
//      Навчання йде в окремих потоках - пулі Web Worker'ів (worker-pool.js, train-worker.js):
//      кілька мереж з різними початковими вагами одночасно, найкраща вибирається за перевірочними даними.
//      Зупиняємось, коли пройшли всі епохи або помилка стала меншою за ERROR_THRESHOLD.
//   5. Перевіряємо мережу на 20% прикладів, яких вона не бачила, - це точність (getAccuracy).
//   6. Розпізнавання: ті самі входи -> мережа -> 2 виходи -> більший вихід і є відповіддю (recognize).

// Якщо середня помилка на навчальних даних стане меншою, навчання зупиниться раніше
const ERROR_THRESHOLD = 0.005;

let network = null;       // мережа, якою розпізнаємо (null, поки не навчили або не завантажили)
let networkStats = null;  // дані про мережу для вікна (i)


// ---------- Крок 1-2: підготовка даних для мережі ----------

// Для розпізнавання аритмії важливий не сам пульс, а те, наскільки інтервали відрізняються між собою.
// Тому ділимо кожен інтервал на середній інтервал цієї ж послідовності і віднімаємо 0.5:
//   [0.80, 0.82, 0.79, 0.81] -> середній 0.805 -> [0.49, 0.52, 0.48, 0.51]  (норма: всі близько 0.5)
//   [0.78, 1.05, 0.64, 0.93] -> середній 0.85  -> [0.42, 0.74, 0.25, 0.59]  (аритмія: розкид)
// Віднімаємо 0.5, щоб входи були приблизно в межах від 0 до 1, - з такими числами мережа вчиться найкраще.
// (Перший варіант - просто ділити на 2 с - не підійшов: мережа не навчалась, точність була близько 50%.)
function toNetworkInput(intervals) {
  const mean = getMean(intervals);
  return intervals.map(x => x / mean - 0.5);
}

// Приклад у форматі, який розуміє brain.js: { input: [4 числа], output: { normal, arrhythmia } }
// Правильний клас - 1, інший - 0 (так зване one-hot кодування)
function toTrainingSample(sample) {
  return {
    input: toNetworkInput(sample.intervals),
    output: {
      normal: sample.label === CLASS_NORMAL ? 1 : 0,
      arrhythmia: sample.label === CLASS_ARRHYTHMIA ? 1 : 0
    }
  };
}

// ---------- Крок 3: поділ на навчальні, перевірочні і тестові дані ----------

// 70% - для навчання, 10% - перевірочні (за ними вибираємо найкращу з кількох мереж),
// 20% - тестові: їх мережа не бачить ні під час навчання, ні під час вибору, тому точність на них чесна.
// (У ЛР2 було 80/20; перевірочні дані додано в ЛР3 разом з паралельним навчанням кількох мереж.)
function splitDataset(dataset) {
  return splitSamples(dataset);   // bench-core.js
}

// ---------- Крок 4: навчання ----------

// Web Worker не запуститься, якщо сторінку відкрито просто як файл (адреса file://),
// браузер це забороняє. Тому програму треба запускати через start.bat (локальний сервер).
function canUseWorker() {
  return window.Worker !== undefined && location.protocol !== 'file:';
}

let trainPool = null;   // пул Worker'ів, у якому зараз іде навчання (щоб кнопка "Зупинити" могла його зупинити)

// Головна функція навчання.
//   dataset    - усі приклади { intervals, label }
//   settings   - { hiddenNeurons, epochs, learningRate, parallelRuns } з полів інтерфейсу
//   onProgress - функція ({ epoch, error, finishedRuns, runCount }), яку викликаємо після епох (progress bar)
// Повертає статистику навчання (вона ж показується у вікні (i)).
//
// ПАРАЛЕЛЬНІСТЬ (ЛР3). Результат навчання залежить від випадкових початкових ваг: у ЛР2 точність
// між запусками коливалась від 96.7 до 100%. Тому навчаємо одночасно parallelRuns мереж у різних
// Worker'ах (кожна зі своїми початковими вагами) і беремо ту, що найточніша на перевірочних даних.
// На багатоядерному процесорі це займає майже стільки ж часу, скільки одне навчання.
async function trainNetwork(dataset, settings, onProgress) {
  const { train, validation, test } = splitDataset(dataset);
  const trainingData = train.map(toTrainingSample);

  // До налаштувань з інтерфейсу додаємо поріг помилки для ранньої зупинки
  const fullSettings = {
    hiddenNeurons: settings.hiddenNeurons,
    epochs: settings.epochs,
    learningRate: settings.learningRate,
    errorThreshold: ERROR_THRESHOLD
  };
  const useWorker = canUseWorker();
  const runCount = useWorker ? settings.parallelRuns : 1;

  const startTime = performance.now();
  let results;
  if (useWorker) {
    results = await trainInPool(trainingData, fullSettings, runCount, onProgress);
  } else {
    results = [await trainInMainThread(trainingData, fullSettings, onProgress)];
  }
  const trainingTime = performance.now() - startTime;

  // Worker повертає мережу у вигляді JSON (між потоками можна передавати лише дані, не об'єкти з методами),
  // тому тут відновлюємо з нього робочі мережі і вибираємо найкращу за перевірочними даними
  const runs = results.map((result, index) => {
    const net = new brain.NeuralNetwork().fromJSON(result.network);
    return {
      index: index + 1,
      net,
      epochs: result.epochs,
      error: result.error,
      trainTimeMs: result.trainTimeMs,
      validationAccuracy: getAccuracy(validation, net),
      testAccuracy: getAccuracy(test, net)
    };
  });
  const best = chooseBestRun(runs);
  network = best.net;

  const testAccuracies = runs.map(run => run.testAccuracy);
  networkStats = {
    source: 'Навчена в програмі',
    hiddenNeurons: settings.hiddenNeurons,
    learningRate: settings.learningRate,
    epochs: best.epochs,
    maxEpochs: settings.epochs,
    error: best.error,
    trainingTime,
    thread: useWorker
      ? `пул Web Worker'ів, мереж одночасно: ${runCount}`
      : 'основний потік',
    parallelRuns: runCount,
    bestRun: best.index,
    trainCount: train.length,
    validationCount: validation.length,
    testCount: test.length,
    validationAccuracy: best.validationAccuracy,
    testAccuracy: best.testAccuracy,                  // крок 5
    allTestMin: Math.min(...testAccuracies),
    allTestMax: Math.max(...testAccuracies),
    // Середній час однієї мережі в пулі. Суму часу всіх мереж як "послідовний час" не показуємо:
    // у пулі мережі ділять ядра і кожна вчиться повільніше, ніж сама, тож сума завищила б виграш
    // (звіт ЛР3, розділи 10.1 і 10.3)
    meanRunTime: runs.reduce((sum, run) => sum + (run.trainTimeMs || 0), 0) / runs.length
  };
  return networkStats;
}

// Найкраща мережа - з найбільшою точністю на перевірочних даних, при рівній точності - з меншою помилкою
function chooseBestRun(runs) {
  return runs.reduce((best, run) => {
    if (run.validationAccuracy > best.validationAccuracy) return run;
    if (run.validationAccuracy === best.validationAccuracy && run.error < best.error) return run;
    return best;
  });
}

// Навчання runCount мереж одночасно в пулі Worker'ів (worker-pool.js).
// Progress bar показує середню епоху по всіх мережах: так він реагує на кожну пройдену епоху.
async function trainInPool(trainingData, settings, runCount, onProgress) {
  const pool = new WorkerPool('js/train-worker.js', runCount);
  trainPool = pool;
  const epochs = new Array(runCount).fill(0);
  const errors = new Array(runCount).fill(1);
  let finishedRuns = 0;

  const report = () => onProgress({
    epoch: epochs.reduce((sum, e) => sum + e, 0) / runCount,
    error: Math.min(...errors),
    finishedRuns,
    runCount
  });

  try {
    await pool.start();
    const jobs = [];
    for (let i = 0; i < runCount; i++) {
      jobs.push(pool.run({ op: 'train', trainingData, settings }, message => {
        epochs[i] = message.epoch;
        errors[i] = message.error;
        report();
      }).then(result => {
        // Мережа могла зупинитись раніше через малу помилку - для прогресу вважаємо її повністю навченою
        epochs[i] = settings.epochs;
        errors[i] = result.error;
        finishedRuns++;
        report();
        return result;
      }));
    }
    return await Promise.all(jobs);
  } finally {
    pool.terminate();
    if (trainPool === pool) trainPool = null;
  }
}

// Запасний варіант без Worker: trainAsync навчає частинами і між ними дає браузеру оновити сторінку
async function trainInMainThread(trainingData, settings, onProgress) {
  const net = new brain.NeuralNetwork({ hiddenLayers: [settings.hiddenNeurons] });
  const startTime = performance.now();
  const result = await net.trainAsync(trainingData, {
    iterations: settings.epochs,
    learningRate: settings.learningRate,
    errorThresh: settings.errorThreshold,
    callback: state => onProgress({ epoch: state.iterations, error: state.error, finishedRuns: 0, runCount: 1 }),
    callbackPeriod: 1
  });
  return { network: net.toJSON(), epochs: result.iterations, error: result.error, trainTimeMs: performance.now() - startTime };
}

// Кнопка "Зупинити": Worker'и можна просто "вбити" (terminate), попередня мережа при цьому не змінюється.
// Незавершені задачі пулу відхиляються з помилкою isStopped.
function stopTraining() {
  if (trainPool === null) return;
  trainPool.terminate();
  trainPool = null;
}

// ---------- Крок 5: перевірка точності ----------

// Частка прикладів, які мережа net розпізнала правильно (від 0 до 1)
function getAccuracy(samples, net = network) {
  if (samples.length === 0) return 0;
  let correct = 0;
  for (const sample of samples) {
    if (recognize(sample.intervals, net).label === sample.label) {
      correct++;
    }
  }
  return correct / samples.length;
}

// ---------- Крок 6: розпізнавання ----------

// Мережа має 2 виходи, кожен від 0 до 1: "наскільки схоже на норму" і "наскільки схоже на аритмію".
// Вони рахуються незалежно, тому в сумі не обов'язково дають 1 (наприклад, 0.18 і 0.68).
// Такі числа користувачу незрозумілі, тому рахуємо впевненість - яку частку від суми становить
// більший вихід: 0.68 / (0.18 + 0.68) = 0.79, тобто "Аритмія, впевненість 79%".
//
// Повертає {
//   label        - відповідь: 'normal' або 'arrhythmia'
//   confidence   - впевненість у відповіді, від 0.5 до 1
//   arrhythmiaShare - частка аритмії від 0 до 1 (для шкали "норма - аритмія")
//   normal, arrhythmia - "сирі" виходи мережі
//   input        - що саме подали на вхід мережі
// }
function recognize(intervals, net = network) {
  const input = toNetworkInput(intervals);
  const output = net.run(input);

  // Відповідь - клас з більшим виходом
  let label = CLASS_NORMAL;
  if (output.arrhythmia > output.normal) {
    label = CLASS_ARRHYTHMIA;
  }

  // Частка аритмії від суми виходів: 0 - точно норма, 1 - точно аритмія.
  // sum може бути 0 лише теоретично, тоді вважаємо, що мережа не може вирішити (50 на 50)
  const sum = output.normal + output.arrhythmia;
  const arrhythmiaShare = sum > 0 ? output.arrhythmia / sum : 0.5;

  // Впевненість - частка того класу, який вибрала мережа (тобто більша з двох часток)
  const confidence = Math.max(arrhythmiaShare, 1 - arrhythmiaShare);

  return {
    label,
    confidence,
    arrhythmiaShare,
    normal: output.normal,
    arrhythmia: output.arrhythmia,
    input
  };
}

// Впевненість словами, щоб її було легко зрозуміти без чисел
function getConfidenceLevel(confidence) {
  if (confidence >= 0.9) return 'висока';
  if (confidence >= 0.7) return 'середня';
  return 'низька';
}

// ---------- Збереження і завантаження моделі ----------

function networkToJson() {
  return JSON.stringify(network.toJSON());
}

// Перевіряємо, що у файлі саме наша мережа: 4 входи і виходи normal / arrhythmia
function loadNetworkFromJson(text, fileName) {
  let json;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new Error('файл не є коректним JSON.');
  }

  const isOurNetwork = json !== null
    && Array.isArray(json.sizes) && json.sizes[0] === 4
    && Array.isArray(json.layers)
    && 'normal' in json.layers[json.layers.length - 1]
    && 'arrhythmia' in json.layers[json.layers.length - 1];
  if (!isOurNetwork) {
    throw new Error('це не модель цієї програми (потрібно 4 входи і виходи normal / arrhythmia).');
  }

  network = new brain.NeuralNetwork().fromJSON(json);
  networkStats = {
    source: `Завантажена з файлу «${fileName}»`,
    hiddenNeurons: json.sizes.slice(1, -1).join(', '),
    learningRate: json.trainOpts ? json.trainOpts.learningRate : '—'
  };
  return networkStats;
}
