import type { IContext } from '..';
import type IStorageProvider from '../storage-provider';
import { computeContextHashValue, urlWithContextAsQuery } from '../util';

type AppliedDynamicConfig = {
    value: unknown;
    version?: number;
    etag: string;
    contextHash: string;
};

export type FetchedDynamicConfig = {
    name: string;
    value: unknown;
    version?: number;
    etag: string;
};

export type FetchDynamicConfigResult =
    | ({ status: 'updated' } & FetchedDynamicConfig)
    | { status: 'unchanged' }
    | { status: 'failed'; reason: 'http'; code: number }
    | { status: 'failed'; reason: 'network'; error: unknown }
    | { status: 'failed'; reason: 'timeout' }
    | { status: 'failed'; reason: 'aborted' };

export type DynamicConfigStatus = {
    version: number | undefined;
    /** true when the applied value was resolved for another context than the current one */
    contextChanged: boolean;
    lastFetch:
        | { at: number; status: FetchDynamicConfigResult['status'] }
        | undefined;
};

export type AppliedDynamicConfigEvent = {
    name: string;
    version: number | undefined;
};

export type FetchDynamicConfigOptions = {
    /** Milliseconds before the request is abandoned; 0 waits as long as the platform allows. Default 10000. */
    timeoutMillis?: number;
};

const DEFAULT_TIMEOUT_MILLIS = 10_000;

export const dynamicConfigsStoreKey = 'dynamicConfigs';

const CONFIG_VERSION_HEADER = 'Unleash-Dynamic-Config-Version';

const isAppliedDynamicConfig = (
    entry: unknown
): entry is AppliedDynamicConfig =>
    typeof entry === 'object' &&
    entry !== null &&
    'value' in entry &&
    'etag' in entry &&
    'contextHash' in entry;

// the session id is assigned by the SDK per device, not part of who the value was resolved for
const hashOfContext = (context: IContext): Promise<string> =>
    computeContextHashValue({ ...context, sessionId: undefined });

const isAbort = (error: unknown): boolean =>
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    error.name === 'AbortError';

export class DynamicConfigs {
    private applied = new Map<string, AppliedDynamicConfig>();
    private pending = new Map<string, AppliedDynamicConfig>();
    private fetchImpl: any;
    private url: URL;
    private headers: (etag?: string) => Record<string, string>;
    private context: () => IContext;
    private storage: IStorageProvider;
    private onError: (error: unknown) => void;
    private onApplied: (applied: AppliedDynamicConfigEvent) => void;
    private createAbortController: () => AbortController | null;
    private inFlight = new Map<string, AbortController>();
    private lastFetch = new Map<string, DynamicConfigStatus['lastFetch']>();

    constructor({
        fetch,
        url,
        headers,
        context,
        storage,
        onError,
        onApplied,
        createAbortController,
    }: {
        fetch: any;
        url: URL;
        headers: (etag?: string) => Record<string, string>;
        context: () => IContext;
        storage: IStorageProvider;
        onError: (error: unknown) => void;
        onApplied: (applied: AppliedDynamicConfigEvent) => void;
        createAbortController: () => AbortController | null;
    }) {
        this.fetchImpl = fetch;
        this.url = url;
        this.headers = headers;
        this.context = context;
        this.storage = storage;
        this.onError = onError;
        this.onApplied = onApplied;
        this.createAbortController = createAbortController;
    }

    public async load(): Promise<void> {
        const stored = await this.storage.get(dynamicConfigsStoreKey);
        const contextHash = await hashOfContext(this.context());
        const entries =
            typeof stored === 'object' && stored !== null
                ? Object.entries(stored)
                : [];
        for (const [name, entry] of entries) {
            if (
                !this.applied.has(name) &&
                isAppliedDynamicConfig(entry) &&
                entry.contextHash === contextHash
            ) {
                this.applied.set(name, entry);
            }
        }
    }

