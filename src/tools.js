// Tool definitions (OpenAI function-calling format) and their handlers.
const { TESTS } = require('./data/catalog');

const fn = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

const TOOLS = [
  fn('search_tests', 'Find blood tests or health packages by what the caller says (for example "sugar", "thyroid", "full body"). Returns codes, prices in rupees, fasting rules and report time.',
    { query: { type: 'string', description: 'What the caller asked for, in English.' } }, ['query']),
  fn('get_quote', 'Price a list of tests for one patient, including the 10% senior citizen discount (age 60 and above) and the home collection fee.',
    { test_codes: { type: 'array', items: { type: 'string', enum: TESTS.map((t) => t.code) } }, age: { type: 'integer' } }, ['test_codes', 'age']),
  fn('check_pincode', 'Check whether a six-digit pincode is served for home collection.',
    { pincode: { type: 'string' } }, ['pincode']),
  fn('get_available_slots', 'List free one-hour home-collection slots for a pincode and date.',
    {
      pincode: { type: 'string' },
      date: { type: 'string', description: 'YYYY-MM-DD, "today", "tomorrow" or a weekday name.' },
      fasting_required: { type: 'boolean', description: 'True if any chosen test needs fasting.' },
    }, ['pincode', 'date']),
  fn('book_home_collection', 'Create the booking. Call ONLY after reading every detail back to the caller and hearing a clear yes.',
    {
      patient_name: { type: 'string' }, age: { type: 'integer' },
      address: { type: 'string', description: 'House or flat number, building, sector or colony, city.' },
      pincode: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD' },
      slot_start: { type: 'string', description: 'Slot start time exactly as returned, for example "07:30".' },
      test_codes: { type: 'array', items: { type: 'string', enum: TESTS.map((t) => t.code) } },
      caller_confirmed: { type: 'boolean', description: 'True only if the caller said yes to the read-back.' },
    }, ['patient_name', 'age', 'address', 'pincode', 'date', 'slot_start', 'test_codes', 'caller_confirmed']),
  fn('get_booking_status', 'Look up a booking by its ID (for example MD48213). Never reveals test results.',
    { booking_id: { type: 'string' } }, ['booking_id']),
  fn('find_my_bookings', 'Find bookings made from the number the caller is calling from.', {}),
  fn('reschedule_booking', 'Move a scheduled booking. Needs the booking ID and the patient\'s first name for verification.',
    { booking_id: { type: 'string' }, patient_name: { type: 'string' }, date: { type: 'string' }, slot_start: { type: 'string' } },
    ['booking_id', 'patient_name', 'date', 'slot_start']),
  fn('cancel_booking', 'Cancel a scheduled booking after the caller confirms. Needs the booking ID and patient\'s first name.',
    { booking_id: { type: 'string' }, patient_name: { type: 'string' }, caller_confirmed: { type: 'boolean' } },
    ['booking_id', 'patient_name', 'caller_confirmed']),
  fn('switch_language', 'Switch the call to Hindi or English when the caller asks or starts speaking that language.',
    { language: { type: 'string', enum: ['hindi', 'english'] } }, ['language']),
  fn('transfer_to_human', 'Hand the call to a human care-team member: for complaints, billing disputes, report questions, medical concerns, or when the caller asks for a person.',
    { reason: { type: 'string' }, summary: { type: 'string', description: 'One-line summary for the human agent.' } }, ['reason', 'summary']),
  fn('end_call', 'End the call politely once the caller has nothing else.', {}),
];

/** Run a tool. ctx = { store, callerPhone, session } */
async function runTool(name, args, ctx) {
  const { store } = ctx;
  switch (name) {
    case 'search_tests': {
      const found = store.findTests(args.query);
      return found.length
        ? { results: found.map((t) => ({ code: t.code, name: t.name, price: t.price, fasting_hours: t.fastingHours, report_hours: t.reportHours, includes: t.includes })) }
        : { results: [], note: 'No match. Offer the closest common tests or a transfer to the care team.' };
    }
    case 'get_quote':
      return store.quote(args.test_codes || [], args.age);
    case 'check_pincode':
      return store.serviceability(args.pincode);
    case 'get_available_slots':
      return store.availableSlots(args.pincode, args.date, { fasting: !!args.fasting_required });
    case 'book_home_collection': {
      if (args.caller_confirmed !== true) return { error: 'Read the details back and get a clear yes before booking.' };
      const r = store.createBooking({
        patientName: args.patient_name, age: args.age, phone: ctx.callerPhone, address: args.address,
        pincode: args.pincode, date: args.date, slot: args.slot_start, testCodes: args.test_codes,
      });
      if (r.error) return r;
      ctx.session?.onBooked?.(r.booking);
      return { booking_id: r.booking.id, spoken_booking_id: r.booking.id.split('').join(' '), ...store.publicView(r.booking), prep_instructions: r.prep };
    }
    case 'get_booking_status': {
      const b = store.getBooking(args.booking_id);
      return b ? store.publicView(b) : { error: 'No booking found with that ID. Ask the caller to repeat it slowly.' };
    }
    case 'find_my_bookings': {
      const list = store.findByPhone(ctx.callerPhone);
      return { bookings: list.map((b) => store.publicView(b)), note: list.length ? undefined : 'No bookings from this number. Ask for the booking ID.' };
    }
    case 'reschedule_booking': {
      const r = store.reschedule(args.booking_id, args.patient_name, args.date, args.slot_start);
      return r.error ? r : { ...store.publicView(r.booking), prep_instructions: r.prep };
    }
    case 'cancel_booking': {
      if (args.caller_confirmed !== true) return { error: 'Confirm the cancellation with the caller first.' };
      const r = store.cancel(args.booking_id, args.patient_name);
      return r.error ? r : store.publicView(r.booking);
    }
    case 'switch_language':
      ctx.session?.switchLanguage?.(args.language);
      return { ok: true, language: args.language, instruction: args.language === 'hindi' ? 'Reply in Hindi (Devanagari script) from now on.' : 'Reply in English from now on.' };
    case 'transfer_to_human':
      ctx.session?.requestHandoff?.({ reason: args.reason, summary: args.summary });
      return { ok: true, instruction: 'Tell the caller in one short sentence that you are connecting them to the care team now. Say nothing else.' };
    case 'end_call':
      ctx.session?.requestEnd?.();
      return { ok: true, instruction: 'Say a warm one-line goodbye.' };
    default:
      return { error: `Unknown tool ${name}` };
  }
}

module.exports = { TOOLS, runTool };
