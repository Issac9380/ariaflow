import { beforeEach, describe, expect, it, vi } from 'vitest';

// 更新流程只通过这两个模块和外界说话，测试里换成假的
const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  prepareUpdate: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-updater', () => ({ check: mocks.check }));
vi.mock('./api', () => ({
  prepareUpdate: mocks.prepareUpdate,
  toMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

type DownloadEvent = { event: string; data: { contentLength?: number; chunkLength?: number } };

/** 一个可以手动放行的下载。 */
function fakeUpdate(overrides: Record<string, unknown> = {}) {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const update = {
    version: '0.2.0',
    body: 'Fixes',
    close: vi.fn().mockResolvedValue(undefined),
    download: vi.fn(async (onEvent: (event: DownloadEvent) => void) => {
      onEvent({ event: 'Started', data: { contentLength: 100 } });
      await gate;
      onEvent({ event: 'Progress', data: { chunkLength: 40 } });
      onEvent({ event: 'Progress', data: { chunkLength: 60 } });
    }),
    install: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  return { update, release: () => release() };
}

async function freshStore() {
  vi.resetModules();
  return (await import('./update')).updateStore;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.check.mockResolvedValue(null);
  mocks.prepareUpdate.mockResolvedValue(undefined);
});

describe('updateStore', () => {
  it('没有新版本时报告已是最新', async () => {
    const store = await freshStore();
    await store.check();
    expect(store.getSnapshot().status).toBe('upToDate');
    expect(store.getSnapshot().version).toBeNull();
  });

  it('检查失败时显示原因，之后可以再查', async () => {
    const store = await freshStore();
    mocks.check.mockRejectedValueOnce(new Error('network down'));
    await store.check();
    expect(store.getSnapshot()).toMatchObject({ status: 'error', error: 'network down' });

    await store.check();
    expect(store.getSnapshot().status).toBe('upToDate');
  });

  it('发现新版本后下载并安装', async () => {
    const store = await freshStore();
    const { update, release } = fakeUpdate();
    mocks.check.mockResolvedValue(update);

    await store.check();
    expect(store.getSnapshot()).toMatchObject({
      status: 'available',
      version: '0.2.0',
      notes: 'Fixes',
    });

    const installing = store.install();
    expect(store.getSnapshot()).toMatchObject({ status: 'downloading', total: 100, downloaded: 0 });
    release();
    await installing;

    expect(store.getSnapshot()).toMatchObject({ status: 'installing', downloaded: 100 });
    expect(mocks.prepareUpdate).toHaveBeenCalledTimes(1);
    expect(update.install).toHaveBeenCalledWith({ restartAfterInstall: true });
  });

  it('没有检查过就安装什么都不做', async () => {
    const store = await freshStore();
    await store.install();
    expect(store.getSnapshot().status).toBe('idle');
    expect(mocks.prepareUpdate).not.toHaveBeenCalled();
  });

  it('离开设置页不会打断下载', async () => {
    const store = await freshStore();
    const { update, release } = fakeUpdate();
    mocks.check.mockResolvedValue(update);
    await store.check();

    // 设置页挂载时订阅，卸载时退订
    const unsubscribe = store.subscribe(() => {});
    const installing = store.install();
    unsubscribe();
    release();
    await installing;

    expect(update.close).not.toHaveBeenCalled();
    expect(store.getSnapshot().status).toBe('installing');
    expect(update.install).toHaveBeenCalledTimes(1);
  });

  it('下载途中再检查不会关掉正在用的更新', async () => {
    const store = await freshStore();
    const { update, release } = fakeUpdate();
    mocks.check.mockResolvedValue(update);
    await store.check();

    const installing = store.install();
    await store.check();
    expect(mocks.check).toHaveBeenCalledTimes(1);
    expect(update.close).not.toHaveBeenCalled();

    release();
    await installing;
    expect(update.install).toHaveBeenCalledTimes(1);
  });

  it('安装失败后保留版本，可以再试一次', async () => {
    const store = await freshStore();
    const { update } = fakeUpdate({
      download: vi.fn().mockResolvedValue(undefined),
      install: vi
        .fn()
        .mockRejectedValueOnce(new Error('the operation was canceled by the user'))
        .mockResolvedValueOnce(undefined),
    });
    mocks.check.mockResolvedValue(update);
    await store.check();

    await store.install();
    expect(store.getSnapshot()).toMatchObject({
      status: 'error',
      version: '0.2.0',
      error: 'the operation was canceled by the user',
    });

    await store.install();
    expect(update.install).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot().status).toBe('installing');
  });

  it('连着检查两次时以最后一次为准，并关掉前一次的句柄', async () => {
    const store = await freshStore();
    const first = fakeUpdate().update;
    const second = fakeUpdate({ version: '0.3.0' }).update;
    let finishFirst: (value: unknown) => void = () => {};
    mocks.check
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
      )
      .mockResolvedValueOnce(second);

    const firstCheck = store.check();
    await store.check();
    finishFirst(first);
    await firstCheck;

    expect(store.getSnapshot()).toMatchObject({ status: 'available', version: '0.3.0' });
    expect(first.close).toHaveBeenCalledTimes(1);
  });
});
