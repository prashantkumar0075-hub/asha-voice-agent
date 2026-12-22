const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const T = require('../src/time');

// Tuesday 22 Dec 2026, 4:20 PM IST
const NOW = new Date('2026-12-22T10:50:00Z');
const mk = (now = NOW) => new Store({ now: () => now });

test('time helpers resolve IST dates and spoken times', () => {
  assert.equal(T.istParts(NOW).date, '2026-12-22');
  assert.equal(T.istParts(new Date('2026-12-22T19:00:00Z')).date, '2026-12-23'); // 00:30 IST next day
  assert.equal(T.resolveDate('tomorrow', NOW), '2026-12-23');
  assert.equal(T.resolveDate('Sunday', NOW), '2026-12-27');
  assert.equal(T.resolveDate('Tuesday', NOW), '2026-12-22');
  assert.equal(T.resolveDate('someday', NOW), null);
  assert.equal(T.spokenTime(450), '7:30 AM');
  assert.equal(T.spokenTime(720), '12 PM');
  assert.equal(T.spokenDate('2026-12-23'), 'Wednesday, 23 December');
});

test('search finds tests by everyday words', () => {
  const s = mk();
  assert.deepEqual(s.findTests('cholesterol').map((t) => t.code), ['LIPID']);
  assert.ok(s.findTests('sugar').some((t) => t.code === 'FBS'));
  assert.ok(s.findTests('full body checkup').some((t) => t.code === 'PKG_SENIOR'));
  assert.deepEqual(s.findTests('xray'), []);
});

test('quote applies senior discount, free collection threshold and package de-duplication', () => {
  const s = mk();
  const q = s.quote(['FBS', 'LIPID'], 67); // 720, 10% off = 72 -> 648 + 100 fee
  assert.equal(q.subtotal, 720);
  assert.equal(q.seniorDiscount, 72);
  assert.equal(q.collectionFee, 100);
  assert.equal(q.total, 748);
  assert.equal(q.fastingHours, 12);
  const p = s.quote(['PKG_DIABETES', 'HBA1C', 'CBC'], 45); // HbA1c is inside the package
  assert.deepEqual(p.tests.map((t) => t.code), ['PKG_DIABETES', 'CBC']);
  assert.equal(p.collectionFee, 0);
  assert.equal(p.total, 1849);
  assert.ok(s.quote(['XYZ'], 30).error);
});

test('pincode serviceability', () => {
  const s = mk();
  assert.equal(s.serviceability('122 002').city, 'Gurugram');
  assert.equal(s.serviceability('110017').serviceable, true);
  assert.equal(s.serviceability('400001').serviceable, false);
  assert.equal(s.serviceability('1220').serviceable, false);
});

test('slots: fasting means mornings only, Sunday is shorter, same-day lead time, booking window', () => {
  const s = mk();
  const fast = s.availableSlots('122002', 'tomorrow', { fasting: true });
  assert.deepEqual(fast.slots.map((x) => x.start), ['06:30', '07:30', '08:30', '09:30']);
  const sun = s.availableSlots('122002', 'Sunday');
  assert.deepEqual(sun.slots.map((x) => x.start), ['07:30', '08:30', '09:30', '10:30']);
  const today = s.availableSlots('122002', 'today'); // 4:20 PM now -> only 6 PM is 90+ min away
  assert.deepEqual(today.slots.map((x) => x.start), ['18:00']);
  assert.ok(s.availableSlots('122002', '2026-12-29').error); // 8th day
  assert.ok(s.availableSlots('122002', '2026-12-21').error); // past
  assert.ok(s.availableSlots('400001', 'tomorrow').error);
});

test('booking: validation, capacity, prep instructions and unique IDs', () => {
  const s = mk();
  const base = { patientName: 'Kamla Devi', age: 71, phone: '+919811122233', address: 'B-7, DLF Phase 1, Gurugram', pincode: '122002', date: 'tomorrow', slot: '07:30', testCodes: ['PKG_DIABETES'] };
  assert.ok(s.createBooking({ ...base, age: 0 }).error);
  assert.ok(s.createBooking({ ...base, address: 'DLF' }).error);
  assert.ok(s.createBooking({ ...base, slot: '16:00' }).error, 'fasting test cannot go in an evening slot');
  const ids = new Set();
  for (let i = 0; i < 3; i++) { const r = s.createBooking(base); assert.ok(r.booking, r.error); ids.add(r.booking.id); }
  assert.equal(ids.size, 3);
  assert.ok(![...ids].includes('MD48213'));
  const full = s.createBooking(base);
  assert.match(full.error, /not available|full/);
  assert.ok(full.alternatives.every((a) => a.start !== '07:30'));
  const r = s.createBooking({ ...base, slot: '06:30' });
  assert.equal(r.booking.total, 1349);
  assert.match(r.prep[0], /no food after 6:30 PM/);
});

test('reschedule and cancel need the patient first name', () => {
  const s = mk();
  assert.match(s.reschedule('MD48207', 'Sunil', 'Thursday', '08:30').error, /does not match/);
  const r = s.reschedule('md-48207', 'rakesh', 'Thursday', '17:00');
  assert.equal(r.booking.date, '2026-12-24');
  assert.equal(r.booking.slot, '17:00');
  assert.match(s.cancel('MD48213', 'Sunita').error, /report ready/);
  assert.equal(s.cancel('MD48207', 'Rakesh').booking.status, 'cancelled');
  assert.ok(s.cancel('MD99999', 'X').error);
});

test('status view never exposes phone, address or results', () => {
  const s = mk();
  const v = s.publicView(s.getBooking('MD48213'));
  assert.equal(v.status, 'report_ready');
  assert.equal(v.patientFirstName, 'Sunita');
  assert.equal(JSON.stringify(v).includes('9810455732'), false);
  assert.equal(JSON.stringify(v).includes('Sector 15'), false);
  assert.equal(s.findByPhone('09873021164')[0].id, 'MD48207');
});

test('seeded demo bookings move with the calendar on a long-running server', () => {
  let now = NOW;
  const s = new Store({ now: () => now });
  s.createBooking({ patientName: 'Kamla Devi', age: 71, phone: '+919811122233', address: 'B-7, DLF Phase 1, Gurugram', pincode: '122002', date: 'tomorrow', slot: '07:30', testCodes: ['CBC'] });
  assert.equal(s.getBooking('MD48207').date, '2026-12-23');
  now = new Date('2027-01-20T05:00:00Z'); // four weeks later
  assert.equal(s.getBooking('MD48207').date, '2027-01-21');
  assert.equal(s.getBooking('MD48213').date, '2027-01-19');
  assert.equal(s.list().length, 4, 'bookings made by callers are kept');
});
