import {
  ApiError,
  api,
  chooseGym,
  coachBookApp,
  isNativeApp,
  landingBrand,
  nativeAppName,
  openGym,
  personalSession,
  recentGyms,
  removeRecentGym,
  saveMemberSessionFor,
  serverUrl,
  selectedGym,
  usePersonalMode,
} from '../api.js';
import { startQrScan } from '../barcodeScanner.js';
import { append, clear, date, dayMonth, h, money, renderIcon } from '../ui.js';
import { openPaySheet } from '../upiPay.js';
import { flushMemberSync } from '../memberSync.js';
import * as push from '../push.js';

/**
 * "Find your gym" — how the store-listed member app joins a gym. CoachBook
 * opens here, since it must know the institute before anyone can sign in;
 * GymVym opens in Personal Mode and comes here from "Have a gym code or
 * poster QR?" on its sign-in screen, or Profile.
 * Three ways in: scan the QR on the desk poster, type the gym code printed
 * under it, or search by name or city. Whichever is used, the member confirms
 * the gym on a card with its logo and address before the app switches to it.
 *
 * Also reachable on the web at #/portal/find-gym on the platform's root
 * address, where choosing a gym goes to that gym's own member portal.
 *
 * A gym, once found, opens on a preview (GymVym and the web; CoachBook and
 * study halls keep the plain confirm card): its details and three ways in,
 * each a step of its own — link a membership the member already has there
 * (proved with a code or that login's password), book a free trial pass and
 * get its QR at once, or pick a plan and pay online. All three act as the
 * member's GymVym account (src/gymConnect.js); without one on this device,
 * "I'm already a member" opens the gym's own sign-in card in one tap.
 *
 * Shares the sign-in screen's dark-and-gold shell, so the two read as one flow.
 */

/** Set while a member signs in to GymVym from a gym's preview, so the finder
 * opens that gym again afterwards (resumeFinder, called by the portal). */
const RETURN_KEY = 'gymbook.finder.returnTo';

/** After a GymVym sign-in that started on a gym's preview: true when the app
 * should go back to the finder, which reopens that gym. */
export function resumeFinder() {
  return Boolean(localStorage.getItem(RETURN_KEY));
}

/**
 * The CoachBook app (the students' app) finds coaching institutes and nothing
 * else; GymVym and the web find gyms, or study halls on SeatBook's site. Codes
 * and QRs work alike for every business — only the words and the search differ.
 */
const PLACE = coachBookApp ? 'institute' : 'gym';
const PLACE_CAP = coachBookApp ? 'Institute' : 'Gym';
const SEARCH_TYPE = coachBookApp ? 'coaching' : landingBrand === 'library' ? 'library' : 'gym';

/** Gym codes skip 0/O and 1/I/L — the same alphabet as src/tenants.js. */
const CODE_RE = /^[A-HJKMNP-Z2-9]{6}$/;
const cleanCode = (value) => value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);

const TABS = [
  { id: 'scan', label: 'Scan QR', icon: 'scan' },
  { id: 'code', label: `${PLACE_CAP} code`, icon: 'key' },
  { id: 'search', label: 'Search', icon: 'search' },
];

