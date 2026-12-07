export interface ProcessedImageResult {
  file: File;
  width: number;
  height: number;
}

export interface ImageProcessOptions {
  maxEdgePx?: number;
  quality?: number;
}

export interface ImageProcessor {
  readonly id: string;
  process(file: File, options?: ImageProcessOptions): Promise<ProcessedImageResult>;
}

/**
 * P1 main-thread canvas image downscaler (max 1600px long edge, JPEG ~0.8,
 * honors image orientation via createImageBitmap when available).
 * P2 seam: swap in a Web Worker implementation behind ImageProcessor.
 */
export class MainThreadImageProcessor implements ImageProcessor {
  readonly id = "main_thread_canvas";

  async process(file: File, options: ImageProcessOptions = {}): Promise<ProcessedImageResult> {
    const maxEdge = options.maxEdgePx ?? 1600;
    const quality = options.quality ?? 0.8;

    if (typeof document === "undefined") {
      return { file, width: 0, height: 0 };
    }

    let sourceWidth = 0;
    let sourceHeight = 0;
    let drawSource: CanvasImageSource | null = null;
    let bitmapToClose: ImageBitmap | null = null;
    let objectUrlToRevoke: string | null = null;

    try {
      if (typeof createImageBitmap === "function") {
        const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
        sourceWidth = bitmap.width;
        sourceHeight = bitmap.height;
        drawSource = bitmap;
        bitmapToClose = bitmap;
      } else {
        const url = URL.createObjectURL(file);
        objectUrlToRevoke = url;
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error("Image decode failed"));
          el.src = url;
        });
        sourceWidth = img.naturalWidth;
        sourceHeight = img.naturalHeight;
        drawSource = img;
      }

      const longEdge = Math.max(sourceWidth, sourceHeight);
      const scale = longEdge > maxEdge && longEdge > 0 ? maxEdge / longEdge : 1;
      const targetW = Math.max(1, Math.round(sourceWidth * scale));
      const targetH = Math.max(1, Math.round(sourceHeight * scale));

      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (!ctx || !drawSource) {
        return { file, width: sourceWidth, height: sourceHeight };
      }
      ctx.drawImage(drawSource, 0, 0, targetW, targetH);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((out) => resolve(out), "image/jpeg", quality),
      );
      if (!blob) {
        return { file, width: sourceWidth, height: sourceHeight };
      }

      const baseName = file.name.replace(/\.[^.]+$/, "") || "photo";
      const outFile = new File([blob], `${baseName}.jpg`, {
        type: "image/jpeg",
        lastModified: Date.now(),
      });
      return { file: outFile, width: targetW, height: targetH };
    } catch {
      return { file, width: sourceWidth, height: sourceHeight };
    } finally {
      bitmapToClose?.close();
      if (objectUrlToRevoke) URL.revokeObjectURL(objectUrlToRevoke);
    }
  }
}

export const defaultImageProcessor: ImageProcessor = new MainThreadImageProcessor();
