/** A serialized, bounded transport. No compiler or model semantics live here. */
export interface WorkerPort {
    onmessage: ((event: MessageEvent) => void) | null;
    onerror: ((event: ErrorEvent) => void) | null;
    postMessage(message: object): void;
    terminate(): void;
}
export interface RunOptions {
    requestId?: string;
    signal?: AbortSignal;
}
export type CancelDisposition = 'notStarted' | 'cooperative' | 'workerRestarted' | 'alreadyCompleted' | 'unknownRequest';
export interface WireRequest {
    protocol: 'interlis.compiler';
    protocolVersion: '3.1';
    requestId: string;
    operation: string;
    sessionId?: string;
    params: object;
}
export declare class CompilerHostError extends Error {
    readonly code: string;
    readonly details?: object | undefined;
    constructor(code: string, message: string, details?: object | undefined);
}
export interface WorkerHostOptions {
    workerFactory?: () => WorkerPort;
    maxQueuedRequests?: number;
    startupTimeoutMs?: number;
    restore?: () => Promise<void>;
    restored?: () => void;
    onFailure?: (error: CompilerHostError) => void;
}
export declare class CompilerWorkerHost {
    private readonly options;
    private worker;
    private queue;
    private active;
    private completed;
    private ready;
    private failed;
    private disposed;
    private resolveReady;
    private rejectReady;
    private readyPromise;
    private recovery;
    private restarting;
    private serial;
    private currentEpoch;
    private readonly factory;
    private readonly maxQueued;
    private startupTimer?;
    constructor(options?: WorkerHostOptions);
    get epoch(): number;
    get pendingCount(): number;
    requestId(): string;
    settled(): Promise<void>;
    dispatch<T extends object>(request: WireRequest, run?: RunOptions, restoring?: boolean): Promise<T>;
    cancel(requestId: string): Promise<CancelDisposition>;
    restart(reason?: string): Promise<void>;
    dispose(): Promise<void>;
    private boot;
    private runtimeFailure;
    private stop;
    private report;
    private finish;
    private pump;
}
