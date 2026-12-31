import { FetchMock } from 'jest-fetch-mock';
import 'jest-localstorage-mock';
import { InMemoryStorageProvider, UnleashClient } from '../index';
import type IStorageProvider from '../storage-provider';
import { getTypeSafeRequest, getTypeSafeRequestUrl } from '../test';

const fetchMock = fetch as FetchMock;

afterEach(() => {
    fetchMock.resetMocks();
});

const newClient = (
    storageProvider: IStorageProvider = new InMemoryStorageProvider(),
    userId = 'alice'
) =>
    new UnleashClient({
        url: 'http://localhost/api/frontend',
        clientKey: 'frontend-key',
        appName: 'web',
        disableMetrics: true,
        disableRefresh: true,
        storageProvider,
        context: {
            userId,
            sessionId: 'session-1',
            properties: { country: 'DE' },
        },
    });

const llmClientResponse = (
    model = 'haiku',
    version = 3,
    etag = '"3:override-1"'
) =>
    fetchMock.mockResponseOnce(JSON.stringify({ model }), {
        headers: {
            'Unleash-Dynamic-Config-Version': String(version),
            ETag: etag,
        },
    });

const noTogglesResponse = () =>
    fetchMock.mockResponseOnce(JSON.stringify({ toggles: [] }));

// reads started before anything was applied and still in flight
const emptyStorageAnsweringLater = () => {
    let allowAnswers = () => {};
    const allowed = new Promise<void>((resolve) => {
        allowAnswers = resolve;
    });
    const storage: IStorageProvider = {
        save: async () => {},
        get: async () => {
            await allowed;
            return undefined;
        },
    };
    return { storage, allowAnswers };
};

test('a fetched configuration is served only once it is applied', async () => {
    llmClientResponse();
    const client = newClient();
    const fallback = { model: 'sonnet' };
    const appliedEvents: unknown[] = [];
    client.on('dynamicConfigApplied', (event: unknown) =>
        appliedEvents.push(event)
    );

    const nothingToApply = await client.dynamicConfigs.apply('llm-client');
    const fetched = await client.dynamicConfigs.fetch('llm-client');
    const beforeApply = client.dynamicConfigs.getValue('llm-client', fallback);
    const applied = await client.dynamicConfigs.apply('llm-client');
    const afterApply = client.dynamicConfigs.getValue('llm-client', fallback);

    expect(fetched).toEqual({
        status: 'updated',
        name: 'llm-client',
        value: { model: 'haiku' },
        version: 3,
        etag: '"3:override-1"',
    });
    expect(nothingToApply).toBe(false);
    expect(beforeApply).toEqual({ model: 'sonnet' });
    expect(applied).toBe(true);
    expect(afterApply).toEqual({ model: 'haiku' });
    expect(appliedEvents).toEqual([{ name: 'llm-client', version: 3 }]);
    expect((await client.dynamicConfigs.getStatus('llm-client')).version).toBe(
        3
    );
    expect(getTypeSafeRequestUrl(fetchMock)).toBe(
        'http://localhost/api/frontend/dynamic-configs/llm-client?sessionId=session-1&appName=web&environment=default&userId=alice&properties%5Bcountry%5D=DE'
    );
});

test('an unchanged configuration is confirmed with the ETag of the applied value and no body', async () => {
    llmClientResponse();
    fetchMock.mockResponseOnce('', { status: 304 });
    const client = newClient();
    await client.dynamicConfigs.refresh('llm-client');

    const fetched = await client.dynamicConfigs.fetch('llm-client');

    expect(fetched).toEqual({ status: 'unchanged' });
    expect(getTypeSafeRequest(fetchMock, 1).headers).toMatchObject({
        'if-none-match': '"3:override-1"',
    });
});

test('applied configurations are served on the next start before any request', async () => {
    llmClientResponse();
    const storage = new InMemoryStorageProvider();
    await newClient(storage).dynamicConfigs.refresh('llm-client');

    noTogglesResponse();
    const restarted = newClient(storage);
    await restarted.start();
    const value = restarted.dynamicConfigs.getValue('llm-client', {
        model: 'sonnet',
    });

    expect(value).toEqual({ model: 'haiku' });
    const configRequests = fetchMock.mock.calls.filter(([url]) =>
        String(url).includes('/dynamic-configs/')
    );
    expect(configRequests).toHaveLength(1);
});

test('a value applied by another user on the same device is not served after a restart', async () => {
    llmClientResponse();
    const storage = new InMemoryStorageProvider();
    await newClient(storage, 'alice').dynamicConfigs.refresh('llm-client');

    noTogglesResponse();
    const bob = newClient(storage, 'bob');
    await bob.start();
    const value = bob.dynamicConfigs.getValue('llm-client', {
        model: 'sonnet',
    });

    expect(value).toEqual({ model: 'sonnet' });
});

test('a configuration applied before the client is ready survives loading the stored ones', async () => {
    llmClientResponse();
    noTogglesResponse();
    const { storage, allowAnswers } = emptyStorageAnsweringLater();
    const client = newClient(storage);
    await client.dynamicConfigs.refresh('llm-client');

    allowAnswers();
    await client.start();
    const value = client.dynamicConfigs.getValue('llm-client', {
        model: 'sonnet',
    });

    expect(value).toEqual({ model: 'haiku' });
});

