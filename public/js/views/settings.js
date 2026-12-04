import { ApiError, api, gymPathUrl, pathSlug, session } from '../api.js';
import { buildForm, date, h, isFullscreen, openModal, relativeDays, renderIcon, setCurrency, toast, toggleFullscreen } from '../ui.js';
import { cropAndResizeImage, makeAppIcon } from '../photo.js';
import { appPosterNode, downloadAppPosterPng, printAppPoster } from '../qrcard.js';
import { getAppMode, getAppTheme, isCoaching, isLibrary, setAppMode, setAppTheme, t, tl } from '../vertical.js';
import { customDomainCard } from './customDomains.js';
import { instituteLandingSettingsCard } from './coaching/landingPage.js';

/**
 * The gym's own account page: identity, regional settings and subscription.
 *
 * Everything here lives in the platform registry rather than the gym's own
 * database, so it goes through /api/platform/tenant, not the gym API.
 */

const CURRENCIES = [
  { value: 'INR', symbol: '₹', label: '₹ Indian rupee (INR)' },
  { value: 'USD', symbol: '$', label: '$ US dollar (USD)' },
  { value: 'EUR', symbol: '€', label: '€ Euro (EUR)' },
  { value: 'GBP', symbol: '£', label: '£ Pound sterling (GBP)' },
  { value: 'AED', symbol: 'د.إ', label: 'د.إ UAE dirham (AED)' },
  { value: 'SGD', symbol: 'S$', label: 'S$ Singapore dollar (SGD)' },
  { value: 'AUD', symbol: 'A$', label: 'A$ Australian dollar (AUD)' },
  { value: 'CAD', symbol: 'C$', label: 'C$ Canadian dollar (CAD)' },
  { value: 'ZAR', symbol: 'R', label: 'R South African rand (ZAR)' },
];

const STATUS_TONE = { active: 'green', trial: 'blue', suspended: 'red', cancelled: 'grey' };

const ART = '/images/settings';

/** The picture and icon that stand for the business: a dumbbell for a gym, books for a library. */
const mark = () =>
  isCoaching()
    ? { icon: 'graduation', art: 'books.svg' }
    : isLibrary()
      ? { icon: 'book', art: 'books.svg' }
      : { icon: 'dumbbell', art: 'dumbbell.svg' };

/** Only the zones a gym is plausibly in, plus whatever this browser reports —
 * a free-text IANA name is still accepted, this is just the shortcut. */
function timezoneOptions(current) {
  const guessed = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const common = [
    'Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Asia/Tokyo', 'Australia/Sydney',
    'Europe/London', 'Europe/Berlin', 'Europe/Madrid', 'Africa/Johannesburg',
    'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'UTC',
  ];
  return [...new Set([current, guessed, ...common].filter(Boolean))];
}

/** Decoration only: each card's illustration sits behind its content. */
const art = (file, position) =>
  h('img', { class: `stg-art ${position}`, src: `${ART}/${file}`, alt: '', 'aria-hidden': 'true' });

/** Coloured icon, title and one-line description — the head of every card. */
function cardHead(icon, tone, title, text, aside) {
  return h(
    'div',
    { class: 'stg-head' },
    h('span', { class: `stg-head-icon tone-${tone}` }, renderIcon(icon, { size: 24, stroke: 2 })),
    h('div', { class: 'stg-head-text' }, h('h3', {}, title), text ? h('p', {}, text) : null),
    aside || null,
  );
}

/** A label/value list with an icon per row, on a tinted panel. */
function infoPanel(rows) {
  return h(
    'div',
    { class: 'stg-info' },
    ...rows.filter(Boolean).map(([icon, label, value]) =>
      h(
        'div',
        { class: 'stg-info-row' },
        renderIcon(icon, { size: 18 }),
        h('span', { class: 'stg-info-label' }, label),
        h('span', { class: 'stg-info-value' }, value),
      ),
    ),
  );
}

async function copyText(text, done = 'Link copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast('Could not copy — select the link and copy it manually', 'error');
  }
}

