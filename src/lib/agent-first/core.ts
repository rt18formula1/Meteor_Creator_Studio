/**
 * Meteor Creator Studio — Agent-first document core.
 *
 * Design: Web-first entry, no dependence on internal storage for the
 * source of truth, and documents designed for AI Agents from the start.
 * Semantic nodes (stable ID + role + lock), one command bus shared by
 * the human GUI and Agents, transactional dry_run / apply / verify /
 * rollback. Pure logic, no DOM.
 */

export type NodeType = "text" | "rect" | "ellipse" | "image";

export interface StudioNode {
  id: string;
  role: string;
  type: NodeType;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  fontSize?: number;
  fill?: string;
  src?: string;
  naturalWidth?: number;
  naturalHeight?: number;
  opacity: number;
  locked: boolean;
  visible: boolean;
}

export interface HistoryEntry {
  at: string;
  actor: string;
  label: string;
  diff: unknown[];
  snapshot: { canvas: StudioDocument["canvas"]; nodes: StudioNode[] };
}

export interface StudioDocument {
  schemaVersion: number;
  id: string;
  title: string;
  version: number;
  canvas: { width: number; height: number; background: string };
  nodes: StudioNode[];
  history: HistoryEntry[];
  appliedKeys: string[];
}

export interface StudioCommand {
  op: string;
  target?: string;
  props?: Record<string, unknown>;
  node?: Partial<StudioNode> & { type: NodeType };
  x?: number;
  y?: number;
  dx?: number;
  dy?: number;
  w?: number;
  h?: number;
  src?: string;
  naturalWidth?: number;
  naturalHeight?: number;
  actor?: string;
}

export interface Transaction {
  actor?: string;
  label?: string;
  baseVersion?: number;
  idempotencyKey?: string;
  commands: StudioCommand[];
}

export interface VerifyWarning {
  code: string;
  nodeId: string;
  role: string;
  message: string;
}

export interface TransactResult {
  ok: boolean;
  mode: "dry_run" | "apply";
  errors: string[];
  warnings: VerifyWarning[];
  diff: unknown[];
  version: number;
  duplicate?: boolean;
  document?: StudioDocument;
  preview?: StudioDocument;
}

export const SCHEMA_VERSION = 1;

function uid(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createDocument(): StudioDocument {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: uid("doc"),
    title: "無題のクリエイティブ",
    version: 1,
    canvas: { width: 1280, height: 720, background: "#101827" },
    nodes: [
      { id: "node_background", role: "background", type: "rect", name: "背景", x: 0, y: 0, w: 1280, h: 720, fill: "#101827", opacity: 1, locked: false, visible: true },
      { id: "node_accent", role: "accent", type: "rect", name: "アクセント", x: 72, y: 96, w: 88, h: 10, fill: "#f5c518", opacity: 1, locked: false, visible: true },
      { id: "node_headline", role: "headline", type: "text", name: "見出し", x: 72, y: 140, w: 760, h: 190, text: "AI Agentと一緒に作る\nクリエイティブ", fontSize: 72, fill: "#ffffff", opacity: 1, locked: false, visible: true },
      { id: "node_subhead", role: "subhead", type: "text", name: "補足文", x: 72, y: 380, w: 680, h: 90, text: "Webですぐ触れて、正本は外付けHDD。\n人間とAgentが同じドキュメントを編集します。", fontSize: 30, fill: "#cbd5e1", opacity: 1, locked: false, visible: true },
      { id: "node_product", role: "product", type: "image", name: "メイン画像", x: 880, y: 120, w: 328, h: 328, src: "", fill: "#1e293b", opacity: 1, locked: false, visible: true },
      { id: "node_logo", role: "logo", type: "text", name: "ロゴ", x: 72, y: 620, w: 320, h: 44, text: "METEOR", fontSize: 34, fill: "#f5c518", opacity: 1, locked: true, visible: true },
    ],
    history: [],
    appliedKeys: [],
  };
}

export function findNode(doc: StudioDocument, ref?: string): StudioNode | null {
  if (!ref) return null;
  return doc.nodes.find((n) => n.id === ref) ?? doc.nodes.find((n) => n.role === ref) ?? null;
}

const EDITABLE = ["x", "y", "w", "h", "text", "fontSize", "fill", "opacity", "visible", "name", "src"];
const KNOWN_OPS = ["set", "add", "remove", "move", "resize", "set_canvas", "replace_asset", "fit_text"];

