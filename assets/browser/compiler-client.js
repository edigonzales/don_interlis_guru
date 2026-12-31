// src/main/typescript/worker-host.ts
var CompilerHostError = class extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
    this.name = "CompilerHostError";
  }
  code;
  details;
};
var CompilerWorkerHost = class {
  constructor(options = {}) {
    this.options = options;
    this.factory = options.workerFactory ?? (() => new Worker(new URL("./worker.js", import.meta.url)));
    this.maxQueued = options.maxQueuedRequests ?? 128;
    if (!Number.isSafeInteger(this.maxQueued) || this.maxQueued < 1 || this.maxQueued > 1024)
      throw new RangeError("maxQueuedRequests must be in 1..1024");
    if (options.startupTimeoutMs !== void 0 && (!Number.isSafeInteger(options.startupTimeoutMs) || options.startupTimeoutMs < 1 || options.startupTimeoutMs > 12e4))
      throw new RangeError("startupTimeoutMs must be in 1..120000");
    this.boot();
  }
  options;
  worker;
  queue = [];
  active = null;
  completed = /* @__PURE__ */ new Set();
  ready = false;
  failed = null;
  disposed = false;
  resolveReady;
  rejectReady;
  readyPromise;
  recovery = Promise.resolve();
  restarting = false;
  serial = 0;
  currentEpoch = 0;
  factory;
  maxQueued;
  startupTimer;
  get epoch() {
    return this.currentEpoch;
  }
  get pendingCount() {
    return this.queue.length + (this.active ? 1 : 0);
  }
  requestId() {
    return `e${this.currentEpoch}-r${++this.serial}`;
  }
  settled() {
    return this.recovery;
  }
  dispatch(request, run = {}, restoring = false) {
    if (this.disposed) return Promise.reject(new CompilerHostError("DISPOSED", "compiler host is disposed"));
    if (this.failed) return Promise.reject(this.failed);
    if (!restoring && this.restarting) return this.recovery.then(() => {
      throw new CompilerHostError("WORKER_RESTARTED", "request belongs to the previous worker epoch");
    });
    if (run.signal?.aborted) return Promise.reject(new CompilerHostError("CANCELLED", "request cancelled before dispatch", { reason: "USER_REQUESTED" }));
    let captured;
    try {
      const encoded = JSON.stringify(request);
      if (encoded.length > 16777216) return Promise.reject(new CompilerHostError("LIMIT_EXCEEDED", "transport message UTF-16 limit reached"));
      captured = JSON.parse(encoded);
    } catch {
      return Promise.reject(new CompilerHostError("INVALID_REQUEST", "request is not JSON data"));
    }
    if (captured.requestId !== request.requestId || !captured.requestId || captured.requestId.length > 1024)
      return Promise.reject(new CompilerHostError("INVALID_REQUEST", "invalid request identity"));
    if (this.completed.has(captured.requestId) || this.active?.request.requestId === captured.requestId || this.queue.some((item) => item.request.requestId === captured.requestId))
      return Promise.reject(new CompilerHostError("INVALID_REQUEST", "request identity already used"));
    if (this.queue.length >= this.maxQueued) return Promise.reject(new CompilerHostError("LIMIT_EXCEEDED", "worker request queue is full"));
    return new Promise((resolve, reject) => {
      const abort = () => {
        void this.cancel(captured.requestId).catch((error) => this.report(error));
      };
      const pending = {
        request: captured,
        epoch: this.currentEpoch,
        resolve: (value) => resolve(value),
        reject,
        cleanup: () => run.signal?.removeEventListener("abort", abort)
      };
      this.queue.push(pending);
      run.signal?.addEventListener("abort", abort, { once: true });
      if (run.signal?.aborted) abort();
      this.pump();
    });
  }
  async cancel(requestId) {
    const index = this.queue.findIndex((item) => item.request.requestId === requestId);
    if (index >= 0) {
      const [pending] = this.queue.splice(index, 1);
      this.finish(pending, void 0, new CompilerHostError("CANCELLED", "request cancelled before execution", { reason: "USER_REQUESTED" }));
      return "notStarted";
    }
    if (this.active?.request.requestId === requestId) {
      await this.restart("USER_REQUESTED");
      return "workerRestarted";
    }
    return this.completed.has(requestId) ? "alreadyCompleted" : "unknownRequest";
  }
  async restart(reason = "HOST_RESTARTED") {
    if (this.disposed) throw new CompilerHostError("DISPOSED", "compiler host is disposed");
    if (this.restarting) return this.recovery;
    this.restarting = true;
    this.stop(new CompilerHostError("CANCELLED", "worker restarted; previous handles expired", { reason }));
    this.completed.clear();
    this.currentEpoch++;
    this.boot();
    this.recovery = (async () => {
      await this.readyPromise;
      await this.options.restore?.();
      this.restarting = false;
      try {
        this.options.restored?.();
      } catch {
        this.report(new CompilerHostError("HOST_CALLBACK_FAILURE", "worker restoration callback failed"));
      }
    })().catch((error) => {
      if (this.disposed) throw new CompilerHostError("CANCELLED", "compiler host is closing", { reason: "HOST_SHUTDOWN" });
      this.stop(new CompilerHostError("RUNTIME_FAILURE", "worker recovery failed"));
      this.report(error);
      throw error;
    }).finally(() => {
      this.restarting = false;
      this.pump();
    });
    void this.recovery.catch(() => {
    });
    return this.recovery;
  }
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stop(new CompilerHostError("CANCELLED", "compiler host is closing", { reason: "HOST_SHUTDOWN" }));
    this.completed.clear();
  }
  boot() {
    this.ready = false;
    this.failed = null;
    this.readyPromise = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    void this.readyPromise.catch(() => {
    });
    const epoch = this.currentEpoch;
    let worker;
    try {
      worker = this.factory();
    } catch {
      const error = new CompilerHostError("RUNTIME_FAILURE", "compiler worker could not start");
      this.failed = error;
      this.rejectReady(error);
      this.report(error);
      return;
    }
    this.worker = worker;
    this.startupTimer = setTimeout(() => {
      if (worker === this.worker && epoch === this.currentEpoch && !this.ready && !this.disposed) this.runtimeFailure();
    }, this.options.startupTimeoutMs ?? 3e4);
    worker.onmessage = (event) => {
      if (this.disposed || worker !== this.worker || epoch !== this.currentEpoch) return;
      if (!event.data || typeof event.data !== "object") {
        this.runtimeFailure();
        return;
      }
      const message = event.data;
      if (message.epoch !== epoch) return;
      if (message.kind === "ready") {
        clearTimeout(this.startupTimer);
        this.ready = true;
        this.resolveReady();
        this.pump();
        return;
      }
      if (message.kind === "started") return;
      if (message.kind === "fatal") {
        this.runtimeFailure();
        return;
      }
      const pending = this.active;
      if (!pending) return;
      if (message.requestId !== pending.request.requestId || pending.epoch !== epoch) {
        this.runtimeFailure();
        return;
      }
      this.active = null;
      try {
        if (typeof message.response !== "string") throw new Error("missing compiler response");
        const response = JSON.parse(message.response);
        if (response.protocol !== "interlis.compiler" || response.protocolVersion !== "3.1" || response.requestId !== pending.request.requestId || !["ok", "error", "cancelled"].includes(response.status ?? ""))
          throw new Error("invalid compiler response envelope");
        this.finish(pending, response);
      } catch {
        this.finish(pending, void 0, new CompilerHostError("RUNTIME_FAILURE", "invalid worker response"));
        this.runtimeFailure();
        return;
      }
      this.pump();
    };
    worker.onerror = () => {
      if (worker === this.worker && epoch === this.currentEpoch && !this.disposed) this.runtimeFailure();
    };
    worker.postMessage({ kind: "bootstrap", epoch });
  }
  runtimeFailure() {
    const error = new CompilerHostError("RUNTIME_FAILURE", "compiler runtime failed");
    const wasReady = this.ready;
    if (this.active) {
      const pending = this.active;
      this.active = null;
      this.finish(pending, void 0, error);
    }
    this.report(error);
    if (wasReady && !this.restarting) void this.restart("RUNTIME_FAILURE").catch(() => {
    });
    else {
      this.failed = error;
      this.stop(error);
    }
  }
  stop(error) {
    clearTimeout(this.startupTimer);
    this.ready = false;
    this.worker?.terminate();
    this.rejectReady?.(error);
    if (this.active) {
      const pending = this.active;
      this.active = null;
      this.finish(pending, void 0, error);
    }
    for (const pending of this.queue.splice(0)) this.finish(pending, void 0, error);
  }
  report(error) {
    try {
      this.options.onFailure?.(error instanceof CompilerHostError ? error : new CompilerHostError("RUNTIME_FAILURE", "compiler host failed"));
    } catch {
    }
  }
  finish(pending, value, error) {
    pending.cleanup();
    this.completed.add(pending.request.requestId);
    if (this.completed.size > 256) this.completed.delete(this.completed.values().next().value);
    if (error) pending.reject(error);
    else pending.resolve(value);
  }
  pump() {
    if (!this.ready || this.disposed || this.active || this.queue.length === 0) return;
    const pending = this.queue.shift();
    if (pending.epoch !== this.currentEpoch) {
      this.finish(pending, void 0, new CompilerHostError("WORKER_RESTARTED", "stale request epoch"));
      this.pump();
      return;
    }
    this.active = pending;
    try {
      this.worker.postMessage({ kind: "request", epoch: this.currentEpoch, requestId: pending.request.requestId, request: JSON.stringify(pending.request) });
    } catch {
      this.runtimeFailure();
    }
  }
};

