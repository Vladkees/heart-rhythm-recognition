// Навчання однієї мережі в окремому потоці (Web Worker). Запускається з пулу (worker-pool.js):
// кнопка "Навчити мережу" створює стільки таких Worker'ів, скільки задано паралельних запусків,
// і кожен навчає свою мережу з власними випадковими початковими вагами.
//
// Отримує:   { id, op: 'train', trainingData, settings }
// Надсилає:  { type: 'ready' }                             - бібліотеку завантажено, можна давати задачі
//            { type: 'progress', id, epoch, error }        - не частіше ніж раз на 16 мс і на останній епосі
//            { type: 'done', id, result }                  - result: { network (JSON), epochs, error, trainTimeMs }

importScripts('../lib/brain.min.js');

// Progress bar не має сенсу оновлювати частіше, ніж екран (60 разів на секунду)
const PROGRESS_INTERVAL_MS = 16;

self.onmessage = event => {
  const message = event.data;
  try {
    if (message.op === 'train') {
      self.postMessage({ type: 'done', id: message.id, result: train(message) });
    } else {
      throw new Error('невідома операція ' + message.op);
    }
  } catch (error) {
    self.postMessage({ type: 'error', id: message.id, message: error.message });
  }
};

function train({ id, trainingData, settings }) {
  // Мережа прямого поширення: 4 входи -> прихований шар (hiddenNeurons нейронів) -> 2 виходи.
  // Кількість входів і виходів brain.js визначає сам за першим навчальним прикладом.
  // Функція активації за замовчуванням - сигмоїда, тому кожен вихід лежить у межах від 0 до 1.
  const net = new brain.NeuralNetwork({ hiddenLayers: [settings.hiddenNeurons] });

  let lastProgressTime = 0;
  const startTime = performance.now();

  // train() виконує навчання методом зворотного поширення помилки:
  // для кожного прикладу рахує вихід, порівнює з правильним і трохи змінює ваги, щоб помилка зменшилась.
  const result = net.train(trainingData, {
    iterations: settings.epochs,          // максимальна кількість епох (проходів по всіх даних)
    learningRate: settings.learningRate,  // наскільки сильно змінювати ваги за один крок
    errorThresh: settings.errorThreshold, // зупинитись раніше, якщо помилка стала меншою
    callbackPeriod: 1,                    // callback після кожної епохи
    callback: state => {
      const now = performance.now();
      if (now - lastProgressTime >= PROGRESS_INTERVAL_MS || state.iterations === settings.epochs) {
        lastProgressTime = now;
        self.postMessage({ type: 'progress', id, epoch: state.iterations, error: state.error });
      }
    }
  });

  return {
    network: net.toJSON(),
    epochs: result.iterations,
    error: result.error,
    trainTimeMs: performance.now() - startTime
  };
}

self.postMessage({ type: 'ready' });
