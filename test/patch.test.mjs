/**
 * 纯函数测试：补丁的幂等 / 可逆 / 换行安全 / 锚点缺失，模型清单块，模板与地址处理。
 * 跑：npm test
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  BLOCK_BEGIN,
  BLOCK_END,
  MARK,
  applyPatchToText,
  applyPatches,
  patchFiles,
  patchState,
  refreshModels,
  revertPatches,
  patchSpecs,
  revertPatchesFromText,
  upsertModelBlock,
} from "../lib/patch.mjs";
import { countModelEntries, renderModelBlock, toModelEntries } from "../lib/models.mjs";
import { dataRootOf, installTemplate, normalizeBaseURL, pickModel, templatePath, writeVerifiedTemplate } from "../lib/install.mjs";

const BASE = "http://127.0.0.1:3425/v1";

const MODELS_SAMPLE = `export type ProviderId =
  | "deepseek" | "silicon"
  | "openai-compatible"
  | "cli-codex" | "cli-claude" | "cli-codebuddy";

export const PROVIDER_BASE: Partial<Record<ProviderId, string>> = {
  deepseek: "https://api.deepseek.com",
  "openai-compatible": "",
};

export const AI_MODELS: ModelConfig[] = [
  { id: "gpt-5.4", name: "OpenAI GPT-5.4", description: "x", provider: "openai-api" },
  { id: "custom", name: "其它 OpenAI 兼容端点", description: "任意", provider: "openai-compatible" },
];

export const API_MODELS = AI_MODELS;
export function apiPresetForSaved(saved: { provider: string; model: string }): string {
  return API_MODELS.find((m) => m.provider === saved.provider && m.id === saved.model)?.id
    ?? "custom";
}
export const modelNameForPreset = (id: string): string => (id === "custom" ? "" : id);
`;

const CONN_SAMPLE = `const SOURCE_LABELS: Record<string, string> = {
  glm: "智谱 GLM API", kimi: "Kimi API", qwen: "通义千问 API",
};
`;

const SETTINGS_SAMPLE = `  const pickApi = (id: string) => {
    const m = API_MODELS.find((x) => x.id === id);
    if (!m) return;
    setApiId(id); setModelName(modelNameForPreset(id)); setBaseURL(PROVIDER_BASE[m.provider] ?? "");
    setMsg(""); setMsgErr("");
  };
              <input value={baseURL} onChange={(e) => { setBaseURL(e.target.value); setMsg(""); setMsgErr(""); }}
`;

const ENTRIES = [
  { id: "auto/glm-5.3-flash", name: "GLM-5.3-Flash", description: "auto/glm-5.3-flash · 1.0M" },
  { id: "codex/gpt-6-sol", name: "GPT-6-Sol", description: "codex/gpt-6-sol · 500K" },
];

/** 对某个文件的样本依次应用单行补丁 */
function patchText(text, file, baseURL = BASE) {
  let out = text;
  const states = [];
  for (const spec of patchSpecs(baseURL).filter((s) => s.file === file)) {
    const result = applyPatchToText(out, spec);
    out = result.text;
    states.push({ id: spec.id, state: result.state });
  }
  return { out, states };
}

test("models 文件的三处单行补丁都能打上，且都带标记", () => {
  const { out, states } = patchText(MODELS_SAMPLE, "models");
  assert.deepEqual(
    states.map((s) => s.state),
    ["applied", "applied", "applied"],
  );
  assert.equal(out.split(MARK).length - 1, 3);
  assert.match(out, /\| "magpie" \/\/ magpie-plugin/);
  assert.match(out, /magpie: "http:\/\/127\.0\.0\.1:3425\/v1", \/\/ magpie-plugin/);
  assert.match(out, /"magpie:" \+ saved.model/);
});

