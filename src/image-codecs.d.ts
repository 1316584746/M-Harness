/** pngjs / jpeg-js 的最小类型声明（两包都不自带类型，只用到这里这些 API） */
declare module "pngjs" {
  export interface PngImage {
    /** RGBA 像素，每像素 4 字节，行优先 */
    data: Uint8Array;
    width: number;
    height: number;
  }
  export class PNG implements PngImage {
    data: Uint8Array;
    width: number;
    height: number;
    constructor(options?: { width?: number; height?: number });
    static sync: {
      read(buffer: Buffer | Uint8Array): PngImage;
      write(png: PngImage): Buffer;
    };
  }
}

declare module "jpeg-js" {
  export interface JpegImage {
    /** RGBA 像素，每像素 4 字节，行优先 */
    data: Uint8Array;
    width: number;
    height: number;
  }
  export function decode(input: Buffer | Uint8Array, opts?: { useTArray?: boolean }): JpegImage;
  export function encode(imageData: { data: Uint8Array | Uint8ClampedArray; width: number; height: number }, quality?: number): { data: Buffer; width: number; height: number };
}
