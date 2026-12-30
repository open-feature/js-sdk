import type { EvaluationContext, FlagValueType, JsonValue, Logger, ResolutionDetails } from '@openfeature/core';
import {
  FlagNotFoundError,
  GeneralError,
  OpenFeatureError,
  StandardResolutionReasons,
  TypeMismatchError,
} from '@openfeature/core';
import type { Provider } from '../provider';
import { OpenFeatureEventEmitter, ProviderEvents } from '../../events';
import type { FlagConfiguration, Flag, FlagVariants } from './flag-configuration';
import { VariantNotFoundError } from './variant-not-found-error';

/**
 * A simple OpenFeature provider intended for demos and as a test stub.
 * @deprecated Use {@link TypedInMemoryProvider} for type-safe flag configuration.
 */
export class InMemoryProvider implements Provider {
  public readonly events = new OpenFeatureEventEmitter();
  public readonly runsOn = 'client';
  readonly metadata = {
    name: 'in-memory',
  } as const;
  private _flagConfiguration: FlagConfiguration;
  private _context: EvaluationContext | undefined;

  constructor(flagConfiguration: FlagConfiguration = {}) {
    this._flagConfiguration = { ...flagConfiguration };
  }

  /**
   * Indicates that this provider emits its own lifecycle events unless a subclass
   * overrides `initialize` without explicitly re-declaring `emitsLifecycleEvents`.
   * @returns {boolean} True when using the built-in lifecycle-emitting initializer.
   */
  get emitsLifecycleEvents(): boolean {
    return (
      !Object.prototype.hasOwnProperty.call(this, 'initialize') &&
      Object.getPrototypeOf(this)?.initialize === InMemoryProvider.prototype.initialize &&
      !Object.prototype.hasOwnProperty.call(this, 'onContextChange') &&
      typeof (this as Partial<Provider>).onContextChange !== 'function'
    );
  }

  async initialize(): Promise<void> {
    if (this.emitsLifecycleEvents) {
      this.events.emit(ProviderEvents.Ready);
    }
  }

  /**
   * Overwrites the configured flags.
   * @param { FlagConfiguration } flagConfiguration new flag configuration
   */
  async putConfiguration(flagConfiguration: FlagConfiguration) {
    try {
      const flagsChanged = Object.entries({ ...flagConfiguration, ...this._flagConfiguration }).map(([key]) => key);

      this._flagConfiguration = { ...flagConfiguration };
      this.events.emit(ProviderEvents.ConfigurationChanged, { flagsChanged });
    } catch (err) {
      this.events.emit(ProviderEvents.Error);
      throw err;
    }
  }

  resolveBooleanEvaluation(
    flagKey: string,
    defaultValue: boolean,
    context?: EvaluationContext,
    logger?: Logger,
  ): ResolutionDetails<boolean> {
    return this.resolveAndCheckFlag<boolean>(flagKey, defaultValue, context || this._context, logger);
  }

  resolveNumberEvaluation(
    flagKey: string,
    defaultValue: number,
    context?: EvaluationContext,
    logger?: Logger,
  ): ResolutionDetails<number> {
    return this.resolveAndCheckFlag<number>(flagKey, defaultValue, context || this._context, logger);
  }

  resolveStringEvaluation(
    flagKey: string,
    defaultValue: string,
    context?: EvaluationContext,
    logger?: Logger,
  ): ResolutionDetails<string> {
    return this.resolveAndCheckFlag<string>(flagKey, defaultValue, context || this._context, logger);
  }

  resolveObjectEvaluation<T extends JsonValue>(
    flagKey: string,
    defaultValue: T,
    context?: EvaluationContext,
    logger?: Logger,
  ): ResolutionDetails<T> {
    return this.resolveAndCheckFlag<T>(flagKey, defaultValue, context || this._context, logger);
  }

  private resolveAndCheckFlag<T extends JsonValue | FlagValueType>(
    flagKey: string,
    defaultValue: T,
    context?: EvaluationContext,
    logger?: Logger,
  ): ResolutionDetails<T> {
    if (!(flagKey in this._flagConfiguration)) {
      const message = `no flag found with key ${flagKey}`;
      logger?.debug(message);
      throw new FlagNotFoundError(message);
    }

    if (this._flagConfiguration[flagKey].disabled) {
      return { value: defaultValue, reason: StandardResolutionReasons.DISABLED };
    }

    const resolvedFlag = this.resolveFlagWithReason(flagKey, context) as ResolutionDetails<T>;

    if (resolvedFlag.value === undefined) {
      const message = `no value associated with variant provided for ${flagKey} found`;
      logger?.error(message);
      throw new VariantNotFoundError(message);
    }

    if (typeof resolvedFlag.value != typeof defaultValue) {
      throw new TypeMismatchError();
    }

    return resolvedFlag;
  }

  private resolveFlagWithReason<T extends JsonValue | FlagValueType>(
    flagKey: string,
    ctx?: EvaluationContext,
  ): ResolutionDetails<T> {
    try {
      const resolutionResult = this.lookupFlagValue<T>(flagKey, ctx);

      return resolutionResult;
    } catch (error: unknown) {
      if (!(error instanceof OpenFeatureError)) {
        throw new GeneralError((error as Error)?.message || 'unknown error');
      }
      throw error;
    }
  }

