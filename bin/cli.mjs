#!/usr/bin/env node
/** CLI 入口。0 完成；2 前置条件不满足；1 运行过程失败。 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  DEFAULT_BASE, dataRootOf, effectivePair, findRepo, installTemplate, normalizeBaseURL,
  pickModel, probeModels, readInstalled, templatePath, uninstallTemplate, validModel, writeVerifiedTemplate,
} from "../lib/install.mjs";
import { applyPatches, patchState, revertPatches } from "../lib/patch.mjs";
import { renderModelBlock, toModelEntries } from "../lib/models.mjs";

const VERSION = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const HELP = [
  "vibe-astock-magpie " + VERSION,
  "用法: vibe-astock-magpie <命令> [选项]",
  "  install     安装模板和下拉补丁 [--base-url URL] [--model ID] [--no-ui]",
  "  models      只刷新已有的下拉清单，改变网关地址请重新 install",
  "  verify      运行可信 Vibe AStock 仓库的矩阵 [--model ID] [--tests 1,2,8] [--timeout-min N]",
  "              --write 仅在包含 1,2,3,5,7,8,9 时写回 direct",
  "  doctor      检查模板、网关和下拉补丁",
  "  uninstall   移除插件管理的模板和补丁",
  "通用选项:",
  "  --repo DIR        仓库根（默认 $VIBE_ASTOCK_HOME 或向上查找）",
  "  --data-root DIR   数据根（默认 $VRA_DATA_ROOT 或产品配置或 <仓库>/.local）",
  "  --dry-run         不写入；install/models/doctor 仍探测网关，verify 不运行矩阵",
  "  --key KEY         网关专用 key，优先用环境变量 MAGPIE_API_KEY 避免进入历史；默认 magpie",
].join("\n");

const OPTIONS = {
  install: ["base-url", "model", "key", "no-ui"],
  models: ["base-url", "key"],
  verify: ["model", "key", "tests", "timeout-min", "write"],
  doctor: ["key"],
  uninstall: [],
};
const FLAGS = new Set(["no-ui", "dry-run", "write"]);

function argumentsFor(command, argv) {
  if (!Object.hasOwn(OPTIONS, command)) throw new Error("未知命令，请查看 --help");
  const options = Object.fromEntries(["repo", "data-root", "dry-run", ...OPTIONS[command]]
    .map((key) => [key, { type: FLAGS.has(key) ? "boolean" : "string" }]));
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options, tokens: true, strict: true });
  } catch {
    throw new Error("参数无效、缺少值或含多余参数，请查看 --help");
  }
  const used = new Set();
  for (const { name, kind } of parsed.tokens) {
    if (kind !== "option") throw new Error("参数无效，请查看 --help");
    if (used.has(name)) throw new Error("选项不得重复：--" + name);
    used.add(name);
    if (typeof parsed.values[name] === "string" && !parsed.values[name].trim()) {
      throw new Error("--" + name + " 需要非空值");
    }
  }
  if (parsed.values.model !== undefined && !validModel(parsed.values.model)) throw new Error("无效的 --model");
  return parsed.values;
}

function gatewayKey(args) {
  const key = args.key ?? process.env.MAGPIE_API_KEY ?? "magpie";
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Error("网关 key 为空或包含非法字符");
  return key;
}

function resolveRepo(args) {
  const repo = args.repo ?? (process.env.VIBE_ASTOCK_HOME?.trim() || findRepo());
  if (!repo || !fs.statSync(path.join(repo, "orchestrator", "src", "providers.ts"), { throwIfNoEntry: false })?.isFile()) {
    throw new Error("找不到 Vibe AStock 仓库，请用 --repo 指定可信仓库");
  }
  return path.resolve(repo);
}

function requireTemplate(dataRoot) {
  const state = readInstalled(dataRoot);
  if (!state.template) throw new Error("找不到 Magpie 模板，请先 install");
  return state;
}

async function cmdInstall({ repo, dataRoot, dryRun, args }) {
  const { template, original } = readInstalled(dataRoot);
  const previous = template && effectivePair(template);
  const state = patchState({ repoRoot: repo });
  const baseURL = normalizeBaseURL(args["base-url"] ?? previous?.baseURL ?? state.baseURL ?? DEFAULT_BASE);
  const plan = { dataRoot, baseURL, model: args.model, expected: original };
  installTemplate({ ...plan, dryRun: true }); // 先确认模板归属，未经确认不探测。
  const ui = !args["no-ui"];
  if (state.patched && !state.complete && !state.legacy) throw new Error("下拉补丁异常，请先检查源码：" + state.errors.join("；"));
  if (!ui && state.patched && (state.legacy || state.baseURL !== baseURL)) {
    throw new Error("已有下拉补丁，--no-ui 不会同步网关或升级补丁；请去掉 --no-ui 后重试");
  }
  const probe = await probeModels(baseURL, gatewayKey(args));
  if (!probe.ok && !probe.offline) throw new Error("网关探测失败：" + probe.why + "，未更改配置");
  if (!probe.ok && state.patched && (state.legacy || state.baseURL !== baseURL)) {
    throw new Error("网关不可达，不能升级旧版补丁或切换地址；请在网关恢复后重试");
  }
  const sameEndpoint = previous?.baseURL === baseURL;
  const model = args.model ?? (sameEndpoint ? previous.model : null) ?? (probe.ok ? pickModel(probe.ids) : null);
  if (!probe.ok) console.warn("网关不可达；保留同一网关的已有模型和清单，新安装使用手填模式。");
  else if (model && !probe.ids.includes(model)) console.warn("当前默认模型不在网关清单，请检查 --model。");

  const updateUI = ui && (probe.ok || !state.patched);
  const entries = updateUI && probe.ok ? toModelEntries(probe.models) : [];
  const patch = { repoRoot: repo, baseURL, block: renderModelBlock(entries) };
  if (updateUI) applyPatches({ ...patch, dryRun: true });
  const result = installTemplate({ ...plan, model, dryRun });
  if (updateUI && !dryRun) applyPatches(patch);
  const action = { created: "新建", updated: "更新", unchanged: "无变化" }[result.action];
  console.log("模板    " + action + " → " + result.path);
  console.log("网关    " + baseURL + " · 默认模型 " + (model ?? "未设置"));
  if (!ui) console.log("下拉    已跳过（--no-ui），未修改前端源码。");
  else if (!updateUI) console.log("下拉    已保留现有清单");
  else console.log("下拉    " + (entries.length ? entries.length + " 个模型" : "手填模型名"));
}

async function cmdModels({ repo, dataRoot, dryRun, args }) {
  const { template } = requireTemplate(dataRoot);
  const { baseURL } = effectivePair(template);
  const state = patchState({ repoRoot: repo });
  if (!state.patched || !state.complete) throw new Error("没有完整的下拉补丁。models 不会安装界面，请先运行 install");
  if (state.baseURL !== baseURL || (args["base-url"] && normalizeBaseURL(args["base-url"]) !== baseURL)) {
    throw new Error("网关地址与模板或下拉不符，请先用 install --base-url 更新");
  }
  const probe = await probeModels(baseURL, gatewayKey(args));
  if (!probe.ok) throw new Error(probe.why + "，未覆盖已有清单");
  const entries = toModelEntries(probe.models);
  applyPatches({ repoRoot: repo, baseURL, block: renderModelBlock(entries), dryRun, refreshOnly: true });
  console.log((dryRun ? "将刷新 " : "已刷新 ") + entries.length + " 个 Magpie 模型");
}

function cmdUninstall({ repo, dataRoot, dryRun }) {
  // 先完整预检两侧，任一侧归属不明或冲突时均不改动另一侧。
  uninstallTemplate({ dataRoot, dryRun: true });
  const files = revertPatches({ repoRoot: repo, dryRun });
  const template = uninstallTemplate({ dataRoot, dryRun });
  console.log((dryRun ? "将移除" : "已移除") + "补丁文件数：" + files.length + "，模板：" + (template.removed ? 1 : 0));
}

async function cmdDoctor({ repo, dataRoot, args }) {
  const { template, owned } = requireTemplate(dataRoot);
  const { baseURL, model } = effectivePair(template);
  console.log("模板    " + (owned ? "由 CLI 管理" : "手动维护或旧版安装，不自动覆盖或删除"));
  console.log("网关    " + baseURL + " · 默认模型 " + (model ?? "未设置"));
  const probe = await probeModels(baseURL, gatewayKey(args));
  const state = patchState({ repoRoot: repo });
  const problems = [];
  if (!probe.ok) problems.push("网关：" + probe.why);
  else {
    console.log("网关    " + probe.ids.length + " 个不同模型");
    if (model && !probe.ids.includes(model)) problems.push("默认模型不在网关清单");
  }
  if (!state.patched) console.log("下拉    未安装（可手填，不检查模型清单）");
  else if (!state.complete) problems.push("下拉补丁不完整：" + state.errors.join("；"));
  else {
    if (state.baseURL !== baseURL) problems.push("下拉与模板的网关不一致，请重新 install");
    const listed = new Set(state.modelIds);
    if (probe.ok && (listed.size !== probe.ids.length || probe.ids.some((id) => !listed.has(id)))) {
      problems.push("下拉与网关的模型清单不同，请运行 models");
    }
  }
  if (!template.direct) console.log("实测    未验证");
  else if (!template.direct.supported) problems.push("模板标记该模型不支持直连，请重新 verify");
  else console.log("实测    支持直连 · " + template.direct.structured_output);
  if (problems.length) throw new Error(problems.join("；"));
  console.log("已检查项全部通过");
}

const ALL_CASES = Array.from({ length: 10 }, (_, i) => i + 1);
// 上游 suggestDirect 用 1/2/3/5/7/9 判定 supported，用 8 判定 structured_output。
const REQUIRED_CASES = [1, 2, 3, 5, 7, 8, 9];

async function cmdVerify({ repo, dataRoot, dryRun, args }) {
  const { original, template, file } = requireTemplate(dataRoot);
  const matrixEntry = path.join(repo, "orchestrator", "src", "finance", "provider_matrix.ts");
  if (!fs.statSync(matrixEntry, { throwIfNoEntry: false })?.isFile() ||
      !fs.statSync(path.join(repo, "orchestrator", "node_modules"), { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("请检查可信仓库的 provider_matrix.ts 并先安装 orchestrator 依赖");
  }
  const pair = effectivePair(template);
  const model = args.model ?? pair.model;
  const baseURL = pair.baseURL;
  if (!model) throw new Error("请用 --model 指定模型");
  const tests = args.tests?.split(",").map((s) => s.trim()) ?? ALL_CASES.map(String);
  if (tests.some((s) => !/^(?:[1-9]|10)$/.test(s))) throw new Error("--tests 只接受 1-10 的编号（逗号分隔）");
  const expectedCases = new Set(tests.map(Number));
  if (args.write && REQUIRED_CASES.some((no) => !expectedCases.has(no))) {
    throw new Error("写回需要至少包含 1,2,3,5,7,8,9；单项检查请去掉 --write");
  }
  const cliArgs = [matrixEntry, "--provider", "magpie", "--model", model, "--base-url", baseURL];
  if (args.tests) cliArgs.push("--tests", [...expectedCases].join(","));
  const timeout = args["timeout-min"];
  if (timeout !== undefined) {
    if (!(Number(timeout) > 0 && Number(timeout) * 60000 <= 2147483647)) throw new Error("--timeout-min 必须为有效正数");
    cliArgs.push("--timeout-min", timeout);
  }
  console.log("[verify] " + baseURL + " · 模型 " + model);
  if (dryRun) return;

  const { results, resultDir } = await runVerifyMatrix({
    repo, dataRoot, cliArgs, key: gatewayKey(args), original, model, baseURL, expectedCases,
  }).catch((error) => {
    error.code = "MATRIX_FAILED";
    throw error;
  });
  console.log("结果 " + path.relative(repo, resultDir));
  const labels = { pass: "通过", partial: "部分", fail: "失败", error: "报错" };
  console.log("合计 " + Object.entries(results.tally).map(([v, count]) => labels[v] + " " + count).join(" · "));
  for (const item of results.cases) console.log(item.no + ". " + item.name + " · " + labels[item.verdict]);
  if (REQUIRED_CASES.every((no) => expectedCases.has(no))) console.log("direct 段建议：" + JSON.stringify(results.suggestion));
  else console.log("本次为单项检查，不能据此判定完整能力，未写回。");
  if (args.write) {
    const direct = { ...results.suggestion, base_url: baseURL, default_model: model };
    writeVerifiedTemplate(dataRoot, original, { ...template, direct });
    console.log("[verify] 已写回 " + file);
  }
}

/** 不把其他服务的 key、代理凭据、NODE_OPTIONS、用户配置等传给矩阵。仅在信任的仓库运行。 */
function matrixEnvironment(runRoot, key) {
  const env = { MAGPIE_API_KEY: key, VRA_DATA_ROOT: runRoot };
  for (const name of ["SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL", "VRA_REMOTE", "NODE_EXTRA_CA_CERTS"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}

/** 上游只按秒命名报告；独立数据根既排除旧报告，也避免并发运行共用同一份报告。 */
async function runVerifyMatrix({ repo, dataRoot, cliArgs, key, original, model, baseURL, expectedCases }) {
  const runRoot = fs.mkdtempSync(path.join(dataRoot, ".magpie-verify-"));
  try {
    const runTemplate = templatePath(runRoot);
    fs.mkdirSync(path.dirname(runTemplate));
    fs.writeFileSync(runTemplate, original, "utf8");
    const exitCode = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, cliArgs, {
        cwd: repo,
        stdio: "inherit",
        env: matrixEnvironment(runRoot, key),
      });
      child.once("close", resolve);
      child.once("error", reject);
    });
    // 2 也可能是矩阵已完整跑完、但有失败项；必须再检查报告。
    if (exitCode !== 0 && exitCode !== 2) {
      throw new Error(`矩阵未完成（退出码 ${exitCode ?? "信号终止"}），未写回模板`);
    }

    const reportsPath = path.join("provider-matrix", "magpie");
    const runReports = path.join(runRoot, reportsPath);
    const dirs = fs.existsSync(runReports)
      ? fs.readdirSync(runReports, { withFileTypes: true }).filter((entry) => entry.isDirectory())
      : [];
    if (dirs.length !== 1) throw new Error("没找到唯一的本次矩阵报告，未写回模板");
    const source = path.join(runReports, dirs[0].name);
    let results;
    try {
      results = JSON.parse(fs.readFileSync(path.join(source, "results.json"), "utf8"));
    } catch {
      throw new Error("矩阵报告缺失或格式错误，未写回模板");
    }
    if (!isCompleteVerifyReport(results, { model, baseURL, expectedCases, exitCode })) {
      throw new Error("本次矩阵报告不完整或与请求不匹配，未写回模板");
    }

    for (const dir of [path.join(dataRoot, "provider-matrix"), path.join(dataRoot, reportsPath)]) {
      const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw new Error("报告目录不是普通目录，停止写入");
    }
    const reports = path.join(dataRoot, reportsPath);
    fs.mkdirSync(reports, { recursive: true });
    const resultDir = path.join(reports, `${dirs[0].name}-${randomUUID()}`);
    fs.renameSync(source, resultDir);
    return { results, resultDir };
  } finally {
    fs.rmSync(runRoot, { recursive: true, force: true });
  }
}