/**
 * The QR an owner prints for the front desk: scanning it opens the member
 * app, which installs to the phone's home screen — there is no store listing
 * to send anyone to.
 */
function appQrCard(poster) {
  const head = cardHead(
    'qrCode',
    'brand',
    `${t('member')} app QR code`,
    `Print it and stick it on your desk. ${t('members')} scan it with their phone camera to open and install your app — no app store needed.`,
  );
  if (!poster) {
    return h(
      'div',
      { class: 'card stg-card' },
      head,
      h('p', { class: 'muted', style: 'margin:0;font-size:13px' }, 'The QR code could not be loaded right now. Refresh the page to try again.'),
    );
  }

  const download = h('button', { class: 'btn stg-outline stg-logo-btn', type: 'button' }, renderIcon('download', { size: 17 }), 'Download image');
  download.addEventListener('click', async () => {
    download.disabled = true;
    try {
      await downloadAppPosterPng(poster);
    } catch (err) {
      toast(err.message || 'Could not create the image', 'error');
    } finally {
      download.disabled = false;
    }
  });

  const print = () => printAppPoster(poster);
  const preview = async () =>
    openModal({
      title: `${t('member')} app poster`,
      subtitle: `What ${t('members').toLowerCase()} will see on your desk.`,
      icon: 'qrCode',
      body: h('div', { class: 'app-poster-preview' }, await appPosterNode(poster)),
      footer: h('button', { class: 'btn primary', type: 'button', onclick: print }, renderIcon('print', { size: 17 }), 'Print'),
    });

  return h(
    'div',
    { class: 'card stg-card' },
    head,
    h(
      'div',
      { class: 'stg-appqr' },
      h('button', { class: 'stg-appqr-img', type: 'button', title: 'Preview poster', 'aria-label': 'Preview poster', onclick: preview, html: poster.svg }),
      h(
        'div',
        { class: 'stg-appqr-text' },
        h('span', { class: 'muted' }, 'Opens'),
        h('code', {}, poster.url),
        h(
          'div',
          { class: 'row stg-logo-actions' },
          h('button', { class: 'btn primary stg-logo-btn', type: 'button', onclick: print }, renderIcon('print', { size: 17 }), 'Print poster'),
          download,
          h('button', { class: 'btn sm ghost stg-link-btn', type: 'button', onclick: preview }, renderIcon('maximize', { size: 16 }), 'Preview'),
        ),
      ),
    ),
  );
}

/**
 * How members find this gym in the store-listed member app, which serves every
 * gym: the code printed on the desk poster, and the address and opt-out that
 * decide whether a name search turns it up.
 */
