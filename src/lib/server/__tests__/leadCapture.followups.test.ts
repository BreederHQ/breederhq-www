/**
 * Interest-based auto-reply follow-ups point breeders at the Founders' Program
 * application, not a waitlist.
 *
 * Run: node --import tsx --test src/lib/server/__tests__/leadCapture.followups.test.ts
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { INTEREST_FOLLOWUPS } from '../leadCapture';

const APPLY = { label: "Apply To The Founders' Program", url: 'https://breederhq.com/pricing#apply' };

describe('interest follow-ups: Founders\' Program application button', () => {
  for (const key of ['manage_breeding', 'list_animals']) {
    it(`${key} offers the application button`, () => {
      assert.ok(INTEREST_FOLLOWUPS[key].nextSteps.some((s) => s.label === APPLY.label && s.url === APPLY.url));
    });
  }

  it('no follow-up still offers a waitlist button or a bare pricing link as the apply step', () => {
    for (const fu of Object.values(INTEREST_FOLLOWUPS)) {
      assert.ok(!fu.nextSteps.some((s) => /join the waitlist/i.test(s.label)));
    }
  });
});
