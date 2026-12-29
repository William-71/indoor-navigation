import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

export const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "indoor-nav-miniprogram");

/** Load mini program CommonJS modules inside this ES module repo. */
export function createLoader(globals = {}) {
  const cache = new Map();
  const context = vm.createContext({ console, setTimeout, clearTimeout, setInterval, clearInterval, ...globals });
  function load(file) {
    file = path.resolve(file);
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const src = fs.readFileSync(file, "utf8");
    const fn = vm.runInContext(`(function (require, module, exports) {${src}\n})`, context, { filename: file });
    fn((rel) => load(path.resolve(path.dirname(file), rel)), module, module.exports);
    return module.exports;
  }
  return (rel) => load(path.join(app, rel));
}
