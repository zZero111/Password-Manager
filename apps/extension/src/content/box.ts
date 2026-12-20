import browser from "webextension-polyfill";

export function important(el: HTMLElement, styles: Record<string, string>) {
  for (const [k, v] of Object.entries(styles)) el.style.setProperty(k, v, "important");
}

/** An extension page in an iframe inside a closed shadow root, which the website can't read. */
export function makeBox(tag: string, path: string, title: string, width: number, height: number): HTMLElement {
  const host = document.createElement(tag);
  important(host, {
    all: "initial",
    position: "fixed",
    "z-index": "2147483647",
    display: "block",
    width: `${width}px`,
    height: `${height}px`,
    opacity: "1",
    visibility: "visible",
    "pointer-events": "auto",
    margin: "0",
    padding: "0",
    border: "0",
    transform: "none",
    filter: "none",
  });
  const shadow = host.attachShadow({ mode: "closed" });
  const frame = document.createElement("iframe");
  frame.src = browser.runtime.getURL(path);
  frame.setAttribute("title", title);
  frame.setAttribute("allowtransparency", "true");
  important(frame, {
    width: "100%",
    height: "100%",
    border: "0",
    "border-radius": "8px",
    "box-shadow": "0 6px 24px rgba(0,0,0,.25)",
    background: "transparent",
    "color-scheme": "normal",
  });
  shadow.append(frame);
  return host;
}
