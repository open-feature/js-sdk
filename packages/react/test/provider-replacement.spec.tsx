import '@testing-library/jest-dom';
import * as React from 'react';
import { act, render, screen } from '@testing-library/react';
import { OpenFeature, ProviderStatus, TypedInMemoryProvider } from '@openfeature/web-sdk';
import { OpenFeatureProvider, useWhenProviderReady, useStringFlagValue } from '../src';

it('suspends mounted consumers while a replacement initializes without a parent render', async () => {
  const domain = 'replacement-boundary';
  const client = OpenFeature.getClient(domain);
  const flags = (value: string) => ({
    greeting: { disabled: false, variants: { on: value }, defaultVariant: 'on' as const },
  });
  await OpenFeature.setProviderAndWait(domain, new TypedInMemoryProvider(flags('original')));
  function Gate() {
    const ready = useWhenProviderReady({ suspendUntilReady: true });
    return <span>{ready ? 'ready' : 'pending'}</span>;
  }
  function Flag() {
    return <span>{useStringFlagValue('greeting', 'default', { suspendUntilReady: true })}</span>;
  }
  render(
    <OpenFeatureProvider client={client}>
      <React.Suspense fallback={<span>gate loading</span>}>
        <Gate />
      </React.Suspense>
      <React.Suspense fallback={<span>flag loading</span>}>
        <Flag />
      </React.Suspense>
    </OpenFeatureProvider>,
  );
  expect(screen.getByText('ready')).toBeVisible();
  expect(screen.getByText('original')).toBeVisible();

  let resume!: () => void;
  const pending = new Promise<void>((resolve) => {
    resume = resolve;
  });
  class Deferred extends TypedInMemoryProvider {
    async initialize() {
      await pending;
    }
  }
  let complete!: Promise<void>;
  act(() => {
    complete = OpenFeature.setProviderAndWait(domain, new Deferred(flags('replacement')));
  });
  try {
    expect(client.providerStatus).toBe(ProviderStatus.NOT_READY);
    expect(screen.getByText('gate loading')).toBeVisible();
    expect(screen.getByText('flag loading')).toBeVisible();
    expect(screen.getByText('original')).not.toBeVisible();
  } finally {
    await act(async () => {
      resume();
      await complete;
    });
  }
  expect(screen.getByText('ready')).toBeVisible();
  expect(screen.getByText('replacement')).toBeVisible();
  expect(screen.queryByText('gate loading')).toBeNull();
  expect(screen.queryByText('flag loading')).toBeNull();
});

it('rechecks the binding if replacement starts in a layout effect before subscription', async () => {
  const domain = 'layout-replacement';
  await OpenFeature.setProviderAndWait(domain, new TypedInMemoryProvider({}));
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  class Deferred extends TypedInMemoryProvider {
    async initialize() {
      await pending;
    }
  }
  let complete!: Promise<void>;
  function Gate() {
    const ready = useWhenProviderReady({ suspendUntilReady: false });
    React.useLayoutEffect(() => {
      complete = OpenFeature.setProviderAndWait(domain, new Deferred({}));
    }, []);
    return <span>{ready ? 'ready' : 'pending'}</span>;
  }
  render(
    <OpenFeatureProvider domain={domain}>
      <Gate />
    </OpenFeatureProvider>,
  );
  try {
    expect(screen.getByText('pending')).toBeVisible();
  } finally {
    await act(async () => {
      finish();
      await complete;
    });
  }
  expect(screen.getByText('ready')).toBeVisible();
});
