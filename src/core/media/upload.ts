import type { ZodType } from "zod";
import { AppError, parseApiErrorResponse } from "@/core/api/errors";

export interface UploadRequest {
  url: string;
  body: FormData;
  headers?: Record<string, string>;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

export interface UploadStrategy {
  readonly id: string;
  upload<T>(req: UploadRequest, schema: ZodType<T>): Promise<T>;
}

/**
 * Default P1 upload strategy using XMLHttpRequest for granular upload progress
 * and abort support, falling back to fetch in environments without XMLHttpRequest.
 */
export class MultipartXhrUploadStrategy implements UploadStrategy {
  readonly id = "multipart_xhr";

  async upload<T>(req: UploadRequest, schema: ZodType<T>): Promise<T> {
    if (typeof XMLHttpRequest === "undefined") {
      return this.fallbackFetchUpload(req, schema);
    }

    return new Promise<T>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", req.url, true);
      xhr.withCredentials = true;

      if (req.headers) {
        for (const [k, v] of Object.entries(req.headers)) {
          xhr.setRequestHeader(k, v);
        }
      }

      const abortHandler = () => {
        xhr.abort();
        reject(
          new AppError({
            status: 0,
            code: "ABORTED",
            messageKey: "app.cancel",
          }),
        );
      };

      if (req.signal) {
        if (req.signal.aborted) {
          abortHandler();
          return;
        }
        req.signal.addEventListener("abort", abortHandler, { once: true });
      }

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && evt.total > 0) {
          req.onProgress?.(Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
        }
      };

      xhr.onerror = () => {
        req.signal?.removeEventListener("abort", abortHandler);
        reject(
          new AppError({
            status: 0,
            code: "NETWORK_ERROR",
            messageKey: "errors.network",
          }),
        );
      };

      xhr.onload = async () => {
        req.signal?.removeEventListener("abort", abortHandler);
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const parsedJson: unknown = JSON.parse(xhr.responseText);
            req.onProgress?.(100);
            resolve(schema.parse(parsedJson));
          } catch {
            reject(
              new AppError({
                status: 500,
                code: "SERVER_ERROR",
                messageKey: "errors.server",
              }),
            );
          }
          return;
        }

        const headers = new Headers();
        const retryAfter = xhr.getResponseHeader("Retry-After");
        if (retryAfter) headers.set("Retry-After", retryAfter);
        const syntheticRes = new Response(xhr.responseText || "{}", {
          status: xhr.status,
          headers,
        });
        reject(await parseApiErrorResponse(syntheticRes));
      };

      xhr.send(req.body);
    });
  }

  private async fallbackFetchUpload<T>(req: UploadRequest, schema: ZodType<T>): Promise<T> {
    let res: Response;
    try {
      res = await fetch(req.url, {
        method: "POST",
        headers: req.headers,
        body: req.body,
        credentials: "same-origin",
        signal: req.signal,
      });
    } catch {
      throw new AppError({
        status: 0,
        code: "NETWORK_ERROR",
        messageKey: "errors.network",
      });
    }
    if (!res.ok) {
      throw await parseApiErrorResponse(res);
    }
    req.onProgress?.(100);
    const json: unknown = await res.json();
    return schema.parse(json);
  }
}

export const defaultUploadStrategy: UploadStrategy = new MultipartXhrUploadStrategy();
