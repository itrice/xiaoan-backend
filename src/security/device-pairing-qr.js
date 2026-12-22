import qrcode from "qrcode-generator";

function matrixFor(text) {
  const qr = qrcode(0, "M");
  qr.addData(String(text || ""), "Byte");
  qr.make();
  return qr;
}

export function renderPairingQrSvg(text) {
  const qr = matrixFor(text);
  const count = qr.getModuleCount();
  const quiet = 4;
  const size = count + quiet * 2;
  const paths = [];
  for (let row = 0; row < count; row += 1) {
    for (let column = 0; column < count; column += 1) {
      if (qr.isDark(row, column)) {
        paths.push(
          `M${column + quiet} ${row + quiet}h1v1h-1z`
        );
      }
    }
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="设备绑定二维码">`,
    `<rect width="${size}" height="${size}" fill="#fff"/>`,
    `<path d="${paths.join("")}" fill="#000"/>`,
    "</svg>"
  ].join("");
}

export function renderPairingQrFrame(
  text,
  { width = 800, height = 480 } = {}
) {
  if (width % 8 !== 0 || width <= 0 || height <= 0) {
    throw new TypeError("二维码画布尺寸无效");
  }
  const qr = matrixFor(text);
  const count = qr.getModuleCount();
  const quiet = 4;
  const totalModules = count + quiet * 2;
  const scale = Math.max(
    1,
    Math.floor(Math.min(width - 40, height - 56) / totalModules)
  );
  const qrPixels = totalModules * scale;
  const originX = Math.floor((width - qrPixels) / 2);
  const originY = Math.floor((height - qrPixels) / 2);
  const stride = width / 8;
  const frame = Buffer.alloc(stride * height, 0xff);
  for (let row = 0; row < count; row += 1) {
    for (let column = 0; column < count; column += 1) {
      if (!qr.isDark(row, column)) continue;
      const startX = originX + (column + quiet) * scale;
      const startY = originY + (row + quiet) * scale;
      for (let y = startY; y < startY + scale; y += 1) {
        for (let x = startX; x < startX + scale; x += 1) {
          const byteIndex = y * stride + Math.floor(x / 8);
          frame[byteIndex] &= ~(1 << (7 - (x % 8)));
        }
      }
    }
  }
  return frame;
}