export function renderFindGym() {
  let tab = 'scan';
  /** The gym awaiting "this is my gym", or null while still looking. */
  let found = null;
  let error = '';
  let busy = false;
  let code = '';
  let searchText = '';
  let results = null; // null: nothing searched yet
  /** 'idle' until the first tap, 'live' while the camera runs, 'paused' after a read. */
  let scanState = 'idle';
  let stopCamera = null;
  let searchTimer = null;
  let searchSeq = 0;

  /* A found gym's preview (paintGym). */
  /** 'overview', or one way in: 'link', 'linked', 'trial', 'pass', 'join', 'pay'. */
  let step = 'overview';
  let offer = null; // the directory's preview: plans, trial days, paying in the app
  let relation = null; // this account and the gym: linked, its trial pass
  let loadingGym = false;
  let linkMethod = 'code';
  let linkIdentifier = '';
  let codeSent = null; // { channel, hint } once a code is on its way
  let trialDate = null;
  let planId = null;
  let pass = null; // a pass just booked: { ...pass, sent_on_whatsapp }
  let paySheet = null;
  let moved = null;

  const card = h('div', { class: 'portal-login-card findgym-card' });

  function releaseCamera() {
    stopCamera?.();
    stopCamera = null;
  }

  function paint() {
    releaseCamera();
    clear(card);
    if (found) (previewable(found) ? paintGym() : paintConfirm());
    else paintFinder();
  }

  function fail(err) {
    busy = false;
    // The server's "not found" answers speak of gyms.
    const notFound = coachBookApp && err instanceof ApiError && err.status === 404;
    error = notFound
      ? 'No institute found — check the code or QR on the poster at your institute.'
      : err instanceof ApiError || err instanceof Error
        ? err.message
        : String(err);
    paint();
  }

  /** Runs one lookup with the card busy; its answer is the gym to confirm. */
  async function lookUp(work) {
    if (busy) return;
    busy = true;
    error = '';
    paint();
    try {
      const { gym } = await work();
      if (coachBookApp && gym.business_type !== 'coaching') {
        throw new Error(`${gym.gym_name} is not a coaching institute — open it in the GymVym app instead.`);
      }
      busy = false;
      showGym(gym);
    } catch (err) {
      fail(err);
    }
  }

  const errorLine = () => (error ? h('p', { class: 'portal-login-error', role: 'alert' }, error) : null);

  const gymLogo = (gym, size = 'sm') =>
    gym.logo_url
      ? h('img', { class: `findgym-logo findgym-logo-${size}`, src: serverUrl(gym.logo_url), alt: '' })
      : h('span', { class: `findgym-logo findgym-logo-${size}` }, renderIcon(coachBookApp ? 'graduation' : 'dumbbell', { size: size === 'lg' ? 34 : 20 }));

  /** One gym as a tappable row — a search result or a recently used gym. */
  const gymRow = (gym, onclick, aside) =>
    h(
      'div',
      { class: 'findgym-row-wrap' },
      h(
        'button',
        { class: 'findgym-row', type: 'button', onclick },
        gymLogo(gym),
        h(
          'span',
          { class: 'findgym-row-text' },
          h('strong', {}, gym.gym_name),
          gym.address_text ? h('span', {}, gym.address_text) : null,
        ),
        renderIcon('chevronRight', { size: 18 }),
      ),
      aside || null,
    );

  /* ── Looking ── */

  function paintFinder() {
    const tabs = h(
      'div',
      { class: 'findgym-tabs', role: 'tablist' },
      ...TABS.map((t) =>
        h(
          'button',
          {
            class: `findgym-tab${tab === t.id ? ' active' : ''}`,
            type: 'button',
            role: 'tab',
            'aria-selected': String(tab === t.id),
            onclick: () => {
              if (tab === t.id) return;
              tab = t.id;
              error = '';
              paint();
            },
          },
          renderIcon(t.icon, { size: 17 }),
          h('span', {}, t.label),
        ),
      ),
    );
    append(card, [tabs, ...{ scan: paintScan, code: paintCode, search: paintSearch }[tab](), errorLine(), recentList(), soloLine()]);
  }

  /** No gym: back to Personal Mode, a GymVym account of their own
   * (src/personal.js) that a gym can be linked to later without losing any
   * history. In GymVym that is where the app starts. Gyms only. */
  function soloLine() {
    if (SEARCH_TYPE !== 'gym') return null;
    return h(
      'p',
      { class: 'portal-login-note' },
      ...(personalSession.token
        ? [h('button', { class: 'portal-login-link', type: 'button', onclick: usePersonalMode }, 'Back to your GymVym account')]
        : ['Not with a gym? ', h('button', { class: 'portal-login-link', type: 'button', onclick: usePersonalMode }, 'Use GymVym without a gym')]),
    );
  }

  function paintScan() {
    const cameraReady = window.isSecureContext && navigator.mediaDevices?.getUserMedia;
    if (!cameraReady) {
      return [
        h('p', { class: 'portal-login-note' }, `This device cannot open the camera here. Enter the ${PLACE} code printed under the QR instead.`),
      ];
    }
    if (busy) return [h('p', { class: 'portal-login-note findgym-wait' }, `Finding your ${PLACE}…`)];
    // The camera only opens on a tap: no permission prompt the moment the app
    // starts, and a code that did not resolve is not re-read every frame.
    if (scanState !== 'live') {
      return [
        h(
          'button',
          { class: 'findgym-scan-start', type: 'button', onclick: () => { scanState = 'live'; error = ''; paint(); } },
          renderIcon('scan', { size: 44, stroke: 1.6 }),
          h('strong', {}, scanState === 'idle' ? 'Scan the QR code' : 'Scan again'),
          h('span', {}, `It’s on the poster at your ${PLACE}’s front desk`),
        ),
      ];
    }
    const video = h('video', { class: 'findgym-video', playsinline: '', muted: '' });
    const frame = h(
      'div',
      { class: 'findgym-viewfinder' },
      video,
      h('span', { class: 'findgym-corners', 'aria-hidden': 'true' }),
      h('span', { class: 'findgym-scan-hint' }, `Point at the QR on your ${PLACE}’s front desk`),
    );
    startQrScan(video, {
      onCode: (text) => {
        stopCamera = null;
        scanState = 'paused';
        lookUp(() => api.directory.resolve(text));
      },
    })
      .then((stop) => {
        // The card may have been repainted while the camera was starting.
        if (video.isConnected) stopCamera = stop;
        else stop();
      })
      .catch((err) => {
        if (!video.isConnected) return;
        scanState = 'paused';
        const denied = err?.name === 'NotAllowedError' || /denied|permission/i.test(err?.message || '');
        fail(
          denied
            ? `Camera permission is off. Allow it in your phone’s settings, or enter the ${PLACE} code instead.`
            : `Could not start the camera. Enter the ${PLACE} code instead.`,
        );
      });
    return [frame];
  }

  function paintCode() {
    const input = h('input', {
      class: 'portal-input findgym-code-input',
      type: 'text',
      inputmode: 'text',
      autocapitalize: 'characters',
      autocomplete: 'off',
      autocorrect: 'off',
      spellcheck: 'false',
      maxlength: '8',
      placeholder: 'e.g. IRN482',
      'aria-label': `${PLACE_CAP} code`,
      value: code,
    });
    const submit = () => {
      if (!CODE_RE.test(code)) {
        error = `A ${PLACE} code is 6 letters and numbers — it is printed under the QR at your ${PLACE}.`;
        paint();
        return;
      }
      lookUp(() => api.directory.byCode(code));
    };
    input.addEventListener('input', () => {
      const next = cleanCode(input.value);
      if (input.value !== next) input.value = next;
      code = next;
      // Six valid characters is a whole code: look it up without a tap.
      if (CODE_RE.test(code)) submit();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') submit();
    });
    // After the card is in the page — focus does nothing before that.
    setTimeout(() => input.focus(), 0);
    return [
      h('p', { class: 'portal-login-sub findgym-lead' }, 'Ask at the front desk, or find it on the poster under the QR code.'),
      h('label', { class: 'portal-field portal-login-field' }, renderIcon('key', { size: 20 }), input),
      h(
        'button',
        { class: 'portal-login-cta', type: 'button', disabled: busy, onclick: submit },
        h('span', {}, busy ? 'Finding…' : `Find my ${PLACE}`),
        renderIcon('arrowRight', { size: 22, stroke: 2 }),
      ),
    ];
  }

  function paintSearch() {
    const input = h('input', {
      class: 'portal-input',
      type: 'search',
      enterkeyhint: 'search',
      autocomplete: 'off',
      placeholder: `${PLACE_CAP} name, city or PIN code`,
      'aria-label': `Search ${PLACE}s by name, city or PIN code`,
      value: searchText,
    });
    const list = h('div', { class: 'findgym-results', 'aria-live': 'polite' });

    const show = () => {
      clear(list);
      if (results === null) return;
      if (!results.length) {
        list.append(
          h('p', { class: 'portal-login-note' }, `No ${PLACE}s found. Try the city, or ask your ${PLACE} for its code — not every ${PLACE} is listed.`),
        );
        return;
      }
      list.append(...results.map((gym) => gymRow(gym, () => showGym(gym))));
    };

    const run = async () => {
      const q = searchText.trim();
      const seq = ++searchSeq;
      if (q.length < 2) {
        results = null;
        show();
        return;
      }
      try {
        const { items } = await api.directory.search(q, SEARCH_TYPE);
        if (seq !== searchSeq) return; // a newer keystroke's answer wins
        results = items;
        error = '';
      } catch (err) {
        if (seq !== searchSeq) return;
        results = [];
        error = err.message;
      }
      show();
    };

    input.addEventListener('input', () => {
      searchText = input.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(run, 300);
    });
    // After the card is in the page — focus does nothing before that.
    setTimeout(() => input.focus(), 0);
    show();
    return [h('label', { class: 'portal-field portal-login-field' }, renderIcon('search', { size: 20 }), input), list];
  }

  /** Gyms this phone has opened before — one tap, no confirming again. */
  function recentList() {
    if (!isNativeApp) return null;
    const recent = recentGyms().filter((gym) => gym.slug !== selectedGym?.slug);
    if (!recent.length) return null;
    return h(
      'div',
      { class: 'findgym-recent' },
      h('h3', { class: 'findgym-section' }, `Your ${PLACE}s`),
      ...recent.map((gym) =>
        gymRow(
          gym,
          () => chooseGym(gym),
          h(
            'button',
            {
              class: 'findgym-forget',
              type: 'button',
              title: 'Remove from this list',
              'aria-label': `Remove ${gym.gym_name} from this list`,
              onclick: () => {
                removeRecentGym(gym.slug);
                paint();
              },
            },
            renderIcon('close', { size: 16 }),
          ),
        ),
      ),
    );
  }

  /* ── Confirming ── */

  function lookAgain() {
    found = null;
    error = '';
    step = 'overview';
    offer = null;
    relation = null;
    if (tab === 'scan') scanState = 'live';
    paint();
  }

  function paintConfirm() {
    const gym = found;
    const choose = () => {
      if (isNativeApp) chooseGym(gym);
      else window.location.assign(`${gym.url}/#/portal`);
    };
    append(card, [
      h(
        'button',
        { class: 'portal-back-link', type: 'button', onclick: lookAgain },
        '← Back',
      ),
      h(
        'div',
        { class: 'findgym-found' },
        gymLogo(gym, 'lg'),
        h('h2', { class: 'portal-login-title' }, gym.gym_name),
        gym.address_text
          ? h('p', { class: 'findgym-address' }, renderIcon('mapPin', { size: 16 }), h('span', {}, gym.address_text))
          : null,
        gym.gym_code ? h('span', { class: 'findgym-code-chip' }, 'Code ', h('strong', {}, gym.gym_code)) : null,
      ),
      h(
        'button',
        { class: 'portal-login-cta', type: 'button', onclick: choose },
        h('span', {}, `This is my ${PLACE}`),
        renderIcon('arrowRight', { size: 22, stroke: 2 }),
      ),
      h(
        'button',
        { class: 'portal-login-link findgym-not', type: 'button', onclick: lookAgain },
        `Not your ${PLACE}? Look again`,
      ),
    ]);
  }

  /* ── A gym's preview: three ways in ── */

  /** GymVym accounts deal with gyms; CoachBook and study halls keep the confirm card. */
  function previewable(gym) {
    return !coachBookApp && SEARCH_TYPE === 'gym' && (gym.business_type || 'gym') === 'gym';
  }

  const signedIn = () => Boolean(personalSession.token);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  /** Opens a found gym on its preview, loading its offer and — when this
   * device has a GymVym session — how the account stands with it. */
  async function showGym(gym) {
    found = gym;
    error = '';
    step = 'overview';
    offer = null;
    relation = null;
    codeSent = null;
    pass = null;
    paySheet = null;
    moved = null;
    planId = null;
    trialDate = null;
    if (!previewable(gym)) {
      paint();
      return;
    }
    loadingGym = true;
    paint();
    try {
      const [preview, rel] = await Promise.all([
        api.directory.preview(gym.slug),
        // An expired session reads as "not signed in", not as an error.
        signedIn() ? api.gyms.relation(gym.slug).catch(() => null) : null,
      ]);
      if (found !== gym) return; // looked again meanwhile
      found = { ...gym, ...preview.gym };
      offer = preview.offer;
      relation = rel;
      linkMethod = offer.link.code ? 'code' : 'password';
    } catch (err) {
      if (found !== gym) return;
      error = err.message;
    }
    loadingGym = false;
    paint();
  }

  const goStep = (next) => {
    step = next;
    error = '';
    paint();
  };

  /** The gym as the app's gym list keeps it. */
  const gymEntry = () => ({
    slug: found.slug,
    gym_name: found.gym_name,
    gym_code: found.gym_code,
    logo_url: found.logo_url,
    address_text: found.address_text,
  });

  /** Switches the app to this gym, signed in. The store app shows one account
   * at a time: Personal Mode's reminders stop and its unsent changes go up
   * first, as when switching gyms from Profile. */
  async function enterGym() {
    if (isNativeApp && signedIn()) {
      await push.disablePush().catch(() => {});
      await flushMemberSync().catch(() => {});
    }
    openGym(gymEntry());
  }

  /** Signs in to GymVym first, then comes back to this gym. */
  function signInToGymVym() {
    localStorage.setItem(RETURN_KEY, found.slug);
    usePersonalMode();
  }

  /** Opens the gym with its own login, the way the finder always has. */
  function useGymLogin() {
    if (isNativeApp) chooseGym(gymEntry());
    else window.location.assign(`${found.url}/#/portal`);
  }

  /** Runs one action with the card busy; a refusal shows in its error line. */
  async function act(work) {
    if (busy) return;
    busy = true;
    error = '';
    paint();
    try {
      await work();
    } catch (err) {
      error = err instanceof ApiError || err instanceof Error ? err.message : String(err);
      lastRefusal = err instanceof ApiError ? err.details?.code ?? err.details?.reason ?? null : null;
    }
    busy = false;
    paint();
  }
  let lastRefusal = null;

  async function openLinkedGym() {
    await act(async () => {
      const res = await api.gyms.session(found.slug);
      saveMemberSessionFor(found.slug, res.token, res.member);
      enterGym();
    });
  }

  /* Pieces */

  const cta = (label, onclick, { disabled = false } = {}) =>
    h(
      'button',
      { class: 'portal-login-cta', type: 'button', disabled: busy || disabled, onclick },
      h('span', {}, busy ? 'One moment…' : label),
      renderIcon('arrowRight', { size: 22, stroke: 2 }),
    );

  const altButton = (label, onclick) => h('button', { class: 'portal-login-alt', type: 'button', onclick }, label);
  const note = (...children) => h('p', { class: 'portal-login-note' }, ...children);
  const textLink = (label, onclick) => h('button', { class: 'portal-login-link', type: 'button', onclick }, label);
  const backTo = (label, onclick) => h('button', { class: 'portal-back-link', type: 'button', onclick }, `← ${label}`);

  /** A step's heading: the gym, small, over what this step does. */
  const stepHead = (title, sub) => [
    h('div', { class: 'findgym-step-gym' }, gymLogo(found), h('span', {}, found.gym_name)),
    h('h2', { class: 'portal-login-title' }, title),
    sub ? h('p', { class: 'portal-login-sub findgym-step-sub' }, sub) : null,
  ];

  /** A field on the shell, icon on the left like sign-in's. */
  const field = (icon, input) => h('label', { class: 'portal-field portal-login-field' }, renderIcon(icon, { size: 20 }), input);

  const durationText = (days) =>
    days % 365 === 0 ? plural(days / 365, 'year') : days % 30 === 0 ? plural(days / 30, 'month') : plural(days, 'day');

  /* Overview */

  function paintGym() {
    if (loadingGym) {
      append(card, [backTo('Back', lookAgain), h('p', { class: 'portal-login-note findgym-wait' }, `Opening ${found.gym_name}…`)]);
      return;
    }
    if (!offer) {
      // The preview could not load: the gym's own sign-in still works.
      append(card, [backTo('Back', lookAgain), ...foundHeader(found), errorLine(), cta(`Sign in to ${found.gym_name}`, useGymLogin)]);
      return;
    }
    const steps = { overview: paintOverview, link: paintLink, linked: paintLinked, trial: paintTrial, pass: paintPass, join: paintJoin, pay: paintPay };
    append(card, (steps[step] ?? paintOverview)());
  }

  /** Logo, name, address and code — the confirm card's header, shared. */
  function foundHeader(gym) {
    return [
      h(
        'div',
        { class: 'findgym-found' },
        gymLogo(gym, 'lg'),
        h('h2', { class: 'portal-login-title' }, gym.gym_name),
        gym.address_text
          ? h('p', { class: 'findgym-address' }, renderIcon('mapPin', { size: 16 }), h('span', {}, gym.address_text))
          : null,
        gym.gym_code ? h('span', { class: 'findgym-code-chip' }, 'Code ', h('strong', {}, gym.gym_code)) : null,
      ),
    ];
  }

  /** Opening hours and the desk's number, when the gym gave them. */
  function facts() {
    if (!offer.opening_hours && !offer.phone) return null;
    return h(
      'ul',
      { class: 'findgym-facts' },
      offer.opening_hours ? h('li', {}, renderIcon('timer', { size: 16 }), h('span', {}, offer.opening_hours)) : null,
      offer.phone
        ? h('li', {}, renderIcon('phone', { size: 16 }), h('a', { href: `tel:${offer.phone.replace(/[^\d+]/g, '')}` }, offer.phone))
        : null,
    );
  }

  /** A pass that can still be used, from this visit or an earlier one. */
  const livePass = () => {
    const p = pass ?? relation?.trial;
    return p && ['active', 'upcoming'].includes(p.state) ? p : null;
  };

  function wayRow(icon, title, sub, onclick) {
    return h(
      'button',
      { class: 'findgym-row findgym-way', type: 'button', onclick },
      h('span', { class: 'findgym-way-ico' }, renderIcon(icon, { size: 20 })),
      h('span', { class: 'findgym-row-text' }, h('strong', {}, title), h('span', {}, sub)),
      renderIcon('chevronRight', { size: 18 }),
    );
  }

  function paintOverview() {
    const parts = [backTo('Back', lookAgain), ...foundHeader(found), offer.tagline ? note(offer.tagline) : null, facts()];

    if (relation?.linked) {
      // Already theirs: the one thing to do is open it.
      parts.push(
        note('You’re a member here, linked to your GymVym account.'),
        errorLine(),
        cta(`Open ${found.gym_name}`, openLinkedGym),
      );
      return parts;
    }

    const current = livePass();
    if (current) parts.push(passCard(current));

    // A member signs in with their gym's own login, in one step. Linking it to
    // a GymVym account is only offered when one is already signed in here
    // (Profile → Your gyms leads back to this screen for that).
    const ways = [
      signedIn()
        ? wayRow('link', 'I’m already a member', 'Link your membership — your history comes along', () => goStep('link'))
        : wayRow('link', 'I’m already a member', `Sign in with your ${found.gym_name} login`, useGymLogin),
    ];
    if (offer.open && offer.trial.available && !current) {
      ways.push(
        wayRow(
          'idCard',
          'Book a free trial',
          `${plural(offer.trial.days, 'day')}, up to ${plural(offer.trial.visits, 'visit')} · QR pass right away`,
          () => goStep('trial'),
        ),
      );
    }
    if (offer.open && offer.plans.length) {
      const from = Math.min(...offer.plans.map((p) => p.price));
      ways.push(
        wayRow(
          'wallet',
          offer.join.available ? 'Join online' : 'Membership plans',
          `From ${money(from)} · ${offer.join.available ? 'pay with UPI' : 'pay at the front desk'}`,
          () => goStep('join'),
        ),
      );
    }
    parts.push(
      h('div', { class: 'findgym-results findgym-ways' }, h('h3', { class: 'findgym-section' }, 'How do you want to start?'), ...ways),
      offer.open ? null : note(`${found.gym_name} isn’t taking new members in the app right now.`),
      errorLine(),
    );
    return parts;
  }

  /* Link a membership */

  function paintLink() {
    const head = stepHead(
      'Link your membership',
      signedIn()
        ? `Prove it’s yours with a code sent to the phone or email ${found.gym_name} has for you, or your app password there.`
        : `Sign in to GymVym to bring this membership and its history into your own account.`,
    );
    if (!signedIn()) {
      // Signed out since the overview was painted: the gym's own login.
      return [backTo(found.gym_name, () => goStep('overview')), ...foundHeader(found), cta(`Sign in to ${found.gym_name}`, useGymLogin)];
    }

    const idInput = h('input', {
      class: 'portal-input',
      type: 'text',
      autocomplete: 'username',
      placeholder: 'Member ID or phone number',
      'aria-label': `Your member ID or phone number at ${found.gym_name}`,
      value: linkIdentifier,
    });
    idInput.addEventListener('input', () => {
      linkIdentifier = idInput.value;
    });

    const methods = offer.link.code
      ? h(
        'div',
        { class: 'findgym-tabs findgym-tabs-two', role: 'tablist', 'aria-label': 'How to prove it’s yours' },
        ...[
          ['code', 'Send me a code', 'mail'],
          ['password', 'Use my password', 'key'],
        ].map(([id, label, icon]) =>
          h(
            'button',
            {
              class: `findgym-tab${linkMethod === id ? ' active' : ''}`,
              type: 'button',
              role: 'tab',
              'aria-selected': String(linkMethod === id),
              onclick: () => {
                if (linkMethod === id) return;
                linkMethod = id;
                goStep('link');
              },
            },
            renderIcon(icon, { size: 17 }),
            h('span', {}, label),
          ),
        ),
      )
      : null;

    const needId = () => {
      if (linkIdentifier.trim().length >= 3) return true;
      error = `Enter your member ID or the phone number ${found.gym_name} has for you.`;
      paint();
      return false;
    };

    const link = (payload) =>
      act(async () => {
        const res = await api.gyms.link(found.slug, { identifier: linkIdentifier.trim(), ...payload });
        saveMemberSessionFor(found.slug, res.token, res.member);
        moved = res.moved ?? {};
        relation = { ...relation, linked: { linked_at: new Date().toISOString() } };
        step = 'linked';
      });

    const parts = [backTo(found.gym_name, () => goStep('overview')), ...head, field('member', idInput), methods];

    if (linkMethod === 'code') {
      if (!codeSent) {
        parts.push(
          errorLine(),
          cta('Send code', () => {
            if (!needId()) return;
            act(async () => {
              codeSent = await api.gyms.sendLinkCode(found.slug, linkIdentifier.trim());
            });
          }),
        );
      } else {
        const codeInput = h('input', {
          class: 'portal-input findgym-code-input',
          type: 'text',
          inputmode: 'numeric',
          autocomplete: 'one-time-code',
          maxlength: '6',
          placeholder: '6-digit code',
          'aria-label': 'The 6-digit code',
        });
        codeInput.addEventListener('input', () => {
          codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 6);
        });
        setTimeout(() => codeInput.focus(), 0);
        parts.push(
          note(`Code sent on ${codeSent.channel === 'whatsapp' ? 'WhatsApp' : 'email'} to `, h('strong', {}, codeSent.hint), '.'),
          field('key', codeInput),
          errorLine(),
          cta('Link membership', () => {
            if (!/^\d{6}$/.test(codeInput.value)) {
              error = 'Enter the 6-digit code we sent.';
              paint();
              return;
            }
            link({ code: codeInput.value });
          }),
          h('p', { class: 'portal-login-note' }, textLink('Send a new code', () => { codeSent = null; goStep('link'); })),
        );
      }
    } else {
      const pwInput = h('input', {
        class: 'portal-input',
        type: 'password',
        autocomplete: 'current-password',
        placeholder: `Your ${found.gym_name} app password`,
        'aria-label': `Your ${found.gym_name} app password`,
      });
      parts.push(
        field('key', pwInput),
        errorLine(),
        cta('Link membership', () => {
          if (!needId()) return;
          if (!pwInput.value) {
            error = 'Enter your password.';
            paint();
            return;
          }
          link({ password: pwInput.value });
        }),
      );
    }
    return parts;
  }

  function paintLinked() {
    const workouts = moved?.workouts ?? 0;
    return [
      ...stepHead('Membership linked'),
      h(
        'div',
        { class: 'findgym-done' },
        renderIcon('checkCircle', { size: 32, stroke: 1.8 }),
        h(
          'p',
          {},
          workouts
            ? `${plural(workouts, 'workout')} from ${found.gym_name} moved into your GymVym account.`
            : `What you log at ${found.gym_name} now saves to your GymVym account.`,
        ),
      ),
      cta(`Open ${found.gym_name}`, () => enterGym()),
    ];
  }

  /* A free trial */

  function paintTrial() {
    const t = offer.trial;
    const head = stepHead('Book a free trial', `${plural(t.days, 'day')}, up to ${plural(t.visits, 'visit')}. Show the QR at the front desk.`);
    if (!signedIn()) {
      return [
        backTo(found.gym_name, () => goStep('overview')),
        ...head,
        note('Book with your GymVym account, so the pass stays in your app.'),
        cta('Sign in to GymVym', signInToGymVym),
      ];
    }
    trialDate ??= t.dates[0]?.date ?? null;
    const who = personalSession.member;
    const days = h(
      'div',
      { class: 'findgym-days', role: 'radiogroup', 'aria-label': 'First day of the trial' },
      ...t.dates.slice(0, 8).map((d) =>
        h(
          'button',
          {
            class: 'findgym-day',
            type: 'button',
            role: 'radio',
            'aria-checked': String(trialDate === d.date),
            onclick: () => {
              trialDate = d.date;
              goStep('trial');
            },
          },
          ...dayLabel(d.day),
          d.spots_left != null ? h('small', {}, `${d.spots_left} left`) : null,
        ),
      ),
    );
    const refusedAsMember = lastRefusal === 'member' && error;
    return [
      backTo(found.gym_name, () => goStep('overview')),
      ...head,
      t.dates.length ? h('h3', { class: 'findgym-section' }, 'Start on') : null,
      t.dates.length ? days : note('Every trial spot is taken for now — try again in a day or two.'),
      who ? note(`Booked as ${[who.first_name, who.last_name].filter(Boolean).join(' ')}${who.phone ? ` · ${who.phone}` : ''}`) : null,
      errorLine(),
      refusedAsMember ? h('p', { class: 'portal-login-note' }, textLink('Link your membership instead', () => goStep('link'))) : null,
      cta('Book my free trial', () =>
        act(async () => {
          const res = await api.gyms.bookTrial(found.slug, { start_on: trialDate });
          pass = { ...res.pass, sent_on_whatsapp: res.sent_on_whatsapp };
          relation = { ...relation, trial: res.pass };
          step = 'pass';
        }),
        { disabled: !trialDate },
      ),
    ];
  }

  /** 'Today (Mon, 5 Dec)' or 'Wed, 7 Dec' (src/trialPasses.js openTrialDates)
   * as a chip's two lines: 'Today' over '5 Dec', 'Wed' over '7 Dec'. */
  function dayLabel(text) {
    const word = text.includes(' (') ? text.split(' (')[0] : null;
    const rest = word ? text.slice(text.indexOf('(') + 1, -1) : text;
    const [weekday, dayMonth] = rest.split(', ');
    return [h('strong', {}, word || weekday), h('span', {}, dayMonth || rest)];
  }

  /** The QR pass, ready to show at the desk. */
  function passCard(p) {
    const from = date(p.valid_from);
    const until = date(p.valid_until);
    return h(
      'section',
      { class: 'findgym-pass', 'aria-label': 'Your free trial pass' },
      h('h3', { class: 'findgym-section' }, 'Your free trial pass'),
      // The server's own SVG (qrcode's output), not markup from the member.
      h('div', { class: 'findgym-pass-qr', html: p.svg, role: 'img', 'aria-label': `Trial pass QR code ${p.code}` }),
      h('strong', { class: 'findgym-pass-code' }, p.code),
      h(
        'p',
        { class: 'findgym-pass-meta' },
        from === until ? from : `${dayMonth(p.valid_from)} – ${until}`,
        ` · ${p.visits_left ?? p.visits_allowed} of ${plural(p.visits_allowed, 'visit')} left`,
      ),
      note(p.state === 'upcoming' ? `Starts ${from}. Show this at the front desk.` : 'Show this at the front desk.'),
    );
  }

  function paintPass() {
    const p = pass ?? relation?.trial;
    return [
      backTo(found.gym_name, () => goStep('overview')),
      ...stepHead('You’re booked'),
      passCard(p),
      p.sent_on_whatsapp ? note('We sent it on WhatsApp too.') : null,
      note('It’s also in Profile → Your gyms.'),
    ];
  }

  /* Join online */

  function paintJoin() {
    const joinable = offer.join.available;
    planId ??= offer.plans[0]?.id ?? null;
    const plan = offer.plans.find((p) => p.id === planId);
    const list = h(
      'div',
      { class: 'findgym-plans', role: joinable ? 'radiogroup' : 'list', 'aria-label': 'Membership plans' },
      ...offer.plans.map((p) =>
        h(
          joinable ? 'button' : 'div',
          {
            class: 'findgym-plan',
            ...(joinable
              ? { type: 'button', role: 'radio', 'aria-checked': String(p.id === planId), onclick: () => { planId = p.id; goStep('join'); } }
              : { role: 'listitem' }),
          },
          h(
            'span',
            { class: 'findgym-plan-text' },
            h('strong', {}, p.name),
            h('span', {}, [durationText(p.duration_days), p.sessions ? plural(p.sessions, 'session') : null].filter(Boolean).join(' · ')),
            p.description ? h('small', {}, p.description) : null,
            p.includes_tracker ? h('small', { class: 'findgym-plan-tag' }, 'Diet & Workout tracker included') : null,
          ),
          h('span', { class: 'findgym-plan-price' }, money(p.price)),
        ),
      ),
    );
    const parts = [
      backTo(found.gym_name, () => goStep('overview')),
      ...stepHead(
        joinable ? 'Choose a plan' : 'Membership plans',
        joinable
          ? `Pay ${offer.join.payee_name} with any UPI app. Your membership starts once they confirm it.`
          : `${found.gym_name} takes payment at the front desk.`,
      ),
      list,
      errorLine(),
    ];
    if (lastRefusal === 'member_exists' && error) {
      parts.push(h('p', { class: 'portal-login-note' }, textLink('Link your membership instead', () => goStep('link'))));
    }
    if (!joinable) {
      if (offer.trial.available && !livePass()) parts.push(altButton('Book a free trial first', () => goStep('trial')));
      return parts;
    }
    if (!signedIn()) {
      parts.push(note('Join with your GymVym account, so the membership and its history stay yours.'), cta('Sign in to GymVym', signInToGymVym));
      return parts;
    }
    parts.push(
      cta(plan ? `Continue · ${money(plan.price)}` : 'Continue', () =>
        act(async () => {
          const res = await api.gyms.join(found.slug, planId);
          saveMemberSessionFor(found.slug, res.token, res.member);
          paySheet = { sheet: res.pay, token: res.token };
          relation = { ...relation, linked: { linked_at: new Date().toISOString() } };
          step = 'pay';
        }),
        { disabled: !plan },
      ),
    );
    return parts;
  }

  function paintPay() {
    const { sheet, token } = paySheet;
    const body = openPaySheet({
      sheet,
      inline: true,
      claim: (utr) => api.gyms.claimJoin(found.slug, token, sheet.id, utr),
    });
    return [
      ...stepHead('Pay for your membership'),
      h('div', { class: 'findgym-pay' }, body),
      note(`You’re now a member of ${found.gym_name} in the app. Track this payment under Profile → Invoices & payments there.`),
      altButton(`Open ${found.gym_name}`, () => enterGym()),
    ];
  }

  paint();

  // Back from signing in to GymVym on a gym's preview: that gym again.
  const returnTo = localStorage.getItem(RETURN_KEY);
  if (returnTo) {
    localStorage.removeItem(RETURN_KEY);
    if (signedIn()) api.directory.preview(returnTo).then(({ gym }) => showGym(gym)).catch(() => {});
  }

  return h(
    'div',
    // The gym photo is gym art: CoachBook's finder keeps the plain backdrop,
    // like an institute's own sign-in screen.
    { class: 'portal-login findgym' },
    h(
      'div',
      { class: 'portal-login-stage findgym-stage' },
      h(
        'div',
        { class: 'portal-login-brand' },
        h('img', {
          class: `findgym-brand${coachBookApp ? ' findgym-brand-coachbook' : ''}`,
          src: coachBookApp ? '/icons/coaching/icon-192.png' : '/images/brand/gymvym-icon.webp',
          alt: nativeAppName,
        }),
        h('h1', { class: 'portal-login-gymname' }, `Find your ${PLACE}`),
        h('p', { class: 'findgym-tagline' }, `Scan the QR at your ${PLACE}’s front desk, enter its code, or search by name.`),
      ),
      h('div', { class: 'portal-login-card-wrap' }, card),
    ),
  );
}
