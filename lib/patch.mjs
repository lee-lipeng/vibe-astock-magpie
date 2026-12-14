/** 对 Vibe AStock 源码的可逆补丁。预检整套文件后才动磁盘，未知标记一律保留并报错。 */
import fs from "node:fs";
import path from "node:path";
import { BLOCK_BEGIN, BLOCK_END, PRESET_PREFIX, inspectModelBlock } from "./models.mjs";

export { BLOCK_BEGIN, BLOCK_END };
export const MARK = "// magpie-plugin";
const JSX_MARK = "/* magpie-plugin */";
const FILES = {
  models: "lib/ai-models.ts",
  conn: "lib/aiConnection.ts",
  settings: "pages/Settings.tsx",
};
const MODEL_ANCHOR = '  { id: "custom", name: "其它 OpenAI 兼容端点",';
const PICK = '    setApiId(id); setModelName(modelNameForPreset(id)); setBaseURL(PROVIDER_BASE[m.provider] ?? "");';
const MANUAL_URL = '              <input value={baseURL} onChange={(e) => { setBaseURL(e.target.value); setMsg(""); setMsgErr(""); }}';
const REMOUNT = '  return API_MODELS.find((m) => m.provider === saved.provider && m.id === saved.model)?.id';
const OLD_PRESET = 'export const modelNameForPreset = (id: string): string => (id === "custom" ? "" : id);';

const insert = (id, file, find, line, before = false) => ({
  id, file, find, line: `${line} ${MARK}`, before,
});
const rewrite = (id, file, find, line) => ({ id, file, find, line: `${line} ${MARK}`, restore: find });

/** 修改 key 只发生在用户切换预设或编辑地址时，不改变首次加载的同一份连接。 */
export function patchSpecs(baseURL) {
  return [
    insert("type-union", "models", "export type ProviderId =", '  | "magpie"'),
    insert("provider-base", "models", '  "openai-compatible": "",', `  magpie: ${JSON.stringify(baseURL)},`, true),
    rewrite("remount", "models", REMOUNT,
      `  return API_MODELS.find((m) => m.provider === saved.provider && m.id === (m.provider === "magpie" ? "${PRESET_PREFIX}" + saved.model : saved.model))?.id`),
    insert("source-label", "conn", '  glm: "智谱 GLM API", kimi: "Kimi API", qwen: "通义千问 API",', '  magpie: "Magpie 网关",'),
    insert("scoped-key", "settings", PICK,
      '    if (!apiKey || providerOfModel(apiId) !== m.provider || baseURL !== (PROVIDER_BASE[m.provider] ?? "")) setApiKey(m.provider === "magpie" ? "magpie" : "");'),
    rewrite("raw-model", "settings", PICK,
      `    setApiId(id); setModelName(m.provider === "magpie" ? id.slice(${PRESET_PREFIX.length}) : modelNameForPreset(id)); setBaseURL(PROVIDER_BASE[m.provider] ?? "");`),
    {
      id: "manual-url", file: "settings", find: MANUAL_URL, restore: MANUAL_URL,
      line: MANUAL_URL.replace("setBaseURL(e.target.value);", `if (e.target.value !== baseURL) setApiKey(""); ${JSX_MARK} setBaseURL(e.target.value);`),
    },
  ];
}

const LEGACY = [
  rewrite("preset-no-model", "models", OLD_PRESET, OLD_PRESET.replace('id === "custom"', 'id === "custom" || id === "magpie"')),
  insert("default-key", "settings", PICK, '    if (m.provider === "magpie" && !apiKey) setApiKey("magpie");'),
];

function filePath(root, file) {
  return path.join(root, "desktop/src/verticals/finance", FILES[file]);
}

export function patchFiles(repoRoot) {
  return Object.keys(FILES).map((file) => filePath(repoRoot, file));
}

export function modelsFilePath(repoRoot) {
  return filePath(repoRoot, "models");
}

