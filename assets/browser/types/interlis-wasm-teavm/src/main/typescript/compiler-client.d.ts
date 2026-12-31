import { CompilerHostError, CompilerWorkerHost, type RunOptions, type CancelDisposition, type WorkerHostOptions } from './worker-host';
import type * as D from './compiler-protocol';
export * from './compiler-protocol';
export { CompilerHostError, CompilerWorkerHost };
export type { RunOptions, CancelDisposition, WorkerPort, WorkerHostOptions } from './worker-host';
export interface ClientOptions extends Omit<WorkerHostOptions, 'restore' | 'restored'> {
    onRestored?: (sessions: readonly {
        readonly previous: D.SessionHandle;
        readonly current: D.SessionHandle;
    }[]) => void;
}
/** Confirmed host mirror. Every semantic value still comes from the shared compiler. */
export declare class CompilerClient {
    private readonly options;
    private readonly namespace;
    private readonly host;
    private sessions;
    private counter;
    private disposed;
    private readonly closed;
    private readonly closing;
    private restoredSessions;
    constructor(options?: ClientOptions);
    currentSessions(): readonly D.SessionHandle[];
    state(handle: D.SessionHandle): D.SessionState;
    sourceText(handle: D.SessionHandle, sourceId: string): string | undefined;
    openSession(options?: D.SessionOptions): Promise<D.SessionHandle>;
    updateSource(handle: D.SessionHandle, update: D.SourceUpdateDto): Promise<D.UpdateReceiptDto>;
    updateSources(handle: D.SessionHandle, request: D.BatchSourceUpdateDto): Promise<D.BatchUpdateReceiptDto>;
    removeSource(handle: D.SessionHandle, request: D.RemoveSourceDto): Promise<D.UpdateReceiptDto>;
    setConfiguration(handle: D.SessionHandle, request: D.SetConfigurationDto): Promise<D.ConfigurationReceiptDto>;
    analyze(handle: D.SessionHandle, request: D.AnalysisRequestDto, run?: RunOptions): Promise<D.AnalysisResultDto>;
    compile(handle: D.SessionHandle, request: D.CompileRequestDto, run?: RunOptions): Promise<D.CompilationResultDto>;
    query(handle: D.SessionHandle, request: D.QueryRequestDto, run?: RunOptions): Promise<D.QueryResultDto>;
    diagram(handle: D.SessionHandle, request: D.DiagramRequestDto, run?: RunOptions): Promise<D.DiagramDocumentDto>;
    releaseSnapshot(handle: D.SessionHandle, snapshotId: string): Promise<void>;
    closeSession(handle: D.SessionHandle): Promise<void>;
    cancel(requestId: string): Promise<CancelDisposition>;
    restart(): Promise<void>;
    dispose(): Promise<void>;
    private invalidRuntime;
    private revision;
    private require;
    private makeMirror;
    private send;
    private materialize;
    private apply;
    private checkPrevious;
    private snapshot;
    private publicSnapshot;
    private result;
    private restore;
    private restoreSource;
}
