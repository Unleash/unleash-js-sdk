import type { IContext } from '..';
import type IStorageProvider from '../storage-provider';
import { urlWithContextAsQuery } from '../util';

type ActiveDynamicConfig = {
    value: unknown;
    version?: number;
    etag: string;
};

export type FetchedDynamicConfig = ActiveDynamicConfig & {
    name: string;
};

export type FetchDynamicConfigResult =
    | ({ status: 'updated' } & FetchedDynamicConfig)
    | { status: 'unchanged' }
    | { status: 'failed' };

export type DynamicConfigStatus = {
    version: number | undefined;
    lastFetch:
        | { at: number; status: FetchDynamicConfigResult['status'] }
        | undefined;
};

export type FetchDynamicConfigOptions = {
    /** Milliseconds before the request is abandoned; 0 waits as long as the platform allows. Default 10000. */
    timeoutMillis?: number;
};

const DEFAULT_TIMEOUT_MILLIS = 10_000;

export const dynamicConfigsStoreKey = 'dynamicConfigs';

const CONFIG_VERSION_HEADER = 'Unleash-Dynamic-Config-Version';

const isActiveDynamicConfig = (entry: unknown): entry is ActiveDynamicConfig =>
    typeof entry === 'object' &&
    entry !== null &&
    'value' in entry &&
    'etag' in entry;

const isAbort = (error: unknown): boolean =>
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    error.name === 'AbortError';

export class DynamicConfigs {
    private activated = new Map<string, ActiveDynamicConfig>();
    private fetchImpl: any;
    private url: URL;
    private headers: (etag?: string) => Record<string, string>;
    private context: () => IContext;
    private storage: IStorageProvider;
    private onError: (error: unknown) => void;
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
        createAbortController,
    }: {
        fetch: any;
        url: URL;
        headers: (etag?: string) => Record<string, string>;
        context: () => IContext;
        storage: IStorageProvider;
        onError: (error: unknown) => void;
        createAbortController: () => AbortController | null;
    }) {
        this.fetchImpl = fetch;
        this.url = url;
        this.headers = headers;
        this.context = context;
        this.storage = storage;
        this.onError = onError;
        this.createAbortController = createAbortController;
    }

    public async load(): Promise<void> {
        const stored = await this.storage.get(dynamicConfigsStoreKey);
        const entries =
            typeof stored === 'object' && stored !== null
                ? Object.entries(stored)
                : [];
        for (const [name, entry] of entries) {
            if (!this.activated.has(name) && isActiveDynamicConfig(entry)) {
                this.activated.set(name, entry);
            }
        }
    }

    public async fetch(
        name: string,
        options: FetchDynamicConfigOptions = {}
    ): Promise<FetchDynamicConfigResult> {
        const result = await this.request(name, options);
        this.lastFetch.set(name, { at: Date.now(), status: result.status });
        return result;
    }

    private async request(
        name: string,
        { timeoutMillis = DEFAULT_TIMEOUT_MILLIS }: FetchDynamicConfigOptions
    ): Promise<FetchDynamicConfigResult> {
        const url = urlWithContextAsQuery(this.urlOf(name), this.context());
        const etag = this.activated.get(name)?.etag;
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
                return { status: 'failed' };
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
            } else if (!isAbort(error)) {
                this.onError({ type: 'dynamic-config', name, error });
            }
            return { status: 'failed' };
        } finally {
            clearTimeout(timer);
            if (this.inFlight.get(name) === abortController) {
                this.inFlight.delete(name);
            }
        }
    }

    public async activate({
        name,
        value,
        version,
        etag,
    }: FetchedDynamicConfig): Promise<void> {
        this.activated.set(name, { value, version, etag });
        await this.storage.save(
            dynamicConfigsStoreKey,
            Object.fromEntries(this.activated)
        );
    }

    public async fetchAndActivate(
        name: string,
        options: FetchDynamicConfigOptions = {}
    ): Promise<boolean> {
        const fetched = await this.fetch(name, options);
        if (fetched.status !== 'updated') {
            return false;
        }
        await this.activate(fetched);
        return true;
    }

    public getValue<T>(name: string, fallback: T): T {
        const active = this.activated.get(name);
        return active ? (active.value as T) : fallback;
    }

    public getStatus(name: string): DynamicConfigStatus {
        return {
            version: this.activated.get(name)?.version,
            lastFetch: this.lastFetch.get(name),
        };
    }

    private urlOf(name: string): URL {
        const base = this.url.toString().replace(/\/$/, '');
        return new URL(`${base}/dynamic-configs/${encodeURIComponent(name)}`);
    }
}
