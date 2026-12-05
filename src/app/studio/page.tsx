"use client";

/**
 * Agent-first Studio (Web).
 * Web-first entry, no login required to start editing.
 * Internal storage holds only capped short-term recovery data;
 * the source of truth is the exported project file (external HDD).
 * Human GUI and Agent commands share one command bus.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  clone,
  createDocument,
  rollback,
  transact,
  verify,
  type StudioDocument,
  type StudioNode,
  type Transaction,
} from "@/lib/agent-first/core";

const STORAGE_KEY = "meteor-studio:short-term-recovery";
const STORAGE_LIMIT = 2 * 1024 * 1024;

const PRESETS: Record<string, Transaction> = {
  headline: {
    label: "見出し差し替え",
    commands: [{ op: "set", target: "headline", props: { text: "Agentが役割で見つけて\n差し替えた見出し" } }],
  },
  square: {
    label: "1:1バリアント",
    commands: [
      { op: "set_canvas", props: { width: 1080, height: 1080 } },
      { op: "set", target: "background", props: { w: 1080, h: 1080 } },
      { op: "move", target: "product", x: 72, y: 560 },
    ],
  },
  fit: {
    label: "文字はみ出し修正",
    commands: [
      { op: "fit_text", target: "headline" },
      { op: "fit_text", target: "subhead" },
    ],
  },
  locked: {
    label: "ロック済みロゴ移動（失敗例）",
    commands: [{ op: "move", target: "logo", x: 640, y: 80 }],
  },
};

function draw(ctx: CanvasRenderingContext2D, doc: StudioDocument, selectedId: string | null, images: Map<string, HTMLImageElement>) {
  ctx.fillStyle = doc.canvas.background;
  ctx.fillRect(0, 0, doc.canvas.width, doc.canvas.height);
  for (const node of doc.nodes) {
    if (!node.visible) continue;
    ctx.save();
    ctx.globalAlpha = node.opacity ?? 1;
    if (node.type === "rect") {
      ctx.fillStyle = node.fill ?? "#334155";
      ctx.fillRect(node.x, node.y, node.w, node.h);
    } else if (node.type === "ellipse") {
      ctx.fillStyle = node.fill ?? "#38bdf8";
      ctx.beginPath();
      ctx.ellipse(node.x + node.w / 2, node.y + node.h / 2, node.w / 2, node.h / 2, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (node.type === "image") {
      ctx.fillStyle = node.fill ?? "#1e293b";
      ctx.fillRect(node.x, node.y, node.w, node.h);
      const img = node.src ? images.get(node.src) : undefined;
      if (img?.complete && img.naturalWidth) {
        ctx.drawImage(img, node.x, node.y, node.w, node.h);
      } else {
        ctx.strokeStyle = "#475569";
        ctx.setLineDash([8, 6]);
        ctx.strokeRect(node.x + 4, node.y + 4, node.w - 8, node.h - 8);
        ctx.setLineDash([]);
        ctx.fillStyle = "#94a3b8";
        ctx.font = "24px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(`画像（role: ${node.role}）`, node.x + node.w / 2, node.y + node.h / 2);
        ctx.textAlign = "left";
      }
    } else if (node.type === "text") {
      ctx.fillStyle = node.fill ?? "#ffffff";
      ctx.font = `700 ${node.fontSize ?? 32}px "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif`;
      ctx.textBaseline = "top";
      (node.text ?? "").split("\n").forEach((line, i) => {
        ctx.fillText(line, node.x, node.y + i * (node.fontSize ?? 32) * 1.25);
      });
    }
    if (node.id === selectedId) {
      ctx.strokeStyle = "#f5c518";
      ctx.lineWidth = 3;
      ctx.setLineDash([10, 6]);
      ctx.strokeRect(node.x - 4, node.y - 4, node.w + 8, node.h + 8);
      ctx.setLineDash([]);
    }
    ctx.restore();
  }
}

export default function StudioPage() {
  const [doc, setDoc] = useState<StudioDocument>(() => createDocument());
  const [selectedId, setSelectedId] = useState<string | null>("node_headline");
  const [agentInput, setAgentInput] = useState("");
  const [agentOutput, setAgentOutput] = useState("");
  const [pendingTx, setPendingTx] = useState<Transaction | null>(null);
  const [storageNote, setStorageNote] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imagesRef = useRef(new Map<string, HTMLImageElement>());
  const dragRef = useRef<{ id: string; dx: number; dy: number; startX: number; startY: number; moved: boolean } | null>(null);
  const hydratedRef = useRef(false);

  const selected = useMemo(
    () => doc.nodes.find((n) => n.id === selectedId) ?? null,
    [doc, selectedId],
  );
  const verification = useMemo(() => verify(doc), [doc]);
  const storageInfo = useMemo(() => {
    const bytes = JSON.stringify(doc).length;
    return bytes > STORAGE_LIMIT
      ? "短期復旧データが上限（2MB）を超えたため保存を止めました。プロジェクトを書き出して外付けHDDへ保存してください。"
      : `短期復旧データ：${Math.round(bytes / 1024)}KB / 上限2MB（内蔵側に置くのはこれだけです）`;
  }, [doc]);

  const ensureImage = useCallback((src?: string) => {
    if (!src || imagesRef.current.has(src)) return;
    const img = new Image();
    img.onload = () => setDoc((d) => ({ ...d }));
    img.src = src;
    imagesRef.current.set(src, img);
  }, []);

  const setPreset = useCallback((key: string, version: number) => {
    setAgentInput(JSON.stringify({
      actor: "agent",
      baseVersion: version,
      idempotencyKey: `tx_${Date.now().toString(36)}`,
      ...PRESETS[key],
    }, null, 2));
    setPendingTx(null);
  }, []);

  // Restore short-term recovery data once, on mount. localStorage is an
  // external system, so syncing it into state in an effect is intended.
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as StudioDocument;
        if (parsed?.nodes) {
          parsed.nodes.forEach((n) => ensureImage(n.src));
          setDoc(parsed);
          setPreset("headline", parsed.version);
          hydratedRef.current = true;
          return;
        }
      }
    } catch {
      // fall through to a fresh document
    }
    setPreset("headline", 1);
    hydratedRef.current = true;
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [ensureImage, setPreset]);

  // Render + persist short-term recovery (capped, internal storage only).
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (canvas && ctx) {
      canvas.width = doc.canvas.width;
      canvas.height = doc.canvas.height;
      draw(ctx, doc, selectedId, imagesRef.current);
    }
    if (!hydratedRef.current) return;
    try {
      const raw = JSON.stringify(doc);
      if (raw.length <= STORAGE_LIMIT) localStorage.setItem(STORAGE_KEY, raw);
    } catch {
      // Recovery save is best-effort; project export remains available.
    }
  }, [doc, selectedId]);

  const commit = useCallback((tx: Transaction, label: string) => {
    setDoc((current) => {
      const result = transact(current, { actor: "human", label, ...tx }, "apply");
      return result.ok && result.document ? result.document : current;
    });
  }, []);

  const doRollback = useCallback(() => {
    setDoc((current) => {
      const result = rollback(current);
      if (result.ok && result.document) {
        setAgentOutput(`rollback 完了：${result.label} を取り消しました（v${result.document.version}）`);
        return result.document;
      }
      setAgentOutput(`rollback できません：${(result.errors ?? []).join(" / ")}`);
      return current;
    });
  }, []);

  function canvasPos(ev: React.PointerEvent) {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: (ev.clientX - rect.left) * (canvas.width / rect.width),
      y: (ev.clientY - rect.top) * (canvas.height / rect.height),
    };
  }

  function onPointerDown(ev: React.PointerEvent) {
    const p = canvasPos(ev);
    const hit = [...doc.nodes].reverse().find((n) =>
      n.visible && n.role !== "background" &&
      p.x >= n.x && p.x <= n.x + n.w && p.y >= n.y && p.y <= n.y + n.h);
    if (hit) {
      setSelectedId(hit.id);
      dragRef.current = { id: hit.id, dx: p.x - hit.x, dy: p.y - hit.y, startX: hit.x, startY: hit.y, moved: false };
      canvasRef.current?.setPointerCapture(ev.pointerId);
    }
  }

  function onPointerMove(ev: React.PointerEvent) {
    const drag = dragRef.current;
    if (!drag) return;
    const p = canvasPos(ev);
    drag.moved = true;
    setDoc((current) => ({
      ...current,
      nodes: current.nodes.map((n) => n.id === drag.id
        ? { ...n, x: Math.round(p.x - drag.dx), y: Math.round(p.y - drag.dy) }
        : n),
    }));
  }

  function onPointerUp() {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag?.moved) return;
    setDoc((current) => {
      const node = current.nodes.find((n) => n.id === drag.id);
      if (!node) return current;
      return {
        ...current,
        version: current.version + 1,
        history: [...current.history, {
          at: new Date().toISOString(),
          actor: "human",
          label: `GUI移動：${node.name}`,
          diff: [],
          snapshot: {
            canvas: clone(current.canvas),
            nodes: clone(current.nodes).map((n) =>
              n.id === node.id ? { ...n, x: drag.startX, y: drag.startY } : n),
          },
        }],
      };
    });
  }

  function download(name: string, href: string) {
    const a = document.createElement("a");
    a.href = href;
    a.download = name;
    a.click();
  }

  function exportPng() {
    const off = document.createElement("canvas");
    off.width = doc.canvas.width;
    off.height = doc.canvas.height;
    const ctx = off.getContext("2d");
    if (!ctx) return;
    draw(ctx, doc, null, imagesRef.current);
    download(`meteor-${doc.canvas.width}x${doc.canvas.height}.png`, off.toDataURL("image/png"));
  }

  function exportJson() {
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
    download("meteor-project.json", URL.createObjectURL(blob));
  }

  function importJson(file: File) {
    file.text().then((text) => {
      const parsed = JSON.parse(text) as StudioDocument;
      if (!parsed.nodes) throw new Error("nodes がありません");
      parsed.nodes.forEach((n) => ensureImage(n.src));
      setDoc(parsed);
      setSelectedId(parsed.nodes[0]?.id ?? null);
      setPreset("headline", parsed.version);
    }).catch((e: Error) => setAgentOutput(`読み込み失敗：${e.message}`));
  }

  function importImage(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      const src = String(reader.result);
      const img = new Image();
      img.onload = () => {
        ensureImage(src);
        commit({
          commands: [{
            op: "replace_asset", target: "product", src,
            naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight,
          }],
        }, "メイン画像を取り込み");
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  }

  function dryRun() {
    let tx: Transaction;
    try {
      tx = JSON.parse(agentInput) as Transaction;
    } catch (e) {
      setAgentOutput(`JSONエラー：${(e as Error).message}`);
      return;
    }
    const result = transact(doc, tx, "dry_run");
    if (!result.ok) {
      setPendingTx(null);
      setAgentOutput(
        "dry-run 失敗（ドキュメントは変更されていません）\n" +
        result.errors.map((e) => `- ${e}`).join("\n"),
      );
      return;
    }
    setPendingTx(tx);
    setAgentOutput(
      "dry-run 成功。差分を確認して「承認して apply」を押してください。\n" +
      JSON.stringify(result.diff, null, 2) +
      (result.warnings.length
        ? "\n警告：\n" + result.warnings.map((w) => `- ${w.message}`).join("\n")
        : "\n警告なし"),
    );
  }

  function applyPending() {
    if (!pendingTx) return;
    const result = transact(doc, pendingTx, "apply");
    if (result.ok && result.document) {
      setDoc(result.document);
      setAgentOutput(`apply 完了（v${result.document.version}）。rollback で戻せます。`);
      setPendingTx(null);
      setPreset("headline", result.document.version);
    } else {
      setAgentOutput(
        "apply 失敗（部分適用なし）\n" + result.errors.map((e) => `- ${e}`).join("\n"),
      );
    }
  }

  const btn = "rounded-lg border border-lumina-border bg-lumina-bg-elevated px-3 py-1.5 text-xs text-lumina-text hover:border-lumina-accent/60";
  const primary = "rounded-lg bg-[#f5c518] px-3 py-1.5 text-xs font-bold text-[#1a1400] disabled:opacity-45";
  const panel = "rounded-xl border border-lumina-border bg-lumina-bg-elevated p-4";
  const input = "w-full rounded-lg border border-lumina-border bg-lumina-bg px-2 py-1.5 text-xs text-lumina-text";

  return (
    <div className="h-full overflow-y-auto">
      <header className="flex flex-wrap items-center gap-3 border-b border-lumina-border px-5 py-3">
        <Link href="/" className="text-xs text-lumina-text-muted hover:text-lumina-text">← ハブへ戻る</Link>
        <div className="font-bold tracking-widest text-[#f5c518]">
          METEOR <span className="font-semibold tracking-normal text-lumina-text">Studio</span>
        </div>
        <div className="text-xs text-lumina-text-muted">
          Webですぐ触れる。正本は外付けHDD。AI Agent前提。
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-lumina-border px-2.5 py-1 text-[11px] text-lumina-text-muted">
            v{doc.version} / {doc.canvas.width}×{doc.canvas.height}
          </span>
          <button type="button" className={btn} onClick={doRollback}>元に戻す</button>
          <button type="button" className={primary} onClick={exportPng}>PNG書き出し</button>
          <button type="button" className={btn} onClick={exportJson}>プロジェクト書き出し</button>
          <label className={`${btn} cursor-pointer`}>
            プロジェクト読み込み
            <input type="file" accept="application/json" className="hidden"
              onChange={(e) => e.target.files?.[0] && importJson(e.target.files[0])} />
          </label>
        </div>
      </header>

      <main className="grid items-start gap-4 px-5 py-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <section>
          <div className="mb-2.5 flex flex-wrap gap-2">
            {([[1280, 720, "16:9"], [1080, 1080, "1:1"], [1080, 1350, "4:5"]] as const).map(([w, h, label]) => (
              <button key={label} type="button" className={btn} onClick={() => commit({
                commands: [
                  { op: "set_canvas", props: { width: w, height: h } },
                  { op: "set", target: "background", props: { w, h } },
                ],
              }, `サイズ変更 ${w}×${h}`)}>{label}</button>
            ))}
            <span className="flex-1" />
            <button type="button" className={btn} onClick={() => commit({
              commands: [{ op: "add", node: { type: "text", role: "custom", name: "文字", text: "新しい文字", fontSize: 40, fill: "#ffffff", w: 420, h: 60 } }],
            }, "文字を追加")}>文字を追加</button>
            <button type="button" className={btn} onClick={() => commit({
              commands: [{ op: "add", node: { type: "rect", role: "custom", name: "図形", fill: "#38bdf8", w: 260, h: 160 } }],
            }, "図形を追加")}>図形を追加</button>
            <label className={`${btn} cursor-pointer`}>
              画像を取り込む
              <input type="file" accept="image/*" className="hidden"
                onChange={(e) => e.target.files?.[0] && importImage(e.target.files[0])} />
            </label>
          </div>

          <div className="flex justify-center rounded-xl border border-lumina-border bg-[#05080f] p-3.5">
            <canvas
              ref={canvasRef}
              className="h-auto max-w-full cursor-grab touch-none rounded-md active:cursor-grabbing"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
            />
          </div>

          <div className="mt-2.5 text-xs">
            {verification.ok ? (
              <span className="text-emerald-400">
                検証OK：文字はみ出し、コントラスト、解像度、はみ出しの問題はありません。
              </span>
            ) : verification.warnings.map((w) => (
              <span key={w.code + w.nodeId} className="mt-1 block text-[#f5c518]">警告：{w.message}</span>
            ))}
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-2.5 text-[11px] text-lumina-text-muted">
            <span>{storageNote || storageInfo}</span>
            <button type="button" className={btn} onClick={() => {
              localStorage.removeItem(STORAGE_KEY);
              setStorageNote("短期復旧データを消しました。現在の編集内容は画面上に残っています。");
            }}>短期復旧データを消す</button>
          </div>
        </section>

        <aside className="grid gap-4">
          <section className={panel}>
            <h2 className="mb-2.5 text-sm font-semibold">ノード（役割つき）</h2>
            <ul className="grid gap-1.5">
              {doc.nodes.map((node) => (
                <li key={node.id}
                  className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-xs ${
                    node.id === selectedId ? "border-[#f5c518] bg-lumina-bg-panel" : "border-lumina-border"}`}
                  onClick={() => setSelectedId(node.id)}>
                  <span className="font-mono text-sky-400">{node.role}</span>
                  <span>{node.name}</span>
                  <button type="button" className={`${btn} ml-auto px-2 py-0.5`}
                    title="ロック中のノードはAgentが変更できません"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setDoc((current) => ({
                        ...current,
                        version: current.version + 1,
                        nodes: current.nodes.map((n) =>
                          n.id === node.id ? { ...n, locked: !n.locked } : n),
                      }));
                    }}>
                    {node.locked ? "ロック中" : "ロック"}
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className={panel}>
            <h2 className="mb-2.5 text-sm font-semibold">選択中ノード</h2>
            {selected ? (
              <Inspector node={selected} inputClass={input}
                onProps={(props) => commit(
                  { commands: [{ op: "set", target: selected.id, props }] },
                  `GUI編集：${selected.name}`,
                )}
                onDelete={() => {
                  commit({ commands: [{ op: "remove", target: selected.id }] }, `GUI削除：${selected.name}`);
                  setSelectedId(null);
                }} />
            ) : (
              <p className="text-xs text-lumina-text-muted">ノードを選択してください。</p>
            )}
          </section>

          <section className={panel}>
            <h2 className="mb-2.5 text-sm font-semibold">Agentコマンド</h2>
            <p className="mb-2.5 text-[11px] leading-relaxed text-lumina-text-muted">
              人間GUIと同じコマンドバスを通ります。まず dry-run で差分を確認し、承認して apply します。
              ロック中のノードはAgentが変更できません。遠隔Agentは
              <code className="mx-1">POST /api/v1/studio/transact</code>
              から同じトランザクションを送れます。
            </p>
            <div className="mb-2.5 flex flex-wrap gap-1.5">
              <button type="button" className={btn} onClick={() => setPreset("headline", doc.version)}>見出しを差し替える</button>
              <button type="button" className={btn} onClick={() => setPreset("square", doc.version)}>1:1バリアントにする</button>
              <button type="button" className={btn} onClick={() => setPreset("fit", doc.version)}>文字はみ出しを直す</button>
              <button type="button" className={btn} onClick={() => setPreset("locked", doc.version)}>ロック済みロゴを動かす（失敗例）</button>
            </div>
            <textarea rows={9} spellCheck={false} value={agentInput}
              onChange={(e) => { setAgentInput(e.target.value); setPendingTx(null); }}
              className={`${input} font-mono leading-relaxed`} />
            <div className="mt-2.5 flex flex-wrap gap-2">
              <button type="button" className={btn} onClick={dryRun}>dry-run（差分確認）</button>
              <button type="button" className={primary} disabled={!pendingTx} onClick={applyPending}>
                承認して apply
              </button>
              <button type="button" className={btn} onClick={doRollback}>rollback</button>
            </div>
            {agentOutput && (
              <pre className="mt-2.5 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-lumina-border bg-[#070d1a] p-2.5 text-[11px] leading-relaxed">
                {agentOutput}
              </pre>
            )}
          </section>

          <section className={panel}>
            <h2 className="mb-2.5 text-sm font-semibold">履歴</h2>
            {doc.history.length === 0 ? (
              <p className="text-xs text-lumina-text-muted">まだ履歴はありません。</p>
            ) : (
              <ul className="grid gap-1.5">
                {[...doc.history].reverse().map((entry, i) => (
                  <li key={i} className="border-b border-dashed border-lumina-border pb-1.5 text-[11px] text-lumina-text-muted">
                    {entry.at.slice(0, 19).replace("T", " ")} / {entry.actor} / {entry.label}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </main>

      <footer className="px-5 pb-6 text-[11px] leading-relaxed text-lumina-text-muted">
        Web即時モード：ログインなしで編集開始。内蔵側に置くのは短期復旧データだけです。
        本格運用の正本は、プロジェクト書き出しで外付けHDDへ保存してください。
      </footer>
    </div>
  );
}

function Inspector({
  node, inputClass, onProps, onDelete,
}: {
  node: StudioNode;
  inputClass: string;
  onProps: (props: Record<string, unknown>) => void;
  onDelete: () => void;
}) {
  const num = (label: string, value: number, key: string) => (
    <label className="grid gap-1 text-[11px] text-lumina-text-muted">
      {label}
      <input type="number" className={inputClass} defaultValue={Math.round(value)}
        key={`${node.id}-${key}-${Math.round(value)}`}
        onChange={(e) => onProps({ [key]: Number(e.target.value) })} />
    </label>
  );
  return (
    <div className="grid gap-2 text-xs">
      <div>role: <code>{node.role}</code> / id: <code>{node.id}</code></div>
      {node.type === "text" && (
        <>
          <label className="grid gap-1 text-[11px] text-lumina-text-muted">
            文字
            <textarea rows={3} className={inputClass} defaultValue={node.text ?? ""}
              key={`${node.id}-text`}
              onChange={(e) => onProps({ text: e.target.value })} />
          </label>
          {num("文字サイズ", node.fontSize ?? 32, "fontSize")}
        </>
      )}
      <label className="grid gap-1 text-[11px] text-lumina-text-muted">
        色
        <input type="color" className={inputClass}
          value={/^#[0-9a-f]{6}$/i.test(node.fill ?? "") ? node.fill : "#ffffff"}
          onChange={(e) => onProps({ fill: e.target.value })} />
      </label>
      <div className="grid grid-cols-2 gap-2">
        {num("X", node.x, "x")}
        {num("Y", node.y, "y")}
        {num("幅", node.w, "w")}
        {num("高さ", node.h, "h")}
      </div>
      <button type="button"
        className="rounded-lg border border-lumina-border bg-lumina-bg-elevated px-3 py-1.5 text-xs hover:border-red-400"
        onClick={onDelete}>
        このノードを削除
      </button>
    </div>
  );
}
