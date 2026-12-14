import { createHash } from "node:crypto";

/** 下拉框的 id 与模型名分开；空后缀只用于「手填模型名」。 */
export const PRESET_PREFIX = "magpie:";
export const FALLBACK_ENTRY = {
  id: "",
  name: "Magpie 网关（手填模型名）",
  description: "网关没探测到模型：先启动 magpie，再跑 vibe-astock-magpie models",
};
export const BLOCK_BEGIN = "// magpie-plugin:begin";
export const BLOCK_END = "// magpie-plugin:end";
const HEADER = BLOCK_BEGIN + " 由 vibe-astock-magpie 生成，勿手改：install / models 会覆盖，uninstall 会整块删除";

function formatContext(tokens) {
  if (!Number.isFinite(tokens) || tokens <= 0) return "";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}

/** 这里保留原始模型名；只在生成下拉项时加命名空间。 */
export function toModelEntries(data) {
  const entries = [];
  const seen = new Set();
  for (const model of data ?? []) {
    const id = typeof model?.id === "string" ? model.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = typeof model.magpie_label === "string" ? model.magpie_label.trim() : "";
    const context = formatContext(model.context_window ?? model.context_length);
    entries.push({
      id,
      name: `Magpie · ${label || id}`,
      description: [id, context].filter(Boolean).join(" · "),
    });
  }
  return entries;
}

function checksum(lines) {
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

function renderRow(id, name, description) {
  return `  { id: ${JSON.stringify(id)}, name: ${JSON.stringify(name)}, description: ${JSON.stringify(description)}, provider: "magpie" },`;
}

export function renderModelBlock(entries) {
  const list = entries?.length ? entries : [FALLBACK_ENTRY];
  const rows = list.map(({ id, name, description }) => renderRow(PRESET_PREFIX + id, name, description));
  return [`${HEADER} sha256:${checksum(rows)}`, ...rows, BLOCK_END].join("\n");
}

// 旧版没有摘要，只接受生成器的精确行格式；绝不把两条标记之间的任意源码当成清单。
const ROW = /^  \{ id: ("(?:[^"\\]|\\.)*"), name: ("(?:[^"\\]|\\.)*"), description: ("(?:[^"\\]|\\.)*"), provider: "magpie" \},$/;

export function inspectModelBlock(text) {
  const lines = text.split(/\r?\n/);
  const starts = [], ends = [];
  lines.forEach((line, i) => {
    if (line.trimStart().startsWith(BLOCK_BEGIN)) starts.push(i);
    if (line.trimStart().startsWith(BLOCK_END)) ends.push(i);
  });
  if (!starts.length && !ends.length) return null;
  const [begin] = starts;
  const [end] = ends;
  if (starts.length !== 1 || ends.length !== 1 || end <= begin + 1 || lines[end] !== BLOCK_END) {
    throw new Error("Magpie 模型清单标记不完整或重复，拒绝改动");
  }
  const rows = lines.slice(begin + 1, end);
  const legacy = lines[begin] === HEADER;
  if (!legacy && lines[begin] !== `${HEADER} sha256:${checksum(rows)}`) {
    throw new Error("Magpie 模型清单已被编辑，拒绝覆盖");
  }
  const ids = rows.map((row) => {
    const match = ROW.exec(row);
    if (!match) throw new Error("Magpie 模型清单包含未知行，拒绝覆盖");
    const [id, name, description] = match.slice(1).map((part) => JSON.parse(part));
    if (renderRow(id, name, description) !== row || (!legacy && !id.startsWith(PRESET_PREFIX))) {
      throw new Error("Magpie 模型清单格式错误");
    }
    if (legacy) return id === "magpie" && name === FALLBACK_ENTRY.name ? "" : id;
    return id.slice(PRESET_PREFIX.length);
  });
  return { begin, end, legacy, ids: ids.filter(Boolean), count: rows.length };
}

export function countModelEntries(text) {
  return inspectModelBlock(text)?.count ?? 0;
}
