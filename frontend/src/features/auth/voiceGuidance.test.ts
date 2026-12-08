import { describe, expect, it } from "vitest";
import { cleanSpokenName, matchSpokenGeoOption, parseSpokenDigits } from "./voiceGuidance";

describe("voice guidance", () => {
  it("parses Hindi and English digits and repeated numbers", () => {
    expect(parseSpokenDigits("९८७६५ ४३२१०")).toBe("9876543210");
    expect(parseSpokenDigits("नौ आठ सात छह पांच चार तीन दो एक शून्य")).toBe("9876543210");
    expect(parseSpokenDigits("double 9, डबल आठ, triple 2")).toBe("9988222");
  });
  it("removes common name wrappers", () => {
    expect(cleanSpokenName("मेरा नाम राम कुमार है")).toBe("राम कुमार");
    expect(cleanSpokenName("my name is Sita Devi")).toBe("Sita Devi");
  });
  it("matches option labels and aliases", () => {
    const options = [
      { id: "lucknow", label: "Lucknow" },
      { id: "varanasi", label: "Varanasi" },
      { id: "prayagraj", label: "Prayagraj" },
      { id: "lko-chinhat", label: "Chinhat" },
    ];
    expect(matchSpokenGeoOption("लखनऊ", options)?.id).toBe("lucknow");
    expect(matchSpokenGeoOption("बनारस", options)?.id).toBe("varanasi");
    expect(matchSpokenGeoOption("इलाहाबाद", options)?.id).toBe("prayagraj");
    expect(matchSpokenGeoOption("चिनहट", options)?.id).toBe("lko-chinhat");
    expect(matchSpokenGeoOption("unknown", options)).toBeNull();
  });
});
