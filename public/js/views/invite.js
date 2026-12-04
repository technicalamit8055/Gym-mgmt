import { api } from '../api.js';
import { date, h, renderIcon } from '../ui.js';

/**
 * A member's invite link (`#/invite?ref=…`), opened by a friend. Public: the
 * friend has no account. They give their name and number and get a free
 * trial pass — the same QR the desk scans for any trial visitor — under the
 * gym's normal trial rules (src/referrals.js). When the gym's WhatsApp is
 * linked the pass is sent there too, so closing this page loses nothing.
 */
function refFromHash(hash = window.location.hash) {
  const queryStart = hash.indexOf('?');
  if (queryStart === -1) return '';
  return new URLSearchParams(hash.slice(queryStart + 1)).get('ref') || '';
}

const passDays = (p) => (p.valid_from === p.valid_until ? date(p.valid_from) : `${date(p.valid_from)} – ${date(p.valid_until)}`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export async function renderInvite({ context }) {
  const gymName = context?.tenant?.gym_name || 'GymBook';
  const logoUrl = context?.tenant?.logo_url;
  const heading = h(
    'h1',
    {},
    logoUrl ? h('img', { class: 'login-logo-img', src: logoUrl, alt: gymName }) : h('span', { class: 'login-logo-mark' }, renderIcon('ticket', { size: 22 })),
    gymName,
  );
  const shell = h('div', { class: 'login-card invite-page' });
  const page = h('div', { class: 'login' }, shell);
  const show = (...children) => shell.replaceChildren(heading, ...children);
  const notice = (text) => h('p', { class: 'login-notice' }, text);

  const ref = refFromHash();
  if (!ref) {
    show(notice('This invite link is incomplete. Open the full link from your friend’s message.'));
    return page;
  }

  let invite;
  try {
    invite = await api.invite(ref);
  } catch (err) {
    show(notice(err.status === 404 ? 'This invite link is not valid. Ask your friend to send it again.' : err.message || 'Could not open this invite.'));
    return page;
  }
  if (!invite.open) {
    show(notice(invite.closed_reason));
    return page;
  }

  const name = h('input', { class: 'input', name: 'name', required: true, minlength: 2, maxlength: 100, autocomplete: 'name' });
  const phone = h('input', { class: 'input', name: 'phone', type: 'tel', required: true, inputmode: 'tel', autocomplete: 'tel', placeholder: '98765 43210' });
  const error = h('p', { class: 'field-error', role: 'alert', hidden: true });
  const submit = h('button', { class: 'btn primary block', type: 'submit' }, 'Get my free pass');

  const form = h(
    'form',
    {
      class: 'invite-form',
      onsubmit: async (event) => {
        event.preventDefault();
        error.hidden = true;
        submit.disabled = true;
        submit.textContent = 'Getting your pass…';
        try {
          showPass(await api.claimInvite(ref, { name: name.value.trim(), phone: phone.value.trim() }));
        } catch (err) {
          error.textContent = err.message || 'Could not issue your pass. Try again.';
          error.hidden = false;
          submit.disabled = false;
          submit.textContent = 'Get my free pass';
        }
      },
    },
    h('label', { class: 'field full' }, h('span', {}, 'Your name'), name),
    h('label', { class: 'field full' }, h('span', {}, 'Mobile number'), phone),
    error,
    submit,
  );

  function showPass(pass) {
    show(
      h('p', { class: 'sub' }, `You’re in, ${pass.name.split(/\s+/)[0]}. Show this QR at the front desk when you arrive.`),
      h(
        'div',
        { class: 'invite-pass' },
        h('div', { class: 'trial-pass-qr', html: pass.svg, role: 'img', 'aria-label': `Trial pass QR code ${pass.code}` }),
        h('div', { class: 'invite-pass-code' }, pass.code),
        h(
          'dl',
          { class: 'invite-pass-facts' },
          h('div', {}, h('dt', {}, 'Valid'), h('dd', {}, passDays(pass))),
          h('div', {}, h('dt', {}, 'Visits'), h('dd', {}, String(pass.visits_allowed))),
        ),
      ),
      h(
        'p',
        { class: 'invite-pass-note' },
        pass.sent_on_whatsapp
          ? 'We’ve also sent this pass to your WhatsApp.'
          : 'Take a screenshot of this pass, or tell the desk your code.',
      ),
    );
  }

  show(
    h('p', { class: 'sub' }, `${invite.referrer_first_name} invited you to a free trial at ${invite.gym_name || gymName}.`),
    h(
      'ul',
      { class: 'invite-perks' },
      h('li', {}, renderIcon('calendar', { size: 16 }), plural(invite.trial_days, 'day')),
      h('li', {}, renderIcon('check', { size: 16 }), plural(invite.trial_visits, 'visit')),
    ),
    form,
  );
  return page;
}
