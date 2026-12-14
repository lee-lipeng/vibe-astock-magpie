/**
 * 模板和安装凭据均归数据根所有；不向上游 provider schema 塞私有字段。
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_BASE = "http://127.0.0.1:3425/v1";
const TEMPLATE_SRC = new URL("../provider.json", import.meta.url);
const MAX_LIST_BYTES = 4 * 1024 * 1024;

export function findRepo(start = process.cwd()) {
  let dir = path.resolve(start);
  for (let depth = 0; depth < 8; depth++) {
    if (fs.existsSync(path.join(dir, "orchestrator", "src", "providers.ts"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function readJson(raw, label) {
  try {
    return JSON.parse(raw);
  } catch {
    // JSON.parse 的错误可能包含原文片段。
    throw new Error(label + " 不是合法 JSON");
  }
}

/** 对齐上游 data_root.ts：显式路径相对 cwd，其余相对仓库。 */
export function dataRootOf(repoRoot, override) {
  if (typeof override === "string" && override.trim()) return path.resolve(override);
  if (process.env.VRA_DATA_ROOT) return path.resolve(repoRoot, process.env.VRA_DATA_ROOT);
  const file = path.join(repoRoot, "vibe-research.config.json");
  if (!fs.existsSync(file)) return path.resolve(repoRoot, ".local");
  const configured = readJson(fs.readFileSync(file, "utf8"), "产品配置")?.paths?.data_root;
  if (configured !== undefined && (typeof configured !== "string" || !configured.trim())) {
    throw new Error("产品配置 paths.data_root 必须是非空路径");
  }
  return path.resolve(repoRoot, configured ?? ".local");
}

export function templatePath(dataRoot) {
  return path.join(dataRoot, "providers", "magpie.json");
}

export function readTemplate() {
  return readJson(fs.readFileSync(TEMPLATE_SRC, "utf8"), "内置模板");
}

/** 解析后使用规范化地址；不要把未校验的输入原样写入日志或源码。 */
export function normalizeBaseURL(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!URL.canParse(raw) || /[\\\s<>{}\u0000-\u001f\u007f]/u.test(raw)) {
    throw new Error("网关地址不是合法 URL");
  }
  const url = new URL(raw);
  if (url.username || url.password || /[?#]/.test(raw)) {
    throw new Error("网关地址不能带用户名密码、查询参数或片段；凭据请填到 API Key");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("网关地址只支持 http / https");
  }
  if (!/^https?:\/\/[^/]/i.test(raw)) throw new Error("网关地址不是合法 URL");
  if (url.protocol === "http:" && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(raw)) {
    throw new Error("远程网关必须用 https；http 只允许 localhost / 127.0.0.1 / [::1]");
  }
  return url.href.replace(/\/+$/, "");
}

export function validModel(id) {
  return typeof id === "string" && id.length > 0 && id === id.trim() &&
    !id.startsWith("--") && !/[\u0000-\u001f\u007f-\u009f]/u.test(id);
}

/** 限制解压后的总字节数，避免把意外的大响应整体交给 JSON.parse。 */
async function readModels(res) {
  if (!res.body) throw new Error("模型清单为空");
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_LIST_BYTES) throw new Error("模型清单超过 4 MiB");
    chunks.push(chunk);
  }
  const body = readJson(Buffer.concat(chunks).toString("utf8"), "模型清单");
  if (!Array.isArray(body?.data)) throw new Error("模型清单缺少 data 数组");
  const seen = new Set();
  const models = [];
  for (const model of body.data) {
    if (!validModel(model?.id)) throw new Error("模型清单中存在无效 ID");
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    models.push(model);
  }
  if (!models.length) throw new Error("模型清单为空");
  return models;
}