test("重复打补丁幂等（第二次全部 already，文本不变）", () => {
  const once = patchText(MODELS_SAMPLE, "models").out;
  const twice = patchText(once, "models");
  assert.deepEqual(
    twice.states.map((s) => s.state),
    ["already", "already", "already"],
  );
  assert.equal(twice.out, once);
});

test("摘掉补丁后与原文逐字节一致", () => {
  const once = patchText(MODELS_SAMPLE, "models").out;
  assert.equal(revertPatchesFromText(once), MODELS_SAMPLE);
});

test("CRLF 文件：插入行用 CRLF，摘下后仍与原文件逐字节一致", () => {
  const crlf = MODELS_SAMPLE.replace(/\n/g, "\r\n");
  const patched = patchText(crlf, "models").out;
  assert.ok(patched.includes('| "magpie" // magpie-plugin\r\n'), "插入行应跟随文件用 CRLF");
  assert.ok(!/[^\r]\n/.test(patched), "不应混进裸 LF");
  assert.equal(revertPatchesFromText(patched), crlf);
});

test("锚点缺失时不动文件（上游改结构也不会改坏）", () => {
  const weird = 'export type ProviderId = | "a";\n';
  const { out, states } = patchText(weird, "models");
  assert.equal(out, weird);
  assert.ok(states.every((s) => s.state === "anchor-missing"));
});

test("标签补丁另起一行，不会吃掉原来的 glm / kimi / qwen", () => {
  const { out } = patchText(CONN_SAMPLE, "conn");
  assert.match(out, /magpie: "Magpie 网关"/);
  assert.match(out, /glm: "智谱 GLM API"/);
  assert.equal(revertPatchesFromText(out), CONN_SAMPLE);
});

test("切换供应商或地址时重设 key；同一网关切换模型时保留 key", () => {
  const { out, states } = patchText(SETTINGS_SAMPLE, "settings");
  assert.ok(states.every((s) => s.state === "applied"));
  assert.equal(revertPatchesFromText(out), SETTINGS_SAMPLE);
  const rows = out.split("\n");
  const pick = rows.filter((line) => line.startsWith("    setApiId") || line.startsWith("    if (!apiKey")).join("\n");
  const handle = new Function("m", "apiId", "baseURL", "apiKey", "PROVIDER_BASE", `
    const id = m.id;
    const providerOfModel = (id) => id.split(":")[0];
    const modelNameForPreset = (id) => id;
    const setApiId = () => {}, setBaseURL = () => {};
    let key = apiKey, model;
    const setApiKey = (s) => key = s, setModelName = (s) => model = s;
    ${pick}
    return {key, model};
  `);
  const gateway = {provider: "magpie", id: "magpie:gpt-5.4"};
  const other = {provider: "official", id: "gpt-5.4"};
  const bases = {magpie: BASE, official: "https://example.com"};
  assert.deepEqual(handle(gateway, "official", bases.official, "fixture", bases), {key: "magpie", model: "gpt-5.4"});
  assert.deepEqual(handle(gateway, "magpie:old", BASE, "fixture", bases), {key: "fixture", model: "gpt-5.4"});
  assert.equal(handle(gateway, "magpie:old", bases.official, "fixture", bases).key, "magpie");
  assert.equal(handle(other, "magpie:old", BASE, "fixture", bases).key, "");
  assert.match(out, /if \(e.target.value !== baseURL\) setApiKey\(""\);/);
});

test("原始模型 id 与下拉预设分离，同名官方模型和手填选项不串台", () => {
  const block = renderModelBlock(toModelEntries([{ id: "gpt-5.4" }, { id: "custom" }, { id: "gpt-5.4" }]));
  const patched = upsertModelBlock(patchText(MODELS_SAMPLE, "models").out, block).text;
  assert.equal(countModelEntries(patched), 2);
  const modelRows = patched.match(/^  \{ id: .* \},$/gm);
  const lookup = patched.split("\n").find((line) => line.includes("return API_MODELS.find"));
  const resolve = new Function("saved", `const API_MODELS = [\n${modelRows.join("\n")}\n];\n${lookup}\n ?? "custom";`);
  assert.equal(resolve({ provider: "magpie", model: "gpt-5.4" }), "magpie:gpt-5.4");
  assert.equal(resolve({ provider: "openai-api", model: "gpt-5.4" }), "gpt-5.4");
  assert.equal(resolve({ provider: "magpie", model: "custom" }), "magpie:custom");
});