export function patchesFor(repoRoot, baseURL = "") {
  return patchSpecs(baseURL).map((spec) => ({ ...spec, path: filePath(repoRoot, spec.file) }));
}

function rowsOf(text) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  if (eol === "\r\n" && /(^|[^\r])\n/.test(text)) throw new Error("补丁目标混用换行符，拒绝改动");
  return { rows: text.split(eol), eol };
}

function result(text, next) {
  return { text: next, state: text === next ? "already" : "applied" };
}

export function applyPatchToText(text, patch) {
  const { rows, eol } = rowsOf(text);
  if (rows.includes(patch.line)) return result(text, text);
  const i = rows.indexOf(patch.find);
  if (i === -1 || i !== rows.lastIndexOf(patch.find)) return { text, state: "anchor-missing" };
  if (patch.restore) rows[i] = patch.line;
  else rows.splice(patch.before ? i : i + 1, 0, patch.line);
  return result(text, rows.join(eol));
}

export function upsertModelBlock(text, block) {
  const { rows, eol } = rowsOf(text);
  const current = inspectModelBlock(text);
  const incoming = inspectModelBlock(block);
  const lines = block.split(/\r?\n/);
  if (!incoming || incoming.begin !== 0 || incoming.end !== lines.length - 1) throw new Error("模型清单格式错误");
  if (current) {
    rows.splice(current.begin, current.end - current.begin + 1, ...lines);
  } else {
    const targets = rows.filter((row) => row.startsWith(MODEL_ANCHOR));
    if (targets.length !== 1) return { text, state: "anchor-missing" };
    rows.splice(rows.indexOf(targets[0]), 0, ...lines);
  }
  return result(text, rows.join(eol));
}

const KNOWN = [...patchSpecs(""), ...LEGACY];
const BASE_ROW = /^  magpie: ("(?:[^"\\]|\\.)*"), \/\/ magpie-plugin$/;

/** 只还原精确匹配的行；不按子串删除用户代码。旧版重复的地址行在升级时合并。 */
function inspectText(text, file) {
  const { rows, eol } = rowsOf(text);
  const block = inspectModelBlock(text);
  if (block && file && file !== "models") throw new Error("Magpie 模型清单位置异常");
  if (block) rows.splice(block.begin, block.end - block.begin + 1);
  const ids = [];
  const bases = [];
  const clean = [];
  for (const line of rows) {
    if (!line.includes(MARK) && !line.includes(JSX_MARK)) {
      clean.push(line);
      continue;
    }
    const match = BASE_ROW.exec(line);
    if (match && (!file || file === "models")) {
      bases.push(JSON.parse(match[1]));
      ids.push("provider-base");
      continue;
    }
    const spec = KNOWN.find((p) => (!file || p.file === file) && p.line === line);
    if (!spec || ids.includes(spec.id)) throw new Error("Magpie 补丁行已修改或重复，请先检查 git diff");
    if (spec.restore) clean.push(spec.restore);
    ids.push(spec.id);
  }
  return { clean: clean.join(eol), block, ids, bases };
}

export function revertPatchesFromText(text) {
  return inspectText(text).clean;
}

function inspectRepo(repoRoot) {
  const files = [];
  const root = fs.realpathSync(repoRoot);
  for (const file of Object.keys(FILES)) {
    const target = filePath(repoRoot, file);
    if (!fs.existsSync(target)) continue;
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.nlink !== 1 || fs.realpathSync(target) !== filePath(root, file)) {
      throw new Error(`拒绝修改链接或非普通文件：${target}`);
    }
    const text = fs.readFileSync(target, "utf8");
    files.push({ file, target, text, ...inspectText(text, file) });
  }
  const models = files.find((f) => f.file === "models");
  const block = models?.block;
  const ids = files.flatMap((f) => f.ids);
  const patched = Boolean(ids.length || block);
  if (patched) {
    const expected = block?.legacy
      ? ["type-union", "provider-base", "preset-no-model", "source-label", "default-key"]
      : KNOWN.filter((s) => !LEGACY.includes(s)).map((s) => s.id);
    if (!block || expected.some((id) => !ids.includes(id)) || ids.some((id) => !expected.includes(id))
      || (!block.legacy && models.bases.length !== 1)) {
      throw new Error("Magpie 补丁不完整，拒绝覆盖或卸载，请先检查 git diff");
    }
  }
  return { files, patched, block, baseURL: models?.bases.at(-1) ?? null };
}