function isCompleteVerifyReport(results, { model, baseURL, expectedCases, exitCode }) {
  if (results?.provider !== "magpie" || results.model !== model || results.base_url !== baseURL
    || results.protocol !== "chat_completions" || !Array.isArray(results.cases)) return false;
  const remaining = new Set(expectedCases);
  const tally = {};
  for (const item of results.cases) {
    if (!remaining.delete(item?.no) || !["pass", "partial", "fail", "error"].includes(item.verdict)) return false;
    tally[item.verdict] = (tally[item.verdict] ?? 0) + 1;
  }
  if (remaining.size || !results.tally || Object.keys(results.tally).length !== Object.keys(tally).length
    || Object.entries(tally).some(([verdict, count]) => results.tally[verdict] !== count)) return false;

  if (exitCode !== (tally.fail || tally.error ? 2 : 0)) return false;
  const passed = new Set(results.cases.filter((item) => item.verdict === "pass").map((item) => item.no));
  const supported = REQUIRED_CASES.every((no) => no === 8 || passed.has(no));
  const s = results.suggestion;
  return s?.supported === supported && s.structured_output === (passed.has(8) ? "server_schema" : "prompt")
    && Object.keys(s).every((name) => ["supported", "verified_at", "structured_output", "notes"].includes(name))
    && typeof s.verified_at === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.verified_at)
    && Array.isArray(s.notes) && s.notes.every((note) => typeof note === "string");
}


const [command, ...argv] = process.argv.slice(2);
if (!command || ["help", "-h", "--help", "--h"].includes(command) || argv.includes("--help")) {
  console.log(HELP);
} else {
  const handlers = { install: cmdInstall, models: cmdModels, verify: cmdVerify, doctor: cmdDoctor, uninstall: cmdUninstall };
  try {
    const args = argumentsFor(command, argv);
    const repo = resolveRepo(args);
    const dataRoot = dataRootOf(repo, args["data-root"]);
    const dryRun = Boolean(args["dry-run"]);
    if (dryRun) console.log("[dry-run] 不写入文件" + (["install", "models", "doctor"].includes(command) ? "，仍会探测网关" : ""));
    await handlers[command]({ repo, dataRoot, dryRun, args });
  } catch (error) {
    console.error("[x] " + error.message);
    process.exitCode = error.code === "MATRIX_FAILED" ? 1 : 2;
  }
}
