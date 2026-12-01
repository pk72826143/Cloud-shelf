'use strict';

(function (root) {
  function candidates(accounts, size, rule, priority = [], last = null) {
    const order = Array.from(accounts);
    if (rule === 'round-robin') {
      const index = order.findIndex(account => account.id === last) + 1;
      order.push(...order.splice(0, index));
    } else if (rule === 'priority') {
      const rank = id => {
        const index = priority.indexOf(id);
        return index === -1 ? priority.length : index;
      };
      order.sort((a, b) => rank(a.id) - rank(b.id));
    } else {
      order.sort((a, b) => b.free - a.free);
    }
    return order.filter(account => Number.isFinite(account.free) && account.free >= size);
  }
  if (typeof module === 'object') module.exports = {candidates};
  else root.CloudPool = {candidates};
})(globalThis);
