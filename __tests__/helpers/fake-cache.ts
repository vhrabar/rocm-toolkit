import { jest } from '@jest/globals'
import type { Cache } from '../../src/cache.js'

/**
 * Stand-in for the `@actions/cache` module, for suites that load
 * `src/cache.js` but test something else. The service is never available.
 */
export function actionsCacheModule(): Record<string, unknown> {
  return {
    isFeatureAvailable: () => false,
    restoreCache: jest.fn(),
    saveCache: jest.fn(),
    ReserveCacheError: class ReserveCacheError extends Error {}
  }
}

export interface FakeCache extends Cache {
  restore: jest.Mock<Cache['restore']>
  save: jest.Mock<Cache['save']>
}

/** An enabled cache that misses unless `hit` is set. */
export function fakeCache(options: { hit?: boolean } = {}): FakeCache {
  return {
    enabled: true,
    restore: jest.fn<Cache['restore']>(async () => options.hit ?? false),
    save: jest.fn<Cache['save']>(async () => {})
  }
}