function appListingCard(tenant, { isAdmin, reload }) {
  const Noun = t('orgCap');
  const code = tenant.gym_code || '';

  const form = buildForm(
    [
      { name: 'address_line', label: 'Street address', value: tenant.address_line || '', full: true, placeholder: 'e.g. 12, MG Road, near City Mall' },
      { name: 'city', label: 'City', value: tenant.city || '', placeholder: 'e.g. Jaipur' },
      { name: 'state', label: 'State', value: tenant.state || '', placeholder: 'e.g. Rajasthan' },
      { name: 'pincode', label: 'PIN code', value: tenant.pincode || '', placeholder: 'e.g. 302001' },
      {
        name: 'listed_in_app',
        label: 'Show in app search',
        type: 'select',
        value: tenant.listed_in_app === false ? 'no' : 'yes',
        options: [
          { value: 'yes', label: 'Yes — findable by name' },
          { value: 'no', label: 'No — code or QR only' },
        ],
      },
    ],
    {
      onSubmit: async (values) => {
        const { tenant: updated } = await api.updateGym({ ...values, listed_in_app: values.listed_in_app === 'yes' });
        window.dispatchEvent(new CustomEvent('gymbook:gym-updated', { detail: updated }));
        toast('App listing saved');
        await reload();
      },
    },
  );
  form.querySelector('.modal-foot').remove();
  form.classList.add('stg-form');
  form.append(h('button', { class: 'btn primary stg-save', type: 'submit' }, renderIcon('save', { size: 18 }), 'Save listing'));
  if (!isAdmin) {
    for (const control of form.querySelectorAll('input, select, button')) control.disabled = true;
  }

  return h(
    'div',
    { class: 'card stg-card' },
    cardHead(
      'search',
      'blue',
      `Find us in the ${t('member').toLowerCase()} app`,
      `${t('members')} pick your ${Noun.toLowerCase()} in the ${isCoaching() ? 'CoachBook' : 'GymVym'} app before they sign in — by this code, by scanning your desk poster, or by searching your name and city.`,
    ),
    h(
      'div',
      { class: 'stg-url stg-gymcode' },
      h('span', { class: 'stg-url-lead' }, renderIcon('key', { size: 20, stroke: 2 })),
      h('code', { 'aria-label': `${Noun} code` }, code || '—'),
      code
        ? h(
          'button',
          { class: 'stg-url-copy', type: 'button', title: 'Copy code', 'aria-label': 'Copy code', onclick: () => copyText(code, 'Code copied') },
          renderIcon('copy', { size: 18 }),
        )
        : null,
    ),
    h('p', { class: 'muted', style: 'margin:6px 0 14px;font-size:13px' }, `${Noun} code — it is printed on your desk poster too.`),
    form,
  );
}

/**
 * Members paying online to the gym's own UPI ID (src/onlinePayments.js).
 * The money goes straight to the gym; the desk confirms each payment in
 * Billing → To confirm. The ₹1 test QR is there so an owner can check the
 * UPI ID really reaches their account before switching it on.
 */
function onlinePaymentsCard(settings, { reload }) {
  const members = t('members').toLowerCase();
  const form = buildForm(
    [
      { name: 'upi_vpa', label: 'UPI ID', value: settings.upi_vpa || '', placeholder: 'e.g. yourgym@okaxis', full: true },
      { name: 'payee_name', label: 'Name shown in UPI apps', value: settings.payee_name || '', placeholder: 'e.g. Pulse Fitness' },
      {
        name: 'alert_phone',
        label: 'WhatsApp each payment to',
        value: settings.alert_phone || '',
        placeholder: 'e.g. 98765 43210, 91234 56789',
        full: true,
        hint: 'Owner, receptionist — anyone who checks the UPI app. Separate numbers with commas (up to 5). Sent from your linked WhatsApp.',
      },
      {
        name: 'enabled',
        label: `Let ${members} pay in the app`,
        type: 'select',
        value: settings.enabled ? 'yes' : 'no',
        options: [
          { value: 'yes', label: 'On' },
          { value: 'no', label: 'Off — front desk only' },
        ],
      },
      {
        name: 'pay_link_in_reminders',
        label: 'Pay link in WhatsApp reminders',
        type: 'select',
        value: settings.pay_link_in_reminders ? 'yes' : 'no',
        options: [
          { value: 'yes', label: 'Yes' },
          { value: 'no', label: 'No' },
        ],
      },
    ],
    {
      onSubmit: async (values) => {
        await api.onlinePayments.saveSettings({
          ...values,
          enabled: values.enabled === 'yes',
          pay_link_in_reminders: values.pay_link_in_reminders === 'yes',
        });
        toast('Online payments saved');
        await reload();
      },
    },
  );
  form.querySelector('.modal-foot').remove();
  form.classList.add('stg-form');
  form.append(h('button', { class: 'btn primary stg-save', type: 'submit' }, renderIcon('save', { size: 18 }), 'Save'));

  return h(
    'div',
    { class: 'card stg-card' },
    cardHead(
      'wallet',
      'green',
      'Online payments',
      `${t('members')} pay renewals${isCoaching() ? ' and fee installments' : ' and dues'} from the app with any UPI app, straight to your UPI ID. You confirm each one under ${isCoaching() ? 'Fees' : 'Billing'} → To confirm.`,
      h('span', { class: `badge stg-badge ${settings.live ? 'green' : 'grey'}` }, settings.live ? 'on' : 'off'),
    ),
    settings.sample_qr
      ? h(
          'div',
          { class: 'stg-upi-test' },
          h('img', { src: settings.sample_qr, alt: 'Test QR for ₹1 to your UPI ID', width: 120, height: 120 }),
          h(
            'p',
            { class: 'muted' },
            'Scan this ₹1 test from your own phone. If your UPI app shows your name and the money lands in your account, members can pay you. A business UPI ID (PhonePe Business, Paytm for Business, Google Pay for Business) avoids the daily limits of a personal one.',
          ),
        )
      : null,
    form,
  );
}

