/**
 * Same-process session-to-session messaging.
 *
 * The transport is deliberately process-local. A future relay can implement
 * the same interface without changing the model-facing tools.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { type SessionId as SessionIdValue } from '@deepseek-ai/dsh-session';
export declare const name = "dsh-bridge";
export type DeliveryMode = 'steer' | 'followup' | 'inject';
/** Deployment-varying bounds resolved from cordis.yml. */
export interface DshBridgeConfig { recentMessages?: number; dedupeCapacity?: number; maxMessagesPerRead?: number; delivery?: DeliveryMode; }
export declare const Config: import("@standard-schema/spec").StandardSchemaV1<unknown, DshBridgeConfig>;
export declare const inject: string[];
export interface LocalMessage {
    readonly id: string;
    readonly from: string;
    readonly to: SessionIdValue;
    readonly text: string;
    readonly createdAt: number;
    readonly delivered: boolean;
    readonly transport: string;
    readonly delivery: DeliveryMode;
}
export interface SendMessageResult {
    readonly messageId: string;
    readonly from: string;
    readonly to: string;
    readonly delivered: boolean;
    readonly delivery: DeliveryMode;
}
export type SessionRuntimeState = 'idle' | 'running' | 'waking' | 'offline' | 'archived' | 'missing';
export interface SessionRuntimeStatus {
    readonly sessionId: string;
    readonly state: SessionRuntimeState;
    readonly live: boolean;
}
/** Workspace (project) identity resolved for one session. */
export interface SessionProject {
    /** User-assigned workspace title, or the final segment of the session cwd. */
    readonly project?: string;
    /** Absolute workspace path the session belongs to. */
    readonly projectPath?: string;
}
/** One row of the project-aware session roster. */
export interface SessionRosterRow extends SessionProject {
    readonly sessionId: string;
    readonly state: SessionRuntimeState;
    readonly archived: boolean;
    /** Log-backed session title, when one was derived or set. */
    readonly title?: string;
    /** The session's own recorded working directory. */
    readonly cwd?: string;
}
/** Filters for {@link LocalSessionMessaging.roster}. */
export interface SessionRosterOptions {
    /** Inspect one exact session id. */
    sessionId?: string;
    /** Case-insensitive match over project title and project path. */
    project?: string;
    /** Row cap; defaults to 100. */
    limit?: number;
}
export interface LocalSessionMessaging {
    list(): readonly SessionIdValue[];
    project(sessionId: SessionIdValue | string, cwd?: string): SessionProject;
    roster(options?: SessionRosterOptions): Promise<readonly SessionRosterRow[]>;
    status(sessionId: SessionIdValue, signal?: AbortSignal): Promise<SessionRuntimeStatus>;
    send(from: Agent, to: SessionIdValue, text: string, options?: { delivery?: DeliveryMode; signal?: AbortSignal }): Promise<SendMessageResult>;
    deliverExternal(from: string, to: SessionIdValue, text: string, options?: {
        id?: string;
        transport?: string;
        delivery?: DeliveryMode;
        signal?: AbortSignal;
    }): Promise<SendMessageResult>;
    subscribe(listener: (message: LocalMessage) => void): () => void;
    receive(sessionId: SessionIdValue, limit: number): readonly LocalMessage[];
}
export declare class LocalSessionMessagingImpl implements LocalSessionMessaging {
    constructor(ctx: Context, options?: { recentMessages?: number; dedupeCapacity?: number; delivery?: DeliveryMode });
    list(): readonly SessionIdValue[];
    project(sessionId: SessionIdValue | string, cwd?: string): SessionProject;
    roster(options?: SessionRosterOptions): Promise<readonly SessionRosterRow[]>;
    status(sessionId: SessionIdValue, signal?: AbortSignal): Promise<SessionRuntimeStatus>;
    send(from: Agent, to: SessionIdValue, text: string, options?: { delivery?: DeliveryMode; signal?: AbortSignal }): Promise<SendMessageResult>;
    deliverExternal(from: string, to: SessionIdValue, text: string, options?: { id?: string; transport?: string; delivery?: DeliveryMode; signal?: AbortSignal }): Promise<SendMessageResult>;
    subscribe(listener: (message: LocalMessage) => void): () => void;
    receive(sessionId: SessionIdValue, limit: number): readonly LocalMessage[];
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        dshBridge: LocalSessionMessaging;
        sessionMessaging: LocalSessionMessaging;
    }
}
export declare function apply(ctx: Context, config?: DshBridgeConfig): void;
