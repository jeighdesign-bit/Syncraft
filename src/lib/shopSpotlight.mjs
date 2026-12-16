import { validateCommunityDetails, isCommunityId } from './community.mjs';

export const slots = ['logo', 'product', 'detail'];

export function shopDetails(input) {
  const basic = validateCommunityDetails(input);
  if (basic.business_name.length > 50) throw new Error('Use a shop name up to 50 characters.');
  if (!basic.website.startsWith('https://')) throw new Error('Use an HTTPS shop link.');
  const text = value => typeof value === 'string' ? value.trim() : '';
  const location = text(input.location);
  const description = text(input.description);
  const contact_email = text(input.contact_email);
  if (location.length < 2 || location.length > 60) throw new Error('Enter your city or province.');
  if (description.length < 5 || description.length > 100) throw new Error('Describe your services in 5–100 characters.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact_email) || contact_email.length > 254) throw new Error('Enter a valid contact email.');
  return { ...basic, location, description, contact_email };
}

export function shopStatus(row, now = Date.now()) {
  if (row.status !== 'approved') return row.status;
  if (Date.parse(row.ends_at) <= now) return 'expired';
  return Date.parse(row.starts_at) > now ? 'scheduled' : 'live';
}

export function manilaDate(time = Date.now()) {
  return new Date(time + 8 * 3600000).toISOString().slice(0, 10);
}

export function shopReview(body, now = Date.now()) {
  if (!isCommunityId(body?.id) || !isCommunityId(body.revision)) throw new Error('Invalid application.');
  if (body.status === 'rejected') {
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (!note || note.length > 500) throw new Error('Give the applicant a reason (up to 500 characters).');
    return { status: 'rejected', review_note: note, starts_at: null, ends_at: null };
  }
  if (body.status !== 'approved') throw new Error('Invalid decision.');
  const midnight = value => {
    const time = Date.parse(value + 'T00:00:00+08:00');
    if (!Number.isFinite(time) || manilaDate(time) !== value) throw new Error('Choose valid dates.');
    return time;
  };
  // Dates are inclusive for staff. Store the exclusive end instant in UTC.
  const start = midnight(body.start);
  const end = midnight(body.end) + 86400000;
  if (end <= start || end <= now) throw new Error('Choose an end date on or after the start date and today.');
  return { status: 'approved', review_note: '', starts_at: new Date(start).toISOString(), ends_at: new Date(end).toISOString() };
}