    public async fetch(
        name: string,
        options: FetchDynamicConfigOptions = {}
    ): Promise<FetchDynamicConfigResult> {
        const context = this.context();
        const contextHash = await hashOfContext(context);
        const requested = await this.request(name, context, options);
        const result: FetchDynamicConfigResult =
            requested.status === 'updated' &&
            (await hashOfContext(this.context())) !== contextHash
                ? { status: 'failed', reason: 'aborted' }
                : requested;
        this.lastFetch.set(name, { at: Date.now(), status: result.status });
        if (result.status === 'updated') {
            const { value, version, etag } = result;
            this.pending.set(name, { value, version, etag, contextHash });
        }
        return result;
    }

    public async apply(name: string): Promise<boolean> {
        const fetched = this.pending.get(name);
        if (!fetched) {
            return false;
        }
        this.pending.delete(name);
        this.applied.set(name, fetched);
        await this.storage.save(
            dynamicConfigsStoreKey,
            Object.fromEntries(this.applied)
        );
        this.onApplied({ name, version: fetched.version });
        return true;
    }

    public async refresh(
        name: string,
        options: FetchDynamicConfigOptions = {}
    ): Promise<FetchDynamicConfigResult> {
        const fetched = await this.fetch(name, options);
        if (fetched.status === 'updated') {
            await this.apply(name);
        }
        return fetched;
    }

    /** Called by the client when its context changes: pending values are for the old context, applied ones are refreshed for the new one. */
    public async refreshApplied(): Promise<void> {
        this.inFlight.forEach((controller) => controller.abort());
        this.pending.clear();
        await Promise.all(
            Array.from(this.applied.keys()).map((name) => this.refresh(name))
        );
    }

    public getValue<T>(name: string, fallback: T): T {
        const applied = this.applied.get(name);
        return applied ? (applied.value as T) : fallback;
    }

    public async getStatus(name: string): Promise<DynamicConfigStatus> {
        const applied = this.applied.get(name);
        const contextHash = await hashOfContext(this.context());
        return {
            version: applied?.version,
            contextChanged: applied
                ? applied.contextHash !== contextHash
                : false,
            lastFetch: this.lastFetch.get(name),
        };
    }

    private async request(
        name: string,
        context: IContext,
        { timeoutMillis = DEFAULT_TIMEOUT_MILLIS }: FetchDynamicConfigOptions
    ): Promise<FetchDynamicConfigResult> {
        const url = urlWithContextAsQuery(this.urlOf(name), context);
        const etag = this.applied.get(name)?.etag;
        this.inFlight.get(name)?.abort();
        const abortController = this.createAbortController();
        if (abortController) {
            this.inFlight.set(name, abortController);
        }
        let timedOut = false;
        const timer =
            abortController && timeoutMillis > 0
                ? setTimeout(() => {
                      timedOut = true;
                      abortController.abort();
                  }, timeoutMillis)
                : undefined;
        try {
            const response = await this.fetchImpl(url.toString(), {
                method: 'GET',
                cache: 'no-cache',
                headers: this.headers(etag),
                signal: abortController?.signal,
            });
            if (response.status === 304) {
                return { status: 'unchanged' };
            }
            if (!response.ok) {
                this.onError({
                    type: 'dynamic-config',
                    name,
                    code: response.status,
                });
                return {
                    status: 'failed',
                    reason: 'http',
                    code: response.status,
                };
            }
            const versionHeader = response.headers.get(CONFIG_VERSION_HEADER);
            return {
                status: 'updated',
                name,
                value: await response.json(),
                version: versionHeader ? Number(versionHeader) : undefined,
                etag: response.headers.get('ETag') || '',
            };
        } catch (error) {
            if (timedOut) {
                this.onError({ type: 'dynamic-config', name, timeoutMillis });
                return { status: 'failed', reason: 'timeout' };
            }
            if (isAbort(error)) {
                return { status: 'failed', reason: 'aborted' };
            }
            this.onError({ type: 'dynamic-config', name, error });
            return { status: 'failed', reason: 'network', error };
        } finally {
            clearTimeout(timer);
            if (this.inFlight.get(name) === abortController) {
                this.inFlight.delete(name);
            }
        }
    }

    private urlOf(name: string): URL {
        const base = this.url.toString().replace(/\/$/, '');
        return new URL(`${base}/dynamic-configs/${encodeURIComponent(name)}`);
    }
}
