import { UnleashClient, InMemoryStorageProvider } from 'unleash-proxy-client';

const client = new UnleashClient({
    url: process.env.UNLEASH_URL, // e.g. 'http://localhost:4242/api/frontend'
    clientKey: process.env.UNLEASH_CLIENT_KEY, // a frontend token
    appName: 'dynamic-config-example',
    storageProvider: new InMemoryStorageProvider(),
    disableRefresh: true,
    disableMetrics: true,
    context: { userId: 'demo-user-123', properties: { country: 'DE' } },
});

const configName = 'llm-client';
const fallback = { model: 'sonnet', maxTokens: 2000 };

client.on('error', (error) => {
    console.error('Unleash client error:', error);
});

await client.start();

console.log(
    'before any fetch:',
    client.dynamicConfigs.getValue(configName, fallback)
);

const fetched = await client.dynamicConfigs.fetch(configName); // abandoned after 10 seconds by default
console.log('fetched:', fetched);
console.log(
    'still the fallback:',
    client.dynamicConfigs.getValue(configName, fallback)
);

if (fetched.status === 'updated') {
    await client.dynamicConfigs.activate(fetched);
}
console.log(
    'after activation:',
    client.dynamicConfigs.getValue(configName, fallback)
);
console.log('status:', client.dynamicConfigs.getStatus(configName));

const again = await client.dynamicConfigs.fetch(configName);
console.log('fetched again with the ETag:', again);

await client.updateContext({ properties: { country: 'US' } });
const activated = await client.dynamicConfigs.fetchAndActivate(configName);
console.log(
    'fetched and activated for US:',
    activated,
    client.dynamicConfigs.getValue(configName, fallback)
);

client.stop();
