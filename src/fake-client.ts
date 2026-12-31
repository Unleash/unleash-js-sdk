import { TinyEmitter } from 'tiny-emitter';
import { EVENTS } from './events';
import type { IContext, IMutableContext, IToggle, IVariant } from './index';

export interface IFakeUnleashConfig {
    /** Initial toggles, either as toggle objects or a name -> enabled map. */
    toggles?: IToggle[] | Record<string, boolean>;
    appName?: string;
    environment?: string;
    context?: IMutableContext;
}

const defaultVariant: IVariant = {
    name: 'disabled',
    enabled: false,
    feature_enabled: false,
};

const toToggle = (
    name: string,
    enabled: boolean,
    variant?: IVariant
): IToggle => ({
    name,
    enabled,
    variant: variant ?? {
        name: enabled ? 'enabled' : 'disabled',
        enabled,
        feature_enabled: enabled,
    },
    impressionData: false,
});

/**
 * An in-memory fake of {@link UnleashClient} for tests.
 *
 * It never talks to a server: toggle states are set locally with
 * `enable`/`disable`/`setToggle` (or via the constructor), so integration
 * tests can control feature flags without a running Unleash instance or
 * hand-rolled mocks. It mirrors the read/context/lifecycle surface of
 * `UnleashClient` and emits the same `update`/`ready` events.
 *
 * @example
 * const client = new FakeUnleashClient({ toggles: { 'my-flag': true } });
 * client.isEnabled('my-flag'); // true
 * client.disable('my-flag');
 * client.isEnabled('my-flag'); // false
 */
export class FakeUnleashClient extends TinyEmitter {
    private toggles = new Map<string, IToggle>();
    private context: IContext;
    private started = false;

    constructor(config: IFakeUnleashConfig = {}) {
        super();
        this.context = {
            appName: config.appName ?? 'fake-unleash',
            environment: config.environment ?? 'default',
            ...config.context,
        };
        const { toggles } = config;
        if (Array.isArray(toggles)) {
            toggles.forEach((toggle) => this.toggles.set(toggle.name, toggle));
        } else if (toggles) {
            Object.entries(toggles).forEach(([name, enabled]) =>
                this.toggles.set(name, toToggle(name, enabled))
            );
        }
    }

    public isEnabled(toggleName: string): boolean {
        return this.toggles.get(toggleName)?.enabled ?? false;
    }

    public getVariant(toggleName: string): IVariant {
        const toggle = this.toggles.get(toggleName);
        if (!toggle) {
            return { ...defaultVariant };
        }
        return { ...toggle.variant, feature_enabled: toggle.enabled };
    }

    public getAllToggles(): IToggle[] {
        return Array.from(this.toggles.values());
    }

    /** Enable one or more toggles, creating them if they don't exist yet. */
    public enable(...toggleNames: string[]): void {
        toggleNames.forEach((name) => this.setToggle(name, true));
    }

    /** Disable one or more toggles, creating them if they don't exist yet. */
    public disable(...toggleNames: string[]): void {
        toggleNames.forEach((name) => this.setToggle(name, false));
    }

    public setToggle(
        toggleName: string,
        enabled: boolean,
        variant?: IVariant
    ): void {
        const existing = this.toggles.get(toggleName);
        this.toggles.set(
            toggleName,
            toToggle(toggleName, enabled, variant ?? existing?.variant)
        );
        this.emit(EVENTS.UPDATE);
    }

    public setVariant(toggleName: string, variant: IVariant): void {
        const existing = this.toggles.get(toggleName);
        this.toggles.set(toggleName, {
            ...toToggle(toggleName, existing?.enabled ?? variant.enabled),
            variant,
        });
        this.emit(EVENTS.UPDATE);
    }

    public removeToggle(toggleName: string): void {
        if (this.toggles.delete(toggleName)) {
            this.emit(EVENTS.UPDATE);
        }
    }

    /** Remove all toggles. */
    public reset(): void {
        this.toggles.clear();
        this.emit(EVENTS.UPDATE);
    }

    public getContext(): IContext {
        return { ...this.context };
    }

    public async updateContext(context: IMutableContext): Promise<void> {
        const { appName, environment, sessionId } = this.context;
        this.context = { appName, environment, sessionId, ...context };
    }

    public async setContextField(field: string, value: string): Promise<void> {
        const defined = ['userId', 'sessionId', 'remoteAddress', 'currentTime'];
        if (defined.includes(field)) {
            this.context = { ...this.context, [field]: value };
        } else {
            this.context = {
                ...this.context,
                properties: { ...this.context.properties, [field]: value },
            };
        }
    }

    public async removeContextField(field: string): Promise<void> {
        const defined = ['userId', 'sessionId', 'remoteAddress', 'currentTime'];
        if (defined.includes(field)) {
            this.context = { ...this.context, [field]: undefined };
        } else if (this.context.properties) {
            const properties = { ...this.context.properties };
            delete properties[field];
            this.context = { ...this.context, properties };
        }
    }

    public async start(): Promise<void> {
        this.started = true;
        this.emit(EVENTS.INIT);
        this.emit(EVENTS.READY);
    }

    public stop(): void {
        this.started = false;
    }

    public isReady(): boolean {
        return this.started;
    }

    public getError(): undefined {
        return undefined;
    }

    /** No-op: there is no server to fetch toggles from. */
    public async updateToggles(): Promise<void> {}

    /** No-op: metrics are not collected for fake toggles. */
    public sendMetrics(): Promise<void> {
        return Promise.resolve();
    }
}
