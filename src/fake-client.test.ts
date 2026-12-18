import { FakeUnleashClient } from './fake-client';
import { EVENTS } from './events';

test('defaults to disabled for unknown toggles', () => {
    const client = new FakeUnleashClient();
    expect(client.isEnabled('missing')).toBe(false);
    expect(client.getVariant('missing')).toEqual({
        name: 'disabled',
        enabled: false,
        feature_enabled: false,
    });
    expect(client.getAllToggles()).toEqual([]);
});

test('accepts initial toggles as a name -> enabled map', () => {
    const client = new FakeUnleashClient({
        toggles: { on: true, off: false },
    });
    expect(client.isEnabled('on')).toBe(true);
    expect(client.isEnabled('off')).toBe(false);
    expect(client.getAllToggles()).toHaveLength(2);
});

test('accepts initial toggles as toggle objects with variants', () => {
    const client = new FakeUnleashClient({
        toggles: [
            {
                name: 'exp',
                enabled: true,
                impressionData: false,
                variant: {
                    name: 'blue',
                    enabled: true,
                    payload: { type: 'string', value: 'b' },
                },
            },
        ],
    });
    expect(client.getVariant('exp')).toEqual({
        name: 'blue',
        enabled: true,
        feature_enabled: true,
        payload: { type: 'string', value: 'b' },
    });
});

test('enable/disable/setToggle update state and emit update', () => {
    const client = new FakeUnleashClient();
    const onUpdate = jest.fn();
    client.on(EVENTS.UPDATE, onUpdate);

    client.enable('a', 'b');
    expect(client.isEnabled('a')).toBe(true);
    expect(client.isEnabled('b')).toBe(true);

    client.disable('a');
    expect(client.isEnabled('a')).toBe(false);

    client.setToggle('b', false);
    expect(client.isEnabled('b')).toBe(false);
    expect(onUpdate).toHaveBeenCalledTimes(4);
});

test('setVariant, removeToggle and reset', () => {
    const client = new FakeUnleashClient({ toggles: { exp: true } });
    client.setVariant('exp', { name: 'green', enabled: true });
    expect(client.getVariant('exp').name).toBe('green');
    expect(client.isEnabled('exp')).toBe(true);

    client.removeToggle('exp');
    expect(client.isEnabled('exp')).toBe(false);

    client.enable('x');
    client.reset();
    expect(client.getAllToggles()).toEqual([]);
});

test('context can be updated like the real client', async () => {
    const client = new FakeUnleashClient({
        appName: 'test-app',
        context: { userId: '1' },
    });
    expect(client.getContext()).toMatchObject({
        appName: 'test-app',
        userId: '1',
    });

    await client.setContextField('userId', '2');
    await client.setContextField('plan', 'pro');
    expect(client.getContext()).toMatchObject({
        userId: '2',
        properties: { plan: 'pro' },
    });

    await client.removeContextField('plan');
    expect(client.getContext().properties).toEqual({});

    await client.updateContext({ sessionId: 's1' });
    expect(client.getContext()).toMatchObject({
        appName: 'test-app',
        sessionId: 's1',
    });
    expect(client.getContext().userId).toBeUndefined();
});

test('lifecycle is a local no-op that reports ready after start', async () => {
    const client = new FakeUnleashClient();
    const onReady = jest.fn();
    client.on(EVENTS.READY, onReady);
    expect(client.isReady()).toBe(false);

    await client.start();
    expect(client.isReady()).toBe(true);
    expect(onReady).toHaveBeenCalledTimes(1);
    await expect(client.updateToggles()).resolves.toBeUndefined();
    await expect(client.sendMetrics()).resolves.toBeUndefined();
    expect(client.getError()).toBeUndefined();

    client.stop();
    expect(client.isReady()).toBe(false);
});