// src/main/typescript/compiler-client.ts
var clientSequence = 0;
function copy(value) {
  return JSON.parse(JSON.stringify(value));
}
function freeze(value) {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}
var CompilerClient = class {
  constructor(options = {}) {
    this.options = options;
    this.host = new CompilerWorkerHost({ ...options, restore: () => this.restore(), restored: () => {
      const sessions = this.restoredSessions;
      this.restoredSessions = [];
      this.options.onRestored?.(sessions);
    } });
  }
  options;
  namespace = "client-" + ++clientSequence + "-" + Math.random().toString(36).slice(2);
  host;
  sessions = /* @__PURE__ */ new Map();
  counter = 0;
  disposed = false;
  closed = /* @__PURE__ */ new WeakSet();
  closing = /* @__PURE__ */ new WeakMap();
  restoredSessions = [];
  currentSessions() {
    return Object.freeze([...this.sessions.values()].map((m) => m.handle));
  }
  state(handle) {
    const m = this.require(handle);
    return freeze({
      workspaceRevision: m.revision,
      sourceRevisions: Object.fromEntries([...m.sources].map(([id, s]) => [id, s.revision])),
      limits: copy(m.limits),
      configurationFingerprint: m.fingerprint
    });
  }
  sourceText(handle, sourceId) {
    return this.require(handle).sources.get(sourceId)?.text;
  }
  async openSession(options = {}) {
    if (this.disposed) throw new CompilerHostError("DISPOSED", "compiler client is disposed");
    const captured = copy(options);
    const opened = await this.send("openSession", void 0, captured);
    const mirror = this.makeMirror(opened, captured.configuration ?? {});
    for (const source of captured.sources ?? []) {
      const value = opened.sourceRevisions[source.sourceId];
      if (value === void 0) throw this.invalidRuntime("missing initial source revision");
      mirror.sources.set(source.sourceId, { text: source.text, revision: this.revision(value) });
    }
    this.sessions.set(mirror.handle.id, mirror);
    return mirror.handle;
  }
  async updateSource(handle, update) {
    const m = this.require(handle), captured = copy(update);
    return this.send("updateSource", m, captured).then((receipt) => {
      this.require(handle);
      this.checkPrevious(m, captured.sourceId, receipt);
      this.apply(m, captured.sourceId, this.materialize(m, captured), receipt);
      return freeze(receipt);
    });
  }
  async updateSources(handle, request) {
    const m = this.require(handle), captured = copy(request);
    return this.send("updateSources", m, captured).then((receipt) => {
      this.require(handle);
      if (receipt.updates.length !== captured.updates.length) throw this.invalidRuntime("incomplete batch receipt");
      const workspaceRevision = this.revision(receipt.workspaceRevision);
      if (receipt.previousWorkspaceRevision !== m.revision) throw this.invalidRuntime("batch receipt has wrong previous workspace revision");
      receipt.updates.forEach((value, i) => {
        this.checkPrevious(m, captured.updates[i].sourceId, value);
        if (value.sourceRevision === null) throw this.invalidRuntime("batch update has no source revision");
        this.revision(value.sourceRevision);
        this.revision(value.workspaceRevision);
      });
      const texts = captured.updates.map((update) => this.materialize(m, update));
      receipt.updates.forEach((value, i) => this.apply(m, captured.updates[i].sourceId, texts[i], value));
      m.revision = workspaceRevision;
      return freeze(receipt);
    });
  }
  async removeSource(handle, request) {
    const m = this.require(handle), captured = copy(request);
    return this.send("removeSource", m, captured).then((receipt) => {
      this.require(handle);
      this.checkPrevious(m, captured.sourceId, receipt);
      if (receipt.sourceId !== captured.sourceId || receipt.sourceRevision !== null) throw this.invalidRuntime("invalid removal receipt");
      const workspaceRevision = this.revision(receipt.workspaceRevision);
      m.sources.delete(captured.sourceId);
      m.revision = workspaceRevision;
      return freeze(receipt);
    });
  }
  async setConfiguration(handle, request) {
    const m = this.require(handle), captured = copy(request);
    return this.send("setConfiguration", m, captured).then((receipt) => {
      this.require(handle);
      const workspaceRevision = this.revision(receipt.workspaceRevision);
      if (receipt.previousWorkspaceRevision !== m.revision || typeof receipt.configurationFingerprint !== "string") throw this.invalidRuntime("configuration receipt does not match confirmed state");
      m.configuration = captured.configuration;
      m.fingerprint = receipt.configurationFingerprint;
      m.revision = workspaceRevision;
      return freeze(receipt);
    });
  }
  async analyze(handle, request, run) {
    const m = this.require(handle);
    return this.send("analyze", m, copy(request), run).then((result) => {
      this.require(handle);
      return this.result(m, result);
    });
  }
  async compile(handle, request, run) {
    const m = this.require(handle);
    return this.send("compile", m, copy(request), run).then((result) => {
      this.require(handle);
      return this.result(m, result);
    });
  }
  async query(handle, request, run) {
    const m = this.require(handle), captured = copy(request);
    const raw = this.snapshot(m, captured.snapshotId);
    return this.send("query", m, { ...captured, snapshotId: raw }, run).then((result) => {
      this.require(handle);
      return this.result(m, result);
    });
  }
  async diagram(handle, request, run) {
    const m = this.require(handle), captured = copy(request);
    const params = {};
    if (captured.snapshotId) params.snapshotId = this.snapshot(m, captured.snapshotId);
    if (captured.schemaId) {
      const schema = m.schemas.get(captured.schemaId);
      if (!schema) throw new CompilerHostError("SNAPSHOT_EXPIRED", "schema handle expired");
      params.schemaId = schema.raw;
    }
    if (captured.options) params.options = { ...captured.options, ...captured.options.translationModel ? { translationModel: { ...captured.options.translationModel, snapshot: this.snapshot(m, captured.options.translationModel.snapshot) } } : {} };
    if (captured.selection) params.selection = captured.selection.map((ref) => ({ snapshot: this.snapshot(m, ref.snapshot), symbol: ref.symbol }));
    return this.send("diagram", m, params, run).then((result) => {
      this.require(handle);
      return this.result(m, result);
    });
  }
  async releaseSnapshot(handle, snapshotId) {
    const m = this.require(handle), raw = m.snapshots.get(snapshotId);
    if (raw === void 0) {
      if (!snapshotId.startsWith(m.handle.id + "/snapshot/")) throw new CompilerHostError("SNAPSHOT_EXPIRED", "foreign snapshot handle");
      return;
    }
    await this.send("releaseSnapshot", m, { snapshotId: raw });
    this.require(handle);
    m.snapshots.delete(snapshotId);
    for (const [id, schema] of m.schemas) if (schema.snapshot === snapshotId) m.schemas.delete(id);
  }
  async closeSession(handle) {
    if (this.disposed) throw new CompilerHostError("DISPOSED", "compiler client is disposed");
    if (this.closed.has(handle)) return;
    const previous = this.closing.get(handle);
    if (previous) return previous;
    const m = this.require(handle);
    const close = (async () => {
      await this.send("closeSession", m, {});
      this.require(handle);
      this.sessions.delete(handle.id);
      m.sources.clear();
      m.schemas.clear();
      m.snapshots.clear();
      this.closed.add(handle);
    })().finally(() => this.closing.delete(handle));
    this.closing.set(handle, close);
    return close;
  }
  cancel(requestId) {
    return this.host.cancel(requestId);
  }
  restart() {
    return this.host.restart();
  }
  async dispose() {
    this.disposed = true;
    await this.host.dispose();
    this.sessions.clear();
  }
  invalidRuntime(message) {
    const error = new CompilerHostError("RUNTIME_FAILURE", message);
    try {
      this.options.onFailure?.(error);
    } catch {
    }
    void this.host.restart("RUNTIME_FAILURE").catch(() => {
    });
    return error;
  }
  revision(value) {
    if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value) || value.length > 19 || BigInt(value) > 9223372036854775807n) throw this.invalidRuntime("invalid revision in compiler response");
    return value;
  }
  require(handle) {
    if (this.disposed) throw new CompilerHostError("DISPOSED", "compiler client is disposed");
    const m = this.sessions.get(handle.id);
    if (!m || m.handle !== handle || handle.epoch !== this.host.epoch) throw new CompilerHostError("SESSION_EXPIRED", "session handle belongs to an expired worker epoch");
    return m;
  }
  makeMirror(opened, configuration) {
    if (typeof opened.sessionId !== "string" || !opened.limits || typeof opened.configurationFingerprint !== "string") throw this.invalidRuntime("invalid session opening response");
    return {
      handle: Object.freeze({ id: `${this.namespace}-e${this.host.epoch}-s${++this.counter}`, epoch: this.host.epoch }),
      serverId: opened.sessionId,
      revision: this.revision(opened.workspaceRevision),
      sources: /* @__PURE__ */ new Map(),
      configuration: copy(configuration),
      limits: copy(opened.limits),
      fingerprint: opened.configurationFingerprint,
      snapshots: /* @__PURE__ */ new Map(),
      schemas: /* @__PURE__ */ new Map()
    };
  }
  send(operation, m, params, run = {}, restoring = false) {
    const request = { protocol: "interlis.compiler", protocolVersion: "3.1", requestId: run.requestId ?? this.host.requestId(), operation, params, ...m ? { sessionId: m.serverId } : {} };
    const openingLimit = operation === "openSession" ? params.limits?.maxMessageUtf16Length : void 0;
    const limit = m?.limits.maxMessageUtf16Length ?? (openingLimit && Number.isSafeInteger(openingLimit) && openingLimit > 0 ? Math.min(openingLimit, 16777216) : 4194304);
    if (JSON.stringify(request).length > limit) return Promise.reject(new CompilerHostError("LIMIT_EXCEEDED", "session message UTF-16 limit reached"));
    return this.host.dispatch(request, run, restoring).then((response) => {
      if (response.status === "error") throw new CompilerHostError(response.error?.code ?? "RUNTIME_FAILURE", response.error?.messageKey ?? "invalid compiler error", response.error?.details);
      if (response.status === "cancelled") throw new CompilerHostError("CANCELLED", "compiler operation cancelled", response.cancellation);
      if (!response.result || typeof response.result !== "object") throw this.invalidRuntime("missing compiler result");
      return response.result;
    });
  }
  materialize(m, update) {
    if (update.change.kind === "replace") return update.change.text;
    const source = m.sources.get(update.sourceId);
    if (!source) throw new CompilerHostError("VERSION_CONFLICT", "source is missing");
    const edits = [...update.change.edits].sort((a, b) => b.startOffset - a.startOffset || b.endOffset - a.endOffset);
    let text = source.text, following = source.text.length;
    for (const edit of edits) {
      if (!Number.isSafeInteger(edit.startOffset) || !Number.isSafeInteger(edit.endOffset) || edit.startOffset < 0 || edit.endOffset < edit.startOffset || edit.endOffset > following)
        throw new CompilerHostError("INVALID_REQUEST", "invalid or overlapping UTF-16 edits");
      text = text.slice(0, edit.startOffset) + edit.text + text.slice(edit.endOffset);
      following = edit.startOffset;
    }
    return text;
  }
  apply(m, id, text, receipt) {
    if (receipt.sourceId !== id || receipt.sourceRevision === null) throw this.invalidRuntime("invalid source update receipt");
    const sourceRevision = this.revision(receipt.sourceRevision), workspaceRevision = this.revision(receipt.workspaceRevision);
    m.sources.set(id, { text, revision: sourceRevision });
    m.revision = workspaceRevision;
  }
  checkPrevious(m, id, receipt) {
    if (receipt.previousWorkspaceRevision !== m.revision || receipt.sourceId !== id || receipt.previousSourceRevision !== (m.sources.get(id)?.revision ?? null))
      throw this.invalidRuntime("source receipt does not match the confirmed host state");
  }
  snapshot(m, handle) {
    const raw = m.snapshots.get(handle);
    if (raw === void 0) throw new CompilerHostError("SNAPSHOT_EXPIRED", "snapshot handle expired");
    return raw;
  }
  publicSnapshot(m, raw) {
    if (m.snapshots.has(raw)) return raw;
    const id = m.handle.id + "/snapshot/" + raw;
    m.snapshots.set(id, raw);
    return id;
  }
  result(m, value) {
    const result = copy(value);
    if (result.snapshotId) {
      result.snapshotId = this.publicSnapshot(m, result.snapshotId);
      if (result.schemaId) {
        const raw = result.schemaId;
        result.schemaId = m.handle.id + "/schema/" + raw;
        m.schemas.set(result.schemaId, { raw, snapshot: result.snapshotId });
      }
    }
    const refs = (value2) => {
      if (!value2 || typeof value2 !== "object") return;
      if (Array.isArray(value2)) {
        value2.forEach(refs);
        return;
      }
      const record = value2;
      if (typeof record.snapshot === "string" && typeof record.symbol === "string") record.snapshot = this.publicSnapshot(m, record.snapshot);
      if (typeof record.snapshotId === "string" && record.nameRange && typeof record.nameRange === "object") record.snapshotId = this.publicSnapshot(m, record.snapshotId);
      Object.values(record).forEach(refs);
    };
    refs(result);
    return freeze(result);
  }
  async restore() {
    const old = [...this.sessions.values()], restored = /* @__PURE__ */ new Map();
    const replacements = [];
    for (const previous of old) {
      const opened = await this.send("openSession", void 0, { configuration: previous.configuration, limits: previous.limits }, {}, true);
      const current = this.makeMirror(opened, previous.configuration);
      for (const [sourceId, source] of previous.sources) await this.restoreSource(current, sourceId, source.text);
      restored.set(current.handle.id, current);
      replacements.push({ previous: previous.handle, current: current.handle });
    }
    if (this.disposed) return;
    this.sessions = restored;
    this.restoredSessions = freeze(replacements);
  }
  async restoreSource(m, sourceId, text) {
    const send = async (update) => {
      const receipt = await this.send("updateSource", m, update, {}, true);
      this.checkPrevious(m, sourceId, receipt);
      const next = update.change.kind === "replace" ? update.change.text : this.materialize(m, update);
      this.apply(m, sourceId, next, receipt);
    };
    const replacement = { sourceId, expectation: { kind: "absent" }, change: { kind: "replace", text } };
    const estimate = (params) => JSON.stringify({ protocol: "interlis.compiler", protocolVersion: "3.1", requestId: "x".repeat(80), operation: "updateSource", sessionId: m.serverId, params }).length;
    if (estimate(replacement) <= m.limits.maxMessageUtf16Length) {
      await send(replacement);
      return;
    }
    await send({ ...replacement, change: { kind: "replace", text: "" } });
    let offset = 0;
    while (offset < text.length) {
      let size = Math.min(262144, text.length - offset), update;
      for (; ; ) {
        const source = m.sources.get(sourceId);
        update = { sourceId, expectation: { kind: "at", revision: source.revision }, change: { kind: "edits", edits: [{ startOffset: source.text.length, endOffset: source.text.length, text: text.slice(offset, offset + size) }] } };
        if (estimate(update) <= m.limits.maxMessageUtf16Length) break;
        if (size === 1) throw new CompilerHostError("LIMIT_EXCEEDED", "session message limit cannot replay its source");
        size = Math.max(1, Math.floor(size / 2));
      }
      await send(update);
      offset += size;
    }
  }
};
export {
  CompilerClient,
  CompilerHostError,
  CompilerWorkerHost
};
