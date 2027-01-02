fetch('/.well-known/x402.json')
  .then((response) => response.ok ? response.json() : null)
  .then((payment) => {
    if (!/^0x[0-9a-f]{40}$/i.test(payment?.payTo)) return;
    document.getElementById('paid-delivery-pay-to').textContent = payment.payTo;
    if (payment.last_verified_paid_delivery_at) {
      document.getElementById('paid-delivery-at').textContent = payment.last_verified_paid_delivery_at;
    }
  })
  .catch(() => {});
