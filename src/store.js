// In-memory booking store with realistic seed data. Seeds are generated relative to "today" (IST),
// so the demo stays consistent whenever judges call.
const C = require('./data/catalog');
const T = require('./time');

class Store {
  constructor({ now = () => new Date(), seed = true } = {}) {
    this.now = now;
    this.bookings = new Map();
    this.counter = 48230;
    this.seeded = seed;
    if (seed) this.seed();
  }

  // Long-running servers: keep seeded demo bookings relative to the current IST day.
  fresh() {
    if (this.seeded && this.seedDay !== T.istParts(this.now()).date) this.seed();
    return this;
  }

  // ---------- catalogue ----------
  findTests(query) {
    const q = String(query || '').toLowerCase().trim();
    if (!q) return [];
    const byCode = C.TESTS.find((t) => t.code.toLowerCase() === q);
    if (byCode) return [byCode];
    return C.TESTS.filter((t) => t.name.toLowerCase().includes(q) || t.aliases.some((a) => q.includes(a) || a.includes(q)));
  }

  getTest(code) {
    return C.TESTS.find((t) => t.code === String(code || '').toUpperCase()) || null;
  }

  quote(codes, age) {
    const tests = codes.map((c) => this.getTest(c));
    if (tests.some((t) => !t)) return { error: `Unknown test code. Valid codes: ${C.TESTS.map((t) => t.code).join(', ')}` };
    // If a package already includes a test, drop the duplicate.
    const covered = new Set(tests.filter((t) => t.package).flatMap((t) => t.includes));
    const unique = [...new Map(tests.filter((t) => !covered.has(t.code)).map((t) => [t.code, t])).values()];
    const subtotal = unique.reduce((s, t) => s + t.price, 0);
    const senior = Number(age) >= C.SENIOR_AGE;
    const discount = senior ? Math.round(subtotal * C.SENIOR_DISCOUNT) : 0;
    const collectionFee = subtotal - discount > C.FREE_COLLECTION_ABOVE ? 0 : C.HOME_COLLECTION_FEE;
    const fastingHours = Math.max(0, ...unique.map((t) => t.fastingHours));
    const reportHours = Math.max(...unique.map((t) => t.reportHours));
    return {
      tests: unique.map((t) => ({ code: t.code, name: t.name, price: t.price })),
      subtotal, seniorDiscount: discount, collectionFee, total: subtotal - discount + collectionFee,
      fastingHours, reportHours,
    };
  }

  // ---------- serviceability & slots ----------
  serviceability(pincode) {
    const pin = String(pincode || '').replace(/\D/g, '');
    if (pin.length !== 6) return { serviceable: false, reason: 'A pincode has six digits.' };
    const city = C.PINCODES[pin];
    return city ? { serviceable: true, pincode: pin, city } : { serviceable: false, pincode: pin, reason: 'We do not collect samples in this pincode yet.' };
  }

  availableSlots(pincode, dateInput, { fasting = false } = {}) {
    this.fresh();
    const svc = this.serviceability(pincode);
    if (!svc.serviceable) return { error: svc.reason };
    const date = T.resolveDate(dateInput, this.now());
    if (!date) return { error: 'I could not understand that date. Use today, tomorrow, a weekday name or YYYY-MM-DD.' };
    const { date: today, minutes: nowMin } = T.istParts(this.now());
    const last = T.addDays(today, C.BOOKING_WINDOW_DAYS - 1);
    if (date < today) return { error: 'That date has already passed.' };
    if (date > last) return { error: `We take bookings up to ${T.spokenDate(last)}.` };
    let slots = T.weekdayOf(date) === 0 ? C.SUNDAY_SLOTS : C.SLOTS;
    if (fasting) slots = slots.filter((s) => s <= C.LAST_FASTING_SLOT);
    const free = slots.filter((s) => {
      if (date === today && T.hhmmToMinutes(s) - nowMin < C.MIN_LEAD_MINUTES) return false;
      return this.slotLoad(svc.pincode, date, s) < C.SLOT_CAPACITY;
    });
    return {
      pincode: svc.pincode, city: svc.city, date, spokenDate: T.spokenDate(date),
      slots: free.map((s) => ({ start: s, spoken: `${T.spokenTime(T.hhmmToMinutes(s))} to ${T.spokenTime(T.hhmmToMinutes(s) + 60)}` })),
      note: fasting ? 'Only morning slots are shown because a fasting test is included.' : undefined,
    };
  }

