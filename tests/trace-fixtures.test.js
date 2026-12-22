import { expect, test } from 'vitest';
import { scenarios, profileExample } from '../public/fixtures.js';
import { waterfallPhases } from '../public/waterfall.js';

function measured(timings) {
  return waterfallPhases(timings).reduce((total, p) => total + (p.ms ?? 0), 0);
}

test.each(scenarios)('$name uses measured phase totals', ({ steps }) => {
  for (const step of steps) {
    expect(measured(step.timings), step.path).toBe(step.total);
    if (step.medians) expect(measured(step.medians)).toBe(step.baseline);
  }
});

test('the ladder, checkout delta and partial timing example match the fixtures', () => {
  const order = scenarios[0].steps[2];
  expect(order.total).toBe(1842);
  expect(order.total - order.baseline).toBe(142);
  expect(Math.round(order.timings.ttfb / order.total * 100)).toBe(88);
  expect(measured(profileExample.timings)).toBe(profileExample.total);
});
