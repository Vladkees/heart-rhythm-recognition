// Worker для бенчмарку. Усі виміри часу робляться тут, усередині потоку, функцією performance.now(),
// тому на них не впливає те, що в цей час робить сторінка (малювання, progress bar, журнал).
//
// Операції (поле op):
//   trainEval  - згенерувати або взяти дані, поділити 70/10/20, навчити мережу і виміряти час,
//                точність у контрольних точках (епохах) і в кінці
//   fileBench  - прочитати файл CSV/JSON, розібрати, підготувати входи, виміряти час однієї епохи
//                і розпізнавання (для експерименту "розмір файлу")
//   shardInit  - отримати свою частину навчальних даних (паралельне навчання ОДНІЄЇ мережі)
//   shardEpoch - отримати спільні ваги, пройти одну епоху на своїй частині, повернути нові ваги

importScripts('../lib/brain.min.js', 'data.js', 'bench-core.js');

const PROGRESS_INTERVAL_MS = 16;
const nativeRandom = Math.random;

self.onmessage = async event => {
  const message = event.data;
  try {
    let result;
    if (message.op === 'trainEval') result = trainEval(message);
    else if (message.op === 'fileBench') result = await fileBench(message);
    else if (message.op === 'shardInit') result = shardInit(message);
    else if (message.op === 'shardEpoch') result = shardEpoch(message);
    else throw new Error('невідома операція ' + message.op);
    // Масиви ваг передаються без копіювання (transfer): потік просто віддає свою пам'ять сторінці
    const transfer = result.transfer || [];
    delete result.transfer;
    self.postMessage({ type: 'done', id: message.id, result }, transfer);
  } catch (error) {
    self.postMessage({ type: 'error', id: message.id, message: error.message });
  } finally {
    Math.random = nativeRandom;
  }
};

// ---------- trainEval ----------
//
// task: {
//   dataType, perClass   - згенерувати дані (clean / noisy, прикладів кожного класу)   або
//   samples              - готові приклади (Float32Array з packSamples), напр. з папки assets
//   dataSeed             - seed для генерації і поділу даних (однаковий -> ті самі дані й поділ)
//   initSeed             - seed для початкових ваг мережі
//   hidden, learningRate, epochs, errorThresh
//   checkpoints          - епохи, на яких записати точність (крива навчання)
//   convergeThresh       - поріг помилки, на якому зафіксувати "збіжність" (за замовчуванням 0.005)
//   returnNetwork        - повернути навчену мережу (JSON)
// }
function trainEval(task) {
  // 1. Дані і поділ - відтворювано за dataSeed
  const prepStart = performance.now();
  const dataRandom = createSeededRandom(task.dataSeed);
  Math.random = dataRandom;
  const samples = task.samples
    ? unpackSamples(task.samples)
    : generateDataset(task.perClass, DATA_TYPES[task.dataType]);
  const { train, validation, test } = splitSamples(samples, dataRandom);
  const trainingData = train.map(sampleToTrainingItem);
  const prepTimeMs = performance.now() - prepStart;

  // 2. Початкові ваги - відтворювано за initSeed (brain.js бере їх з Math.random)
  Math.random = createSeededRandom(task.initSeed);
  const net = new brain.NeuralNetwork({ hiddenLayers: [task.hidden] });

  const checkpoints = new Set(task.checkpoints || []);
  const convergeThresh = task.convergeThresh || DEFAULT_ERROR_THRESHOLD;
  const curve = [];
  let converged = null;
  let evalTimeMs = 0;            // час перевірок у контрольних точках - віднімається від часу навчання
  let firstEpochMs = null;       // скільки тривала підготовка brain.js + перша епоха
  let lastProgressTime = 0;

  const startTime = performance.now();
  const status = net.train(trainingData, {
    iterations: task.epochs,
    learningRate: task.learningRate,
    errorThresh: task.errorThresh,
    callbackPeriod: 1,
    callback: state => {
      const now = performance.now();
      const elapsed = now - startTime - evalTimeMs;
      if (state.iterations === 1) firstEpochMs = elapsed;

      if (converged === null && state.error <= convergeThresh) {
        converged = { epoch: state.iterations, timeMs: elapsed };
        converged.validation = evaluateNetwork(net, validation).accuracy;
        converged.test = evaluateNetwork(net, test).accuracy;
      }
      if (checkpoints.has(state.iterations)) {
        curve.push({
          epoch: state.iterations,
          error: state.error,
          timeMs: elapsed,
          validation: evaluateNetwork(net, validation).accuracy,
          test: evaluateNetwork(net, test).accuracy
        });
      }
      if (now - lastProgressTime >= PROGRESS_INTERVAL_MS || state.iterations === task.epochs) {
        lastProgressTime = now;
        self.postMessage({ type: 'progress', id: task.id, epoch: state.iterations, error: state.error });
      }
      evalTimeMs += performance.now() - now;
    }
  });
  const trainTimeMs = performance.now() - startTime - evalTimeMs;
  Math.random = nativeRandom;

  const testEval = evaluateNetwork(net, test);
  return {
    epochs: status.iterations,
    error: status.error,
    trainTimeMs,
    prepTimeMs,
    firstEpochMs,
    // середній час однієї епохи без першої (у першій - підготовка даних brain.js і "розігрів" JIT)
    epochTimeMs: status.iterations > 1 ? (trainTimeMs - firstEpochMs) / (status.iterations - 1) : trainTimeMs,
    trainAccuracy: evaluateNetwork(net, train).accuracy,
    validationAccuracy: evaluateNetwork(net, validation).accuracy,
    testAccuracy: testEval.accuracy,
    confusion: { tp: testEval.tp, tn: testEval.tn, fp: testEval.fp, fn: testEval.fn },
    sensitivity: testEval.sensitivity,
    specificity: testEval.specificity,
    curve,
    converged,
    counts: { train: train.length, validation: validation.length, test: test.length },
    network: task.returnNetwork ? net.toJSON() : undefined
  };
}

