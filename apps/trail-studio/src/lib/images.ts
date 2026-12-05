export type ImageInput = {
  file: Blob;
  name: string;
  url: string;
  width: number;
  height: number;
  grayscale: boolean;
};

export const ACCEPT = "image/png,image/jpeg,image/webp";

export async function readImage(file: Blob, name: string): Promise<ImageInput> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return { file, name, url, width: img.naturalWidth, height: img.naturalHeight, grayscale: isGrayscale(img) };
  } catch {
    URL.revokeObjectURL(url);
    throw new Error(`${name} is not an image this browser can read`);
  }
}

function isGrayscale(img: HTMLImageElement): boolean {
  const size = 48;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(img, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);
  let chroma = 0;
  for (let i = 0; i < data.length; i += 4) {
    chroma += Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
  }
  return chroma / (size * size) < 4;
}

export async function fetchImage(path: string, name: string): Promise<ImageInput> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`Could not load ${name}`);
  return readImage(await res.blob(), name);
}

/** Sort dropped files into photo and depth map (name hints first, then grayscale). */
export function assignDropped(images: ImageInput[]): { photo?: ImageInput; depth?: ImageInput } {
  const hint = (i: ImageInput) => /depth|disp|_d\b|-d\b/i.test(i.name);
  const depth = images.find(hint) ?? images.find((i) => i.grayscale);
  const photo = images.find((i) => i !== depth);
  if (images.length === 1 && depth) return { depth };
  return { photo, depth: images.length > 1 ? depth : undefined };
}

export function rgbaToPng(width: number, height: number, rgba: ArrayBuffer): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.reject(new Error("Canvas is unavailable"));
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encoding failed"))), "image/png"),
  );
}

export function baseName(name: string): string {
  return name.replace(/\.[a-z0-9]+$/i, "").replace(/[^\w-]+/g, "-") || "image";
}
