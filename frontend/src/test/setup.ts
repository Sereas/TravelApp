import "@testing-library/jest-dom";

// jsdom does not implement URL.createObjectURL; maplibre-gl and similar libs need it at load time
if (typeof globalThis.URL !== "undefined" && !globalThis.URL.createObjectURL) {
  globalThis.URL.createObjectURL = function () {
    return "blob:test-mock-url";
  };
  globalThis.URL.revokeObjectURL = function () {};
}

// Radix Select uses pointer capture and scrollIntoView, which jsdom lacks.
if (typeof Element !== "undefined") {
  const proto = Element.prototype as Element & {
    hasPointerCapture?: (id: number) => boolean;
    setPointerCapture?: (id: number) => void;
    releasePointerCapture?: (id: number) => void;
  };
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
}
