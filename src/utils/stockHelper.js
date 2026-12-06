/**
 * Build a map of ItemID -> total quantity currently reserved by Pending requests.
 */
export const buildPendingMap = (requests = []) => {
  const pendingMap = {};
  requests.forEach((req) => {
    if (req?.Status === 'Pending' && req?.ItemID) {
      const qty = parseInt(req.Quantity, 10) || 0;
      if (qty > 0) {
        pendingMap[req.ItemID] = (pendingMap[req.ItemID] || 0) + qty;
      }
    }
  });
  return pendingMap;
};

/**
 * Compute live available balance after subtracting pending reservations.
 */
export const computeAvailableBalance = (balance, pendingQty = 0) => {
  const bal = parseInt(balance, 10) || 0;
  const pending = parseInt(pendingQty, 10) || 0;
  return Math.max(0, bal - pending);
};

/**
 * Reconcile an active shopping cart against live available stock.
 * Clamps item quantities that exceed live stock and removes items whose stock reached 0.
 */
export const reconcileCartWithStock = (cart = [], availableMap = {}) => {
  const nextCart = [];
  const adjustedItems = [];
  const removedItems = [];
  let changed = false;

  cart.forEach((c) => {
    const liveMax = availableMap[c.id] || 0;
    if (liveMax <= 0) {
      removedItems.push(c.name);
      changed = true;
      return;
    }

    if (c.quantity !== '' && Number(c.quantity) > liveMax) {
      adjustedItems.push({ name: c.name, newQty: liveMax });
      nextCart.push({ ...c, max: liveMax, quantity: liveMax });
      changed = true;
      return;
    }

    if (c.max !== liveMax) {
      nextCart.push({ ...c, max: liveMax });
      changed = true;
      return;
    }

    nextCart.push(c);
  });

  return { nextCart, adjustedItems, removedItems, changed };
};