export async function probeModels(baseURL, key = "magpie") {
  const url = normalizeBaseURL(baseURL) + "/models";
  let res;
  try {
    res = await fetch(url, {
      headers: { Authorization: "Bearer " + key },
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
  } catch (error) {
    const offline = error.name === "TimeoutError" ||
      ["ECONNREFUSED", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH", "ENOTFOUND"].includes(error.cause?.code);
    return { ok: false, url, offline, why: offline ? "网关未启动、不可达或连接超时" : "连接失败，请检查网关及证书" };
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    const hint = res.status >= 300 && res.status < 400 ? "不跟随跳转，请填写最终地址"
      : res.status === 401 || res.status === 403 ? "请检查 Magpie 网关的本地 key" : "请检查网关地址";
    return { ok: false, url, why: "HTTP " + res.status + "，" + hint };
  }
  try {
    const models = await readModels(res);
    return { ok: true, url, models, ids: models.map((m) => m.id) };
  } catch {
    return { ok: false, url, why: "未读到有效模型清单，请检查响应格式、超时与大小（最多 4 MiB）" };
  }
}

export function pickModel(ids) {
  return ids?.find((id) => id.startsWith("auto/")) ?? ids?.[0] ?? null;
}

export function effectivePair(template) {
  return {
    baseURL: normalizeBaseURL(template.direct?.base_url ?? template.base_url),
    model: template.direct?.default_model ?? template.default_model,
  };
}

function validateTemplate(template) {
  if (template?.id !== "magpie" || template.env_key !== "MAGPIE_API_KEY" ||
      typeof template.name !== "string" || !template.name.trim() ||
      (template.default_model !== null && !validModel(template.default_model))) {
    throw new Error("请检查 Magpie 模板的 id、name、env_key 和 default_model");
  }
  normalizeBaseURL(template.base_url);
  const d = template.direct;
  if (d !== undefined) {
    if (typeof d?.supported !== "boolean" || !["prompt", "server_schema"].includes(d.structured_output) ||
        (d.default_model != null && !validModel(d.default_model))) throw new Error("Magpie 模板 direct 段无效");
    if (d.base_url != null) normalizeBaseURL(d.base_url);
  }
}

const digest = (text) => createHash("sha256").update(text).digest("hex");
const serialize = (value) => JSON.stringify(value, null, 2) + "\n";

function readRegular(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error("模板或安装记录不是普通文件，已停止");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/** 安装记录只防误操作，不把用户维护的模板自动认作插件所有。 */
export function readInstalled(dataRoot) {
  const file = templatePath(dataRoot);
  const dir = path.dirname(file);
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error("providers 必须是普通目录，不能是符号链接");
  const marker = path.join(dir, ".magpie-install.sha256");
  const original = readRegular(file);
  const receipt = readRegular(marker);
  const template = original === null ? null : readJson(original, "Magpie 模板");
  if (original !== null) validateTemplate(template);
  const owned = original !== null && receipt === digest(original) + "\n";
  return { file, marker, original, template, owned, receipt };
}

function requireManaged(state) {
  if (!state.owned && (state.original !== null || state.receipt !== null)) {
    throw new Error("模板未由本版本安装或已被手动修改，拒绝覆盖或删除。请先备份并移走 magpie.json 和已有的 .magpie-install.sha256");
  }
}

function atomicWrite(file, text) {
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function persist(state, next, managed) {
  const text = serialize(next);
  fs.mkdirSync(path.dirname(state.file), { recursive: true });
  atomicWrite(state.file, text);
  if (managed) {
    try {
      atomicWrite(state.marker, digest(text) + "\n");
    } catch (error) {
      if (state.original === null) fs.unlinkSync(state.file);
      else atomicWrite(state.file, state.original);
      throw error;
    }
  }
}

export function writeVerifiedTemplate(dataRoot, original, next) {
  const state = readInstalled(dataRoot);
  if (state.original !== original) throw new Error("运行期间模板已变更，未写回；请按当前配置重新运行 verify");
  validateTemplate(next);
  persist(state, next, state.owned);
}

/** 只有有效端点与模型都相同，才能继续使用原有 direct 结论。 */
export function installTemplate({ dataRoot, baseURL, model, dryRun = false, expected }) {
  const state = readInstalled(dataRoot);
  requireManaged(state);
  if (expected !== undefined && expected !== state.original) throw new Error("模板已变更，请重新安装");
  const base = readTemplate();
  const previous = state.template && effectivePair(state.template);
  const endpoint = normalizeBaseURL(baseURL ?? previous?.baseURL ?? base.base_url);
  const sameEndpoint = previous?.baseURL === endpoint;
  const selected = model ?? (sameEndpoint ? previous.model : null);
  const template = { ...base, base_url: endpoint, default_model: selected };
  if (sameEndpoint && previous.model === selected && state.template.direct) template.direct = state.template.direct;
  validateTemplate(template);
  const same = JSON.stringify(state.template) === JSON.stringify(template);
  if (!dryRun && !same) persist(state, template, true);
  return { path: state.file, template, action: !state.template ? "created" : same ? "unchanged" : "updated" };
}

export function uninstallTemplate({ dataRoot, dryRun = false }) {
  const state = readInstalled(dataRoot);
  requireManaged(state);
  if (state.owned && !dryRun) {
    fs.unlinkSync(state.file);
    fs.unlinkSync(state.marker);
  }
  return { removed: state.owned, path: state.file };
}