function validateCommand(doc: StudioDocument, cmd: StudioCommand): string[] {
  const errors: string[] = [];
  if (!cmd?.op) return ["コマンドに op がありません"];
  if (!KNOWN_OPS.includes(cmd.op)) errors.push(`未知の op: ${cmd.op}`);
  if (["set", "remove", "move", "resize", "replace_asset", "fit_text"].includes(cmd.op)) {
    const node = findNode(doc, cmd.target);
    if (!node) errors.push(`対象ノードが見つかりません: ${cmd.target}`);
    else if (node.locked && cmd.actor !== "human") {
      errors.push(`ロック中のノードはAgentが変更できません: ${node.role} (${node.id})`);
    }
  }
  if (cmd.op === "add" && !cmd.node?.type) errors.push("add には node.type が必要です");
  if (cmd.op === "set" && cmd.props) {
    for (const key of Object.keys(cmd.props)) {
      if (!EDITABLE.includes(key)) errors.push(`編集できないプロパティ: ${key}`);
    }
  }
  return errors;
}

function applyCommand(doc: StudioDocument, cmd: StudioCommand): void {
  const node = findNode(doc, cmd.target);
  switch (cmd.op) {
    case "set":
      if (node) Object.assign(node, clone(cmd.props ?? {}));
      break;
    case "move":
      if (node) {
        node.x = cmd.x ?? node.x + (cmd.dx ?? 0);
        node.y = cmd.y ?? node.y + (cmd.dy ?? 0);
      }
      break;
    case "resize":
      if (node) {
        if (cmd.w != null) node.w = cmd.w;
        if (cmd.h != null) node.h = cmd.h;
      }
      break;
    case "remove":
      if (node) doc.nodes = doc.nodes.filter((n) => n.id !== node.id);
      break;
    case "add":
      doc.nodes.push({
        id: uid("node"), role: "custom", name: "新規ノード",
        x: 120, y: 120, w: 320, h: 80, fill: "#38bdf8",
        opacity: 1, locked: false, visible: true,
        ...clone(cmd.node),
      } as StudioNode);
      break;
    case "set_canvas":
      Object.assign(doc.canvas, clone(cmd.props ?? {}));
      break;
    case "replace_asset":
      if (node) {
        node.src = cmd.src ?? "";
        if (cmd.naturalWidth) node.naturalWidth = cmd.naturalWidth;
        if (cmd.naturalHeight) node.naturalHeight = cmd.naturalHeight;
      }
      break;
    case "fit_text":
      if (node?.type === "text") {
        let size = node.fontSize ?? 32;
        while (size > 12 && estimateTextWidth(node.text ?? "", size) > node.w) size -= 2;
        node.fontSize = size;
      }
      break;
  }
}

export function diffDocs(before: StudioDocument, after: StudioDocument): unknown[] {
  const changes: unknown[] = [];
  if (JSON.stringify(before.canvas) !== JSON.stringify(after.canvas)) {
    changes.push({ kind: "canvas", from: before.canvas, to: after.canvas });
  }
  const beforeMap = new Map(before.nodes.map((n) => [n.id, n]));
  const afterMap = new Map(after.nodes.map((n) => [n.id, n]));
  for (const [id, node] of afterMap) {
    const prev = beforeMap.get(id);
    if (!prev) {
      changes.push({ kind: "added", id, role: node.role, name: node.name });
    } else if (JSON.stringify(prev) !== JSON.stringify(node)) {
      const fields: Record<string, { from: unknown; to: unknown }> = {};
      for (const key of Object.keys(node) as (keyof StudioNode)[]) {
        if (JSON.stringify(prev[key]) !== JSON.stringify(node[key])) {
          fields[key] = { from: prev[key], to: node[key] };
        }
      }
      changes.push({ kind: "modified", id, role: node.role, name: node.name, fields });
    }
  }
  for (const [id, node] of beforeMap) {
    if (!afterMap.has(id)) changes.push({ kind: "removed", id, role: node.role, name: node.name });
  }
  return changes;
}

/**
 * Transaction entry point. dry_run never mutates the document.
 * apply is atomic: any failing command aborts the whole transaction.
 */