test("模型清单块：插入、刷新、摘除", () => {
  const block = renderModelBlock(ENTRIES);
  assert.ok(block.startsWith(BLOCK_BEGIN));
  assert.ok(block.trimEnd().endsWith(BLOCK_END));

  const inserted = upsertModelBlock(MODELS_SAMPLE, block);
  assert.equal(inserted.state, "applied");
  assert.equal(countModelEntries(inserted.text), 2);
  // 插在「其它 OpenAI 兼容端点」之前，custom 那条还在
  assert.ok(inserted.text.indexOf(BLOCK_END) < inserted.text.indexOf('{ id: "custom"'));
  assert.match(inserted.text, /\{ id: "custom", name: "其它 OpenAI 兼容端点"/);

  const refreshed = upsertModelBlock(inserted.text, renderModelBlock([ENTRIES[0]]));
  assert.equal(refreshed.state, "applied");
  assert.equal(countModelEntries(refreshed.text), 1);
  assert.equal(refreshed.text.split(BLOCK_BEGIN).length - 1, 1, "不能出现两个块");

  assert.equal(upsertModelBlock(refreshed.text, renderModelBlock([ENTRIES[0]])).state, "already");
  assert.equal(revertPatchesFromText(refreshed.text), MODELS_SAMPLE);
});

test("模型清单块跟随 CRLF，摘下后与原文件一致", () => {
  const crlf = MODELS_SAMPLE.replace(/\n/g, "\r\n");
  const { text } = upsertModelBlock(crlf, renderModelBlock(ENTRIES));
  assert.ok(text.split(BLOCK_BEGIN)[1].startsWith(" 由"), "块首行是标记行");
  assert.ok(text.includes('provider: "magpie" },\r\n'), "条目行以 CRLF 结尾");
  assert.ok(!/[^\r]\n/.test(text));
  assert.equal(revertPatchesFromText(text), crlf);
});

test("网关没有模型时，清单块仍放一条可手填的兜底项", () => {
  const block = renderModelBlock([]);
  assert.match(block, /id: "magpie:"/);
  assert.equal(countModelEntries(block), 1);
});

test("网关清单 → 下拉条目：去重、标签兜底、上下文格式化", () => {
  const entries = toModelEntries([
    { id: "auto/glm-5.3-flash", magpie_label: "GLM-5.3-Flash · routing group", context_window: 1_000_000 },
    { id: "auto/glm-5.3-flash", magpie_label: "重复", context_window: 1 },
    { id: "codex/gpt-6-sol", context_window: 500_000 },
    { magpie_label: "没有 id" },
  ]);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, "Magpie · GLM-5.3-Flash · routing group");
  assert.equal(entries[0].description, "auto/glm-5.3-flash · 1.0M");
  assert.equal(entries[1].name, "Magpie · codex/gpt-6-sol", "没有标签就用 id");
  assert.equal(entries[1].description, "codex/gpt-6-sol · 500K");
});

test("网关地址规范化：去尾斜杠、放行 https 与本机 http、拒绝远程 http 与凭据", () => {
  assert.equal(normalizeBaseURL("http://127.0.0.1:3425/v1/"), BASE);
  assert.equal(normalizeBaseURL("  https://gw.example.com/v1  "), "https://gw.example.com/v1");
  assert.equal(normalizeBaseURL("http://localhost:3425/v1"), "http://localhost:3425/v1");
  assert.throws(() => normalizeBaseURL("http://192.168.1.20:3425/v1"), /https/);
  assert.throws(() => normalizeBaseURL("http://user:pass@127.0.0.1:3425/v1"), /用户名密码/);
  assert.throws(() => normalizeBaseURL("ftp://127.0.0.1/v1"), /只支持 http/);
  assert.throws(() => normalizeBaseURL("not a url"), /合法 URL/);
  assert.throws(() => normalizeBaseURL(""), /合法 URL/);
});

