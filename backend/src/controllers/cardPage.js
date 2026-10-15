'use strict';

/**
 * Small HTML pages for card payments (no scripts):
 *   - the page Flutterwave sends the customer back to after paying, and
 *   - the clearly marked TEST card page used with CARD_PROVIDER=simulated (development only).
 */

const escape = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const kes = (cents) => `KES ${(cents / 100).toLocaleString('en-KE', { maximumFractionDigits: 2 })}`;

function layout(title, body) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escape(title)} · AfriCart</title>
<style>
  :root { color-scheme: light dark; --bg: #f6f4ef; --card: #fff; --text: #1d2420; --muted: #5d6762; --brand: #0f7b5f; --bad: #b3261e; --warn: #8a5a00; }
  @media (prefers-color-scheme: dark) { :root { --bg: #121614; --card: #1c2220; --text: #e8ece9; --muted: #a7b1ac; --brand: #4cc29a; --bad: #ff8a80; --warn: #ffcc66; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--bg); color: var(--text);
         font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { width: 100%; max-width: 420px; background: var(--card); border-radius: 16px; padding: 28px 24px; box-shadow: 0 6px 24px rgba(0,0,0,.08); text-align: center; }
  .brand { font-weight: 800; color: var(--brand); letter-spacing: .02em; }
  h1 { font-size: 1.35rem; margin: 12px 0 6px; }
  p { color: var(--muted); margin: 6px 0; }
  .icon { font-size: 44px; line-height: 1; }
  .good { color: var(--brand); } .bad { color: var(--bad); } .warn { color: var(--warn); }
  .button, button { display: block; width: 100%; margin-top: 12px; padding: 13px 16px; border-radius: 12px; border: 0; font: inherit; font-weight: 700;
         cursor: pointer; text-decoration: none; background: var(--brand); color: #fff; }
  button.secondary { background: transparent; color: var(--text); border: 1px solid var(--muted); }
  .test { background: #fff3cd; color: #5c4400; border-radius: 10px; padding: 10px; font-size: .9rem; margin-bottom: 14px; }
</style>
</head>
<body><main><div class="brand">AfriCart</div>${body}</main></body>
</html>`;
}

/** After paying on the card page. `result` comes from the server's own verification. */
function returnPage(result, { appUrl }) {
  const back = appUrl ? `<a class="button" href="${escape(appUrl)}">Back to AfriCart</a>` : '';
  if (!result) {
    return layout(
      'Payment',
      `<div class="icon warn" aria-hidden="true">?</div><h1>We could not find this payment</h1>
       <p>Go back to the AfriCart app to see your order.</p>${back}`,
    );
  }
  const what = `${kes(result.amountCents)} for order ${escape(result.orderNumber)}`;
  if (['SUCCESSFUL', 'DUPLICATE'].includes(result.status)) {
    return layout(
      'Payment received',
      `<div class="icon good" aria-hidden="true">✓</div><h1>Payment received</h1>
       <p>${what} is paid.${result.status === 'DUPLICATE' ? ' This order was already paid, so this payment will be returned to your card.' : ''}</p>
       <p>You can close this page and go back to the AfriCart app.</p>${back}`,
    );
  }
  if (result.status === 'FAILED') {
    return layout(
      'Payment not completed',
      `<div class="icon bad" aria-hidden="true">✕</div><h1>The payment did not go through</h1>
       <p>${what} was not paid. No money was taken.</p>
       <p>Go back to the AfriCart app to try again, or pay with M-Pesa.</p>${back}`,
    );
  }
  return layout(
    'Checking your payment',
    `<div class="icon warn" aria-hidden="true">…</div><h1>Checking your payment</h1>
     <p>We are confirming ${what} with the card company. The AfriCart app updates by itself in a moment.</p>${back}`,
  );
}

/** Development only: the stand-in for Flutterwave's card page (buttons, never a card form). */
function testCheckoutPage({ txRef, amountCents }) {
  const action = `/api/v1/dev/card-checkout/${encodeURIComponent(txRef)}`;
  return layout(
    'Test card payment',
    `<h1>Test card payment</h1>
     <div class="test" role="note"><strong>Development test page.</strong> No money moves and no card details are asked for.
       In the real app this is Flutterwave's secure card page.</div>
     <p>Pay <strong>${kes(amountCents)}</strong></p>
     <form method="post" action="${action}"><input type="hidden" name="outcome" value="approve">
       <button type="submit">Pay with test Visa •••• 4242</button></form>
     <form method="post" action="${action}"><input type="hidden" name="outcome" value="decline">
       <button type="submit" class="secondary">Test card is declined</button></form>
     <form method="post" action="${action}"><input type="hidden" name="outcome" value="cancel">
       <button type="submit" class="secondary">Cancel</button></form>`,
  );
}

module.exports = { returnPage, testCheckoutPage };
