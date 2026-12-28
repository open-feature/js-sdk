import '@testing-library/jest-dom';
import * as React from 'react';
import { act, render, screen } from '@testing-library/react';
import { OpenFeature, ProviderEvents, ProviderStatus, TypedInMemoryProvider } from '@openfeature/web-sdk';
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

it('suspends again when the same provider instance is rebound after another provider', async () => {
  const domain = 'reused-instance';
  let resolve!: () => void;
  class Reusable extends TypedInMemoryProvider {
    initialize() {
      return new Promise<void>((done) => {
        resolve = done;
      });
    }
  }
  const first = new Reusable({});
  function Gate() {
    return <span>{useWhenProviderReady({ suspendUntilReady: true }) ? 'ready' : 'pending'}</span>;
  }
  const initial = OpenFeature.setProviderAndWait(domain, first);
  render(
    <OpenFeatureProvider domain={domain}>
      <React.Suspense fallback={<span>loading</span>}>
        <Gate />
      </React.Suspense>
    </OpenFeatureProvider>,
  );
  expect(screen.getByText('loading')).toBeVisible();
  await act(async () => {
    resolve();
    await initial;
  });
  expect(screen.getByText('ready')).toBeVisible();
  await act(async () => {
    await OpenFeature.setProviderAndWait(domain, new TypedInMemoryProvider({}));
  });
  let rebound!: Promise<void>;
  act(() => {
    rebound = OpenFeature.setProviderAndWait(domain, first);
  });
  try {
    expect(OpenFeature.getClient(domain).providerStatus).toBe(ProviderStatus.NOT_READY);
    expect(screen.getByText('loading')).toBeVisible();
  } finally {
    await act(async () => {
      resolve();
      await rebound;
    });
  }
  expect(screen.getByText('ready')).toBeVisible();
});

it('resumes a shared provider on a second domain while the first domain is still pending', async () => {
  const finish: Array<() => void> = [];
  class Deferred extends TypedInMemoryProvider {
    initialize() {
      return new Promise<void>((resolve) => finish.push(resolve));
    }
  }
  const shared = new Deferred({});
  function Gate({ domain }: { domain: string }) {
    return <span>{useWhenProviderReady({ suspendUntilReady: true }) ? domain : 'pending'}</span>;
  }
  function boundary(domain: string) {
    return (
      <OpenFeatureProvider domain={domain}>
        <React.Suspense fallback={<span>loading {domain}</span>}>
          <Gate domain={domain} />
        </React.Suspense>
      </OpenFeatureProvider>
    );
  }
  const first = OpenFeature.setProviderAndWait('first-domain', shared);
  render(boundary('first-domain'));
  expect(screen.getByText('loading first-domain')).toBeVisible();
  const replacement = OpenFeature.setProviderAndWait('first-domain', new Deferred({}));
  const second = OpenFeature.setProviderAndWait('second-domain', shared);
  render(boundary('second-domain'));
  expect(screen.getByText('loading second-domain')).toBeVisible();
  try {
    await act(async () => {
      finish[2]();
      await second;
    });
    expect(OpenFeature.getClient('second-domain').providerStatus).toBe(ProviderStatus.READY);
    expect(screen.getByText('second-domain')).toBeVisible();
    expect(screen.getByText('loading first-domain')).toBeVisible();
  } finally {
    await act(async () => {
      finish[0]();
      finish[1]();
      await Promise.all([first, replacement]);
    });
  }
});

it('shares a single readiness subscription across clients on the same domain', async () => {
  const domain = 'shared-readiness';
  let finish!: () => void;
  class Deferred extends TypedInMemoryProvider {
    initialize() {
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    }
  }
  const started = OpenFeature.setProviderAndWait(domain, new Deferred({}));
  const clients = [OpenFeature.getClient(domain), OpenFeature.getClient(domain)];
  const subscriptions = clients.map((client) => jest.spyOn(client, 'addHandler'));
  function Gate() {
    return <span>{useWhenProviderReady({ suspendUntilReady: true }) ? 'ready' : 'pending'}</span>;
  }
  for (const client of clients) {
    render(
      <React.Suspense fallback={<span>waiting</span>}>
        <OpenFeatureProvider client={client}>
          <Gate />
        </OpenFeatureProvider>
      </React.Suspense>,
    );
  }
  try {
    expect(screen.getAllByText('waiting')).toHaveLength(2);
    expect(
      subscriptions.flatMap((spy) => spy.mock.calls).filter(([event]) => event === ProviderEvents.Ready),
    ).toHaveLength(1);
  } finally {
    await act(async () => {
      finish();
      await started;
    });
  }
  expect(screen.getAllByText('ready')).toHaveLength(2);
});

it('does not suspend when a mounted consumer switches to an already ready client', async () => {
  const startingDomain = 'switch-from-pending';
  const readyDomain = 'switch-to-ready';
  let finish!: () => void;
  class Deferred extends TypedInMemoryProvider {
    initialize() {
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    }
  }
  await OpenFeature.setProviderAndWait(readyDomain, new TypedInMemoryProvider({}));
  const started = OpenFeature.setProviderAndWait(startingDomain, new Deferred({}));
  function Gate({ suspendUntilReady }: { suspendUntilReady: boolean }) {
    return <span>{useWhenProviderReady({ suspendUntilReady }) ? 'ready' : 'pending'}</span>;
  }
  function boundary(domain: string, suspendUntilReady: boolean) {
    return (
      <OpenFeatureProvider domain={domain}>
        <React.Suspense fallback={<span>waiting</span>}>
          <Gate suspendUntilReady={suspendUntilReady} />
        </React.Suspense>
      </OpenFeatureProvider>
    );
  }
  const view = render(boundary(startingDomain, false));
  try {
    expect(screen.getByText('pending')).toBeVisible();
    view.rerender(boundary(readyDomain, true));
    expect(screen.queryByText('waiting')).not.toBeInTheDocument();
    expect(screen.getByText('ready')).toBeVisible();
  } finally {
    view.unmount();
    await act(async () => {
      finish();
      await started;
    });
  }
});
