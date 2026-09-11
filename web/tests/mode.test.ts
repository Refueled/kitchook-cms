import assert from 'node:assert/strict';
import test from 'node:test';
import { planModeSwitch, type ModeSwitchState } from '../src/mode.ts';

function state(overrides: Partial<ModeSwitchState> = {}): ModeSwitchState {
  return {
    currentRaw: false,
    nextRaw: false,
    frontmatterBroken: false,
    structuredDirty: false,
    rawDirty: false,
    ...overrides,
  };
}

test('asking for the current mode does nothing', () => {
  assert.deepEqual(planModeSwitch(state()), { kind: 'ignore' });
  assert.deepEqual(planModeSwitch(state({ currentRaw: true, nextRaw: true })), { kind: 'ignore' });
});

test('a clean switch happens without a prompt', () => {
  assert.deepEqual(planModeSwitch(state({ nextRaw: true })), { kind: 'switch', raw: true });
  assert.deepEqual(planModeSwitch(state({ currentRaw: true, nextRaw: false })), {
    kind: 'switch',
    raw: false,
  });
});

test('switching to raw warns when structured edits are pending', () => {
  const plan = planModeSwitch(state({ nextRaw: true, structuredDirty: true }));

  assert.equal(plan.kind, 'confirm');
  if (plan.kind !== 'confirm') return;
  assert.match(plan.message, /structured changes/i);
});

test('switching to structured warns when text edits are pending', () => {
  const plan = planModeSwitch(state({ currentRaw: true, nextRaw: false, rawDirty: true }));

  assert.equal(plan.kind, 'confirm');
  if (plan.kind !== 'confirm') return;
  assert.match(plan.message, /text edits/i);
});

test('the mode being left decides which warning is shown', () => {
  // Both flags can be set at once if a stale flag lingers, so the one belonging
  // to the mode being left is the one that matters.
  const toRaw = planModeSwitch(state({ nextRaw: true, structuredDirty: true, rawDirty: true }));
  assert.equal(toRaw.kind, 'confirm');
  if (toRaw.kind === 'confirm') assert.match(toRaw.message, /structured changes/i);

  const toStructured = planModeSwitch(
    state({ currentRaw: true, nextRaw: false, structuredDirty: true, rawDirty: true }),
  );
  assert.equal(toStructured.kind, 'confirm');
  if (toStructured.kind === 'confirm') assert.match(toStructured.message, /text edits/i);
});

test('pending edits in the mode being entered do not block the switch', () => {
  // Raw edits while in structured mode are meaningless, and vice versa, so they
  // must not trigger a warning about the wrong work.
  assert.deepEqual(planModeSwitch(state({ nextRaw: true, rawDirty: true })), {
    kind: 'switch',
    raw: true,
  });

  assert.deepEqual(
    planModeSwitch(state({ currentRaw: true, nextRaw: false, structuredDirty: true })),
    { kind: 'switch', raw: false },
  );
});

test('structured mode cannot be selected while the frontmatter does not parse', () => {
  const plan = planModeSwitch(
    state({ currentRaw: true, nextRaw: false, frontmatterBroken: true, rawDirty: true }),
  );

  // Ignored outright, so no confirmation is offered for a switch that cannot
  // happen anyway.
  assert.deepEqual(plan, { kind: 'ignore' });
});

test('a broken recipe cannot leave raw mode', () => {
  // Raw is forced while the block does not parse, so every attempt to leave it is
  // ignored: there is nothing to switch to.
  for (const nextRaw of [false, true]) {
    assert.deepEqual(
      planModeSwitch(state({ currentRaw: true, nextRaw, frontmatterBroken: true })),
      { kind: 'ignore' },
      `nextRaw=${String(nextRaw)}`,
    );
  }
});

test('the messages are replaceable', () => {
  const plan = planModeSwitch(state({ nextRaw: true, structuredDirty: true }), {
    structuredLoss: 'custom loss',
    rawLoss: 'custom raw loss',
  });

  assert.deepEqual(plan, { kind: 'confirm', message: 'custom loss' });
});
