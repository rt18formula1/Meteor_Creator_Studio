import assert from "node:assert";
import { createDocument, findNode, transact, rollback, verify } from "./core.ts";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log("ok -", name);
}

test("role lookup finds headline without coordinates", () => {
  assert.strictEqual(findNode(createDocument(), "headline")?.id, "node_headline");
});

test("dry_run does not mutate the document", () => {
  const doc = createDocument();
  const r = transact(doc, {
    actor: "agent", baseVersion: 1,
    commands: [{ op: "set", target: "headline", props: { text: "新しい見出し" } }],
  }, "dry_run");
  assert.strictEqual(r.ok, true);
  assert.ok(findNode(doc, "headline")?.text?.includes("AI Agent"));
});

test("apply is atomic: a failing command aborts everything", () => {
  const doc = createDocument();
  const r = transact(doc, {
    actor: "agent", baseVersion: 1,
    commands: [
      { op: "set", target: "headline", props: { text: "変わるはず" } },
      { op: "set", target: "missing_role", props: { text: "x" } },
    ],
  }, "apply");
  assert.strictEqual(r.ok, false);
  assert.ok(findNode(doc, "headline")?.text?.includes("AI Agent"));
});

test("agent cannot modify a locked node, human can", () => {
  const doc = createDocument();
  assert.strictEqual(transact(doc, {
    actor: "agent", commands: [{ op: "move", target: "logo", x: 400, y: 400 }],
  }, "apply").ok, false);
  assert.strictEqual(transact(doc, {
    actor: "human", commands: [{ op: "move", target: "logo", x: 400, y: 400 }],
  }, "apply").ok, true);
});

test("idempotency key prevents double apply", () => {
  const doc = createDocument();
  const tx = {
    actor: "agent", idempotencyKey: "k1",
    commands: [{ op: "add", node: { type: "text" as const, role: "badge", text: "NEW" } }],
  };
  const first = transact(doc, tx, "apply");
  assert.ok(first.document);
  const second = transact(first.document, tx, "apply");
  assert.strictEqual(second.duplicate, true);
  assert.strictEqual(second.document, undefined);
});

test("version conflict is rejected with guidance", () => {
  const r = transact(createDocument(), {
    actor: "agent", baseVersion: 99,
    commands: [{ op: "set", target: "headline", props: { text: "x" } }],
  }, "apply");
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors[0].includes("版番号"));
});

test("rollback restores previous state", () => {
  const applied = transact(createDocument(), {
    actor: "agent", label: "見出し変更",
    commands: [{ op: "set", target: "headline", props: { text: "変更後" } }],
  }, "apply");
  assert.ok(applied.document);
  const back = rollback(applied.document);
  assert.strictEqual(back.ok, true);
  assert.ok(back.document && findNode(back.document, "headline")?.text?.includes("AI Agent"));
});

test("verify flags text overflow and fit_text fixes it", () => {
  const applied = transact(createDocument(), {
    actor: "agent",
    commands: [{
      op: "set", target: "headline",
      props: { text: "とても長い見出しテキストですこれははみ出します", fontSize: 72 },
    }],
  }, "apply");
  assert.ok(applied.document);
  assert.ok(verify(applied.document).warnings.some((w) => w.code === "text_overflow"));
  const fitted = transact(applied.document, {
    actor: "agent", commands: [{ op: "fit_text", target: "headline" }],
  }, "apply");
  assert.ok(fitted.document);
  assert.ok(!verify(fitted.document).warnings.some(
    (w) => w.code === "text_overflow" && w.role === "headline",
  ));
});

console.log(`\n${passed} tests passed`);
