import test from 'node:test';
import assert from 'node:assert/strict';
import { shopDetails, shopReview, shopStatus, manilaDate } from '../src/lib/shopSpotlight.mjs';
import { randomUUID } from 'node:crypto';

const shop = { businessName: ' Tidal ', website: 'example.org', location: 'Cebu',
  description: 'Team jerseys', contact_email: 'shop@example.org', consent: true };
const request = { id: randomUUID(), revision: randomUUID(), status: 'approved', start: '2026-12-15', end: '2026-12-15' };
const now = Date.parse('2026-12-15T03:00Z');

test('shop applications normalize links and exclude injected decision fields', () => {
  const details = shopDetails({ ...shop, status: 'approved', reviewed_by: 'me' });
  assert.equal(details.website, 'https://example.org/');
  assert.equal(details.business_name, 'Tidal');
  assert.equal(details.status, undefined);
  assert.equal(details.reviewed_by, undefined);
  for (const invalid of [{ website: 'javascript:alert(1)' }, { website: 'http://example.org' },
    { website: 'https://person@example.org' }, { contact_email: 'bad' }, { consent: false },
    { location: ' ' }, { location: {} }, { description: ['invalid'] }, { description: 'x'.repeat(101) }]) {
    assert.throws(() => shopDetails({ ...shop, ...invalid }));
  }
});

test('scheduling includes all of the final day in Manila', () => {
  const review = shopReview(request, now);
  assert.equal(review.starts_at, '2026-12-14T16:00:00.000Z');
  assert.equal(review.ends_at, '2026-12-15T16:00:00.000Z');
  const start = Date.parse(review.starts_at), end = Date.parse(review.ends_at);
  assert.equal(shopStatus(review, start - 1), 'scheduled');
  assert.equal(shopStatus(review, start), 'live');
  assert.equal(shopStatus(review, end - 1), 'live');
  assert.equal(shopStatus(review, end), 'expired');
  assert.equal(manilaDate(end - 1), request.end);
  for (const status of ['pending','rejected','withdrawn']) assert.equal(shopStatus({...review, status}, now), status);
});

test('invalid, stale and reversed dates or decisions cannot schedule a shop', () => {
  for (const invalid of [{ start: '2026-02-30' }, { start: '2026-12-16' }, { status: 'live' },
    { revision: '' }, { status: 'rejected', note: ' ' }]) {
    assert.throws(() => shopReview({ ...request, ...invalid }, now));
  }
  assert.throws(() => shopReview(request, now + 86400000));
  const rejected = shopReview({ ...request, status: 'rejected', note: 'Replace logo' }, now);
  assert.equal(rejected.starts_at, null);
  assert.equal(rejected.ends_at, null);
  assert.equal(rejected.review_note, 'Replace logo');
});