function subscriptionCard(tenant, billing, reload) {
  const isAdmin = session.can('admin');
  const daysLeft = tenant.trial_ends_on ? relativeDays(tenant.trial_ends_on) : null;

  const line = () => {
    if (tenant.status === 'active') return 'Your subscription is active. Thanks for being here.';
    if (tenant.status === 'trial') {
      if (daysLeft === null) return 'You are on a free trial.';
      if (daysLeft <= 0) return 'Your trial ends today. Subscribe to keep access after tonight.';
      return `Your free trial has ${daysLeft} day${daysLeft === 1 ? '' : 's'} left.`;
    }
    if (tenant.status === 'suspended') {
      return 'Access is paused because the trial or last payment lapsed. Subscribing restores everything — no data was deleted.';
    }
    return 'This account is closed. Contact support to reopen it.';
  };

  const subscribe = h(
    'button',
    { class: 'btn primary' },
    renderIcon('crown', { size: 17, stroke: 2 }),
    tenant.status === 'suspended' ? `Reactivate my ${t('org')}` : 'Subscribe',
  );
  subscribe.addEventListener('click', async () => {
    subscribe.disabled = true;
    try {
      const { checkout_url: url } = await api.subscribe();
      // Razorpay's hosted page, not ours — hand the browser over rather than
      // trying to host a payment form.
      window.location.href = url;
    } catch (err) {
      // Billing is optional: a self-hosted deployment with no Razorpay keys
      // should say so plainly, not show a broken button.
      toast(err.message || 'Could not start checkout', 'error');
      subscribe.disabled = false;
    }
  });

  return h(
    'div',
    { class: 'card stg-card' },
    art('subscription.svg', 'bottom-right stg-art-sub'),
    cardHead(
      'crown',
      'amber',
      'Subscription',
      null,
      h('span', { class: `badge stg-badge ${STATUS_TONE[tenant.status] || 'grey'}` }, tenant.status),
    ),
    h('p', { class: 'stg-lede' }, line()),
    h(
      'div',
      { class: 'stg-body-narrow' },
      infoPanel([
        ['calendar', 'Trial ends', tenant.trial_ends_on ? date(tenant.trial_ends_on) : '—'],
        ['card', 'Razorpay subscription', billing?.razorpay_subscription_id || '—'],
      ]),
      isAdmin && tenant.status !== 'active' && tenant.status !== 'cancelled'
        ? h('div', { style: 'margin-top:16px' }, subscribe)
        : null,
      !isAdmin && tenant.status !== 'active'
        ? h('div', { class: 'muted', style: 'margin-top:12px;font-size:13px' }, 'Only an admin can manage the subscription.')
        : null,
      billing?.checkout_url && tenant.status !== 'active'
        ? h(
          'div',
          { style: 'margin-top:10px' },
          h('a', { class: 'btn sm ghost', href: billing.checkout_url }, 'Open the existing checkout link'),
        )
        : null,
      h(
        'div',
        { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'btn sm ghost stg-link-btn', onclick: reload }, renderIcon('refresh', { size: 16 }), 'Refresh'),
      ),
    ),
  );
}

