import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

if (typeof Element !== "undefined") {
  if (!Element.prototype.setPointerCapture) {
    Element.prototype.setPointerCapture = () => {};
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = () => {};
  }
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
  }
}

if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
  const origGetComputedStyle = window.getComputedStyle.bind(window);
  window.getComputedStyle = (elt: Element, pseudoElt?: string | null) => {
    const style = origGetComputedStyle(elt, pseudoElt);
    if (!style.transform) {
      try {
        Object.defineProperty(style, "transform", { value: "none", configurable: true });
      } catch {
        // ignore non-configurable style properties
      }
    }
    return style;
  };
}

afterEach(() => {
  cleanup();
});
