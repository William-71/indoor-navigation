#!/usr/bin/env node
/**
 * Build a browser harness that runs the mini program's index page.
 *
 * Usage: node tools/build_apm_harness.mjs [out.html]
 *
 * The harness loads the real page, core and render modules with a small wx
 * shim and turns index.wxml / index.wxss into HTML and CSS. It covers only
 * the WXML features that page uses, so it is a stand-in for WeChat DevTools.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = path.join(root, "indoor-nav-miniprogram");
const out = path.resolve(process.argv[2] || "/tmp/apm-harness.html");
const read = (rel) => fs.readFileSync(path.join(app, rel), "utf8");

const modules = {};
function walk(dir) {
  for (const e of fs.readdirSync(path.join(app, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) walk(rel);
    else if (e.name.endsWith(".js")) modules[rel] = read(rel);
  }
}
walk("");

function css(rel) {
  return read(rel)
    .replace(/@import\s+"([^"]+)";/g, (_, f) => css(path.posix.join(path.posix.dirname(rel), f)))
    .replace(/(^|\n)page\s*\{/g, "$1body {")
    .replace(/^view, text, input, button, scroll-view, canvas/m, "div, span, input, button, canvas");
}

const runtime = String.raw`
const cache = {};
function resolve(from, rel) {
  const parts = from.split("/").slice(0, -1);
  for (const p of rel.split("/")) {
    if (p === "..") parts.pop();
    else if (p !== ".") parts.push(p);
  }
  return parts.join("/");
}
function load(id) {
  if (cache[id]) return cache[id].exports;
  const module = { exports: {} };
  cache[id] = module;
  new Function("require", "module", "exports", MODULES[id])((r) => load(resolve(id, r)), module, module.exports);
  return module.exports;
}

let appObj, page;
window.App = (o) => { appObj = o; };
window.getApp = () => appObj;
window.Page = (o) => { page = o; };
const W = window.innerWidth, H = window.innerHeight;
window.wx = {
  getWindowInfo: () => ({ pixelRatio: window.devicePixelRatio, statusBarHeight: 47, windowWidth: W, windowHeight: H, screenHeight: H, safeArea: { bottom: H - 34 } }),
  getMenuButtonBoundingClientRect: () => ({ top: 51, bottom: 83 }),
  showToast: (o) => { window.lastToast = o.title; },
  vibrateShort() {},
  createOffscreenCanvas(o) { const c = document.createElement("canvas"); c.width = o.width; c.height = o.height; return c; },
  createSelectorQuery() {
    const sels = [];
    const cbs = [];
    const q = {
      select(s) { sels.push(s); cbs.push(null); return q; },
      fields() { return q; },
      boundingClientRect(cb) { cbs[cbs.length - 1] = cb; return q; },
      exec(cb) {
        setTimeout(() => {
          const res = sels.map((s) => {
            const el = document.querySelector(s);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { node: el, width: r.width, height: r.height, top: r.top, bottom: r.bottom, left: r.left, right: r.right };
          });
          cbs.forEach((f, i) => f && f(res[i]));
          if (cb) cb(res);
        }, 0);
      }
    };
    return q;
  },
  onAccelerometerChange(f) { window.sensors.accel = f; },
  offAccelerometerChange() { window.sensors.accel = null; },
  startAccelerometer(o) { if (window.sensors.fail) o.fail({ errMsg: "startAccelerometer:fail" }); },
  stopAccelerometer() {},
  onDeviceMotionChange(f) { window.sensors.motion = f; },
  offDeviceMotionChange() { window.sensors.motion = null; },
  startDeviceMotionListening() {},
  stopDeviceMotionListening() {},
  onCompassChange(f) { window.sensors.compass = f; },
  offCompassChange() { window.sensors.compass = null; },
  startCompass() {},
  stopCompass() {},
  scanCode(o) { window.scanResult ? o.success({ result: window.scanResult }) : o.fail({ errMsg: "scanCode:fail cancel" }); },
  createInnerAudioContext() {
    return { src: "", play() { window.spoken.push(this.src); }, stop() {}, destroy() {}, onError() {} };
  }
};
window.sensors = {};
window.spoken = [];

const scrolls = {};
const TAGS = { view: "div", text: "span", "scroll-view": "div", block: null };
const doc = new DOMParser().parseFromString('<root xmlns:wx="wx">' + WXML.replace(/&(?!amp;)/g, "&amp;").replace(/wx:else(?=[\s>])/g, 'wx:else=""') + "</root>", "application/xml");
function evalExpr(expr, scope) {
  return new Function("s", "with (s) { return (" + expr + "); }")(scope);
}
function interp(str, scope) {
  const whole = /^\{\{([^}]*)\}\}$/.exec(str);
  if (whole) return evalExpr(whole[1], scope);
  return str.replace(/\{\{([^}]*)\}\}/g, (_, e) => { const v = evalExpr(e, scope); return v == null ? "" : v; });
}
function touches(e) {
  return Array.from(e.touches).map((t) => ({ x: t.clientX, y: t.clientY }));
}
function renderNode(node, scope, parent) {
  if (node.nodeType === 3) {
    const t = node.textContent.trim();
    if (t) parent.appendChild(document.createTextNode(String(interp(t, scope))));
    return;
  }
  if (node.nodeType !== 1) return;
  const loop = node.getAttribute("wx:for");
  if (loop) {
    const list = interp(loop, scope) || [];
    list.forEach((item, index) => renderOne(node, Object.assign(Object.create(scope), { item, index }), parent));
    return;
  }
  renderOne(node, scope, parent);
}
function renderOne(node, scope, parent) {
  const cond = node.getAttribute("wx:if");
  if (cond && !interp(cond, scope)) return;
  if (node.hasAttribute("wx:else")) {
    const prev = node.previousElementSibling;
    if (prev && interp(prev.getAttribute("wx:if"), scope)) return;
  }
  const tag = node.tagName in TAGS ? TAGS[node.tagName] : node.tagName;
  if (!tag) { node.childNodes.forEach((c) => renderNode(c, scope, parent)); return; }
  const el = document.createElement(tag);
  for (const a of node.attributes) {
    const n = a.name;
    if (n.startsWith("wx:") || n === "hover-class" || n === "placeholder-class") continue;
    const v = interp(a.value, scope);
    if (n === "class") el.className = v;
    else if (n === "style") el.style.cssText = el.style.cssText + v;
    else if (n === "id") el.id = v;
    else if (n === "placeholder") el.placeholder = v;
    else if (n === "value") el.value = v;
    else if (n === "bindtap" || n === "catchtap") el.addEventListener("click", (ev) => { ev.stopPropagation(); page[v]({ currentTarget: { dataset: el.dataset } }); });
    else if (n === "bindinput") el.addEventListener("input", () => page[v]({ detail: { value: el.value } }));
    else if (n.startsWith("bindtouch")) el.addEventListener(n.slice(4), (ev) => { ev.preventDefault(); page[v]({ touches: touches(ev) }); }, { passive: false });
    else if (n.startsWith("data-")) el.dataset[n.slice(5)] = v;
    else if (n === "scroll-y") el.style.overflowY = "auto";
    else if (n === "scroll-top") {
      const key = el.className;
      const prev = scrolls[key];
      const top = prev && prev.prop === v ? prev.top : v;
      scrolls[key] = { prop: v, top };
      requestAnimationFrame(() => { el.scrollTop = top; });
      el.addEventListener("scroll", () => { scrolls[key].top = el.scrollTop; });
    }
  }
  node.childNodes.forEach((c) => renderNode(c, scope, el));
  parent.appendChild(el);
}
function render() {
  const host = document.getElementById("host");
  const old = document.getElementById("map-canvas");
  host.textContent = "";
  doc.documentElement.childNodes.forEach((c) => renderNode(c, page.data, host));
  if (old) document.getElementById("map-canvas").replaceWith(old);
}

load("app.js");
appObj.onLaunch();
load("pages/index/index.js");
page.setData = (patch) => {
  Object.assign(page.data, patch);
  const focused = document.activeElement && document.activeElement.dataset.field;
  render();
  if (focused) {
    const el = document.querySelector('input[data-field="' + focused + '"]');
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }
};
page.onLoad();
render();
page.onReady();
window.page = page;
`;

const html = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>html,body{margin:0;padding:0;overflow:hidden;width:100%;height:100%}input{border:0;outline:0;background:transparent}button{border:0;font-family:inherit}
.floor-scroll{scrollbar-width:none}
${css("app.wxss")}
${css("pages/index/index.wxss")}</style></head><body><div id="host"></div>
<script>const MODULES=${JSON.stringify(modules).replace(/</g, "\\u003c")};
const WXML=${JSON.stringify(read("pages/index/index.wxml")).replace(/</g, "\\u003c")};
${runtime}</script></body></html>`;
fs.writeFileSync(out, html);
console.log(`wrote ${out}`);