test('a failed fetch keeps the applied value and is reported', async () => {
    llmClientResponse();
    fetchMock.mockResponseOnce('', { status: 404 });
    fetchMock.mockRejectOnce(new Error('offline'));
    const client = newClient();
    const errors: unknown[] = [];
    client.on('error', (error: unknown) => errors.push(error));
    await client.dynamicConfigs.refresh('llm-client');

    const notFound = await client.dynamicConfigs.fetch('llm-client');
    const before = Date.now();
    const offline = await client.dynamicConfigs.fetch('llm-client');
    const { lastFetch } = await client.dynamicConfigs.getStatus('llm-client');

    expect(notFound).toEqual({ status: 'failed', reason: 'http', code: 404 });
    expect(offline).toEqual({
        status: 'failed',
        reason: 'network',
        error: new Error('offline'),
    });
    expect(lastFetch?.status).toBe('failed');
    expect(lastFetch?.at).toBeGreaterThanOrEqual(before);
    expect(lastFetch?.at).toBeLessThanOrEqual(Date.now());
    expect(
        client.dynamicConfigs.getValue('llm-client', { model: 'sonnet' })
    ).toEqual({ model: 'haiku' });
    expect(errors).toEqual([
        { type: 'dynamic-config', name: 'llm-client', code: 404 },
        {
            type: 'dynamic-config',
            name: 'llm-client',
            error: new Error('offline'),
        },
    ]);
});

test('a newer fetch of a configuration replaces the one still in flight', async () => {
    fetchMock.mockAbortOnce();
    llmClientResponse();
    const abortSpy = jest.spyOn(AbortController.prototype, 'abort');
    const client = newClient();
    const errors: unknown[] = [];
    client.on('error', (error: unknown) => errors.push(error));

    const first = client.dynamicConfigs.fetch('llm-client');
    const second = client.dynamicConfigs.fetch('llm-client');

    expect(await first).toEqual({ status: 'failed', reason: 'aborted' });
    expect((await second).status).toBe('updated');
    expect(abortSpy).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([]);
    abortSpy.mockRestore();
});

test('a fetch that exceeds its timeout is abandoned and reported', async () => {
    fetchMock.mockResponseOnce(
        () =>
            new Promise((resolve) =>
                setTimeout(
                    () => resolve(JSON.stringify({ model: 'haiku' })),
                    50
                )
            )
    );
    const client = newClient();
    const errors: unknown[] = [];
    client.on('error', (error: unknown) => errors.push(error));

    const fetched = await client.dynamicConfigs.fetch('llm-client', {
        timeoutMillis: 20,
    });

    expect(fetched).toEqual({ status: 'failed', reason: 'timeout' });
    expect(errors).toEqual([
        { type: 'dynamic-config', name: 'llm-client', timeoutMillis: 20 },
    ]);
});

test('a context change refreshes the applied configurations for the new context and drops the rest', async () => {
    llmClientResponse('haiku', 3, '"3:override-1"');
    fetchMock.mockResponseOnce(JSON.stringify({ template: 'for alice' }));
    fetchMock.mockResponseOnce(
        () =>
            new Promise((resolve) =>
                setTimeout(() => resolve(JSON.stringify({ limit: 1 })), 50)
            )
    );
    llmClientResponse('sonnet', 3, '"3:default"');
    const client = newClient();
    await client.dynamicConfigs.refresh('llm-client');
    await client.dynamicConfigs.fetch('prompt-template');
    const inFlight = client.dynamicConfigs.fetch('rate-limit');

    await client.updateContext({
        userId: 'bob',
        properties: { country: 'DE' },
    });
    const value = client.dynamicConfigs.getValue('llm-client', {
        model: 'fallback',
    });
    const status = await client.dynamicConfigs.getStatus('llm-client');
    const pendingForAlice =
        await client.dynamicConfigs.apply('prompt-template');

    expect(value).toEqual({ model: 'sonnet' });
    expect(status.contextChanged).toBe(false);
    expect(getTypeSafeRequestUrl(fetchMock, 3)).toBe(
        'http://localhost/api/frontend/dynamic-configs/llm-client?environment=default&appName=web&sessionId=session-1&userId=bob&properties%5Bcountry%5D=DE'
    );
    expect(getTypeSafeRequest(fetchMock, 3).headers).toMatchObject({
        'if-none-match': '"3:override-1"',
    });
    expect(pendingForAlice).toBe(false);
    expect(await inFlight).toEqual({ status: 'failed', reason: 'aborted' });
});

test('a value kept after a failed refresh for a new context is marked as such', async () => {
    llmClientResponse();
    fetchMock.mockRejectOnce(new Error('offline'));
    const client = newClient();
    client.on('error', () => {});
    await client.dynamicConfigs.refresh('llm-client');

    await client.updateContext({ userId: 'bob' });
    const value = client.dynamicConfigs.getValue('llm-client', {
        model: 'fallback',
    });
    const status = await client.dynamicConfigs.getStatus('llm-client');

    expect(value).toEqual({ model: 'haiku' });
    expect(status.contextChanged).toBe(true);
});
