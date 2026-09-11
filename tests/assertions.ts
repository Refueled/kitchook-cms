import assert from 'node:assert/strict';
import { CmsError, type CmsErrorCode } from '../src/core/errors.ts';

function matches(code: CmsErrorCode) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof CmsError, `expected a CmsError but received ${String(error)}`);
    assert.equal(error.code, code, `expected code ${code} but received ${error.code}: ${error.message}`);
    return true;
  };
}

/** Assert a synchronous call fails with a specific {@link CmsErrorCode}. */
export function expectSyncError(code: CmsErrorCode, run: () => unknown): void {
  assert.throws(run, matches(code));
}

/** Assert an asynchronous call fails with a specific {@link CmsErrorCode}. */
export async function expectAsyncError(code: CmsErrorCode, run: () => Promise<unknown>): Promise<void> {
  await assert.rejects(run, matches(code));
}

/** Assert a directory contains no leftover atomic-write temporary files. */
export async function assertNoTemporaryFiles(entries: string[]): Promise<void> {
  const leftovers = entries.filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, [], `temporary files were left behind: ${leftovers.join(', ')}`);
}