  private lookupFlagValue<T extends JsonValue | FlagValueType>(
    flagKey: string,
    ctx?: EvaluationContext,
  ): ResolutionDetails<T> {
    const flagSpec: Flag = this._flagConfiguration[flagKey];

    const isContextEval = ctx && flagSpec?.contextEvaluator;
    const variant = isContextEval ? flagSpec.contextEvaluator?.(ctx) : flagSpec.defaultVariant;

    const value = variant && flagSpec?.variants[variant];

    const reason = isContextEval ? StandardResolutionReasons.TARGETING_MATCH : StandardResolutionReasons.STATIC;

    return {
      value: value as T,
      ...(variant && { variant }),
      reason,
    };
  }
}

/**
 * A simple OpenFeature provider intended for demos and as a test stub.
 * @example
 * ```
 * const provider = new TypedInMemoryProvider({
 *   'my-flag': {
 *     variants: { on: true, off: false },
 *     defaultVariant: 'on',
 *     contextEvaluator: (ctx) => ctx?.user?.id === '123' ? 'on' : 'off',
 *     disabled: false,
 *   },
 * });
 *
 * const flags = {
 *   'my-flag': {
 *     variants: { on: true, off: false },
 *     defaultVariant: 'on',
 *     contextEvaluator: (ctx) => ctx?.user?.id === '123' ? 'on' : 'off',
 *     disabled: false,
 *   },
 * } as const; // 'as const' needed to preserve the `defaultVariant` narrow literal type rather than `string`
 * const provider = new TypedInMemoryProvider(flags);
 * ```
 */
export class TypedInMemoryProvider<
  T extends Record<string, FlagVariants<string>> = Record<string, FlagVariants<string>>,
> extends InMemoryProvider {
  constructor(flagConfiguration: FlagConfiguration<T> = {} as FlagConfiguration<T>) {
    super(flagConfiguration);
  }

  /**
   * Overwrites the configured flags.
   * @param { FlagConfiguration } flagConfiguration new flag configuration
   * @example
   * ```
   * await provider.putConfiguration({
   *   'my-flag': {
   *     variants: { on: true, off: false },
   *     defaultVariant: 'on',
   *     contextEvaluator: (ctx) => ctx?.user?.id === '123' ? 'on' : 'off',
   *     disabled: false,
   *   },
   * });
   *
   * const flags = {
   *   'my-flag': {
   *     variants: { on: true, off: false },
   *     defaultVariant: 'on',
   *     contextEvaluator: (ctx) => ctx?.user?.id === '123' ? 'on' : 'off',
   *     disabled: false,
   *   },
   * } as const; // 'as const' needed to preserve the `defaultVariant` narrow literal type rather than `string`
   * await provider.putConfiguration(flags);
   * ```
   */
  override async putConfiguration<
    U extends Record<string, FlagVariants<string>> = Record<string, FlagVariants<string>>,
  >(flagConfiguration: FlagConfiguration<U>) {
    await super.putConfiguration(flagConfiguration);
  }
}

/**
 * The variants object for a flag in the {@link TypedInMemoryProvider}, containing all possible variants and their associated values.
 *
 * Can be used in combination with {@link InMemoryFlagConfiguration} to preserve type-safety when extending the provider class.
 * @example
 * ```
 * export class CustomInMemoryProvider<
 *   T extends Record<string, InMemoryFlagVariants<string>> = Record<string, InMemoryFlagVariants<string>>,
 * > extends TypedInMemoryProvider<T> {
 *   constructor(flagConfiguration: InMemoryFlagConfiguration<T>) {
 *     super(flagConfiguration);
 *     // custom logic ...
 *   }
 *
 *   override async putConfiguration<
 *     U extends Record<string, InMemoryFlagVariants<string>> = Record<string, InMemoryFlagVariants<string>>,
 *   >(flagConfiguration: InMemoryFlagConfiguration<U>) {
 *     await super.putConfiguration(flagConfiguration);
 *     // custom logic ...
 *   }
 * }
 * ```
 */
export type InMemoryFlagVariants<T extends string> = FlagVariants<T>;

/**
 * The configuration object for the {@link TypedInMemoryProvider}, containing all flags and their specifications.
 *
 * Can be used in combination with {@link InMemoryFlagVariants} to preserve type-safety when extending the provider class.
 *
 * The generic ensures that the keys of the `variants` object in each flag specification are consistent with the `defaultVariant` and the return type of `contextEvaluator`.
 * @example
 * ```
 * export class CustomInMemoryProvider<
 *   T extends Record<string, InMemoryFlagVariants<string>> = Record<string, InMemoryFlagVariants<string>>,
 * > extends TypedInMemoryProvider<T> {
 *   constructor(flagConfiguration: InMemoryFlagConfiguration<T>) {
 *     super(flagConfiguration);
 *     // custom logic ...
 *   }
 *
 *   override async putConfiguration<
 *     U extends Record<string, InMemoryFlagVariants<string>> = Record<string, InMemoryFlagVariants<string>>,
 *   >(flagConfiguration: InMemoryFlagConfiguration<U>) {
 *     await super.putConfiguration(flagConfiguration);
 *     // custom logic ...
 *   }
 * }
 * ```
 */
export type InMemoryFlagConfiguration<
  T extends Record<string, FlagVariants<string>> = Record<string, FlagVariants<string>>,
> = FlagConfiguration<T>;
