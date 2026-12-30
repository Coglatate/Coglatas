const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
const frameMarkers = [0xc0, 0xc1, 0xc2];
const maxDimension = 4096;

function allowedDimensions(width: number, height: number): boolean {
  return width > 0 && width <= maxDimension && height > 0 && height <= maxDimension;
}

export function boundedAqDesignImageHeader(bytes: ArrayBuffer, mime: string): boolean {
  const data = new DataView(bytes);
  if (mime === 'image/png') {
    return data.byteLength >= 33 && pngSignature.every((byte, index) => data.getUint8(index) === byte)
      && data.getUint32(8) === 13 && data.getUint32(12) === 0x49484452
      && allowedDimensions(data.getUint32(16), data.getUint32(20));
  }
  if (mime !== 'image/jpeg' || data.byteLength < 4 || data.getUint16(0) !== 0xffd8) {return false;}
  let foundFrame = false;
  let offset = 2;
  while (offset + 4 <= data.byteLength && data.getUint8(offset++) === 0xff) {
    while (offset < data.byteLength && data.getUint8(offset) === 0xff) {offset++;}
    if (offset + 3 > data.byteLength) {return false;}
    const marker = data.getUint8(offset++);
    if (marker === 0 || marker === 1 || (marker >= 0xd0 && marker <= 0xd9)) {return false;}
    const length = data.getUint16(offset);
    if (length < 2 || offset + length > data.byteLength) {return false;}
    if (marker === 0xda) {return foundFrame;}
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (foundFrame || !frameMarkers.includes(marker) || length < 11 ||
          !allowedDimensions(data.getUint16(offset + 5), data.getUint16(offset + 3))) {return false;}
      foundFrame = true;
    }
    offset += length;
  }
  return false;
}
