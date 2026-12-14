/**
 * Vibe AStock × magpie 页面脚本。
 * 只跟随语言、填文案、复制输入框里的值，不读取账号或模型，不发网络请求。
 */
(async () => {
  const TEXT = globalThis.VibeAStockText;
  const locale = (value) => String(value ?? "").toLowerCase().startsWith("zh") ? "zh" : "en";
  let lang = locale(navigator.language);
  const t = (key) => TEXT[lang]?.[key] ?? TEXT.en[key] ?? "";
  const status = document.getElementById("copy-status");
  // 剪贴板与选择区都是页面共享的。后一次点击取代上一次，连同未完成的写入提示。
  let active = null;

  function paint() {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    for (const node of document.querySelectorAll("[data-i18n]")) {
      node.textContent = t(node.dataset.i18n);
      if (node.dataset.copy) {
        const label = document.getElementById(node.dataset.copy)?.getAttribute("aria-label");
        if (label) node.setAttribute("aria-label", t("copy") + " " + label);
      }
    }
    if (active?.hint) showHint(active);
  }

  function showHint(action) {
    action.button.textContent = t(action.hint);
    status.textContent = t(action.hint);
  }

  function resetHint() {
    if (!active) return;
    clearTimeout(active.timer);
    active.button.textContent = t(active.button.dataset.i18n);
    status.textContent = "";
    active = null;
  }

  /** 先选中：沙箱拒绝剪贴板时仍可手动复制。 */
  async function copy(input, button) {
    resetHint();
    const action = { button };
    active = action;
    input.focus();
    input.select();
    try {
      await navigator.clipboard.writeText(input.value);
      action.hint = "copied";
    } catch {
      action.hint = "manual";
    }
    if (active !== action) return;
    showHint(action);
    action.timer = setTimeout(resetHint, 1600);
  }

  for (const input of document.querySelectorAll("input[readonly]")) {
    const select = () => input.select();
    input.addEventListener("focus", select);
    input.addEventListener("click", select);
  }

  for (const button of document.querySelectorAll("[data-copy]")) {
    const input = document.getElementById(button.dataset.copy);
    if (input) button.addEventListener("click", () => copy(input, button));
  }

  // 不阻塞首屏与复制。宿主桥尚未就绪或在浏览器中独立打开时，先用浏览器语言。
  paint();
  if (typeof magpie !== "undefined" && magpie?.ready) {
    const applyTheme = (theme) => {
      lang = locale(theme?.lang ?? navigator.language);
      paint();
    };
    try {
      applyTheme(await magpie.ready);
      magpie.onTheme?.(applyTheme);
    } catch {
      // 桥不可用时保留当前语言与交互。
    }
  }
})();
