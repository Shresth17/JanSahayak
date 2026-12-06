import { describe, expect, it } from "vitest";
import { detectImageMimeFromBytes, negotiateRecorderMimeType } from "./mime";

describe("negotiateRecorderMimeType", () => {
  it("picks ogg opus > webm opus > mp4 in exact preference order", () => {
    expect(
      negotiateRecorderMimeType((t) => t === "audio/ogg;codecs=opus" || t === "audio/webm;codecs=opus"),
    ).toBe("audio/ogg;codecs=opus");

    expect(
      negotiateRecorderMimeType((t) => t === "audio/webm;codecs=opus" || t === "audio/mp4"),
    ).toBe("audio/webm;codecs=opus");

    expect(negotiateRecorderMimeType((t) => t === "audio/mp4")).toBe("audio/mp4");

    expect(negotiateRecorderMimeType(() => false)).toBe("");
  });
});

describe("detectImageMimeFromBytes", () => {
  it("detects JPEG, PNG, WEBP magic bytes and rejects arbitrary bytes", () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    const txt = new Uint8Array([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x20, 0x77, 0x6f, 0x72, 0x6c, 0x64, 0x21]);

    expect(detectImageMimeFromBytes(jpeg)).toBe("image/jpeg");
    expect(detectImageMimeFromBytes(png)).toBe("image/png");
    expect(detectImageMimeFromBytes(webp)).toBe("image/webp");
    expect(detectImageMimeFromBytes(txt)).toBeNull();
  });
});