export async function renderSettings({ reload }) {
  const isAdmin = session.can('admin');
  const noun = t('org');
  const Noun = t('orgCap');

  const { tenant } = await api.tenantContext();
  if (!tenant) {
    return h(
      'div',
      { class: 'card' },
      h('h3', {}, 'Not a platform gym'),
      h(
        'p',
        { class: 'muted' },
        'This install is running as a single gym against the fallback database, so there is no separate gym account to configure. Sign up through the landing page to create one.',
      ),
    );
  }

  // Billing status is admin-only server-side; managers still get the page.
  // Domains are best-effort too: a failure there must not cost the owner the
  // rest of their settings.
  const [billing, domains, appQr, payments] = await Promise.all([
    api.billingStatus().catch((err) => {
      if (!(err instanceof ApiError)) throw err;
      return null;
    }),
    api.customDomains().catch((err) => {
      if (!(err instanceof ApiError)) throw err;
      return null;
    }),
    api.appQr().catch((err) => {
      if (!(err instanceof ApiError)) throw err;
      return null;
    }),
    // Admins and managers only (the server says 403 to anyone else).
    session.can('admin', 'manager')
      ? api.onlinePayments.settings().catch((err) => {
          if (!(err instanceof ApiError)) throw err;
          return null;
        })
      : null,
  ]);

  // A live custom domain is the address to hand out; the platform address
  // stays as the fallback that works whatever happens to the gym's DNS.
  const liveDomain = domains?.items?.find((domain) => domain.status === 'active');
  const platformUrl = pathSlug ? gymPathUrl(tenant.slug) : domains?.platform_url || window.location.origin;
  const url = liveDomain ? liveDomain.url : platformUrl;

  let pendingLogoData = undefined;
  // The square home-screen icon drawn from the same file. Kept beside the logo
  // rather than derived on the server, which has no image decoder.
  let pendingIconData = undefined;
  let currentLogoUrl = tenant.logo_url;

  const logoPreviewImg = h('img', {
    src: currentLogoUrl || '',
    alt: `${Noun} logo`,
    style: currentLogoUrl ? '' : 'display:none',
  });
  const logoPlaceholder = h('span', {
    style: currentLogoUrl ? 'display:none' : '',
  }, renderIcon(mark().icon, { size: 36 }));

  const fileInput = h('input', {
    type: 'file',
    accept: 'image/jpeg,image/png,image/webp',
    style: 'display:none',
  });

  const pickLogo = () => {
    if (isAdmin) fileInput.click();
  };

  const logoPreviewContainer = h(
    'div',
    { class: 'settings-logo-preview stg-logo-preview' },
    logoPreviewImg,
    logoPlaceholder,
    isAdmin
      ? h(
        'button',
        { class: 'stg-logo-edit', type: 'button', title: 'Change logo', 'aria-label': 'Change logo', onclick: pickLogo },
        renderIcon('edit', { size: 14, stroke: 2.2 }),
      )
      : null,
  );

  const removeBtn = h(
    'button',
    {
      class: 'btn danger stg-logo-btn',
      type: 'button',
      style: currentLogoUrl ? '' : 'display:none',
    },
    renderIcon('trash', { size: 17 }),
    'Remove logo',
  );

  const uploadBtn = h(
    'button',
    { class: 'btn stg-outline stg-logo-btn', type: 'button', onclick: pickLogo },
    renderIcon('upload', { size: 17 }),
    'Upload logo',
  );

  fileInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      // Both are drawn from the original file rather than one from the other:
      // the icon is four times the logo's width, and upscaling the 250px crop
      // would install a blurry home-screen icon.
      const [dataUrl, iconData] = await Promise.all([
        cropAndResizeImage(file, 250, 0.85),
        makeAppIcon(file),
      ]);
      pendingLogoData = dataUrl;
      pendingIconData = iconData;
      logoPreviewImg.src = dataUrl;
      logoPreviewImg.style.display = '';
      logoPlaceholder.style.display = 'none';
      removeBtn.style.display = '';
      toast('Logo ready — click Save changes below');
    } catch (err) {
      toast(err.message || 'Could not read logo image', 'error');
    }
    fileInput.value = '';
  });

  removeBtn.addEventListener('click', () => {
    pendingLogoData = null;
    pendingIconData = null;
    logoPreviewImg.src = '';
    logoPreviewImg.style.display = 'none';
    logoPlaceholder.style.display = '';
    removeBtn.style.display = 'none';
    toast('Logo removed — click Save changes below');
  });

  const logoSection = h(
    'div',
    { class: 'settings-logo-container stg-logo' },
    logoPreviewContainer,
    h(
      'div',
      { class: 'stg-logo-text' },
      h('strong', {}, `${Noun} Logo`),
      h(
        'span',
        { class: 'muted' },
        `Displayed in the sidebar and on your sign-in page, and used as the app icon when someone installs ${t('brand')} to their home screen. JPEG, PNG or WebP up to 512 KB.`,
      ),
      isAdmin
        ? h('div', { class: 'row stg-logo-actions' }, uploadBtn, removeBtn, fileInput)
        : null,
    ),
  );

  const profileForm = buildForm(
    [
      { name: 'gym_name', label: `${Noun} name`, required: true, value: tenant.gym_name, full: true, hint: 'Shown in the sidebar, on printed ID cards and on your staff sign-in page.' },
      {
        name: 'tagline',
        label: 'Tagline',
        value: tenant.tagline || '',
        full: true,
        placeholder: isCoaching()
          ? 'e.g. Learn. Practise. Succeed.'
          : isLibrary()
            ? 'e.g. Focus. Study. Succeed.'
            : 'e.g. Train Harder. Be Stronger.',
        hint: `Optional. Shown under your name on the ${t('member').toLowerCase()} app QR poster.`,
      },
      { name: 'currency', label: 'Currency', type: 'select', value: tenant.currency, options: CURRENCIES },
      {
        name: 'timezone',
        label: 'Timezone',
        type: 'select',
        value: tenant.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
        options: timezoneOptions(tenant.timezone).map((zone) => ({ value: zone, label: zone })),
        hint: `Decides when a ${tl('shift')} ends and open visits are auto-closed.`,
      },
    ],
    {
      submitLabel: 'Save changes',
      onSubmit: async (values) => {
        const payload = { ...values };
        if (pendingLogoData === null) {
          payload.clear_logo = true;
        } else if (typeof pendingLogoData === 'string') {
          payload.logo_data = pendingLogoData;
          payload.icon_data = pendingIconData;
        }

        const { tenant: updated } = await api.updateGym(payload);
        // Take effect now rather than on the next hard reload: money is
        // formatted from the currency, and the sidebar brand and tab title
        // are read from the name. The event is how app.js hears about it
        // without settings.js having to import from the module that imports
        // settings.js.
        setCurrency(updated.currency);
        window.dispatchEvent(new CustomEvent('gymbook:gym-updated', { detail: updated }));
        toast(`${Noun} settings saved`);
        await reload();
      },
    },
  );
  profileForm.querySelector('.modal-foot').remove();
  profileForm.classList.add('stg-form');

  // buildForm lays out plain fields; dress each one with the label chip and
  // the leading glyph inside the control, without forking the form builder.
  const currencySymbol = () =>
    CURRENCIES.find((c) => c.value === profileForm.elements.currency.value)?.symbol || '¤';
  const currencyLead = h('span', { class: 'stg-lead-text' }, currencySymbol());
  const decor = {
    gym_name: { chip: 'idCard', tone: 'blue', lead: renderIcon('building', { size: 18 }) },
    tagline: { chip: 'sparkle', tone: 'violet', lead: renderIcon('edit', { size: 18 }) },
    currency: { chip: 'edit', tone: 'green', lead: currencyLead },
    timezone: { chip: 'clock', tone: 'violet', lead: renderIcon('globe', { size: 18 }) },
  };
  for (const [name, { chip, tone, lead }] of Object.entries(decor)) {
    const control = profileForm.elements[name];
    const field = control.closest('label.field');
    field.classList.add('stg-field');
    field.querySelector(':scope > span').prepend(
      h('span', { class: `stg-chip tone-${tone}` }, renderIcon(chip, { size: 14, stroke: 2.2 })),
    );
    const wrap = h('span', { class: 'stg-control' }, h('span', { class: 'stg-lead' }, lead));
    control.replaceWith(wrap);
    wrap.append(control);
  }
  profileForm.elements.currency.addEventListener('change', () => {
    currencyLead.textContent = currencySymbol();
  });

  profileForm.append(
    h('button', { class: 'btn primary stg-save', type: 'submit' }, renderIcon('save', { size: 18 }), 'Save changes'),
  );

  if (!isAdmin) {
    for (const control of profileForm.querySelectorAll('input, select, button')) control.disabled = true;
  }

  const modeButton = (mode, icon, label) => {
    const active = (getAppMode() === 'light') === (mode === 'light');
    return h(
      'button',
      {
        class: `btn stg-option${active ? ' active' : ''}`,
        type: 'button',
        'aria-pressed': String(active),
        onclick: async () => {
          setAppMode(mode);
          await reload();
        },
      },
      renderIcon(icon, { size: 18 }),
      label,
    );
  };

  const palettes = isCoaching()
    ? [
      { id: 'indigo', name: 'Scholar Indigo', color: '#818cf8' },
      { id: 'ocean', name: 'Ocean Teal', color: '#2dd4bf' },
      { id: 'plum', name: 'Royal Plum', color: '#e879f9' },
      { id: 'saffron', name: 'Saffron', color: '#fb923c' },
    ]
    : isLibrary()
    ? [
      { id: 'emerald', name: 'Emerald Lounge', color: '#10b981' },
      { id: 'sapphire', name: 'Sapphire Night', color: '#38bdf8' },
      { id: 'violet', name: 'Nordic Violet', color: '#a78bfa' },
      { id: 'mocha', name: 'Mocha Academic', color: '#f59e0b' },
    ]
    : [
      { id: 'flame', name: 'Flame Orange', color: '#f97316' },
      { id: 'crimson', name: 'Crimson Power', color: '#ef4444' },
      { id: 'cyber', name: 'Cyber Volt Lime', color: '#84cc16' },
      { id: 'ultramarine', name: 'Ultramarine Blue', color: '#3b82f6' },
      { id: 'gold', name: 'Golden Amber', color: '#f4b400' },
      { id: 'steel', name: 'Dark Steel', color: '#c6f432' },
    ];
  const currentTheme = getAppTheme() || (isCoaching() ? 'indigo' : isLibrary() ? 'emerald' : 'flame');

  const grid = h(
    'div',
    { class: 'grid cols-2 stg-grid' },
    h(
      'div',
      { class: 'card stg-card stg-details' },
      art(mark().art, 'bottom-right stg-art-dumbbell'),
      h(
        'div',
        { class: 'stg-head stg-head-lg' },
        h('span', { class: 'stg-head-tile' }, renderIcon(mark().icon, { size: 30, stroke: 2 })),
        h(
          'div',
          { class: 'stg-head-text' },
          h('h3', {}, `${Noun} details`),
          h('p', {}, `Basic information about your ${noun} and how it appears to ${t('members').toLowerCase()}.`),
        ),
      ),
      isAdmin
        ? null
        : h('p', { class: 'muted', style: 'margin:0 0 12px;font-size:13px' }, 'Only an admin can change these.'),
      logoSection,
      profileForm,
    ),

    h(
      'div',
      { class: 'grid stg-stack' },
      h(
        'div',
        { class: 'card stg-card' },
        art('display-mode.svg', 'top-right stg-art-mode'),
        cardHead('monitor', 'violet', 'Display Mode', 'Switch between a dark and light interface.'),
        h('div', { class: 'row stg-options' }, modeButton('dark', 'moon', 'Dark'), modeButton('light', 'sun', 'Light')),
      ),
      h(
        'div',
        { class: 'card stg-card' },
        cardHead(
          'palette',
          'brand',
          'Aesthetic Theme Palette',
          `Pick a color palette for your ${noun}. It applies on every device, including the ${t('member').toLowerCase()} app.`,
        ),
        isAdmin
          ? null
          : h('p', { class: 'muted', style: 'margin:0 0 12px;font-size:13px' }, 'Only an admin can change this.'),
        h(
          'div',
          { class: 'stg-swatches' },
          palettes.map((t) => {
            const active = currentTheme === t.id;
            // The active swatch is the live theme, so .btn.primary already has
            // the right label colour for it; the rest are tinted from their own
            // colour over the current surface, which reads in both modes.
            return h(
              'button',
              {
                class: `btn stg-swatch${active ? ' primary' : ''}`,
                type: 'button',
                style: `--swatch:${t.color}`,
                'aria-pressed': String(active),
                disabled: !isAdmin,
                onclick: async () => {
                  if (active) return;
                  // Saved on the gym, not this browser: every other device
                  // picks it up on its next open (see setVertical()).
                  let updated;
                  try {
                    ({ tenant: updated } = await api.updateGym({ theme: t.id }));
                  } catch (err) {
                    toast(err.message || 'Could not change the theme', 'error');
                    return;
                  }
                  setAppTheme(updated.theme);
                  window.dispatchEvent(new CustomEvent('gymbook:gym-updated', { detail: updated }));
                  toast(`Switched to ${t.name} theme for everyone`);
                  await reload();
                },
              },
              h('span', { class: 'stg-swatch-dot' }),
              h('span', {}, t.name),
            );
          }),
        ),
      ),
      subscriptionCard(tenant, billing, reload),
      payments ? onlinePaymentsCard(payments, { reload }) : null,
      h(
        'div',
        { class: 'card stg-card' },
        art('address-pin.svg', 'top-right stg-art-pin'),
        cardHead('mapPin', 'brand', 'Your address', 'Where your staff sign in. Bookmark it on the front-desk machine.'),
        h(
          'div',
          { class: 'stg-url' },
          h('span', { class: 'stg-url-lead' }, renderIcon('link', { size: 20, stroke: 2 })),
          h('code', {}, url),
          h(
            'button',
            { class: 'stg-url-copy', type: 'button', title: 'Copy link', 'aria-label': 'Copy link', onclick: () => copyText(url) },
            renderIcon('copy', { size: 18 }),
          ),
        ),
        h(
          'div',
          { class: 'row', style: 'margin-top:6px' },
          h('button', { class: 'btn sm ghost stg-link-btn', onclick: () => copyText(url) }, renderIcon('link', { size: 16 }), 'Copy link'),
        ),
        infoPanel([
          ['bank', `${Noun} address`, tenant.slug],
          liveDomain ? ['globe', 'Also at', h('code', {}, platformUrl)] : null,
          ['database', 'Data', 'Its own database file'],
        ]),
      ),
      instituteLandingSettingsCard(tenant, domains, { isAdmin, reload }),
      appQrCard(appQr),
      appListingCard(tenant, { isAdmin, reload }),
      h(
        'div',
        { class: 'card stg-card' },
        art('kiosk.svg', 'bottom-right stg-art-kiosk'),
        cardHead(
          'monitor',
          'violet',
          'Display & Kiosk Mode',
          `Toggle full screen mode to run ${t('brand')} in clean kiosk mode on your check-in desk or tablet.`,
        ),
        h(
          'button',
          {
            class: 'btn primary stg-kiosk-btn',
            onclick: () => toggleFullscreen(),
          },
          renderIcon(isFullscreen() ? 'minimize' : 'maximize', { size: 18 }),
          isFullscreen() ? 'Exit Fullscreen' : 'Enter Fullscreen Mode',
        ),
      ),
    ),
  );

  // Full width below the grid: the DNS records table needs the room.
  return h('div', { class: 'grid stg-page' }, grid, customDomainCard(domains, { reload }));
}