export function transact(
  doc: StudioDocument,
  tx: Transaction,
  mode: "dry_run" | "apply",
): TransactResult {
  const result: TransactResult = {
    ok: false, mode, errors: [], warnings: [], diff: [], version: doc.version,
  };
  if (!tx || !Array.isArray(tx.commands) || tx.commands.length === 0) {
    result.errors.push("commands が空です");
    return result;
  }
  if (tx.baseVersion != null && tx.baseVersion !== doc.version) {
    result.errors.push(
      `版番号が一致しません（現在 v${doc.version} / 指定 v${tx.baseVersion}）。再取得してから再試行してください`,
    );
    return result;
  }
  if (mode === "apply" && tx.idempotencyKey && doc.appliedKeys.includes(tx.idempotencyKey)) {
    return { ...result, ok: true, duplicate: true };
  }
  const working = clone(doc);
  for (const cmd of tx.commands) {
    const withActor = { ...cmd, actor: tx.actor ?? "agent" };
    const errors = validateCommand(working, withActor);
    if (errors.length) {
      result.errors.push(...errors);
      break;
    }
    applyCommand(working, withActor);
  }
  if (result.errors.length) return result;

  result.diff = diffDocs(doc, working);
  result.warnings = verify(working).warnings;
  result.ok = true;
  if (mode === "apply") {
    working.version = doc.version + 1;
    if (tx.idempotencyKey) working.appliedKeys.push(tx.idempotencyKey);
    working.history.push({
      at: new Date().toISOString(),
      actor: tx.actor ?? "agent",
      label: tx.label ?? "トランザクション",
      diff: result.diff,
      snapshot: { canvas: clone(doc.canvas), nodes: clone(doc.nodes) },
    });
    result.document = working;
    result.version = working.version;
  } else {
    result.preview = working;
  }
  return result;
}

export function rollback(
  doc: StudioDocument,
): { ok: boolean; errors?: string[]; document?: StudioDocument; version?: number; label?: string } {
  const last = doc.history[doc.history.length - 1];
  if (!last) return { ok: false, errors: ["戻せる履歴がありません"] };
  const next = clone(doc);
  next.canvas = clone(last.snapshot.canvas);
  next.nodes = clone(last.snapshot.nodes);
  next.history = next.history.slice(0, -1);
  next.version = doc.version + 1;
  return { ok: true, document: next, version: next.version, label: last.label };
}

export function estimateTextWidth(text: string, fontSize: number): number {
  let widest = 0;
  for (const line of String(text ?? "").split("\n")) {
    let w = 0;
    for (const ch of line) w += (ch.charCodeAt(0) > 0xff ? 1 : 0.55) * fontSize;
    widest = Math.max(widest, w);
  }
  return widest;
}

function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
  if (!m) return 0;
  const n = parseInt(m[1], 16);
  const parts = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2];
}

export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function verify(doc: StudioDocument): { ok: boolean; warnings: VerifyWarning[] } {
  const warnings: VerifyWarning[] = [];
  const bg = findNode(doc, "background")?.fill ?? doc.canvas.background;
  for (const node of doc.nodes) {
    if (!node.visible) continue;
    if (node.type === "text") {
      const needed = estimateTextWidth(node.text ?? "", node.fontSize ?? 32);
      if (needed > node.w) {
        warnings.push({
          code: "text_overflow", nodeId: node.id, role: node.role,
          message: `「${node.name}」の文字が幅からはみ出す可能性があります（推定 ${Math.round(needed)}px / 枠 ${node.w}px）`,
        });
      }
      const ratio = contrastRatio(node.fill ?? "#ffffff", bg);
      if (ratio < 3) {
        warnings.push({
          code: "low_contrast", nodeId: node.id, role: node.role,
          message: `「${node.name}」のコントラスト比が低いです（${ratio.toFixed(2)}）`,
        });
      }
    }
    if (node.type === "image" && node.src && node.naturalWidth && node.naturalWidth < node.w) {
      warnings.push({
        code: "low_resolution", nodeId: node.id, role: node.role,
        message: `「${node.name}」の素材解像度が表示サイズより小さいです（${node.naturalWidth}px / ${node.w}px）`,
      });
    }
    if (
      node.role !== "background" &&
      (node.x < 0 || node.y < 0 ||
        node.x + node.w > doc.canvas.width || node.y + node.h > doc.canvas.height)
    ) {
      warnings.push({
        code: "out_of_canvas", nodeId: node.id, role: node.role,
        message: `「${node.name}」がキャンバスの外にはみ出しています`,
      });
    }
  }
  return { ok: warnings.length === 0, warnings };
}