function commitFiles(edits, dryRun) {
  const changed = edits.filter(({ text, next }) => text !== next);
  if (!dryRun) {
    for (const { target, text } of changed) {
      if (fs.readFileSync(target, "utf8") !== text) throw new Error(`文件已变更，拒绝覆盖：${target}`);
    }
    for (const { target, next } of changed) fs.writeFileSync(target, next, "utf8");
  }
  return changed.map(({ target }) => target);
}

/** 安装或升级旧版。先在内存里完整重建，避免落下半套补丁。 */
export function applyPatches({ repoRoot, baseURL, block, dryRun = false, refreshOnly = false }) {
  const state = inspectRepo(repoRoot);
  if (refreshOnly && (!state.patched || state.block.legacy || state.baseURL !== baseURL)) {
    throw new Error("下拉补丁未安装、版本过旧或网关已变化，请先用 install 安装或更新");
  }
  if (state.files.length !== Object.keys(FILES).length) throw new Error("缺少前端源文件，若只安装模板请使用 --no-ui");
  const applied = [], skipped = [];
  const edits = state.files.map(({ file, target, text, clean }) => {
    let next = clean;
    const specs = patchSpecs(baseURL).filter((p) => p.file === file);
    if (file === "models") {
      if (/^\s*\{ id: "magpie:/m.test(clean) || /^\s*magpie:/m.test(clean)) throw new Error("与已有 Magpie 预设冲突");
      const update = upsertModelBlock(clean, block);
      if (update.state === "anchor-missing") throw new Error("模型清单锚点缺失或重复，请检查版本或用 --no-ui");
      next = update.text;
    }
    for (const spec of specs) {
      const update = applyPatchToText(next, spec);
      if (update.state === "anchor-missing") throw new Error(`补丁 ${spec.id} 锚点缺失或重复，请检查版本或用 --no-ui`);
      next = update.text;
    }
    if (refreshOnly) {
      const expected = file === "models" ? upsertModelBlock(text, block).text : text;
      if (next !== expected) throw new Error("下拉补丁不完整，请重新 install");
    }
    for (const spec of specs) {
      if (!text.split(/\r?\n/).includes(spec.line)) applied.push(spec.id);
      else skipped.push({ id: spec.id, why: "已应用" });
    }
    if (file === "models") {
      if (upsertModelBlock(text, block).state === "applied") applied.push("model-entries");
      else skipped.push({ id: "model-entries", why: "已应用" });
    }
    return { target, text, next };
  });
  return { applied, skipped, files: commitFiles(edits, dryRun) };
}

export function refreshModels(options) {
  return applyPatches({ ...options, refreshOnly: true });
}

export function revertPatches({ repoRoot, dryRun = false }) {
  const { files } = inspectRepo(repoRoot);
  return commitFiles(files.map(({ target, text, clean }) => ({ target, text, next: clean })), dryRun);
}

export function patchState({ repoRoot }) {
  try {
    const { patched, files, block, baseURL } = inspectRepo(repoRoot);
    const errors = block?.legacy ? ["旧版补丁，请运行 install 升级"] : [];
    return {
      patched, complete: patched && !errors.length, legacy: Boolean(block?.legacy), errors, baseURL, modelIds: block?.ids ?? [],
      files: files.filter(({ text, clean }) => text !== clean).map(({ target }) => target),
    };
  } catch (e) {
    return { patched: true, complete: false, legacy: false, errors: [e.message], files: [], baseURL: null, modelIds: [] };
  }
}
