const form = document.querySelector('#checker');
const input = document.querySelector('#api-url');
const submit = document.querySelector('#check-button');
const example = document.querySelector('#example-button');
const status = document.querySelector('#check-status');
const report = document.querySelector('#report');
const testedUrl = document.querySelector('#tested-url');
const results = document.querySelector('#check-results');
const labels = {
  payment_required: 'HTTP 402',
  not_402: 'Not HTTP 402',
  valid: 'Valid offer found',
  invalid: 'No valid offer',
  indexed: 'Indexed',
  not_found: 'Not found',
  not_checked: 'Not checked',
  unavailable: 'Unavailable',
};

function element(tag, content, className) {
  const node = document.createElement(tag);
  node.textContent = content;
  if (className) node.className = className;
  return node;
}

function showCheck(title, check, index) {
  const row = element('li', '', 'note');
  row.append(element('p', '0' + index + ' / ' + title, 'eyebrow'),
    element('h3', labels[check.status] + (check.status === 'not_402' ? ' (' + check.http_status + ')' : '')));
  if (check.message) row.append(element('p', check.message));
  if (check.listed === true) {
    row.append(element('p', check.days_left === null ? 'Bazaar did not report a usable last-call date.' :
      (check.days_left === 0 ? 'At or past the estimated 30-day cutoff.' :
        check.days_left + (check.days_left === 1 ? ' day' : ' days') + ' left before the estimated cutoff.') +
      ' Last settled call reported by Bazaar: ' + check.last_called_at + '.'));
  }
  if (check.offers?.length) {
    const versions = [...new Set(check.offers.map(({ version }) => 'v' + version))];
    row.append(element('p', 'Parsed x402 ' + versions.join(' and ') + ' payment requirements.'));
  }
  if (check.issues?.length) {
    const list = element('ul', '');
    for (const issue of check.issues) list.append(element('li', issue));
    row.append(list);
  }
  results.append(row);
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  submit.disabled = true;
  example.disabled = true;
  report.hidden = true;
  status.textContent = 'Checking bare path and Coinbase Bazaar…';
  try {
    const response = await fetch('/tools/x402-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: input.value }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    results.replaceChildren();
    testedUrl.textContent = 'GET ' + data.url;
    showCheck('Bare path', data.bare_path, 1);
    showCheck('Payment requirements', data.requirements, 2);
    showCheck('Coinbase Bazaar', data.coinbase, 3);
    const next = element('a', 'Let the family keep watch for 30 days', 'text-link');
    next.href = '/protection/';
    const nextStep = element('li', '', 'note');
    nextStep.append(next);
    results.append(nextStep);
    report.hidden = false;
    status.textContent = 'Check complete. Coinbase Bazaar: ' + labels[data.coinbase.status] + '.';
  } catch (error) {
    status.textContent = error.name === 'Error' && error.message ? error.message : 'Could not run the checker. Try again.';
  } finally {
    submit.disabled = false;
    example.disabled = false;
  }
});

example.addEventListener('click', () => {
  input.value = 'https://phantompipe.com/api/mpp/uk-new-companies';
  form.requestSubmit();
});
submit.disabled = false;
example.disabled = false;
