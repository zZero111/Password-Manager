// Builds the extension twice from one source tree:
//   dist/chromium  — Chrome, Brave, Vivaldi, Edge (background service worker)
//   dist/firefox   — Firefox (background event page + gecko settings)
// The code is identical; only manifest.json differs.

import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const dist = join(root, "dist");
const chromium = join(dist, "chromium");
const firefox = join(dist, "firefox");

/** Firefox add-on id. Keep it stable: AMO signing and stored data are tied to it. */
export const GECKO_ID = "keyhold-extension@zzero111";

/** @param {"chromium" | "firefox"} target */
export function manifest(target) {
  const m = {
    manifest_version: 3,
    name: "Keyhold",
    version: pkg.version,
    description: "Fill and copy logins from your self-hosted Keyhold vault.",
    icons: { 32: "icons/32.png", 64: "icons/64.png", 128: "icons/128.png" },
    action: {
      default_popup: "popup/popup.html",
      default_title: "Keyhold",
      default_icon: { 32: "icons/32.png", 64: "icons/64.png" },
    },
    // activeTab + scripting: Keyhold can touch a page only after you click its
    // button on that page. No access to sites otherwise.
    permissions: ["activeTab", "scripting", "storage", "idle"],
    // Your server's address is asked for when you sign in, for that host only.
    // All sites are asked for only if you turn on suggesting and saving logins.
    optional_host_permissions: ["https://*/*", "http://*/*"],
    // The suggestion box is an extension page shown in an iframe on web pages.
    web_accessible_resources: [
      { resources: ["menu/menu.html", "save/save.html", "assets/*", "icons/*"], matches: ["https://*/*", "http://*/*"] },
    ],
    commands: {
      _execute_action: { suggested_key: { default: "Alt+Shift+K" }, description: "Open Keyhold" },
    },
    // Argon2id (hash-wasm) needs WebAssembly; nothing else is relaxed.
    content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" },
  };
  if (target === "chromium") {
    m.background = { service_worker: "background.js" };
    m.minimum_chrome_version = "116";
  } else {
    m.background = { scripts: ["background.js"] };
    m.browser_specific_settings = {
      gecko: {
        id: GECKO_ID,
        strict_min_version: "128.0",
        // Required by addons.mozilla.org: Keyhold sends nothing to its developer.
        data_collection_permissions: { required: ["none"] },
      },
    };
  }
  return m;
}

const quiet = { logLevel: "warn", configFile: false };

rmSync(dist, { recursive: true, force: true });

// Pages (popup, suggestion box) with their scripts and CSS, and the icons from public/.
await build({
  ...quiet,
  root: join(root, "src"),
  base: "./",
  publicDir: join(root, "public"),
  build: {
    outDir: chromium,
    emptyOutDir: true,
    target: "es2022",
    modulePreload: { polyfill: false },
    rollupOptions: { input: [join(root, "src/popup/popup.html"), join(root, "src/menu/menu.html"), join(root, "src/save/save.html")] },
  },
});

// Background: one self-contained classic script, which works both as a
// Chromium service worker and as a Firefox background script.
await build({
  ...quiet,
  publicDir: false,
  build: {
    outDir: chromium,
    emptyOutDir: false,
    target: "es2022",
    lib: {
      entry: join(root, "src/background/main.ts"),
      formats: ["iife"],
      name: "keyholdBackground",
      fileName: () => "background.js",
    },
  },
});

// Content script for suggestion boxes: also one classic script.
await build({
  ...quiet,
  publicDir: false,
  build: {
    outDir: chromium,
    emptyOutDir: false,
    target: "es2022",
    lib: {
      entry: join(root, "src/content/inline.ts"),
      formats: ["iife"],
      name: "keyholdInline",
      fileName: () => "inline.js",
    },
  },
});

cpSync(chromium, firefox, { recursive: true });
writeFileSync(join(chromium, "manifest.json"), `${JSON.stringify(manifest("chromium"), null, 2)}\n`);
writeFileSync(join(firefox, "manifest.json"), `${JSON.stringify(manifest("firefox"), null, 2)}\n`);
console.log("Built dist/chromium and dist/firefox");
