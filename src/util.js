'use strict';

function clone(value) { return JSON.parse(JSON.stringify(value)); }

function todayKey() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

module.exports = {
  clone, todayKey,
};