  slotLoad(pincode, date, slot, ignoreId) {
    this.fresh();
    let n = 0;
    for (const b of this.bookings.values()) {
      if (b.id !== ignoreId && b.status === 'scheduled' && b.pincode === pincode && b.date === date && b.slot === slot) n++;
    }
    return n;
  }

  // ---------- bookings ----------
  nextId() {
    let id;
    do {
      this.counter += 1 + Math.floor(Math.random() * 7);
      id = `MD${this.counter}`;
    } while (this.bookings.has(id));
    return id;
  }

  normaliseId(id) {
    return String(id || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  validateSlot(pincode, date, slot, fasting, ignoreId) {
    const avail = this.availableSlots(pincode, date, { fasting });
    if (avail.error) return avail;
    if (this.slotLoad(avail.pincode, avail.date, slot, ignoreId) >= C.SLOT_CAPACITY && !avail.slots.some((s) => s.start === slot)) {
      return { error: 'That slot is full.', alternatives: avail.slots };
    }
    if (!avail.slots.some((s) => s.start === slot)) return { error: 'That slot is not available.', alternatives: avail.slots };
    return avail;
  }

  createBooking({ patientName, age, phone, address, pincode, date, slot, testCodes }) {
    if (!patientName || String(patientName).trim().length < 2) return { error: 'Patient name is required.' };
    const ageN = Number(age);
    if (!Number.isInteger(ageN) || ageN < 1 || ageN > 110) return { error: 'Age must be a whole number between 1 and 110.' };
    if (!address || String(address).trim().length < 8) return { error: 'A full house or flat address is required.' };
    if (!Array.isArray(testCodes) || testCodes.length === 0) return { error: 'At least one test is required.' };
    const q = this.quote(testCodes, ageN);
    if (q.error) return q;
    const avail = this.validateSlot(pincode, date, slot, q.fastingHours > 0);
    if (avail.error) return avail;
    const booking = {
      id: this.nextId(), patientName: String(patientName).trim(), age: ageN, phone: phone || null,
      address: String(address).trim(), pincode: avail.pincode, city: avail.city, date: avail.date, slot,
      tests: q.tests, total: q.total, seniorDiscount: q.seniorDiscount, collectionFee: q.collectionFee,
      fastingHours: q.fastingHours, reportHours: q.reportHours, status: 'scheduled', createdAt: this.now().toISOString(),
    };
    this.bookings.set(booking.id, booking);
    return { booking, prep: this.prepInstructions(booking) };
  }

  getBooking(id) {
    this.fresh();
    return this.bookings.get(this.normaliseId(id)) || null;
  }

  findByPhone(phone) {
    this.fresh();
    const digits = String(phone || '').replace(/\D/g, '').slice(-10);
    if (digits.length < 10) return [];
    return [...this.bookings.values()].filter((b) => b.phone && b.phone.replace(/\D/g, '').slice(-10) === digits);
  }

  verify(id, patientName) {
    const b = this.getBooking(id);
    if (!b) return { error: 'No booking found with that ID.' };
    const first = (s) => String(s || '').trim().toLowerCase().split(/\s+/)[0];
    if (!patientName || first(patientName) !== first(b.patientName)) return { error: 'The patient name does not match this booking.' };
    return { booking: b };
  }

  reschedule(id, patientName, date, slot) {
    const v = this.verify(id, patientName);
    if (v.error) return v;
    const b = v.booking;
    if (b.status !== 'scheduled') return { error: `This booking is ${b.status.replace('_', ' ')} and can't be moved.` };
    const avail = this.validateSlot(b.pincode, date, slot, b.fastingHours > 0, b.id);
    if (avail.error) return avail;
    b.date = avail.date;
    b.slot = slot;
    return { booking: b, prep: this.prepInstructions(b) };
  }

  cancel(id, patientName) {
    const v = this.verify(id, patientName);
    if (v.error) return v;
    const b = v.booking;
    if (b.status !== 'scheduled') return { error: `This booking is ${b.status.replace('_', ' ')} and can't be cancelled.` };
    b.status = 'cancelled';
    return { booking: b };
  }

  prepInstructions(b) {
    const start = T.hhmmToMinutes(b.slot);
    const lines = [];
    if (b.fastingHours > 0) {
      const stopAt = ((start - b.fastingHours * 60) % 1440 + 1440) % 1440;
      lines.push(`Fast for ${b.fastingHours} hours: no food after ${T.spokenTime(stopAt)} the night before. Plain water is fine.`);
      lines.push('Continue your regular medicines unless your doctor told you otherwise.');
    }
    lines.push('Keep a photo ID and your doctor\'s prescription, if any, ready for the phlebotomist.');
    lines.push(`Reports are usually ready within ${b.reportHours} hours and are sent by SMS link.`);
    return lines;
  }

  publicView(b) {
    return {
      id: b.id, patientFirstName: b.patientName.split(/\s+/)[0], status: b.status, date: b.date, spokenDate: T.spokenDate(b.date),
      slot: `${T.spokenTime(T.hhmmToMinutes(b.slot))} to ${T.spokenTime(T.hhmmToMinutes(b.slot) + 60)}`,
      tests: b.tests.map((t) => t.name), total: b.total, reportReadyBy: b.reportReadyBy || null,
    };
  }

  list() {
    this.fresh();
    return [...this.bookings.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  seed() {
    const today = T.istParts(this.now()).date;
    this.seedDay = today;
    const mk = (o) => { const id = o.id; this.bookings.set(id, { createdAt: new Date(this.now().getTime() - 86400000 * 2).toISOString(), ...o }); };
    const q1 = this.quote(['LIPID', 'HBA1C'], 64);
    mk({ id: 'MD48213', patientName: 'Sunita Sharma', age: 64, phone: '+919000001001', address: 'House 214, Sector 15 Part 2, Gurugram', pincode: '122001', city: 'Gurugram', date: T.addDays(today, -1), slot: '07:30', tests: q1.tests, total: q1.total, seniorDiscount: q1.seniorDiscount, collectionFee: q1.collectionFee, fastingHours: q1.fastingHours, reportHours: q1.reportHours, status: 'report_ready', reportReadyBy: 'sent by SMS link this morning' });
    const q2 = this.quote(['THYROID', 'VITD'], 58);
    mk({ id: 'MD48207', patientName: 'Rakesh Malhotra', age: 58, phone: '+919000001002', address: 'Flat 1102, Tower C, The Palms, Sector 54, Gurugram', pincode: '122011', city: 'Gurugram', date: T.addDays(today, 1), slot: '08:30', tests: q2.tests, total: q2.total, seniorDiscount: 0, collectionFee: q2.collectionFee, fastingHours: 0, reportHours: q2.reportHours, status: 'scheduled' });
    const q3 = this.quote(['CBC', 'VITB12'], 31);
    mk({ id: 'MD48199', patientName: 'Ananya Iyer', age: 31, phone: '+919000001003', address: 'C-42, Second Floor, Malviya Nagar, New Delhi', pincode: '110017', city: 'New Delhi', date: today, slot: '07:30', tests: q3.tests, total: q3.total, seniorDiscount: 0, collectionFee: q3.collectionFee, fastingHours: 0, reportHours: q3.reportHours, status: 'sample_collected', reportReadyBy: 'expected tomorrow by noon' });
  }
}

module.exports = { Store };
