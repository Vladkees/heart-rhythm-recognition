// Пул Web Worker'ів: кілька окремих потоків, між якими розподіляються незалежні задачі навчання.
//
// Навіщо. Одне навчання мережі розпаралелити невигідно (кожна епоха залежить від попередньої,
// див. звіт ЛР2 і експеримент "Паралельне навчання однієї мережі"). Але навчань буває багато і вони
// повністю незалежні: кілька мереж з різними початковими вагами (кнопка "Навчити"), повтори
// бенчмарку, різні швидкості навчання й епохи. Такі задачі пул виконує одночасно на всіх ядрах.
//
// Як працює:
//   1. start() створює size Worker'ів і чекає, поки кожен завантажить brain.js (повідомлення 'ready').
//   2. run(message) ставить задачу в чергу і повертає Promise з результатом.
//   3. Вільний Worker бере першу задачу з черги; коли надсилає 'done', бере наступну.
//   4. 'progress' від Worker'а передається у функцію onProgress задачі (для progress bar).
//   5. terminate() зупиняє всі потоки, незавершені задачі відхиляються з помилкою isStopped.
//
// Протокол повідомлень Worker'а (train-worker.js, bench-worker.js):
//   сторінка -> Worker: { id, op, ... }       Worker -> сторінка: { type: 'ready' }
//                                                                { type: 'progress', id, ... }
//                                                                { type: 'done', id, result }
//                                                                { type: 'error', id, message }

class WorkerPool {
  constructor(scriptUrl, size) {
    this.scriptUrl = scriptUrl;
    this.size = size;
    this.workers = [];      // { worker, job, tasksDone }
    this.queue = [];        // задачі, які чекають на вільний Worker
    this.nextId = 1;
    this.isTerminated = false;
  }

  // Повертає час запуску пулу в мс (створення потоків і завантаження бібліотек)
  async start() {
    const startTime = performance.now();
    const ready = [];
    for (let i = 0; i < this.size; i++) {
      const slot = { worker: new Worker(this.scriptUrl), job: null, tasksDone: 0, index: i };
      ready.push(new Promise((resolve, reject) => {
        slot.onReady = resolve;
        slot.onStartError = reject;
      }));
      slot.worker.onmessage = event => this.onMessage(slot, event.data);
      slot.worker.onerror = event => this.onWorkerError(slot, event);
      this.workers.push(slot);
    }
    await Promise.all(ready);
    return performance.now() - startTime;
  }

  // Задача для будь-якого вільного Worker'а
  run(message, onProgress = null, transfer = []) {
    return this.enqueue(message, onProgress, transfer, null);
  }

  // Задача для конкретного Worker'а (потрібно, коли Worker зберігає стан, напр. свою частину даних)
  runOn(workerIndex, message, onProgress = null, transfer = []) {
    return this.enqueue(message, onProgress, transfer, workerIndex);
  }

  enqueue(message, onProgress, transfer, workerIndex) {
    if (this.isTerminated) {
      return Promise.reject(makeStoppedError());
    }
    return new Promise((resolve, reject) => {
      this.queue.push({ id: this.nextId++, message, onProgress, transfer, workerIndex, resolve, reject });
      this.dispatch();
    });
  }

  // Роздає задачі з черги вільним Worker'ам
  dispatch() {
    for (const slot of this.workers) {
      if (slot.job !== null || slot.onReady) continue;   // зайнятий або ще завантажується
      const index = this.queue.findIndex(job => job.workerIndex === null || job.workerIndex === slot.index);
      if (index === -1) continue;
      const job = this.queue.splice(index, 1)[0];
      slot.job = job;
      job.startedAt = performance.now();
      job.workerTaskIndex = slot.tasksDone;   // 0 - перша задача цього потоку ("холодний" запуск)
      slot.worker.postMessage(Object.assign({ id: job.id }, job.message), job.transfer);
    }
  }

  onMessage(slot, message) {
    if (message.type === 'ready') {
      const onReady = slot.onReady;
      slot.onReady = null;
      onReady();
      this.dispatch();
      return;
    }
    const job = slot.job;
    if (job === null || message.id !== job.id) return;

    if (message.type === 'progress') {
      if (job.onProgress) job.onProgress(message);
    } else if (message.type === 'done') {
      slot.job = null;
      slot.tasksDone++;
      const result = message.result;
      result.workerIndex = slot.index;
      result.workerTaskIndex = job.workerTaskIndex;
      result.wallTimeMs = performance.now() - job.startedAt;
      job.resolve(result);
      this.dispatch();
    } else if (message.type === 'error') {
      slot.job = null;
      job.reject(new Error(message.message));
      this.dispatch();
    }
  }

  onWorkerError(slot, event) {
    event.preventDefault();
    const error = new Error(event.message || 'помилка у Web Worker');
    if (slot.onReady) {
      slot.onStartError(error);
      slot.onReady = null;
    } else if (slot.job) {
      const job = slot.job;
      slot.job = null;
      job.reject(error);
    }
  }

  terminate() {
    if (this.isTerminated) return;
    this.isTerminated = true;
    for (const slot of this.workers) {
      slot.worker.terminate();
      if (slot.job) slot.job.reject(makeStoppedError());
      if (slot.onReady) slot.onStartError(makeStoppedError());
    }
    for (const job of this.queue) job.reject(makeStoppedError());
    this.queue = [];
    this.workers = [];
  }
}

function makeStoppedError() {
  const error = new Error('Зупинено користувачем');
  error.isStopped = true;
  return error;
}

// Скільки логічних ядер (потоків) має процесор. Браузер повідомляє це через navigator.hardwareConcurrency.
function getCoreCount() {
  return Math.max(1, navigator.hardwareConcurrency || 1);
}
