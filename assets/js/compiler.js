import { CompilerClient } from "../browser/compiler-client.js";

const client = new CompilerClient();
const sourceId = "memory:/model.ili";

export async function compile(text) {
  const session = await client.openSession({ sources: [{ sourceId, text }] });
  try {
    const result = await client.compile(session, {
      expectedWorkspaceRevision: client.state(session).workspaceRevision,
      roots: [{ kind: "bySource", source: sourceId }],
    });
    let diagram;
    if (result.outcome === "succeeded") {
      try {
        diagram = await client.diagram(session, { schemaId: result.schemaId });
      } catch {
        // A failed projection must not mask a successful compilation.
      }
    }
    return { result, diagram };
  } finally {
    await client.closeSession(session);
  }
}