test("默认模型优先取路由组", () => {
  assert.equal(pickModel(["trae-cn/glm-5.3", "auto/glm-5.3-flash"]), "auto/glm-5.3-flash");
  assert.equal(pickModel(["only/model"]), "only/model");
  assert.equal(pickModel([]), null);
});

test("模板安装：显式参数优先，未给时沿用已装的值", () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-test-"));
  try {
    const first = installTemplate({ dataRoot, baseURL: BASE, model: "auto/a" });
    assert.equal(first.action, "created");
    assert.equal(first.template.default_model, "auto/a");

    const kept = installTemplate({ dataRoot });
    assert.equal(kept.action, "unchanged");
    assert.equal(kept.template.default_model, "auto/a");
    assert.equal(kept.template.base_url, BASE);

    const changed = installTemplate({ dataRoot, model: "auto/b" });
    assert.equal(changed.action, "updated");
    assert.equal(changed.template.default_model, "auto/b");

    // 同模型保留实测记录，换模型则清掉旧结论
    const withDirect = {
      ...JSON.parse(fs.readFileSync(templatePath(dataRoot), "utf8")),
      direct: { supported: true, structured_output: "prompt", verified_at: "2026-11-13" },
    };
    writeVerifiedTemplate(dataRoot, fs.readFileSync(templatePath(dataRoot), "utf8"), withDirect);
    assert.deepEqual(installTemplate({ dataRoot, model: "auto/b" }).template.direct, withDirect.direct);
    const reinstalled = installTemplate({ dataRoot, model: "auto/c" });
    assert.equal(reinstalled.template.direct, undefined);

    const saved = JSON.parse(fs.readFileSync(templatePath(dataRoot), "utf8"));
    assert.equal(saved.id, "magpie");
    assert.match(saved.env_key, /^[A-Z][A-Z0-9_]*$/);
    assert.equal(saved.default_model, "auto/c");
    assert.equal(saved.direct, undefined);
  } finally {
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("数据根：参数优先，其次 VRA_DATA_ROOT，最后 <仓库>/.local", () => {
  const prev = process.env.VRA_DATA_ROOT;
  try {
    delete process.env.VRA_DATA_ROOT;
    assert.equal(dataRootOf("/repo"), path.resolve("/repo/.local"));
    process.env.VRA_DATA_ROOT = "/data";
    assert.equal(dataRootOf("/repo"), path.resolve("/data"));
    assert.equal(dataRootOf("/repo", "/explicit"), path.resolve("/explicit"));
  } finally {
    if (prev === undefined) delete process.env.VRA_DATA_ROOT;
    else process.env.VRA_DATA_ROOT = prev;
  }
});

function checkout(t) {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-patch-"));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const originals = [MODELS_SAMPLE, CONN_SAMPLE, SETTINGS_SAMPLE];
  const paths = patchFiles(repoRoot);
  for (const [i, target] of paths.entries()) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, originals[i]);
  }
  const read = () => paths.map((file) => fs.readFileSync(file, "utf8"));
  return { repoRoot, originals, paths, read, baseURL: BASE, block: renderModelBlock(ENTRIES) };
}