// ---------- fileBench ----------
//
// task: { url або file, name, epochs, hidden, learningRate, seed }
// Вимірює окремо кожен етап: читання файлу, розбір CSV/JSON, підготовку входів мережі,
// перетворення даних у формат brain.js, кожну епоху навчання і розпізнавання тестових прикладів.
async function fileBench(task) {
  const readStart = performance.now();
  const text = task.file
    ? await task.file.text()
    : await (await fetch(task.url, { cache: 'no-store' })).text();
  const readMs = performance.now() - readStart;

  const parseStart = performance.now();
  const samples = parseDataFile(task.name, text);
  const parseMs = performance.now() - parseStart;

  const prepStart = performance.now();
  const dataRandom = createSeededRandom(task.seed);
  const { train, test } = splitSamples(samples, dataRandom);
  const trainingData = train.map(sampleToTrainingItem);
  const prepMs = performance.now() - prepStart;

  // Те саме, що робить net.train(), але по кроках, щоб виміряти кожну епоху окремо:
  // prepTraining - перетворення даних у Float32Array і початкові ваги,
  // calculateTrainingError - одна епоха зворотного поширення помилки (brain.js рахує так кожну епоху)
  Math.random = createSeededRandom(task.seed + 1);
  const net = new brain.NeuralNetwork({ hiddenLayers: [task.hidden] });
  const formatStart = performance.now();
  const prepared = net.prepTraining(trainingData, {
    iterations: task.epochs, learningRate: task.learningRate, errorThresh: NO_EARLY_STOP
  });
  const formatMs = performance.now() - formatStart;

  const epochMs = [];
  let error = 1;
  for (let epoch = 1; epoch <= task.epochs; epoch++) {
    const epochStart = performance.now();
    error = net.calculateTrainingError(prepared.data);
    epochMs.push(performance.now() - epochStart);
    self.postMessage({ type: 'progress', id: task.id, epoch, error });
  }

  // Розпізнавання: підготовка входу + прохід мережею для кожного тестового прикладу
  const inferStart = performance.now();
  let correct = 0;
  for (const sample of test) {
    const output = net.run(intervalsToInput(sample.intervals));
    if ((output[1] > output[0]) === (sample.label === 'arrhythmia')) correct++;
  }
  const inferMs = performance.now() - inferStart;

  return {
    bytes: task.file ? task.file.size : new Blob([text]).size,
    samples: samples.length,
    trainCount: train.length,
    testCount: test.length,
    readMs, parseMs, prepMs, formatMs, epochMs,
    inferMs,
    inferUsPerSample: inferMs * 1000 / Math.max(1, test.length),
    error,
    testAccuracy: correct / Math.max(1, test.length)
  };
}

// ---------- Паралельне навчання однієї мережі (усереднення ваг) ----------
//
// Кожен Worker тримає свою частину навчальних даних і свою копію мережі.
// Щоепохи сторінка розсилає спільні ваги, кожен Worker проходить епоху на своїй частині
// і повертає ваги, а сторінка усереднює їх (з урахуванням розміру частини).

let shard = null;   // { net, data }

function shardInit(task) {
  const samples = unpackSamples(task.samples);
  // Однаковий initSeed у всіх Worker'ах -> однакові початкові ваги
  Math.random = createSeededRandom(task.initSeed);
  const net = new brain.NeuralNetwork({ hiddenLayers: [task.hidden] });
  const prepared = net.prepTraining(samples.map(sampleToTrainingItem), {
    iterations: 1e9, learningRate: task.learningRate, errorThresh: NO_EARLY_STOP
  });
  shard = { net, data: prepared.data };
  const weights = flattenWeights(net);
  return { count: samples.length, weights, transfer: [weights.buffer] };
}

function shardEpoch(task) {
  setFlatWeights(shard.net, task.weights);
  const start = performance.now();
  const meanError = shard.net.calculateTrainingError(shard.data);
  const computeMs = performance.now() - start;
  const weights = flattenWeights(shard.net);
  return { weights, errorSum: meanError * shard.data.length, count: shard.data.length, computeMs, transfer: [weights.buffer] };
}

self.postMessage({ type: 'ready' });
