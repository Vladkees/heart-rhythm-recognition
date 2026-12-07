// Збереження файлів: графік (PNG, JPG, BMP), дані, модель, журнал.

// Браузер не дає записати файл напряму, тому створюємо тимчасове посилання і "натискаємо" на нього
function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadText(text, fileName, mimeType) {
  downloadBlob(new Blob([text], { type: mimeType }), fileName);
}

// Перетворює canvas у Blob потрібного формату: 'png', 'jpg' або 'bmp'
function canvasToBlob(canvas, format) {
  if (format === 'bmp') {
    return Promise.resolve(canvasToBmpBlob(canvas));
  }
  const mimeType = format === 'jpg' ? 'image/jpeg' : 'image/png';
  return new Promise(resolve => canvas.toBlob(resolve, mimeType, 0.92));
}

async function saveCanvas(canvas, format, fileName) {
  const blob = await canvasToBlob(canvas, format);
  downloadBlob(blob, `${fileName}.${format}`);
  return blob;
}

// canvas.toBlob не вміє BMP, тому формуємо файл вручну.
// Будова BMP: заголовок файлу (14 байт) + заголовок зображення (40 байт) + пікселі.
// Пікселі записуються рядками знизу вгору, кожен піксель - 3 байти у порядку B, G, R,
// довжина кожного рядка доповнюється нулями до кратної 4 байтам.
function canvasToBmpBlob(canvas) {
  const width = canvas.width;
  const height = canvas.height;
  const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data; // R, G, B, A, R, G, B, A ...

  const headerSize = 54;
  const rowSize = Math.ceil(width * 3 / 4) * 4;
  const imageSize = rowSize * height;
  const fileSize = headerSize + imageSize;

  const buffer = new ArrayBuffer(fileSize);
  const view = new DataView(buffer);

  // Заголовок файлу
  view.setUint8(0, 0x42);                  // 'B'
  view.setUint8(1, 0x4D);                  // 'M'
  view.setUint32(2, fileSize, true);
  view.setUint32(10, headerSize, true);    // з якого байта починаються пікселі

  // Заголовок зображення
  view.setUint32(14, 40, true);            // розмір цього заголовка
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  view.setUint16(26, 1, true);             // кількість площин, завжди 1
  view.setUint16(28, 24, true);            // біт на піксель
  view.setUint32(34, imageSize, true);
  view.setInt32(38, 2835, true);           // 72 dpi по горизонталі (у пікселях на метр)
  view.setInt32(42, 2835, true);           // і по вертикалі

  for (let y = 0; y < height; y++) {
    const rowStart = headerSize + (height - 1 - y) * rowSize;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const offset = rowStart + x * 3;
      view.setUint8(offset, pixels[i + 2]);      // B
      view.setUint8(offset + 1, pixels[i + 1]);  // G
      view.setUint8(offset + 2, pixels[i]);      // R
    }
  }

  return new Blob([buffer], { type: 'image/bmp' });
}
