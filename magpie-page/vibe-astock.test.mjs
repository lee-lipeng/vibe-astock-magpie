// 页面包的检查：不声明权限、不读 magpie 数据、不发请求，文案中英齐全，桥在自家脚本之前加载。
// 跑：bun test
import { expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { runInNewContext } from "node:vm"

const dir = import.meta.dir
const page = join(dir, "page")
const read = (f) => readFileSync(join(page, f), "utf8")
const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))

// strings.js 是普通脚本，按页面加载它的方式跑一遍
const scope = {}
new Function("globalThis", read("strings.js"))(scope)
const TEXT = scope.VibeAStockText

test("declares no permissions and reads nothing", () => {
  expect(pkg.magpie.permissions).toEqual([])
  for (const f of readdirSync(page).filter((name) => name.endsWith(".js"))) {
    const src = read(f)
    // 没有 magpie.read，也就没有它能碰到的数据
    expect(src).not.toMatch(/\bmagpie\.read\(/)
    // 框的 CSP 本来就禁网，脚本里也不该出现这些入口
    expect(src).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts/)
  }
})

test("loads the bridge before its own script", () => {
  const html = read("index.html")
  const bridge = html.indexOf('src="_magpie/bridge.js"')
  const own = html.indexOf('src="page.js"')
  expect(bridge).toBeGreaterThan(-1)
  expect(own).toBeGreaterThan(bridge)
})

test("no inline scripts or styles", () => {
  const html = read("index.html")
  expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/)
  expect(html).not.toMatch(/<style/)
})

test("every string the page asks for exists in both languages", () => {
  const html = read("index.html")
  const keys = new Set([...html.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]))
  keys.add("manual")
  keys.add("copied")
  expect(keys.size).toBeGreaterThan(0)
  for (const key of keys) {
    expect(TEXT.zh[key], `zh is missing ${key}`).toBeTruthy()
    expect(TEXT.en[key], `en is missing ${key}`).toBeTruthy()
  }
})

test("no model name is baked in, and the address is shown as the default", () => {
  const html = read("index.html")
  expect(html).not.toMatch(/auto\/|codex\/|kimi-code/)
  expect(html).toContain("127.0.0.1:3425/v1")
})

// 在隔离上下文里执行真实页面脚本；宿主桥、剪贴板和计时器由测试控制。
function mount({ ready = Promise.resolve({ lang: "en" }), writeText } = {}) {
  const timers = new Set()
  const status = { textContent: "" }
  const input = {
    value: "http://127.0.0.1:3425/v1", selected: false,
    getAttribute() { return "Base URL" },
    addEventListener() {}, focus() {}, select() { this.selected = true },
  }
  const button = {
    dataset: { copy: "addr", i18n: "copy" },
    addEventListener(name, handler) { this[name] = handler },
    setAttribute(name, value) { this[name] = value },
  }
  const document = {
    documentElement: {},
    getElementById(id) { return id === "addr" ? input : id === "copy-status" ? status : null },
    querySelectorAll(selector) { return selector === "input[readonly]" ? [input] : [button] },
  }
  const magpie = { ready, onTheme(handler) { this.change = handler } }
  const loaded = runInNewContext(read("page.js"), {
    navigator: { language: "zh-CN", clipboard: writeText ? { writeText } : undefined },
    document, magpie, VibeAStockText: TEXT,
    setTimeout(fn) { timers.add(fn); return fn },
    clearTimeout(fn) { timers.delete(fn) },
  })
  return { button, input, status, magpie, timers, loaded }
}

test("repeated copies restore the current locale, not an older feedback label", async () => {
  const writes = []
  const { button, input, status, timers, loaded, magpie } = mount({ writeText: (value) => writes.push(value) })
  await loaded
  expect(button.textContent).toBe(TEXT.en.copy)
  await button.click()
  await button.click()
  expect(writes).toEqual([input.value, input.value])
  expect(timers.size).toBe(1)
  magpie.change({ lang: "zh-TW" })
  expect(button.textContent).toBe(TEXT.zh.copied)
  expect(button["aria-label"]).toBe("复制 Base URL")
  for (const timer of timers) timer()
  expect(button.textContent).toBe(TEXT.zh.copy)
  expect(status.textContent).toBe("")
})

test("late clipboard resolution cannot replace more recent manual-copy feedback", async () => {
  let finish
  const pending = new Promise((resolve) => { finish = resolve })
  let calls = 0
  const { input, button, status, loaded, timers } = mount({
    writeText: () => ++calls === 1 ? pending : Promise.reject(new Error("clipboard denied")),
  })
  await loaded
  const first = button.click()
  await button.click()
  finish()
  await first
  expect(input.selected).toBe(true)
  expect(button.textContent).toBe(TEXT.en.manual)
  expect(status.textContent).toBe(TEXT.en.manual)
  expect(timers.size).toBe(1)
})

test("clipboard fallback works before the bridge is ready and after its rejection", async () => {
  let reject
  const ready = new Promise((_, fail) => { reject = fail })
  const { button, input, loaded } = mount({ ready })
  expect(button.textContent).toBe(TEXT.zh.copy)
  await button.click()
  expect(button.textContent).toBe(TEXT.zh.manual)
  expect(input.selected).toBe(true)
  reject(new Error("bridge unavailable"))
  await loaded
  expect(button.textContent).toBe(TEXT.zh.manual)
})