test("换网关原位更新，models 只刷新已安装的清单，卸载不碰其它行", (t) => {
  const fixture = checkout(t);
  assert.throws(() => refreshModels(fixture), /未安装/);
  assert.deepEqual(fixture.read(), fixture.originals);
  assert.equal(applyPatches({ ...fixture, dryRun: true }).files.length, 3);
  assert.deepEqual(fixture.read(), fixture.originals);
  applyPatches(fixture);
  assert.deepEqual(applyPatches(fixture).files, []);
  const baseURL = "https://gateway.example.com/v1";
  assert.throws(() => refreshModels({ ...fixture, baseURL }), /网关/);
  assert.deepEqual(applyPatches({ ...fixture, baseURL }).files, [fixture.paths[0]]);
  assert.equal(fixture.read()[0].match(/^  magpie:/gm).length, 1);
  const block = renderModelBlock([{ id: "custom", name: "Model $&", description: "fixtures" }]);
  assert.deepEqual(refreshModels({ ...fixture, baseURL, block }).files, [fixture.paths[0]]);
  assert.ok(fixture.read()[0].includes("Model $&"));
  const state = patchState(fixture);
  assert.equal(state.baseURL, baseURL);
  assert.deepEqual(state.modelIds, ["custom"]);
  assert.ok(state.complete);
  revertPatches(fixture);
  assert.deepEqual(fixture.read(), fixture.originals);
  assert.deepEqual(revertPatches(fixture), []);
});

test("损坏的标记、清单内的手改和不完整补丁不会触发覆盖或部分卸载", (t) => {
  const f = checkout(t);
  applyPatches(f);
  const [patched] = f.read();
  for (const broken of [
    patched.replace(BLOCK_END, ""),
    patched.replace(BLOCK_END, BLOCK_END + "\n" + BLOCK_END),
    patched.replace("GLM-5.3-Flash", "custom label"),
    patched.replace('  | "magpie" // magpie-plugin\n', ""),
    patched + "const local = true; // magpie-plugin\n",
  ]) {
    fs.writeFileSync(f.paths[0], broken);
    const before = f.read();
    assert.equal(patchState(f).complete, false);
    assert.throws(() => applyPatches(f));
    assert.throws(() => revertPatches(f));
    assert.deepEqual(f.read(), before);
  }
});

test("Settings 关键锚点缺失时整套补丁拒绝安装", (t) => {
  const f = checkout(t);
  fs.writeFileSync(f.paths[2], SETTINGS_SAMPLE.replace("setBaseURL(e.target.value)", "updateAddress(e.target.value)"));
  const before = f.read();
  assert.throws(() => applyPatches(f), /manual-url/);
  assert.deepEqual(f.read(), before);
});

test("0.2.1 旧版补丁原地升级，合并重复网关地址，卸载逐字节还原", (t) => {
  const f = checkout(t);
  const oldBlock = f.block.replace(/ sha256:[a-f0-9]+/, "").replaceAll('id: "magpie:', 'id: "');
  let models = upsertModelBlock(MODELS_SAMPLE, oldBlock).text;
  for (const spec of patchSpecs(BASE).filter((s) => s.file === "models" && !s.restore)) {
    models = applyPatchToText(models, spec).text;
  }
  models = models.replace('  "openai-compatible": "",', '  magpie: "https://old.example.com", // magpie-plugin\n  "openai-compatible": "",')
    .replace('(id === "custom" ? "" : id);', '(id === "custom" || id === "magpie" ? "" : id); // magpie-plugin');
  fs.writeFileSync(f.paths[0], models);
  fs.writeFileSync(f.paths[1], patchText(CONN_SAMPLE, "conn").out);
  fs.writeFileSync(f.paths[2], SETTINGS_SAMPLE.replace('    setMsg("");', '    if (m.provider === "magpie" && !apiKey) setApiKey("magpie"); // magpie-plugin\n    setMsg("");'));
  assert.equal(patchState(f).complete, false);
  assert.equal(patchState(f).legacy, true);
  assert.throws(() => refreshModels(f), /版本过旧/);
  applyPatches(f);
  assert.equal(patchState(f).complete, true);
  assert.equal(f.read()[0].match(/^  magpie:/gm).length, 1);
  revertPatches(f);
  assert.deepEqual(f.read(), f.originals);
});
