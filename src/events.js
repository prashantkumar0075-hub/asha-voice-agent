// Tiny pub/sub used to stream live call activity to the ops dashboard.
const { EventEmitter } = require('events');
const bus = new EventEmitter();
bus.setMaxListeners(100);
const recent = [];
function publish(event) {
  const e = { at: new Date().toISOString(), ...event };
  recent.push(e);
  if (recent.length > 200) recent.shift();
  bus.emit('event', e);
}
module.exports = { bus, publish, recent };
