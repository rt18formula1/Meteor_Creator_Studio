import { agentJson, handleOptions, validateAgentApiKey } from "@/lib/agent/auth";
import {
  createDocument,
  transact,
  verify,
  type StudioDocument,
  type Transaction,
} from "@/lib/agent-first/core";

type TransactBody = {
  /** Omit to start from a fresh template document. */
  document?: StudioDocument;
  transaction: Transaction;
  mode?: "dry_run" | "apply";
};

/**
 * Agent-first Studio transaction API.
 *
 * Stateless like the existing Photo API: the caller sends the document
 * and a transaction, and receives the diff, warnings, and (on apply)
 * the next document. Nodes are addressed by role ("headline", "logo")
 * or stable ID, locked nodes reject Agent edits, and a failing
 * command aborts the whole transaction without partial application.
 */
export async function POST(request: Request) {
  const authError = validateAgentApiKey(request);
  if (authError) return authError;

  let body: TransactBody;
  try {
    body = await request.json();
  } catch {
    return agentJson({ error: "invalid_json", message: "Request body must be JSON" }, 400);
  }
  if (!body.transaction || !Array.isArray(body.transaction.commands)) {
    return agentJson(
      { error: "invalid_request", message: "transaction.commands is required" },
      400,
    );
  }

  const document = body.document ?? createDocument();
  const mode = body.mode === "apply" ? "apply" : "dry_run";
  const result = transact(document, { actor: "agent", ...body.transaction }, mode);

  return agentJson({
    success: result.ok,
    mode: result.mode,
    version: result.version,
    duplicate: result.duplicate ?? false,
    errors: result.errors,
    warnings: result.warnings,
    diff: result.diff,
    document: result.document ?? result.preview ?? document,
    verify: verify(result.document ?? result.preview ?? document),
  }, result.ok ? 200 : 422);
}

export async function OPTIONS() {
  return handleOptions();
}
