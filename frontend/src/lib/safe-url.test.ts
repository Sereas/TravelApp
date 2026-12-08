import { describe, expect, it } from "vitest";
import { safeHttpUrl, safeInternalPath } from "./safe-url";

describe("safeInternalPath", () => {
  it.each([
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/%5Cevil.example",
    "/%5cevil.example",
    "/%2Fevil.example",
    "javascript:alert(1)",
    "/\t/evil.example",
    "/a\nb",
    "/a\rb",
    "/a\u0000b",
    "/a\u007fb",
    "/foo\\bar",
    "evil.example",
    "trips",
    "",
    " /trips",
    "/%E0%A4%A",
  ])("rejects %j", (value) => {
    expect(safeInternalPath(value)).toBeNull();
  });

  it("rejects null and undefined", () => {
    expect(safeInternalPath(null)).toBeNull();
    expect(safeInternalPath(undefined as unknown as string)).toBeNull();
  });

  it.each([
    "/",
    "/trips",
    "/trips/abc?x=1",
    "/invite/abc-123",
    "/trips/abc#day-2",
    "/trips?name=caf%C3%A9",
    "/trips/%F0%9F%8C%8D",
  ])("accepts %j unchanged", (value) => {
    expect(safeInternalPath(value)).toBe(value);
  });
});

describe("safeHttpUrl", () => {
  it.each([
    "https://example.com",
    "http://example.com/path?q=1#h",
    "HTTPS://EXAMPLE.COM",
    "https://maps.google.com/?cid=1",
  ])("accepts %j", (value) => {
    expect(safeHttpUrl(value)).toBe(value);
  });

  it("trims surrounding whitespace", () => {
    expect(safeHttpUrl("  https://example.com ")).toBe("https://example.com");
  });

  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    " javascript:alert(1)",
    "java\tscript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "blob:https://example.com/abc",
    "ftp://example.com",
    "//example.com",
    "/relative/path",
    "example.com",
    "https://",
    "",
    "   ",
  ])("rejects %j", (value) => {
    expect(safeHttpUrl(value)).toBeNull();
  });

  it.each([null, undefined, 42, {}, [], true])("rejects non-string %j", (v) => {
    expect(safeHttpUrl(v)).toBeNull();
  });
});
