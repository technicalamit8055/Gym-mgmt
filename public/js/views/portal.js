import {
  ApiError,
  api,
  clearMemberSessionFor,
  forgetGym,
  gymLocked,
  isNativeApp,
  memberSession,
  openGym,
  pathPrefix,
  pathSlug,
  personalSession,
  publicPageUrl,
  removeRecentGym,
  saveMemberSessionFor,
  usePersonalMode,
} from '../api.js';
import {
  addDays,
  append,
  buildForm,
  clear,
  closeModal,
  confirmDialog,
  currencyInfo,
  date,
  dayMonth,
  exerciseMedia,
  goBack,
  h,
  initials,
  money,
  openModal,
  pushBackLayer,
  removeBackLayer,
  renderIcon,
  statusBadge,
  svg,
  time,
  toast,
  today,
  verifiedTick,
} from '../ui.js';
import { artIcon } from '../artIcons.js';
import { toDisplayWeight, toKg, weightLabel, weightUnit } from '../bodyUnits.js';
import { cameraProblem, startBarcodeScan } from '../barcodeScanner.js';
import { GRADE_LABELS, entryQuality, foodQuality } from '../foodQuality.js';
import { coachStatus, openCoachSheet, openPlanGenerator, resetCoachThread } from '../coach.js';
import { askLiveWorkoutPermission, setLiveWorkoutHandler, syncLiveWorkout } from '../liveWorkout.js';
import {
  HEALTH_CONNECT,
  healthConnectStatus,
  healthConnectSupported,
  openHealthConnect,
  requestHealthConnectAccess,
  startHealthConnectSync,
  syncHealthConnect,
  writeToHealthConnect,
} from '../healthConnect.js';
import { clearMemberDeviceData, flushMemberSync, hasUnsyncedMemberState, memberLocal, memberSynced } from '../memberSync.js';
import { isRetryable, newWorkoutClientId, queueWorkout, queuedWorkouts, syncQueuedWorkouts } from '../workoutOutbox.js';
import { navBar } from '../navBar.js';
import { suggestNextSet } from '../nextSet.js';
import { openCropModal } from '../photo.js';
import { pinAfter, syncPins } from '../stickyHeader.js';
import { RADAR, openWorkoutShare, radarPath } from '../shareCards.js';
import { BODY_H, BODY_W, bodyFigure, musclesWorked } from '../bodyMap.js';
import { clearWidgets, refreshWidgets, setWidgetHandler } from '../widgets.js';
import { payWithRazorpay } from '../razorpayCheckout.js';
import { openMemberPayment, startMemberPayment } from '../upiPay.js';
import { resumeFinder } from './findGym.js';
import { coachingHeroArt, createOrdersNav, orderCard, orderClosed, pullStoreState, queueStoreIntent, renderLiveStore } from './portalStore.js';
import { machinePage, openMachineScanner } from './portalMachine.js';
import { celebrateCheckIn, consistencyCard, openConsistencySheet, startCheckinPulse } from './portalConsistency.js';
import { openDietSetup, openNutritionSettings } from './portalNutrition.js';
import { openWeighIn } from './portalWeighIn.js';
import { buildNutritionInsights } from './portalInsights.js';
import { celebrateRankUp, openRanksGuide, rankLine, rankMap, rankProgressBlock, ranksScreen } from './portalRanks.js';
import { canInstall, installPrimerDue, isIos, onInstallChange, promptInstall, snoozeInstallPrimer } from '../pwa.js';
import * as push from '../push.js';
import * as sound from '../sound.js';
// `isLibrary` here means "an education product": nearly every check in this
// file picks study-hall wording over gym wording (a student, not a member; no
// workout art), which is just as right for a CoachBook institute. The few
// places that differ for CoachBook test isCoaching() first.
import { getAppMode, isCoaching, isEducation as isLibrary, t, toggleAppMode } from '../vertical.js';
import { COACHING_PORTAL_TABS, coachingPortalTabs } from './portalCoaching.js';
import {
  historyList,
  linkRow,
  musclesCard,
  planCard,
  plansRail,
  progressCard,
  recordsRail,
  secondaryActions,
  weekCard,
  workoutHeader,
  workoutSection,
} from './portalWorkout.js';
import {
  EXERCISE_THUMBS,
  SPLIT_REGIONS,
  distanceLabel,
  durationLabel,
  logTypeOfSet,
  setsByExercise,
  workoutDetailBody,
  workoutTimeLabel,
} from '../workoutDetail.js';

/**
 * The member/student self-service app: a phone-first mini-app a member signs
 * into directly (see api.portal.* and requireMemberAuth on the server), not
 * the staff console. Tab switching is plain in-memory state, not the hash
 * router — a bottom tab bar behaves like a native app's, not like five more
 * routes — so the whole shell is one view that manages its own repaints.
 */


const gymDisplayName = (ctx) => ctx.context?.tenant?.gym_name || (isCoaching() ? 'CoachBook' : isLibrary() ? 'SeatBook' : 'GymBook');
/** A GymVym personal account with no gym (served at /g/personal): no desk,
 * no membership, no classes — only the member's own training and food. */
const isPersonalApp = (ctx) => Boolean(ctx.context?.tenant?.personal);
const GYMVYM_MARK = '/images/brand/gymvym-icon.webp';

/** The boot splash's gym illustration, copied while index.html still has it:
 * this module is imported statically, so it runs before app.js's
 * dismissSplash() takes the splash away. One drawing, kept in one place. */
const gymLoaderArt = document.querySelector('#splash .splash-art')?.cloneNode(true) ?? null;

/** A full-page wait inside the app: the splash's dumbbell-and-shaker scene for
 * a gym, plain text for a study hall (and anywhere the art couldn't be copied). */
function portalLoader() {
  if (isLibrary() || !gymLoaderArt) return h('div', { class: 'portal-loading' }, 'Loading…');
  return h(
    'div',
    { class: 'portal-loader', role: 'status', 'aria-label': 'Loading' },
    gymLoaderArt.cloneNode(true),
    h('p', { class: 'portal-loader-text' }, 'Getting things ready…'),
    h('div', { class: 'splash-beads', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
  );
}

/** Detaches the previous portal instance's push listener. A tapped
 * notification re-renders the portal via a hash change (#/portal/diet), and
 * the old instance's listener would otherwise keep repainting a detached bell. */
let detachPushListener = null;

/** The server's view of the active workout is best-effort: a dropped request
 * only costs the member a keep-alive nudge, never their session. */
const reportWorkoutStarted = (state) =>
  api.portal.notifications
    .workoutStarted({ workout_name: state.workout_name, started_at: state.started_at })
    .catch(() => { });
const reportWorkoutEnded = () => api.portal.notifications.workoutEnded().catch(() => { });

/** The server could not be reached: a rejected fetch, or the service worker's
 * JSON 503 stand-in for one (public/sw.js) — as isOfflineError in app.js. */
const isOfflineError = (err) =>
  err instanceof ApiError ? err.status === 503 : err instanceof TypeError || navigator.onLine === false;

/** The member's profile as it last loaded, so the app still opens with no
 * signal — a phone that closed the app mid-workout in a basement gym must be
 * able to get back to the logger. */
const offlineMe = memberLocal('portal.me');
/** Today's plan as the Workout tab last loaded it, so a workout can still be
 * started from it offline. */
const offlinePlan = memberLocal('portal.currentWorkout');

/** Category → how a notification looks in the notification center. */
const NOTIFICATION_STYLE = {
  water: { icon: 'droplet', tone: 'blue' },
  nutrition: { icon: 'utensils', tone: 'green' },
  workout: { icon: 'timer', tone: 'orange' },
  announcement: { icon: 'bell', tone: 'purple' },
  membership: { icon: 'crown', tone: 'orange' },
  test: { icon: 'checkCircle', tone: 'green' },
};

/** "5 min ago" for the notification center; a date once it is older than a day. */
function relativeTime(utc) {
  const then = Date.parse(`${String(utc).replace(' ', 'T')}Z`);
  const minutes = Math.round((Date.now() - then) / 60_000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return date(new Date(then).toISOString().slice(0, 10));
}

function dayLabel(iso) {
  const d = new Date(`${iso}T00:00:00`);
  return { weekday: d.toLocaleDateString(undefined, { weekday: 'short' }), day: d.getDate() };
}

function progressRing(pct, { size = 76, stroke = 7 } = {}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(1, pct));
  return h(
    'div',
    { class: 'portal-hero-ring-wrap' },
    svg(
      'svg',
      { viewBox: `0 0 ${size} ${size}`, width: size, height: size },
      svg('circle', { class: 'portal-ring-track', cx: size / 2, cy: size / 2, r, 'stroke-width': stroke, fill: 'none' }),
      svg('circle', {
        class: 'portal-ring-fill',
        cx: size / 2,
        cy: size / 2,
        r,
        'stroke-width': stroke,
        fill: 'none',
        'stroke-dasharray': c.toFixed(2),
        'stroke-dashoffset': (c * (1 - clamped)).toFixed(2),
        transform: `rotate(-90 ${size / 2} ${size / 2})`,
      }),
    ),
  );
}

/** `tone` (orange | purple | green | blue) tints the icon tile. */
function quickAction(icon, label, onclick, tone = 'orange') {
  return h(
    'button',
    { class: 'portal-quick-btn', type: 'button', onclick },
    h('div', { class: `portal-quick-icon tone-${tone}` }, artIcon(icon, { size: 40 })),
    h('span', {}, label),
  );
}

/** `tone` also switches on the little rising-bars flourish behind the number. */
function miniStat(icon, value, label, tone) {
  return h(
    'div',
    { class: `portal-mini-stat${tone ? ` tone-${tone}` : ''}` },
    h('div', { class: 'portal-mini-stat-icon' }, tone ? artIcon(icon, { size: 30 }) : renderIcon(icon, { size: 16 })),
    h('div', { class: 'portal-mini-stat-value' }, String(value ?? 0)),
    h('div', { class: 'portal-mini-stat-label' }, label),
    tone ? h('div', { class: 'portal-mini-stat-bars', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')) : null,
  );
}

/** A section title with its "View all →" link on the right; leave `linkLabel`
 * out for a title with no link. */
function sectionHead(title, linkLabel, onLink) {
  return h(
    'div',
    { class: 'portal-section-head' },
    h('h3', {}, title),
    linkLabel
      ? h('button', { class: 'portal-section-link', type: 'button', onclick: onLink }, linkLabel, renderIcon('arrowRight', { size: 14 }))
      : null,
  );
}

/* ------------------------------------------------- Workout tab artwork --- */

/** Exercises that have a thumbnail in /images/workout, keyed by lower-cased
 * name. Anything else gets a dumbbell tile rather than a broken image. */
const EXERCISE_BLURBS = {
  deadlift: 'Build overall back strength',
  'pull-up': 'Great for lats and upper back',
  'seated cable row': 'Focus on controlled movement',
  'face pull': 'Build rear delts & posture',
  'barbell curl': 'Focus on full range of motion',
  'hammer curl': 'Build thicker biceps',
};

const MUSCLE_BLURBS = {
  abdominals: 'Build a strong, stable core',
  abductors: 'Strengthen the outer hips',
  adductors: 'Strengthen the inner thighs',
  biceps: 'Build bigger biceps',
  calves: 'Build stronger calves',
  cardio: 'Boost conditioning and endurance',
  chest: 'Build chest size and strength',
  forearms: 'Build grip and forearm strength',
  full_body: 'Train your whole body',
  glutes: 'Build stronger glutes',
  hamstrings: 'Build the back of your legs',
  lats: 'Build a wider back',
  lower_back: 'Strengthen your lower back',
  neck: 'Strengthen your neck',
  quadriceps: 'Build leg strength and size',
  shoulders: 'Build strong, rounded shoulders',
  traps: 'Build bigger traps',
  triceps: 'Build bigger triceps',
  upper_back: 'Build a thicker upper back',
};

const muscleLabel = (group) => String(group ?? '').replace('_', ' ');
const capitalise = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** A plan as the member's routine endpoints take it — from the plan builder's
 * draft, or from a plan as the server sent it (the coach's swap). */
const routinePayload = (plan) => ({
  name: plan.name.trim(),
  description: String(plan.description ?? '').trim() || null,
  days: plan.days.map((day) => ({
    day_name: day.day_name.trim(),
    notes: day.notes,
    exercises: day.exercises.map((e) => ({
      exercise_name: e.exercise_name,
      muscle_group: e.muscle_group,
      target_sets: e.target_sets,
      target_reps: String(e.target_reps ?? '').trim() || '8-12',
      target_rpe: e.target_rpe ?? null,
      rest_seconds: e.rest_seconds,
      notes: e.notes,
    })),
  })),
});

/** The demo fields a session carries for an exercise, so the logger can show
 * them without another round trip (and still can offline). */
const demoFields = (exercise) => ({
  media_url: exercise.media_url ?? null,
  media_type: exercise.media_type ?? null,
  instructions: exercise.instructions ?? null,
  secondary_muscles: exercise.secondary_muscles ?? [],
  equipment: exercise.equipment ?? null,
});

/** The sheet a member opens from a routine row or the logger: the demo, what
 * it works, and how to do it. */
function openExerciseDemo(exercise) {
  openModal({ title: exercise.exercise_name ?? exercise.name, body: exerciseDemoBody(exercise) });
}

/** An exercise's demo at any size: the operator's upload, then the bundled
 * picture, or null when it has neither. */
function demoMedia(exercise, className) {
  const thumb = EXERCISE_THUMBS[String(exercise.exercise_name ?? exercise.name).trim().toLowerCase()];
  return (
    exerciseMedia(exercise, { className }) ??
    (thumb ? h('img', { class: className, src: `/images/workout/ex-${thumb}.png`, alt: '' }) : null)
  );
}

/** Hevy's big demo: tap it to watch full screen, and a clip gets a pause
 * button in the corner. Null when the exercise has no demo at all. */
function demoStage(exercise) {
  const media = demoMedia(exercise, 'portal-demo-media');
  if (!media) return null;
  const name = exercise.exercise_name ?? exercise.name;
  const isClip = media.tagName === 'VIDEO';

  const pause = isClip
    ? h('button', {
      class: 'portal-demo-pause',
      type: 'button',
      'aria-label': 'Pause demo',
      onclick: (event) => {
        event.stopPropagation();
        if (media.paused) media.play().catch(() => { });
        else media.pause();
      },
    })
    : null;
  const paintPause = () => {
    if (!pause) return;
    clear(pause).append(renderIcon(media.paused ? 'play' : 'pause', { size: 16 }));
    pause.setAttribute('aria-label', media.paused ? 'Play demo' : 'Pause demo');
  };
  if (isClip) {
    media.addEventListener('play', paintPause);
    media.addEventListener('pause', paintPause);
    paintPause();
  }

  return h(
    'div',
    {
      class: 'portal-demo-stage',
      role: 'button',
      tabindex: '0',
      'aria-label': `Watch ${name} full screen`,
      onclick: () => openDemoFullscreen(exercise),
      onkeydown: (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openDemoFullscreen(exercise);
        }
      },
    },
    media,
    h('span', { class: 'portal-demo-expand', 'aria-hidden': 'true' }, renderIcon('maximize', { size: 15 })),
    pause,
  );
}

/** The demo on a black screen of its own, sized to fit, over everything —
 * the sheet underneath stays open for when it closes. */
function openDemoFullscreen(exercise) {
  const media = demoMedia(exercise, 'portal-demo-full-media');
  if (!media) return;
  const name = exercise.exercise_name ?? exercise.name;
  const muscles = [exercise.muscle_group, ...(exercise.secondary_muscles ?? [])].filter(Boolean).map((m) => capitalise(muscleLabel(m)));

  let overlay;
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
    document.body.classList.remove('portal-demo-open');
  };
  function onKey(event) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  }
  overlay = h(
    'div',
    {
      class: 'portal-demo-full',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': `${name} demo`,
      onclick: (event) => {
        if (event.target === overlay) close();
      },
    },
    h('button', { class: 'portal-demo-full-close', type: 'button', onclick: close, 'aria-label': 'Close' }, renderIcon('close', { size: 22 })),
    media,
    h(
      'div',
      { class: 'portal-demo-full-caption' },
      h('strong', {}, name),
      muscles.length ? h('span', {}, `Primary: ${muscles[0]}${muscles.length > 1 ? ` · Secondary: ${muscles.slice(1).join(', ')}` : ''}`) : null,
    ),
  );
  document.body.append(overlay);
  document.body.classList.add('portal-demo-open');
  document.addEventListener('keydown', onKey, true);
  overlay.querySelector('.portal-demo-full-close').focus();
}

/** A YouTube search for the exercise's tutorials, e.g. "how to do deadlift
 * instruction". A plain link rather than window.open: in the Android app,
 * Capacitor hands any off-site link to the system, which opens the YouTube app
 * when it's installed and the browser when it isn't. */
function youtubeHowToLink(exercise) {
  const name = String(exercise.exercise_name ?? exercise.name ?? '').trim();
  if (!name) return null;
  const query = `how to do ${name.toLowerCase()} instruction`;
  return h(
    'a',
    {
      class: 'portal-yt-link',
      href: `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
      target: '_blank',
      rel: 'noopener noreferrer',
      'aria-label': `Watch how to do ${name} on YouTube`,
    },
    renderIcon('youtube', { size: 18 }),
    'YouTube',
  );
}

/** The demo, what it works and how to do it — the demo sheet's body, and the
 * "How to" tab of the progress sheet. */
function exerciseDemoBody(exercise) {
  const name = exercise.exercise_name ?? exercise.name;
  const blurb = exercise.instructions || EXERCISE_BLURBS[String(name).trim().toLowerCase()] || MUSCLE_BLURBS[exercise.muscle_group] || '';

  return h(
    'div',
    { class: 'portal-demo' },
    demoStage(exercise),
    h('div', { class: 'portal-demo-actions' }, youtubeHowToLink(exercise)),
    h(
      'div',
      { class: 'portal-demo-badges' },
      h('span', { class: 'portal-muscle-badge', 'data-m': exercise.muscle_group }, muscleLabel(exercise.muscle_group)),
      ...(exercise.secondary_muscles ?? []).map((m) => h('span', { class: 'portal-muscle-badge is-secondary' }, muscleLabel(m))),
      exercise.equipment ? h('span', { class: 'muted' }, muscleLabel(exercise.equipment)) : null,
    ),
    exercise.target_sets ? h('div', { class: 'portal-demo-target' }, `Target ${exercise.target_sets} × ${exercise.target_reps || '—'}`) : null,
    blurb ? h('p', { class: 'portal-demo-text' }, blurb) : null,
  );
}

/** The small demo on a logger card; opens the full sheet. The operator's
 * upload wins, then the bundled picture; with neither, a dumbbell tile keeps
 * every card's header the same shape. */
function exerciseThumbButton(exercise) {
  const bundled = EXERCISE_THUMBS[exercise.exercise_name.trim().toLowerCase()];
  const media =
    exerciseMedia(exercise, { className: 'portal-ex-thumb-media', still: true }) ??
    (bundled ? h('img', { class: 'portal-ex-thumb-media', src: `/images/workout/ex-${bundled}.png`, alt: '' }) : null);
  return h(
    'button',
    {
      class: `portal-ex-thumb${media ? '' : ' is-empty'}`,
      type: 'button',
      'aria-label': `${exercise.exercise_name} progress and how-to`,
      onclick: () => openExerciseDetail(exercise),
    },
    media ?? renderIcon('weight', { size: 22 }),
  );
}

/** "lower_back" → "Lower Back": how the picker names a muscle or a piece of kit. */
const titleCase = (value) =>
  String(value ?? '')
    .split('_')
    .map((word) => capitalise(word))
    .join(' ');

/** Hevy's muscle groups, for when the server's list (with the operator's
 * pictures) has not arrived — the server's MUSCLE_GROUPS, src/muscles.js. */
const MUSCLE_KEYS = [
  'abdominals', 'abductors', 'adductors', 'biceps', 'calves', 'cardio', 'chest', 'forearms', 'full_body', 'glutes',
  'hamstrings', 'lats', 'lower_back', 'neck', 'quadriceps', 'shoulders', 'traps', 'triceps', 'upper_back', 'other',
];
const EQUIPMENT_KEYS = ['barbell', 'dumbbell', 'cable', 'machine', 'smith_machine', 'kettlebell', 'plate', 'band', 'bodyweight', 'cardio', 'other'];

/** The drawn icon a muscle group falls back on until the operator uploads its picture. */
const MUSCLE_ICONS = {
  abdominals: 'muscleCore',
  abductors: 'muscleLeg',
  adductors: 'muscleLeg',
  biceps: 'bicep',
  calves: 'muscleLeg',
  cardio: 'heartPulse',
  chest: 'weight',
  forearms: 'muscleArm',
  full_body: 'activity',
  glutes: 'muscleLeg',
  hamstrings: 'muscleLeg',
  lats: 'muscleBack',
  lower_back: 'muscleBack',
  neck: 'muscleShoulders',
  quadriceps: 'muscleLeg',
  shoulders: 'muscleShoulders',
  traps: 'muscleBack',
  triceps: 'muscleArm',
  upper_back: 'muscleBack',
  other: 'more',
};

const EQUIPMENT_ICONS = {
  barbell: 'barbell',
  dumbbell: 'weight',
  cable: 'pullBar',
  machine: 'equipment',
  smith_machine: 'barbell',
  kettlebell: 'weight',
  plate: 'weight',
  band: 'activity',
  bodyweight: 'yoga',
  cardio: 'heartPulse',
  other: 'more',
};

/** Exercises the member made with the picker's Create button. Kept with the
 * member's own account, not the gym's library: a member's own variation is
 * theirs, not a row that every trainer then sees. */
const syncedCustomExercises = memberSynced('custom_exercises', 'portal.customExercises', {
  legacyKey: 'gymbook.portal.customExercises',
});
const customExercises = {
  read() {
    const list = syncedCustomExercises.read();
    return Array.isArray(list)
      ? list.filter((e) => e && typeof e.name === 'string' && typeof e.muscle_group === 'string')
      : [];
  },
  add(exercise) {
    const next = [exercise, ...this.read().filter((e) => e.name.toLowerCase() !== exercise.name.toLowerCase())].slice(0, 100);
    syncedCustomExercises.write(next);
  },
};

/** The exercises this member last added from the picker, newest first. */
const syncedRecentExercises = memberSynced('recent_exercises', 'portal.recentExercises', {
  legacyKey: 'gymbook.portal.recentExercises',
});
const recentExercises = {
  read() {
    const list = syncedRecentExercises.read();
    return Array.isArray(list) ? list.filter((name) => typeof name === 'string') : [];
  },
  add(name) {
    const next = [name, ...this.read().filter((n) => n.toLowerCase() !== name.toLowerCase())].slice(0, 10);
    syncedRecentExercises.write(next);
  },
};

/** A picker row's picture: the operator's demo, then the bundled one, then a
 * dumbbell tile so the list stays aligned. */
function pickerThumb(item) {
  const bundled = EXERCISE_THUMBS[item.name.trim().toLowerCase()];
  return (
    exerciseMedia(item, { className: 'portal-pick-thumb', still: true }) ??
    (bundled
      ? h('img', { class: 'portal-pick-thumb', src: `/images/workout/ex-${bundled}.png`, alt: '', loading: 'lazy' })
      : h('span', { class: 'portal-pick-thumb is-empty' }, renderIcon('weight', { size: 22 })))
  );
}

/** A Hevy-style action sheet: a column of full-width rows, each closing the
 * sheet before it runs so a follow-up dialog opens on a clean stack. A row's
 * optional `hint` sits muted at its right edge. */
function actionSheet(title, actions) {
  openModal({
    title,
    className: 'portal-action-modal',
    body: h(
      'div',
      { class: 'portal-action-sheet' },
      ...actions.filter(Boolean).map((action) =>
        h(
          'button',
          {
            class: `portal-action-row${action.danger ? ' danger' : ''}`,
            type: 'button',
            disabled: action.disabled,
            onclick: () => {
              closeModal();
              action.onClick();
            },
          },
          renderIcon(action.icon, { size: 18 }),
          h('span', {}, action.label),
          action.hint ? h('small', { class: 'portal-action-hint' }, action.hint) : null,
        ),
      ),
    ),
  });
}

/** What each set type means — the ? on its row in the Select Set Type sheet. */
const SET_TYPE_HELP = {
  warmup: 'A lighter set to get your muscles and joints ready. It isn’t numbered and doesn’t count towards your records.',
  normal: 'A regular working set at your training weight. These are numbered 1, 2, 3… and make up your records.',
  failure: 'A set taken until you can’t do another rep with good form.',
  drop: 'Straight after a set, drop the weight and keep going with little or no rest.',
};

/**
 * Hevy's Select Set Type sheet, opened from a set's number badge: Warm Up,
 * Normal, Failure and Drop, each with a ? that explains it, then Remove Set.
 * `number` is what the set shows as a normal set; `onRemove` is left out where
 * the set can't go (an exercise keeps its last set).
 */
function openSetTypeSheet({ current, number, onPick, onRemove }) {
  const options = [
    ['warmup', 'W', 'Warm Up Set'],
    ['normal', String(number), 'Normal Set'],
    ['failure', 'F', 'Failure Set'],
    ['drop', 'D', 'Drop Set'],
  ];
  const pick = (run) => {
    closeModal();
    run();
  };

  const row = ([key, badge, label]) => {
    const help = h('p', { class: 'portal-settype-help', hidden: true }, SET_TYPE_HELP[key]);
    return h(
      'div',
      { class: `portal-settype-item${key === current ? ' active' : ''}` },
      h(
        'div',
        { class: 'portal-settype-line' },
        h(
          'button',
          { class: 'portal-settype-row', type: 'button', 'aria-pressed': String(key === current), onclick: () => pick(() => onPick(key)) },
          h('span', { class: `portal-settype-badge t-${key}` }, badge),
          h('span', {}, label),
        ),
        h(
          'button',
          {
            class: 'portal-settype-q',
            type: 'button',
            'aria-label': `What is a ${label.toLowerCase()}?`,
            'aria-expanded': 'false',
            onclick: (event) => {
              help.hidden = !help.hidden;
              event.currentTarget.setAttribute('aria-expanded', String(!help.hidden));
            },
          },
          '?',
        ),
      ),
      help,
    );
  };

  openModal({
    title: 'Select Set Type',
    className: 'portal-settype-modal',
    body: h(
      'div',
      { class: 'portal-settype-list' },
      ...options.map(row),
      h(
        'div',
        { class: 'portal-settype-item' },
        h(
          'button',
          {
            class: 'portal-settype-row is-remove',
            type: 'button',
            disabled: !onRemove,
            title: onRemove ? null : 'An exercise keeps at least one set',
            onclick: () => pick(onRemove),
          },
          h('span', { class: 'portal-settype-badge' }, renderIcon('close', { size: 20, stroke: 2 })),
          h('span', {}, 'Remove Set'),
        ),
      ),
    ),
  });
}

/** An exercise's small picture on the Workout tab: the operator's demo, then
 * the bundled one, then the muscle it works. */
function exerciseThumb(exercise) {
  const thumb = EXERCISE_THUMBS[exercise.exercise_name.trim().toLowerCase()];
  const src = thumb ? `/images/workout/ex-${thumb}.png` : muscleArtUrl(exercise.muscle_group);
  return (
    exerciseMedia(exercise, { still: true }) ??
    (src ? h('img', { src, alt: '', loading: 'lazy', decoding: 'async' }) : renderIcon('weight', { size: 22 }))
  );
}

/** One exercise of a shared plan's day: thumbnail, muscle badge, name and what
 * to aim for, the sets × reps pill and a chevron. */
function routineExerciseRow(exercise) {
  const name = exercise.exercise_name;
  const thumb = EXERCISE_THUMBS[name.trim().toLowerCase()];
  const blurb = exercise.notes || EXERCISE_BLURBS[name.trim().toLowerCase()] || MUSCLE_BLURBS[exercise.muscle_group] || '';
  return h(
    'button',
    { class: 'portal-routine-row', type: 'button', onclick: () => openExerciseDemo(exercise) },
    // The operator's demo wins; the bundled picture covers an exercise that has none yet.
    exerciseMedia(exercise, { className: 'portal-routine-thumb', still: true }) ??
    (thumb
      ? h('img', { class: 'portal-routine-thumb', src: `/images/workout/ex-${thumb}.png`, alt: '', width: 88, height: 44, loading: 'lazy' })
      : h('span', { class: 'portal-routine-thumb is-empty' }, renderIcon('weight', { size: 20 }))),
    h(
      'div',
      { class: 'portal-routine-body' },
      h('span', { class: 'portal-muscle-badge', 'data-m': exercise.muscle_group }, muscleLabel(exercise.muscle_group)),
      h('div', { class: 'portal-routine-main' }, h('div', { class: 'portal-routine-ex-name' }, name), blurb ? h('div', { class: 'portal-routine-ex-sub' }, blurb) : null),
      h('span', { class: 'portal-routine-pill' }, `${exercise.target_sets} × ${exercise.target_reps}`),
      h('span', { class: 'portal-routine-go' }, renderIcon('chevronRight', { size: 15 })),
    ),
  );
}

/**
 * Hevy's sheet header: a text button either side of a centred title. Used by
 * the Add Exercise screen and the Create Exercise form, which hide the
 * modal's own head.
 */
function pickerBar(title, { left, right }) {
  return h(
    'div',
    { class: 'portal-pick-bar' },
    h('button', { class: 'portal-pick-bar-btn', type: 'button', onclick: left.onClick }, left.label),
    h('h2', { class: 'portal-pick-bar-title' }, title),
    right
      ? h('button', { class: 'portal-pick-bar-btn strong', type: 'button', onclick: right.onClick }, right.label)
      : h('span', { class: 'portal-pick-bar-btn' }),
  );
}

/** A filter option's round picture: the operator's upload, else a drawn icon. */
function optionArt(option) {
  return h(
    'span',
    { class: `portal-filter-art${option.media_url ? '' : ' is-icon'}` },
    option.media_url ? h('img', { src: option.media_url, alt: '', loading: 'lazy', decoding: 'async' }) : renderIcon(option.icon, { size: 22 }),
  );
}

/**
 * The "Muscle Group" / "Equipment" sheet over the picker: an "All" row, then
 * one row per option with its round picture, and a tick on the current one.
 * Picking closes only this sheet.
 */
function openFilterSheet({ title, allLabel, options, current, onPick }) {
  const row = (option) =>
    h(
      'button',
      {
        class: `portal-filter-row${option.key === current ? ' active' : ''}`,
        type: 'button',
        'aria-pressed': String(option.key === current),
        onclick: () => {
          closeModal();
          onPick(option.key);
        },
      },
      optionArt(option),
      h('span', { class: 'portal-filter-label' }, option.label),
      option.key === current ? h('span', { class: 'portal-filter-tick' }, renderIcon('check', { size: 20, stroke: 2.4 })) : null,
    );

  openModal({
    title,
    className: 'portal-filter-modal',
    body: h(
      'div',
      { class: 'portal-filter-list' },
      row({ key: '', label: allLabel, icon: 'layoutGrid' }),
      ...options.map(row),
    ),
  });
}

/* The muscle grid's sections, in the order they're shown. Anything the
 * server adds later and isn't listed lands in "Other". */
const MUSCLE_SECTIONS = [
  ['Upper Body', ['abdominals', 'biceps', 'chest', 'forearms', 'lats', 'lower_back', 'neck', 'shoulders', 'traps', 'triceps', 'upper_back']],
  ['Lower Body', ['abductors', 'adductors', 'calves', 'glutes', 'hamstrings', 'quadriceps']],
];

/** The bundled body-map picture for a muscle, used until the gym uploads its own. */
const muscleArtUrl = (key) => (MUSCLE_KEYS.includes(key) ? `/images/muscles/${key}.webp` : null);

/**
 * The exercise library's "Muscle Group" sheet: a two-column grid of picture
 * cards under Upper Body / Lower Body / Other, several picked at once. The
 * footer clears them or applies them, its button counting the exercises the
 * pick would show before the member commits.
 */
function openMuscleGridSheet({ options, current, countFor, onApply }) {
  const picked = new Set(current);
  const cards = new Map();
  const showButton = h('button', { class: 'portal-mgrid-show', type: 'button' });
  const clearButton = h('button', { class: 'portal-mgrid-clear', type: 'button' }, 'Clear Filters');

  const paint = () => {
    for (const [key, card] of cards) {
      const on = picked.has(key);
      card.classList.toggle('active', on);
      card.setAttribute('aria-pressed', String(on));
    }
    const n = countFor(picked);
    showButton.textContent = `Show ${n} result${n === 1 ? '' : 's'}`;
    clearButton.disabled = picked.size === 0;
  };

  const card = (option) => {
    const src = option.media_url || muscleArtUrl(option.key);
    const button = h(
      'button',
      {
        class: 'portal-mgrid-card',
        type: 'button',
        onclick: () => {
          sound.tapHaptic?.();
          if (picked.has(option.key)) picked.delete(option.key);
          else picked.add(option.key);
          paint();
        },
      },
      h(
        'span',
        { class: `portal-mgrid-art${src ? '' : ' is-icon'}` },
        src ? h('img', { src, alt: '', loading: 'lazy', decoding: 'async' }) : renderIcon(option.icon, { size: 22 }),
      ),
      h('span', { class: 'portal-mgrid-label' }, option.label),
    );
    cards.set(option.key, button);
    return button;
  };

  const listed = new Set(MUSCLE_SECTIONS.flatMap(([, keys]) => keys));
  const byKey = new Map(options.map((o) => [o.key, o]));
  const sections = [
    ...MUSCLE_SECTIONS.map(([label, keys]) => [label, keys.map((k) => byKey.get(k)).filter(Boolean)]),
    ['Other', options.filter((o) => !listed.has(o.key))],
  ].filter(([, items]) => items.length);

  clearButton.addEventListener('click', () => {
    picked.clear();
    paint();
  });
  showButton.addEventListener('click', () => {
    closeModal();
    onApply(picked);
  });

  openModal({
    title: 'Muscle Group',
    className: 'portal-filter-modal portal-mgrid-modal',
    body: h(
      'div',
      { class: 'portal-mgrid' },
      ...sections.flatMap(([label, items]) => [
        h('h3', { class: 'portal-mgrid-caption' }, label),
        h('div', { class: 'portal-mgrid-grid' }, ...items.map(card)),
      ]),
    ),
    footer: h('div', { class: 'portal-mgrid-foot' }, clearButton, showButton),
  });
  paint();
}

/**
 * Hevy's Create Exercise form: a name, the equipment and the primary muscle,
 * each of the last two picked from the same sheets the filters use.
 */
function openCreateExercise({ name = '', muscles, equipment, onCreate }) {
  const state = { equipment: 'other', muscle: '' };
  const nameInput = h('input', {
    class: 'portal-create-name',
    type: 'text',
    maxlength: 120,
    value: name,
    placeholder: 'Exercise name',
    'aria-label': 'Exercise name',
  });
  const muscleValue = h('span', { class: 'portal-create-value' });
  const equipmentValue = h('span', { class: 'portal-create-value' });

  const paint = () => {
    muscleValue.textContent = state.muscle ? titleCase(state.muscle) : 'Select';
    muscleValue.classList.toggle('is-placeholder', !state.muscle);
    equipmentValue.textContent = titleCase(state.equipment);
  };

  const field = (label, value, onClick) =>
    h(
      'button',
      { class: 'portal-create-field', type: 'button', onclick: onClick },
      h('span', { class: 'portal-create-label' }, label),
      value,
      renderIcon('chevronRight', { size: 18 }),
    );

  function save() {
    const exerciseName = nameInput.value.trim().replace(/\s+/g, ' ');
    if (exerciseName.length < 2) return toast('Give the exercise a name', 'error');
    if (!state.muscle) return toast('Choose the primary muscle group', 'error');
    closeModal();
    onCreate({ name: exerciseName, muscle_group: state.muscle, equipment: state.equipment });
  }

  openModal({
    title: 'Create Exercise',
    className: 'portal-pick-modal portal-hevy-modal portal-create-modal',
    body: h(
      'div',
      { class: 'portal-create-sheet' },
      pickerBar('Create Exercise', { left: { label: 'Cancel', onClick: closeModal }, right: { label: 'Save', onClick: save } }),
      nameInput,
      h(
        'div',
        { class: 'portal-create-fields' },
        field('Equipment', equipmentValue, () =>
          openFilterSheet({
            title: 'Equipment',
            allLabel: 'None',
            options: equipment,
            current: state.equipment === 'other' ? '' : state.equipment,
            onPick: (key) => {
              state.equipment = key || 'other';
              paint();
            },
          }),
        ),
        field('Primary Muscle Group', muscleValue, () =>
          openFilterSheet({
            title: 'Muscle Group',
            allLabel: 'Select',
            options: muscles,
            current: state.muscle,
            onPick: (key) => {
              state.muscle = key;
              paint();
            },
          }),
        ),
      ),
      h('p', { class: 'portal-create-note' }, 'Saved on this phone, so it shows up in your exercise list next time too.'),
    ),
  });
  paint();
}

/**
 * The Add Exercise screen, laid out like Hevy's: Cancel · title · Create, a
 * search box, "All Equipment" and "All Muscles" filters that open picture
 * sheets, then Recent Exercises above the full list. Rows toggle in and out
 * of a multi-select; `onAdd` gets the picked library rows in the order they
 * were tapped — the live logger turns them into set tables, the plan builder
 * into targets.
 */
function openExercisePicker(onAdd, { title = 'Add Exercise' } = {}) {
  let library = null;
  let query = '';
  // muscle is a set: the grid sheet picks several at once.
  const filter = { muscle: new Set(), equipment: '' };
  let muscles = MUSCLE_KEYS.map((key) => ({ key, label: titleCase(key), media_url: null }));
  let equipment = EQUIPMENT_KEYS;
  // Hevy-style multi-select: rows toggle in and out, and they are added in
  // the order they were picked. A Map keeps that order and dedupes by name.
  const selected = new Map();
  const list = h('div', { class: 'portal-pick-list' }, h('div', { class: 'portal-loading' }, 'Loading…'));
  const addButton = h('button', { class: 'portal-pick-submit', type: 'button', onclick: addSelected });
  const footer = h('div', { class: 'portal-pick-footer hidden' }, addButton);

  const muscleOptions = () => muscles.map((m) => ({ ...m, icon: MUSCLE_ICONS[m.key] ?? 'weight' }));
  const equipmentOptions = () => equipment.map((key) => ({ key, label: titleCase(key), icon: EQUIPMENT_ICONS[key] ?? 'weight' }));
  const muscleName = (key) => muscles.find((m) => m.key === key)?.label ?? titleCase(key);

  function addSelected() {
    const picked = [...selected.values()];
    // Newest first in the recents, so add in reverse to keep the first pick on top.
    for (const item of [...picked].reverse()) recentExercises.add(item.name);
    closeModal();
    onAdd(picked);
  }

  function paintFooter() {
    const count = selected.size;
    footer.classList.toggle('hidden', count === 0);
    addButton.textContent = `Add ${count} exercise${count === 1 ? '' : 's'}`;
  }

  const keyOf = (item) => item.name.toLowerCase();

  // Each row is built once and reused across searches, filters and taps, so
  // its thumbnail isn't fetched and decoded again on every keystroke. Keyed
  // by section too: an exercise can sit in Recent and the full list at once.
  const rows = new Map();
  function rowFor(item, section) {
    const id = `${section}:${keyOf(item)}`;
    let row = rows.get(id);
    if (!row) rows.set(id, (row = pickRow(item)));
    paintRow(row, selected.has(keyOf(item)));
    return row;
  }
  function paintRow(row, isOn) {
    row.classList.toggle('selected', isOn);
    row.querySelector('.portal-pick-main').setAttribute('aria-pressed', String(isOn));
  }

  function toggle(item) {
    const key = keyOf(item);
    if (selected.has(key)) selected.delete(key);
    else selected.set(key, item);
    for (const section of ['recent', 'all']) {
      const row = rows.get(`${section}:${key}`);
      if (row) paintRow(row, selected.has(key));
    }
    paintFooter();
  }

  function pickRow(item) {
    return h(
      'div',
      { class: 'portal-pick-row' },
      h(
        'button',
        {
          class: 'portal-pick-thumb-btn',
          type: 'button',
          'aria-label': `${item.name} progress and how-to`,
          onclick: () => openExerciseDetail(item),
        },
        pickerThumb(item),
      ),
      h(
        'button',
        { class: 'portal-pick-main', type: 'button', 'aria-pressed': 'false', onclick: () => toggle(item) },
        h(
          'span',
          { class: 'portal-pick-text' },
          h('span', { class: 'portal-pick-name' }, item.name),
          h('span', { class: 'portal-pick-sub' }, muscleName(item.muscle_group)),
        ),
      ),
      h(
        'button',
        {
          class: 'portal-pick-stats',
          type: 'button',
          title: 'See progress',
          'aria-label': `${item.name} progress`,
          onclick: () => openExerciseDetail(item),
        },
        renderIcon('trendUp', { size: 18, stroke: 2.2 }),
      ),
    );
  }

  const matchesFilters = (e) =>
    (!filter.muscle.size || filter.muscle.has(e.muscle_group)) && (!filter.equipment || e.equipment === filter.equipment);

  function paintList() {
    if (!library) return;
    const needle = query.trim().toLowerCase();
    const matches = library
      .filter(matchesFilters)
      .filter((e) => !needle || `${e.name} ${muscleName(e.muscle_group)} ${titleCase(e.equipment ?? '')}`.toLowerCase().includes(needle))
      .sort((a, b) => a.name.localeCompare(b.name));

    clear(list);
    // Recents sit above the full list only while browsing: once the member
    // is typing, the one list of matches is the answer.
    const byName = new Map(library.map((e) => [e.name.toLowerCase(), e]));
    const recents = needle
      ? []
      : recentExercises
        .read()
        .map((name) => byName.get(name.toLowerCase()))
        .filter((e) => e && matchesFilters(e));
    if (recents.length) {
      list.append(
        h('h3', { class: 'portal-pick-caption' }, 'Recent Exercises'),
        h('div', { class: 'portal-pick-group' }, ...recents.map((item) => rowFor(item, 'recent'))),
      );
    }

    const heading = needle
      ? 'Results'
      : filter.muscle.size === 1
        ? `${muscleName([...filter.muscle][0])} Exercises`
        : filter.muscle.size
          ? 'Filtered Exercises'
          : 'All Exercises';
    list.append(h('h3', { class: 'portal-pick-caption' }, heading));
    if (!matches.length) {
      list.append(
        h(
          'div',
          { class: 'portal-pick-none' },
          h('p', {}, 'No exercise matches that.'),
          h('button', { class: 'portal-pick-none-btn', type: 'button', onclick: openCreate }, renderIcon('plus', { size: 16, stroke: 2.4 }), `Create "${query.trim() || 'a custom exercise'}"`),
        ),
      );
      return;
    }
    list.append(h('div', { class: 'portal-pick-group' }, ...matches.slice(0, 150).map((item) => rowFor(item, 'all'))));
  }

  /* The two filter buttons, which read their current choice like Hevy's do. */
  const muscleButton = h('button', { class: 'portal-pick-filter', type: 'button', onclick: () => pickFilter('muscle') });
  const equipmentButton = h('button', { class: 'portal-pick-filter', type: 'button', onclick: () => pickFilter('equipment') });
  function paintFilters() {
    equipmentButton.textContent = filter.equipment ? titleCase(filter.equipment) : 'All Equipment';
    equipmentButton.classList.toggle('active', Boolean(filter.equipment));
    const muscleCount = filter.muscle.size;
    muscleButton.textContent =
      muscleCount === 1 ? muscleName([...filter.muscle][0]) : muscleCount ? `${muscleCount} Muscles` : 'All Muscles';
    muscleButton.classList.toggle('active', muscleCount > 0);
  }
  function pickFilter(kind) {
    const isMuscle = kind === 'muscle';
    if (isMuscle) {
      // The count ignores the search box, like the list under it does once cleared.
      const equipmentOk = (e) => !filter.equipment || e.equipment === filter.equipment;
      openMuscleGridSheet({
        options: muscleOptions(),
        current: filter.muscle,
        countFor: (picked) => (library ?? []).filter((e) => equipmentOk(e) && (!picked.size || picked.has(e.muscle_group))).length,
        onApply: (picked) => {
          filter.muscle = new Set(picked);
          paintFilters();
          paintList();
        },
      });
      return;
    }
    openFilterSheet({
      title: isMuscle ? 'Muscle Group' : 'Equipment',
      allLabel: isMuscle ? 'All Muscles' : 'All Equipment',
      options: isMuscle ? muscleOptions() : equipmentOptions(),
      current: filter[kind],
      onPick: (key) => {
        filter[kind] = key;
        paintFilters();
        paintList();
      },
    });
  }
  paintFilters();

  function openCreate() {
    openCreateExercise({
      name: query.trim(),
      muscles: muscleOptions(),
      equipment: equipmentOptions(),
      onCreate: (made) => {
        // A name the library already has is that exercise, not a copy of it.
        const existing = library?.find((e) => e.name.toLowerCase() === made.name.toLowerCase());
        const item = existing ?? { ...made, source: 'member', previous: null, media_url: null, media_type: null };
        if (!existing) {
          customExercises.add(made);
          library = [...(library ?? []), item];
        }
        if (!selected.has(keyOf(item))) selected.set(keyOf(item), item);
        paintList();
        paintFooter();
        toast(existing ? `${item.name} is already in the list — selected it` : `${item.name} created`);
      },
    });
  }

  const search = h(
    'label',
    { class: 'portal-pick-search' },
    renderIcon('search', { size: 20 }),
    h('input', {
      type: 'search',
      placeholder: 'Search exercise',
      'aria-label': 'Search exercise',
      oninput: (event) => {
        query = event.target.value;
        // One repaint per pause in typing, not per letter.
        clearTimeout(searchTimer);
        searchTimer = setTimeout(paintList, 90);
      },
    }),
  );
  let searchTimer = 0;

  openModal({
    title,
    className: 'portal-pick-modal portal-hevy-modal portal-pick-screen',
    body: h(
      'div',
      { class: 'portal-pick-sheet' },
      h(
        'div',
        { class: 'portal-pick-top' },
        pickerBar(title, { left: { label: 'Cancel', onClick: closeModal }, right: { label: 'Create', onClick: openCreate } }),
        search,
        h('div', { class: 'portal-pick-filters' }, equipmentButton, muscleButton),
      ),
      list,
      footer,
    ),
  });
  // openModal focuses the first input; browsing is the common case, so the
  // keyboard stays down until the member taps the search box.
  search.querySelector('input').blur();

  function useLibrary(res) {
    if (res.muscle_groups?.length) muscles = res.muscle_groups;
    if (res.equipment?.length) equipment = res.equipment;
    // The member's own creations, minus any the library has since gained.
    const names = new Set(res.items.map((e) => e.name.toLowerCase()));
    const mine = customExercises
      .read()
      .filter((e) => !names.has(e.name.toLowerCase()))
      .map((e) => ({ ...e, source: 'member', previous: null, media_url: null, media_type: null }));
    library = [...res.items, ...mine];
    // Rows hold their library item for the detail sheet, so fresh data means fresh rows.
    rows.clear();
    paintFilters();
    paintList();
  }

  // The last list paints at once; the fetch then refreshes it in place, and
  // only repaints when something (say a new "previous" set) has changed.
  const token = memberSession.token;
  const cached = exerciseLibraryCache?.token === token ? exerciseLibraryCache : null;
  if (cached) useLibrary(cached.res);
  api.portal
    .exercises()
    .then((res) => {
      const body = JSON.stringify(res);
      exerciseLibraryCache = { token, res, body };
      if (body !== cached?.body) useLibrary(res);
    })
    .catch((err) => {
      if (!cached) clear(list).append(h('div', { class: 'portal-empty' }, err.message || 'Could not load exercises'));
    });
}

/** The member's exercise library from the last picker open, so the next one paints without waiting. */
let exerciseLibraryCache = null;


/**
 * One row of a Profile card: a tinted icon tile, a title over a muted line,
 * then whatever sits on the right — a value, a switch, a segmented control.
 * `onclick` turns the whole row into a button with a chevron; `tone` is one of
 * the .tone-* classes (orange | purple | blue | green | rose).
 */
function profileRow({ icon, tone, title, sub, value, control, onclick, className = '' }) {
  const parts = [
    h('span', { class: 'portal-prof-ico' }, artIcon(icon, { size: 32 })),
    h('span', { class: 'portal-prof-text' }, h('strong', {}, title), sub ? h('small', {}, sub) : null),
    value != null ? h('span', { class: 'portal-prof-value' }, value) : null,
    control || null,
    onclick ? h('span', { class: 'portal-prof-chev' }, renderIcon('chevronRight', { size: 18 })) : null,
  ];
  const cls = `portal-prof-row tone-${tone}${className ? ` ${className}` : ''}`;
  return onclick ? h('button', { class: cls, type: 'button', onclick }, ...parts) : h('div', { class: cls }, ...parts);
}

function settingsSwitch(checked, label, onToggle) {
  return h(
    'button',
    {
      class: `portal-switch${checked ? ' on' : ''}`,
      type: 'button',
      role: 'switch',
      'aria-checked': String(checked),
      'aria-label': label,
      onclick: onToggle,
    },
    h('span', { class: 'portal-switch-thumb' }),
  );
}

function volumeSegmented(current, onPick) {
  return h(
    'div',
    { class: 'portal-segmented' },
    ...Object.entries(sound.VOLUME_PRESETS).map(([key, value]) =>
      h(
        'button',
        {
          class: `portal-segment${Math.abs(current - value) < 0.001 ? ' active' : ''}`,
          type: 'button',
          onclick: () => onPick(value),
        },
        key[0].toUpperCase() + key.slice(1),
      ),
    ),
  );
}

function seatCard(s) {
  return h(
    'div',
    { class: 'portal-seat-card' },
    h('div', { class: 'portal-seat-code' }, s.seat_code),
    h(
      'div',
      { class: 'portal-seat-meta' },
      h('div', {}, [s.zone_name, s.row_label ? `Row ${s.row_label}` : null].filter(Boolean).join(' · ') || 'Unzoned'),
      h('div', { class: 'muted' }, `${s.session_name} · ${time(s.start_time)} – ${time(s.end_time)}`),
    ),
    h('div', { class: 'portal-seat-until' }, `Until ${date(s.end_date)}`),
  );
}

function classCard(c, { onBook, onCancel } = {}) {
  const full = c.seats_left <= 0 && !c.my_booking_id;
  return h(
    'div',
    { class: 'portal-class-card' },
    h('div', { class: 'portal-class-time' }, time(c.start_time)),
    h(
      'div',
      { class: 'portal-class-meta' },
      h('div', { class: 'portal-class-name' }, c.name),
      h('div', { class: 'muted' }, [c.trainer_name, c.room].filter(Boolean).join(' · ') || `${c.duration_min} min`),
      h('div', { class: `portal-class-capacity${full ? ' full' : ''}` }, full ? 'Full' : `${c.seats_left} spots left`),
    ),
    onBook
      ? c.my_booking_id
        ? h('button', { class: 'btn sm danger', type: 'button', onclick: () => onCancel(c) }, 'Cancel')
        : h('button', { class: 'btn sm primary', type: 'button', disabled: full, onclick: () => onBook(c) }, 'Book')
      : c.my_booking_id
        ? h('span', { class: 'badge green' }, 'Booked')
        : null,
  );
}

/** A class's look on the Schedule tab, picked from its name — the first
 * matching keyword wins. Anything unmatched cycles the tones by position so a
 * day of unknown classes still reads as a coloured list, not five of the same. */
const CLASS_KINDS = [
  { match: /yoga|stretch|meditat|mobility/i, icon: 'yoga', tone: 'orange' },
  { match: /strength|weight|lift|power|muscle|pump/i, icon: 'barbell', tone: 'blue' },
  { match: /hiit|blast|boot ?camp|circuit|tabata|crossfit|cardio|spin|cycl/i, icon: 'zap', tone: 'red' },
  { match: /zumba|dance|aerobic|bhangra/i, icon: 'music', tone: 'purple' },
  { match: /abs|core|pilates|posture/i, icon: 'bicep', tone: 'green' },
];
const FALLBACK_KINDS = [
  { icon: 'weight', tone: 'orange' },
  { icon: 'barbell', tone: 'blue' },
  { icon: 'zap', tone: 'red' },
  { icon: 'music', tone: 'purple' },
  { icon: 'bicep', tone: 'green' },
];
const classKind = (name, index) => CLASS_KINDS.find((k) => k.match.test(name || '')) || FALLBACK_KINDS[index % FALLBACK_KINDS.length];

/** A seat count is "running low" at five or under, or a quarter of the room. */
const spotsLow = (c) => c.seats_left <= Math.max(5, Math.floor(c.capacity / 4));

/** The Schedule tab's card: a tinted time block on the left, then the class
 * and its trainer, with the spots pill and the Book button down the right. */
function scheduleCard(c, index, { onBook, onCancel }) {
  const kind = classKind(c.name, index);
  const [hh = '0', mm = '00'] = String(c.start_time || '').split(':');
  const hour = Number(hh);
  const clock = `${String(hour % 12 || 12).padStart(2, '0')}:${mm.padStart(2, '0')}`;
  const booked = Boolean(c.my_booking_id);
  const full = c.seats_left <= 0 && !booked;
  const ended = c.class_date < today();
  const trainer = String(c.trainer_name || '').trim() || 'Gym staff';

  let action;
  if (booked) {
    action = h(
      'button',
      { class: 'portal-sched-btn is-booked', type: 'button', disabled: ended, onclick: () => onCancel(c) },
      renderIcon('check', { size: 15, stroke: 2.6 }),
      'Booked',
    );
  } else if (ended || full) {
    action = h('button', { class: 'portal-sched-btn', type: 'button', disabled: true }, ended ? 'Ended' : 'Full');
  } else {
    action = h(
      'button',
      { class: 'portal-sched-btn', type: 'button', onclick: () => onBook(c) },
      'Book',
      renderIcon('arrowRight', { size: 16, stroke: 2.4 }),
    );
  }

  return h(
    'article',
    { class: `portal-sched-card tone-${kind.tone}` },
    h(
      'div',
      { class: 'portal-sched-time' },
      h('strong', {}, clock),
      h('strong', {}, hour < 12 ? 'AM' : 'PM'),
      h('span', {}, `${c.duration_min} min`),
    ),
    h(
      'div',
      { class: 'portal-sched-body' },
      h('div', { class: 'portal-sched-icon' }, artIcon(kind.icon, { size: 30 })),
      h(
        'div',
        { class: 'portal-sched-info' },
        h('div', { class: 'portal-sched-name' }, c.name),
        c.description ? h('div', { class: 'portal-sched-desc' }, c.description) : null,
      ),
      h(
        'div',
        { class: `portal-sched-spots${full || spotsLow(c) ? ' is-low' : ''}` },
        renderIcon('users', { size: 14 }),
        full ? 'Full' : `${Math.max(0, c.seats_left)} spot${c.seats_left === 1 ? '' : 's'} left`,
      ),
      h('div', { class: 'portal-sched-avatar' }, initials(...trainer.split(/\s+/))),
      h(
        'div',
        { class: 'portal-sched-trainer' },
        h('div', {}, trainer),
        h('span', {}, c.room || 'Trainer'),
      ),
      action,
    ),
  );
}

/**
 * The illustrations on the Invoices & Payments tab, from /images/billing.
 * Decorative and optional: a missing file removes its own <img>, so the
 * layout never shows a broken-image box while the artwork is not in yet.
 */
const payArt = (name, className) =>
  h('img', {
    class: className,
    src: `/images/billing/${name}.png`,
    alt: '',
    decoding: 'async',
    onerror: (event) => event.currentTarget.remove(),
  });

/** Renewal tiles take these in turn — orange, blue, green — like the mockup. */
const RENEWAL_LOOKS = [
  { tone: 'orange', icon: 'barbell', art: 'plan-monthly' },
  { tone: 'blue', icon: 'calendar', art: 'plan-quarterly' },
  { tone: 'green', icon: 'crown', art: 'plan-annual' },
];

/**
 * Three short selling points for a renewal tile. The gym's own description
 * wins, split into phrases; otherwise a line about the length, and — when the
 * plan is cheaper per day than the shortest one — how much it saves, so the
 * tile never claims a saving the prices do not back up.
 */
function planPerks(p, savePct, base) {
  const fromDescription = String(p.description || '')
    .split(/\r?\n|•|;|\.\s+|,\s+/)
    .map((s) => s.trim().replace(/\.$/, ''))
    .filter((s) => s && s.length <= 40)
    // A phrase cut from mid-sentence ("…, renewed every month") still leads its own line.
    .map((s) => s[0].toUpperCase() + s.slice(1));
  const months = Math.round(p.duration_days / 30);
  const length =
    p.duration_days >= 360 ? 'Full year access' : months > 1 ? `${months} months access` : p.duration_days >= 28 ? 'Full month access' : `${p.duration_days} days access`;
  const perks = fromDescription.length ? fromDescription.slice(0, 3) : [length, isLibrary() ? 'All reading halls' : 'All fitness equipment'];
  if (perks.length < 3) {
    if (savePct >= 5) perks.push(`Save ${savePct}% vs ${base.name}`);
    else if (p.id === base.id) {
      const filler = p.duration_days <= 31 ? 'Renew every month' : 'Shortest commitment';
      if (!(filler.startsWith('Renew') && perks.some((s) => /renew/i.test(s)))) perks.push(filler);
    }
    else perks.push(isLibrary() ? 'Your seat, held for you' : 'Full gym access');
  }
  return perks.slice(0, 3);
}

function openFullscreenPass(pass, member) {
  let overlay;
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  };
  function onKey(event) {
    if (event.key === 'Escape') close();
  }
  overlay = h(
    'div',
    { class: 'portal-pass-fullscreen', onclick: (event) => { if (event.target === overlay) close(); } },
    h('button', { class: 'portal-pass-fullscreen-close', type: 'button', onclick: close, 'aria-label': 'Close' }, renderIcon('close', { size: 22 })),
    h('div', { class: 'portal-pass-fullscreen-qr', html: pass.svg }),
    h('div', { class: 'portal-pass-fullscreen-name' }, `${member.first_name} ${member.last_name || ''}`.trim()),
    h('div', { class: 'portal-pass-fullscreen-code' }, member.code),
  );
  document.body.append(overlay);
  document.addEventListener('keydown', onKey);
}

function openSupportModal() {
  openModal({
    title: 'Need help?',
    body: h(
      'div',
      { class: 'portal-support-body' },
      h(
        'p',
        {},
        `For membership questions, payments or anything else, reach out to the ${isLibrary() ? 'hall' : 'gym'} front desk directly — they can see your account and sort it out on the spot.`,
      ),
      h('p', { class: 'muted' }, 'You can also change your password from the Profile tab.'),
    ),
  });
}

/* ------------------------------------------------------------------ login */

function renderPortalLogin(ctx) {
  const gymName = gymDisplayName(ctx);
  const logoUrl = ctx.context?.tenant?.logo_url;
  const memberWord = isLibrary() ? 'student' : 'member';
  // A GymVym account signs in with its email or phone, and can be made here.
  const personal = isPersonalApp(ctx);
  const idWords = personal ? 'email or phone number' : `${memberWord} ID or phone number`;
  const signup = { first_name: '', last_name: '', phone: '', email: '' };

  // identifier → password → app, with two side routes: setup/code (email a
  // 6-digit code, pick a password) and choose (replace a temporary password
  // from the front desk), plus whatsapp/sent (a temporary password sent from
  // the gym's WhatsApp, once a day). `desk` is the dead end — "ask at the desk".
  // A gym's member app opens on the welcome slides; a study hall or an
  // institute goes straight to the form.
  const hasWelcome = !isLibrary() && !isCoaching();
  let step = hasWelcome ? 'welcome' : 'identifier';
  let welcomeTimer = null;
  let identifier = '';
  let password = '';
  let code = '';
  let busy = false;
  let error = '';
  let setupReason = 'forgot'; // 'new' when the member never had a password
  let whatsappReason = 'no_email'; // why email didn't work: 'no_email' | 'email_unavailable'
  let deskReason = 'whatsapp_unavailable'; // 'no_phone' | 'whatsapp_unavailable'
  let emailHint = '';
  let phoneHint = '';
  let resendAt = 0;
  let resendTimer = null;
  /** A temporary-password sign-in, held until the member picks their own
   * password — not saved on the device before then, so leaving here means
   * signing in again rather than carrying on with the desk's password. */
  let pending = null;

  const card = h('div', { class: 'portal-login-card' });
  const root = h('div', { class: 'portal-login' });
  let formStage = null; // built once, after the painters below are defined

  function go(next) {
    step = next;
    error = '';
    busy = false;
    password = '';
    paint();
  }

  function paint() {
    clearInterval(resendTimer);
    clearInterval(welcomeTimer);
    if (step === 'welcome') {
      root.replaceChildren(buildWelcome());
      return;
    }
    if (formStage.parentNode !== root) root.replaceChildren(formStage);
    clear(card);
    const painters = {
      identifier: paintIdentifier,
      password: paintPassword,
      setup: paintSetup,
      code: paintCode,
      choose: paintChoose,
      whatsapp: paintWhatsApp,
      sent: paintSent,
      desk: paintDesk,
      signup: paintSignup,
    };
    painters[step]();
  }

  /** Runs one request with the card in its busy state; a failure lands as the
   * card's error line. Steps that move on call go(), which clears busy. */
  async function attempt(work) {
    if (busy) return;
    busy = true;
    error = '';
    paint();
    try {
      await work();
    } catch (err) {
      busy = false;
      error = err.message || 'Something went wrong';
      paint();
    }
  }

  const fail = (message) => {
    error = message;
    paint();
  };

  const title = (text) => h('h2', { class: 'portal-login-title' }, text);
  const sub = (text) => h('p', { class: 'portal-login-sub' }, text);
  const errorLine = () => (error ? h('p', { class: 'portal-login-error', role: 'alert' }, error) : null);
  const backTo = (target, label = 'Back') =>
    h(
      'button',
      { class: 'portal-back-link', type: 'button', 'aria-label': label, onclick: () => go(target) },
      renderIcon('chevronLeft', { size: 24, stroke: 2 }),
    );
  const link = (label, onclick) => h('button', { class: 'portal-login-link', type: 'button', onclick }, label);
  const cta = (label, onclick) =>
    h('button', { class: 'portal-login-cta', type: 'button', disabled: busy, onclick }, busy ? 'Please wait…' : label);
  const onEnter = (input, fn) =>
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        fn();
      }
    });

  /** Who this sign-in is for, tappable to go back and change it. */
  const whoChip = () =>
    h(
      'button',
      { class: 'portal-login-who', type: 'button', onclick: () => go('identifier') },
      renderIcon('member', { size: 15 }),
      h('span', {}, identifier.trim()),
      h('em', {}, 'Change'),
    );

  /** A password box with a show/hide eye; its value lives in `password`. */
  function passwordField({ placeholder, autocomplete, onSubmit }) {
    const input = h('input', {
      class: 'portal-input',
      type: 'password',
      placeholder,
      autocomplete,
      autocapitalize: 'none',
      value: password,
      'aria-label': placeholder,
    });
    input.addEventListener('input', (event) => { password = event.target.value; });
    onEnter(input, onSubmit);
    const eye = h(
      'button',
      {
        class: 'portal-login-eye',
        type: 'button',
        'aria-label': 'Show password',
        onclick: () => {
          const showing = input.type === 'text';
          input.type = showing ? 'password' : 'text';
          eye.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
          eye.replaceChildren(renderIcon(showing ? 'eye' : 'eyeOff', { size: 20 }));
          input.focus();
        },
      },
      renderIcon('eye', { size: 20 }),
    );
    return { input, field: h('label', { class: 'portal-field portal-login-field' }, renderIcon('lock', { size: 20 }), input, eye) };
  }

  /* ── 1. Member ID or phone ── */

  function paintIdentifier() {
    const input = h('input', {
      class: 'portal-input',
      type: 'text',
      autocapitalize: 'none',
      autocorrect: 'off',
      autocomplete: 'username',
      placeholder: personal ? 'Email or phone number' : isLibrary() ? 'Student ID or phone number' : 'Member ID or phone number',
      'aria-label': `Your ${idWords}`,
      value: identifier,
    });
    input.addEventListener('input', (event) => { identifier = event.target.value; });
    onEnter(input, toPassword);

    // Personal Mode is GymVym's first screen: sign in, or make an account
    // right here. Someone joining through their gym uses the row under the card.
    append(card, [
      hasWelcome ? backTo('welcome') : null,
      title(personal ? 'Welcome back' : 'Sign in'),
      sub(personal ? 'Use the email or phone number on your account.' : `Use the ${idWords} your ${t('org')} has for you.`),
      h('label', { class: 'portal-field portal-login-field' }, renderIcon('member', { size: 20 }), input),
      errorLine(),
      h('button', { class: 'portal-login-cta', type: 'button', onclick: toPassword }, personal ? 'Sign in' : 'Continue'),
      personal
        ? h('button', { class: 'portal-login-alt', type: 'button', onclick: () => go('signup') }, 'New to GymVym? Create an account')
        : null,
    ]);
    // A phone's keyboard would cover the sign-up button on the first screen.
    if (!personal || !isNativeApp) input.focus();
  }

  function toPassword() {
    if (!identifier.trim()) return fail(`Enter your ${idWords}`);
    return go('password');
  }

  /* ── Create a GymVym account (personal space only) ── */

  function signupField(key, { icon, placeholder, type = 'text', autocomplete, inputmode }) {
    const input = h('input', {
      class: 'portal-input',
      type,
      placeholder,
      autocomplete,
      inputmode,
      autocapitalize: type === 'text' ? 'words' : 'none',
      value: signup[key],
      'aria-label': placeholder,
    });
    input.addEventListener('input', (event) => { signup[key] = event.target.value; });
    return { input, field: h('label', { class: 'portal-field portal-login-field' }, renderIcon(icon, { size: 20 }), input) };
  }

  function paintSignup() {
    const first = signupField('first_name', { icon: 'member', placeholder: 'First name', autocomplete: 'given-name' });
    const last = signupField('last_name', { icon: 'member', placeholder: 'Last name (optional)', autocomplete: 'family-name' });
    const phone = signupField('phone', { icon: 'phone', placeholder: 'Phone number', type: 'tel', autocomplete: 'tel', inputmode: 'tel' });
    const email = signupField('email', { icon: 'mail', placeholder: 'Email', type: 'email', autocomplete: 'email', inputmode: 'email' });
    const { field } = passwordField({ placeholder: 'Choose a password', autocomplete: 'new-password', onSubmit: createAccount });
    for (const [from, to] of [[first, last], [last, phone], [phone, email]]) onEnter(from.input, () => to.input.focus());
    onEnter(email.input, () => field.querySelector('input').focus());
    append(card, [
      backTo(hasWelcome ? 'welcome' : 'identifier'),
      title('Create your account'),
      sub('Your workouts, food log and weight stay with you, with or without a gym.'),
      first.field,
      last.field,
      phone.field,
      email.field,
      field,
      h('p', { class: 'portal-login-hint' }, 'At least 8 characters — not your phone number.'),
      errorLine(),
      cta('Create account', createAccount),
      h('p', { class: 'portal-login-note' }, 'Already have an account? ', link('Sign in', () => go('identifier'))),
    ]);
    first.input.focus();
  }

  function createAccount() {
    if (!signup.first_name.trim()) return fail('Enter your first name');
    if (signup.phone.replace(/\D/g, '').length < 10) return fail('Enter a phone number with at least 10 digits');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(signup.email.trim())) return fail('Enter a valid email address');
    if (password.length < 8) return fail('Use at least 8 characters for your password');
    const chosen = password;
    return attempt(async () => {
      let timezone = null;
      try {
        timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || null;
      } catch {
        // No zone from this browser: the account keeps the platform's default.
      }
      const payload = { ...signup, last_name: signup.last_name.trim() || undefined, password: chosen, timezone };
      try {
        await finish(await api.portal.signup(payload));
      } catch (err) {
        if (err.details?.code !== 'account_exists') throw err;
        identifier = signup.email.trim() || signup.phone.trim();
        go('password');
        fail('You already have a GymVym account. Sign in with its password.');
      }
    });
  }

  /* ── 2. Password ── */

  function paintPassword() {
    const { field, input } = passwordField({ placeholder: 'Password', autocomplete: 'current-password', onSubmit: signIn });
    append(card, [
      title('Welcome back'),
      whoChip(),
      field,
      errorLine(),
      h('div', { class: 'portal-login-row' }, link('Forgot password?', () => { setupReason = 'forgot'; go('setup'); })),
      cta('Sign in', signIn),
    ]);
    input.focus();
  }

  function signIn() {
    if (!password) return fail('Enter your password');
    const typed = password;
    return attempt(async () => {
      try {
        await finish(await api.portal.login(identifier.trim(), typed), typed);
      } catch (err) {
        if (err.details?.reason !== 'no_password') throw err;
        setupReason = 'new';
        go('setup');
      }
    });
  }

  /** Into the app — unless that was a temporary password, which gets
   * replaced first. */
  async function finish(res, typedPassword) {
    if (res.must_change_password) {
      pending = { ...res, currentPassword: typedPassword };
      go('choose');
      return;
    }
    memberSession.save(res.token, res.member);
    toast(`Welcome, ${res.member.first_name}`);
    await ctx.rerender();
  }

  /* ── Email a setup code ── */

  function paintSetup() {
    const fresh = setupReason === 'new';
    append(card, [
      backTo('password'),
      title(fresh ? 'Set up your password' : 'Forgot your password?'),
      sub(
        fresh
          ? "You don't have a password yet. We'll email a 6-digit code to the address on your account so you can create one."
          : "We'll email a 6-digit code to the address on your account so you can choose a new password.",
      ),
      whoChip(),
      errorLine(),
      cta('Email me a code', sendCode),
      // WhatsApp comes from a gym's own number: a GymVym account has none.
      personal ? null : h('p', { class: 'portal-login-note' }, 'No email on your account? ', link('Get it on WhatsApp', sendWhatsApp)),
    ]);
  }

  function sendCode() {
    return attempt(async () => {
      try {
        const res = await api.portal.forgotPassword(identifier.trim());
        emailHint = res.email_hint;
        resendAt = Date.now() + 60_000;
        code = '';
        go('code');
      } catch (err) {
        const reason = err.details?.reason;
        if (reason !== 'no_email' && reason !== 'email_unavailable') throw err;
        whatsappReason = reason;
        go('whatsapp');
      }
    });
  }

  function paintCode() {
    const codeInput = h('input', {
      class: 'portal-input portal-login-code',
      type: 'text',
      inputmode: 'numeric',
      autocomplete: 'one-time-code',
      maxlength: '6',
      placeholder: '6-digit code',
      'aria-label': '6-digit code from the email',
      value: code,
    });
    codeInput.addEventListener('input', (event) => {
      code = event.target.value.replace(/\D/g, '').slice(0, 6);
      event.target.value = code;
    });
    const { field, input } = passwordField({ placeholder: 'New password', autocomplete: 'new-password', onSubmit: resetWithCode });
    onEnter(codeInput, () => input.focus());

    const resend = link('Resend code', sendCode);
    const tick = () => {
      const left = Math.ceil((resendAt - Date.now()) / 1000);
      resend.disabled = left > 0;
      resend.textContent = left > 0 ? `Resend code in ${left}s` : 'Resend code';
      if (left <= 0) clearInterval(resendTimer);
    };
    tick();
    resendTimer = setInterval(tick, 1000);

    append(card, [
      backTo('setup'),
      title('Check your email'),
      sub(`We sent a 6-digit code to ${emailHint}. It works for 15 minutes.`),
      h('label', { class: 'portal-field portal-login-field' }, renderIcon('key', { size: 20 }), codeInput),
      field,
      h('p', { class: 'portal-login-hint' }, 'At least 8 characters — not your member ID or phone number.'),
      errorLine(),
      cta('Set password & sign in', resetWithCode),
      h('p', { class: 'portal-login-note' }, resend),
    ]);
    (code.length === 6 ? input : codeInput).focus();
  }

  function resetWithCode() {
    if (code.length !== 6) return fail('Enter the 6-digit code from the email');
    if (password.length < 8) return fail('Use at least 8 characters for your password');
    const chosen = password;
    return attempt(async () => {
      await finish(await api.portal.resetPassword({ identifier: identifier.trim(), code, new_password: chosen }));
    });
  }

  /* ── Replace a temporary password ── */

  function paintChoose() {
    const { field, input } = passwordField({ placeholder: 'New password', autocomplete: 'new-password', onSubmit: choose });
    append(card, [
      backTo('identifier', '‹ Cancel'),
      title('Choose your password'),
      sub(`Hi ${pending.member.first_name}, you signed in with a temporary password. Pick your own to keep your account safe.`),
      field,
      h('p', { class: 'portal-login-hint' }, 'At least 8 characters — not your member ID or phone number.'),
      errorLine(),
      cta('Save and continue', choose),
    ]);
    input.focus();
  }

  function choose() {
    if (password.length < 8) return fail('Use at least 8 characters for your password');
    const chosen = password;
    return attempt(async () => {
      await api.portal.changePassword({ current_password: pending.currentPassword, new_password: chosen }, { token: pending.token });
      memberSession.save(pending.token, pending.member);
      pending = null;
      toast('Password saved — welcome!');
      await ctx.rerender();
    });
  }

  /* ── Get it on WhatsApp ── */

  /** Offered when email can't work for this member. */
  function paintWhatsApp() {
    append(card, [
      backTo('setup'),
      title('Get it on WhatsApp'),
      sub(
        whatsappReason === 'no_email'
          ? "There's no email on your account. We can send your login details to the WhatsApp number on your account instead."
          : "Email codes aren't available right now. We can send your login details to the WhatsApp number on your account instead.",
      ),
      whoChip(),
      errorLine(),
      cta('Send on WhatsApp', sendWhatsApp),
    ]);
  }

  /** Sends the member's ID and a temporary password from the gym's linked
   * WhatsApp. The server allows one a day; asking again too soon lands as the
   * card's error line, with how long to wait. */
  function sendWhatsApp() {
    return attempt(async () => {
      try {
        const res = await api.portal.whatsappLogin(identifier.trim());
        phoneHint = res.phone_hint;
        go('sent');
      } catch (err) {
        const reason = err.details?.reason;
        if (reason !== 'no_phone' && reason !== 'whatsapp_unavailable') throw err;
        deskReason = reason;
        go('desk');
      }
    });
  }

  function paintSent() {
    append(card, [
      title('Check your WhatsApp'),
      sub(
        `We sent your login details to ${phoneHint}. Sign in with the password in the message, then choose your own.`,
      ),
      cta('Sign in', () => go('password')),
      h('p', { class: 'portal-login-note' }, "Didn't get it? You can ask again in 24 hours, or ask at the front desk."),
    ]);
  }

  /* ── Ask the front desk ── */

  function paintDesk() {
    const copy = {
      no_phone: "There's no phone number on your account, so we can't send it on WhatsApp. Ask at the front desk to set up your login.",
      whatsapp_unavailable: "WhatsApp messages can't be sent right now. Ask at the front desk, or try again later.",
    };
    append(card, [
      backTo('password'),
      title('Ask the front desk'),
      sub(copy[deskReason]),
      cta('Back to sign in', () => go('password')),
    ]);
  }

  /** The wordmark: the gym's logo and name, or GymVym's own. */
  const brand = () =>
    h(
      'div',
      { class: 'portal-login-brand' },
      logoUrl || personal
        ? h('img', { class: 'portal-login-logo-img', src: logoUrl || GYMVYM_MARK, alt: '' })
        : h('div', { class: 'portal-login-logo' }, renderIcon(isCoaching() ? 'graduation' : isLibrary() ? 'book' : 'dumbbell', { size: 20 })),
      h('h1', { class: 'portal-login-gymname' }, gymName),
    );

  // The store app serves every gym: a member who picked the wrong one must be
  // able to get back to the finder before signing in.
  const canChangeGym = !personal && isNativeApp && !gymLocked;

  /* ── 0. Welcome: photo slides, Get started / I have an account ── */

  function buildWelcome() {
    let index = 0;
    const photos = WELCOME_SLIDES.map((slide, i) =>
      h('img', {
        class: `portal-welcome-photo${i === 0 ? ' is-active' : ''}`,
        src: slide.photo,
        alt: '',
        // Until a slide has its own photo it shows the gym photo; without
        // that too, the plain canvas.
        onerror: (event) => {
          const img = event.currentTarget;
          if (img.dataset.fallback) img.remove();
          else {
            img.dataset.fallback = '1';
            img.src = WELCOME_FALLBACK_PHOTO;
          }
        },
      }));
    const heading = h('h2', { class: 'portal-welcome-title' });
    const line = h('p', { class: 'portal-welcome-sub' });
    const dots = WELCOME_SLIDES.map((_, i) =>
      h(
        'button',
        { class: 'portal-welcome-dot', type: 'button', 'aria-label': `Slide ${i + 1} of ${WELCOME_SLIDES.length}`, onclick: () => { show(i); restart(); } },
        h('span', {}),
      ));

    function show(i) {
      index = (i + WELCOME_SLIDES.length) % WELCOME_SLIDES.length;
      photos.forEach((img, n) => img.classList.toggle('is-active', n === index));
      dots.forEach((dot, n) => dot.setAttribute('aria-current', String(n === index)));
      heading.textContent = WELCOME_SLIDES[index].title;
      line.textContent = WELCOME_SLIDES[index].line;
    }

    // Advances every few seconds while on screen; stops once the screen is gone.
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    function restart() {
      clearInterval(welcomeTimer);
      if (still) return;
      let seen = false;
      welcomeTimer = setInterval(() => {
        if (!view.isConnected) {
          if (seen) clearInterval(welcomeTimer);
          return;
        }
        seen = true;
        show(index + 1);
      }, 5000);
    }

    const view = h(
      'div',
      { class: 'portal-welcome' },
      ...photos,
      h('div', { class: 'portal-welcome-scrim', 'aria-hidden': 'true' }),
      brand(),
      h(
        'div',
        { class: 'portal-welcome-foot' },
        h('div', { class: 'portal-welcome-dots' }, ...dots),
        heading,
        line,
        h('button', { class: 'portal-login-cta', type: 'button', onclick: () => go(personal ? 'signup' : 'identifier') }, personal ? 'Get started' : 'Sign in'),
        personal
          ? h('button', { class: 'portal-login-alt', type: 'button', onclick: () => go('identifier') }, 'I have an account')
          : canChangeGym
            ? h('button', { class: 'portal-login-alt', type: 'button', onclick: forgetGym }, `Not your ${t('org')}? Change it`)
            : null,
      ),
    );

    // Swipe left or right to move between slides.
    let startX = null;
    view.addEventListener('pointerdown', (event) => { startX = event.clientX; });
    view.addEventListener('pointerup', (event) => {
      if (startX === null) return;
      const dx = event.clientX - startX;
      startX = null;
      if (Math.abs(dx) < 40) return;
      show(index + (dx < 0 ? 1 : -1));
      restart();
    });

    show(0);
    restart();
    return view;
  }

  formStage = h(
    'div',
    { class: 'portal-login-stage' },
    brand(),
    h(
      'div',
      { class: 'portal-login-card-wrap' },
      card,
      // Personal Mode: the second way in, for a member whose gym runs
      // GymVym. It opens the finder (scan the desk poster, or type the code).
      personal
        ? h(
          'button',
          {
            class: 'portal-login-gymcode',
            type: 'button',
            onclick: () => (isNativeApp ? forgetGym() : window.location.assign('/#/portal/find-gym')),
          },
          h('span', { class: 'portal-login-gymcode-ico' }, renderIcon('scan', { size: 22 })),
          h(
            'span',
            { class: 'portal-login-gymcode-text' },
            h('strong', {}, 'Have a gym code or poster QR?'),
            h('small', {}, 'Sign in with the login your gym gave you'),
          ),
          renderIcon('chevronRight', { size: 18 }),
        )
        : canChangeGym
          ? h(
            'p',
            { class: 'portal-login-switch' },
            `Not your ${t('org')}?`,
            h('button', { class: 'portal-login-link', type: 'button', onclick: forgetGym }, `Change ${t('org')}`),
          )
          : null,
      h(
        'p',
        { class: 'portal-login-switch portal-login-legal' },
        h('a', { class: 'portal-login-link', href: publicPageUrl('/privacy'), target: '_blank', rel: 'noopener noreferrer' }, 'Privacy policy'),
      ),
    ),
  );

  paint();
  return root;
}

/* The welcome slides. Each photo is optional (see buildWelcome). */
const WELCOME_FALLBACK_PHOTO = '/images/portal/login-bg.webp';
const WELCOME_SLIDES = [
  { photo: '/images/portal/welcome-1.webp', title: 'Train with\na plan', line: 'Workouts for your goal, logged set by set.' },
  { photo: '/images/portal/welcome-2.webp', title: 'Eat for\nyour goal', line: 'Calories and protein, tracked meal by meal.' },
  { photo: '/images/portal/welcome-3.webp', title: 'Earn your\nrank', line: 'Every muscle ranks up, from Silver to Radiant.' },
];

/* ══════════════════════════════════════════════ Diet & workout tracking ══ */

/**
 * The member-facing half of the paid Fitness add-on: a Heavy-style set logger
 * and a Lifesum-style macro tracker, both living in this file's tab shell.
 *
 * Both tabs check entitlement before painting anything (api.portal.fitnessStatus
 * is the one fitness call that answers for an unentitled member) and fall back
 * to the upgrade sheet, which is the same screen the server's 402 describes.
 */

const MEAL_SLOTS = [
  { key: 'breakfast', label: 'Breakfast', icon: 'sun', art: 'breakfast' },
  { key: 'lunch', label: 'Lunch', icon: 'utensils', art: 'lunch' },
  { key: 'dinner', label: 'Dinner', icon: 'moon', art: 'dinner' },
  { key: 'snack', label: 'Snacks', icon: 'apple', art: 'snack' },
  { key: 'pre_workout', label: 'Pre-workout', icon: 'weight', art: 'pre-workout' },
  { key: 'post_workout', label: 'Post-workout', icon: 'weight', art: 'post-workout' },
];

const SET_TYPES = [
  { key: 'warmup', short: 'W', label: 'Warmup' },
  { key: 'normal', short: '—', label: 'Normal' },
  { key: 'drop', short: 'D', label: 'Drop set' },
  { key: 'failure', short: 'F', label: 'To failure' },
];

const REST_PRESETS = [30, 60, 90, 120, 180];

/** The open tab, so a reload — the browser's pull-to-refresh, most often —
 * lands back where the member was instead of on Home. sessionStorage, not
 * localStorage: it survives a reload but not closing the app, so a fresh
 * launch still opens on Home. */
const LAST_TAB_KEY = 'gymbook.portal.lastTab';

const lastTab = {
  get() {
    try {
      return sessionStorage.getItem(LAST_TAB_KEY);
    } catch {
      return null;
    }
  },
  set(key) {
    try {
      sessionStorage.setItem(LAST_TAB_KEY, key);
    } catch {
      // Storage blocked: a reload just starts on Home again.
    }
  },
};

const clockFrom = (seconds) => {
  const s = Math.max(0, Math.floor(seconds));
  const hh = String(Math.floor(s / 3600)).padStart(2, '0');
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
};

const minutesLabel = (seconds) => `${Math.max(1, Math.round(seconds / 60))} min`;

/** The longest session the server will store (its duration_seconds cap). */
const MAX_SESSION_SECONDS = 86400;

/** How many plans of their own a member may keep (MAX_OWN_PLANS on the server). */
const MAX_OWN_PLANS = 20;

/** How long a session has run: from its start to now — or to the moment it
 * was paused — less the time it already spent paused. */
const sessionSeconds = (state) =>
  Math.max(0, ((state.paused_at ?? Date.now()) - state.started_at - (state.paused_ms || 0)) / 1000);

/** "14h 14min 51s", the duration sheet's long form of the session clock. */
function longDurationLabel(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  return [hh ? `${hh}h` : null, hh || mm ? `${mm}min` : null, `${s % 60}s`].filter(Boolean).join(' ');
}

/** "45min", "1h 5min": a whole-minute duration as the minutes wheel reads it. */
const minuteLabel = (m) => (m < 60 ? `${m}min` : `${Math.floor(m / 60)}h ${m % 60}min`);

/**
 * Hevy's minutes wheel: one row per minute from 0 to `max`, snapped so the
 * middle row is always the pick. `onPick(minutes)` fires once the wheel comes
 * to rest on a new minute — never for the scroll that `show` makes to put it
 * in place, so opening the wheel edits nothing. `show` needs the wheel laid
 * out, so it is called once the node is on screen.
 */
function minuteWheel({ max = MAX_SESSION_SECONDS / 60, onPick }) {
  const rows = Array.from({ length: max + 1 }, (_, m) =>
    h('div', { class: 'portal-wheel-row', onclick: () => scrollToMinute(m, 'smooth') }, minuteLabel(m)),
  );
  const wheel = h(
    'div',
    { class: 'portal-wheel', tabindex: 0, role: 'spinbutton', 'aria-label': 'Duration', 'aria-valuemin': 0, 'aria-valuemax': max },
    ...rows,
  );

  const rowHeight = () => rows[0].offsetHeight || 48;
  const minuteAt = () => Math.max(0, Math.min(max, Math.round(wheel.scrollTop / rowHeight())));
  const scrollToMinute = (m, behavior = 'auto') => wheel.scrollTo({ top: m * rowHeight(), behavior });

  let picked = 0;
  let lit = null;
  const light = () => {
    const m = minuteAt();
    if (rows[m] === lit) return;
    lit?.classList.remove('is-current');
    lit = rows[m];
    lit.classList.add('is-current');
    wheel.setAttribute('aria-valuenow', m);
    wheel.setAttribute('aria-valuetext', minuteLabel(m));
  };

  let settle = null;
  wheel.addEventListener('scroll', () => {
    light();
    clearTimeout(settle);
    settle = setTimeout(() => {
      const m = minuteAt();
      if (m === picked) return;
      picked = m;
      onPick(m);
    }, 150);
  });
  wheel.addEventListener('keydown', (event) => {
    const step = { ArrowUp: -1, ArrowDown: 1, PageUp: -10, PageDown: 10 }[event.key];
    if (!step) return;
    event.preventDefault();
    scrollToMinute(Math.max(0, Math.min(max, minuteAt() + step)), 'smooth');
  });

  return {
    node: h('div', { class: 'portal-wheel-wrap' }, h('div', { class: 'portal-wheel-band', 'aria-hidden': 'true' }), wheel),
    show(minutes) {
      picked = Math.max(0, Math.min(max, minutes));
      scrollToMinute(picked);
      light();
      wheel.focus({ preventScroll: true });
    },
  };
}

/** A local datetime-local value ("2026-10-14T08:06") for an instant in ms. */
function localDateTimeValue(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The burst of rays and confetti around the workout summary's emoji. Rays are
 * [angle°, inner radius, outer radius] about the emoji's centre. */
function summaryConfetti() {
  const cx = 160;
  const cy = 82;
  const at = (deg, r) => [cx + r * Math.cos((deg * Math.PI) / 180), cy + r * Math.sin((deg * Math.PI) / 180)];
  const rays = [
    [-118, 70, 92], [-148, 66, 84], [180, 72, 76], [155, 66, 84], [126, 74, 78],
    [-66, 84, 89], [-38, 70, 94], [0, 70, 74], [22, 66, 82], [54, 74, 78],
  ];
  const piece = (deg, r, w, len, rotate, fill) => {
    const [x, y] = at(deg, r);
    return svg('rect', {
      x: x - w / 2, y: y - len / 2, width: w, height: len, rx: w / 2, fill,
      transform: `rotate(${rotate} ${x} ${y})`,
    });
  };
  const [dotX, dotY] = at(168, 128);
  return svg(
    'svg',
    { class: 'portal-summary-confetti', viewBox: '0 0 320 160', 'aria-hidden': 'true', focusable: 'false' },
    ...rays.map(([deg, r1, r2], i) => {
      const [x1, y1] = at(deg, r1);
      const [x2, y2] = at(deg, r2);
      return svg('line', { x1, y1, x2, y2, style: `--i:${i}` });
    }),
    piece(-158, 112, 8, 15, -30, '#22c55e'),
    piece(-24, 116, 7, 15, 28, '#f59e0b'),
    piece(14, 138, 7, 15, -52, '#3b82f6'),
    svg('circle', { cx: dotX, cy: dotY, r: 5, fill: '#f43f5e' }),
  );
}

/** Three short strokes either side of the kcal card — the right-hand copy is
 * mirrored in CSS. */
const summaryTicks = () =>
  svg(
    'svg',
    { class: 'portal-summary-ticks', viewBox: '0 0 32 48', 'aria-hidden': 'true', focusable: 'false' },
    svg('line', { x1: 18, y1: 5, x2: 24, y2: 15 }),
    svg('line', { x1: 3, y1: 23, x2: 15, y2: 26 }),
    svg('line', { x1: 18, y1: 43, x2: 24, y2: 37 }),
  );

/** Epley, mirroring estimate1rm() in src/fitness.js — shown live as the member
 * types, which is why it cannot wait for a round trip. */
const estimate1rm = (kg, reps) => (kg > 0 && reps > 0 ? Math.round(kg * (1 + reps / 30) * 10) / 10 : 0);

/* ── How an exercise is logged ─────────────────────────────────────────── */

/**
 * What a set of an exercise records, after Hevy's exercise types: weight ×
 * reps for a lift, reps alone for a push-up, a time for a plank, a distance
 * and a time for a treadmill run. Read off the exercise's equipment and name,
 * because the catalogue already files cardio and bodyweight moves by
 * equipment, and a hold is a hold whatever it is done with.
 */
const LOG_TYPES = ['weight_reps', 'reps', 'duration', 'distance_duration'];
const TIMED_NAME = /\b(plank|wall sit|dead hang|l-sit|hollow (?:body )?hold|isometric|hold)\b/i;
const DISTANCE_NAME = /\b(treadmill|run|running|jog|jogging|walk|walking|bike|cycle|cycling|row|rowing|rower|elliptical|swim|swimming|ski ?erg)\b/i;

function logTypeOf(exercise) {
  if (LOG_TYPES.includes(exercise?.log_type)) return exercise.log_type;
  const name = String(exercise?.exercise_name ?? exercise?.name ?? '');
  if (TIMED_NAME.test(name)) return 'duration';
  if (exercise?.equipment === 'cardio' || exercise?.muscle_group === 'cardio') {
    return DISTANCE_NAME.test(name) ? 'distance_duration' : 'duration';
  }
  if (exercise?.equipment === 'bodyweight') return 'reps';
  return 'weight_reps';
}

/** How a finished session logged an exercise, read off its sets rather than
 * the catalogue: a weighted pull-up logged with a load keeps its weight box
 * even though the exercise is filed as bodyweight. */
function loggedTypeOf(exercise, sets) {
  if (sets.some((set) => Number(set.weight_kg) > 0)) return 'weight_reps';
  if (sets.some((set) => Number(set.distance_km) > 0)) return 'distance_duration';
  if (sets.some((set) => Number(set.duration_seconds) > 0)) return 'duration';
  return logTypeOf(exercise);
}

/* ── What weight to log ────────────────────────────────────────────────── */

/**
 * What the weight box counts for an exercise: one dumbbell of a pair, the bar
 * plus its plates, the pin on the stack. The catalogue's equipment decides it
 * when it has one; otherwise the name does, since "Incline Dumbbell Press"
 * says as much as any tag.
 */
function weightKindOf(exercise) {
  const filed = exercise?.equipment;
  if (filed && filed !== 'other' && filed !== 'bodyweight' && filed !== 'cardio') return filed;
  const name = String(exercise?.exercise_name ?? exercise?.name ?? '');
  if (/\bsmith\b/i.test(name)) return 'smith_machine';
  if (/\b(dumb ?bells?|db)\b/i.test(name)) return 'dumbbell';
  if (/\b(kettle ?bells?|kb)\b/i.test(name)) return 'kettlebell';
  if (/\b(barbell|bb|ez[- ]?bar|trap bar|hex bar|deadlift|bench press|back squat|front squat)\b/i.test(name)) return 'barbell';
  if (/\b(cable|pulldown|pushdown|crossover|face pull)\b/i.test(name)) return 'cable';
  if (/\b(machine|leg press|leg extension|leg curl|hack squat|pec deck)\b/i.test(name)) return 'machine';
  if (/\bband(ed|s)?\b/i.test(name)) return 'band';
  if (/\bplate\b/i.test(name)) return 'plate';
  if (filed === 'bodyweight' || /\b(weighted|pull-?ups?|chin-?ups?|dips?)\b/i.test(name)) return 'bodyweight';
  return 'other';
}

/** The rule, a worked example and the fine print for each kind of load. The
 * examples use round gym numbers in the member's own unit — a 45 lb bar, not
 * 44.1 lb. */
function weightGuideFor(kind) {
  const lb = weightUnit.get() === 'lb';
  const n = (kg, pounds) => (lb ? pounds : kg);
  const w = (kg, pounds) => `${n(kg, pounds)} ${lb ? 'lb' : 'kg'}`;
  return (
    {
      dumbbell: {
        rule: 'Log the weight of one dumbbell.',
        example: `Pressing two ${w(20, 45)} dumbbells? Log ${n(20, 45)}, not ${n(40, 90)}.`,
        tips: [
          'One-arm moves are the same: log the dumbbell in your hand.',
          'One dumbbell held in both hands (goblet squat, pullover)? Log that dumbbell.',
        ],
      },
      barbell: {
        rule: 'Log the total on the bar: the bar itself plus every plate on both sides.',
        example: `A ${w(20, 45)} bar with a ${w(10, 25)} plate each side = ${n(40, 95)}.`,
        tips: [
          `An Olympic bar weighs ${w(20, 45)} and a women’s bar ${w(15, 35)}. EZ-curl and trap bars vary — check the label or ask the floor staff.`,
          'Pre-loaded fixed bars have their total printed on the end.',
        ],
      },
      smith_machine: {
        rule: 'Log the plates you load, both sides added together.',
        example: `A ${w(10, 25)} plate each side = ${n(20, 50)}.`,
        tips: ['Smith bars are counterbalanced and differ between machines, so most lifters leave the bar out. If you count it, always count it.'],
      },
      cable: {
        rule: 'Log the number where the pin sits on the stack.',
        example: `Pin at ${w(15, 30)}? Log ${n(15, 30)}.`,
        tips: [
          'Working two stacks at once (cable fly, crossover)? Log one side’s stack, as you would one dumbbell.',
          'Pulleys differ, so the same number can feel lighter on another station — compare on the same one.',
        ],
      },
      machine: {
        rule: 'Pin-loaded: log the number where the pin sits. Plate-loaded: log the plates you add, both sides together.',
        example: `Leg press with two ${w(20, 45)} plates each side = ${n(80, 180)}.`,
        tips: ['Leave out the sled or carriage weight unless the machine is labelled with it.', 'Machines differ, so compare on the same machine.'],
      },
      kettlebell: {
        rule: 'Log the weight of one kettlebell.',
        example: `Two ${w(16, 35)} bells? Log ${n(16, 35)}.`,
        tips: [],
      },
      plate: {
        rule: 'Log the plate you are holding.',
        example: `Holding a ${w(20, 45)} plate? Log ${n(20, 45)}.`,
        tips: [],
      },
      band: {
        rule: 'Bands have no fixed weight. Log the resistance printed on the band, or leave weight at 0 and track reps.',
        example: null,
        tips: ['Use the same band each time so the numbers compare.'],
      },
      bodyweight: {
        rule: 'Log only the weight you add — the plate on the belt or the dumbbell between your feet. Leave your body weight out.',
        example: `Dips with a ${w(10, 25)} plate on the belt? Log ${n(10, 25)}.`,
        tips: [],
      },
    }[kind] ?? {
      rule: 'Log the weight you move, leaving your body weight out.',
      example: null,
      tips: ['Using a pair of dumbbells or kettlebells? Log one of them.', 'On a bar, count the bar plus every plate.'],
    }
  );
}

/** The sheet behind the weight column's heading: what to count as the weight
 * for this exercise. */
function openWeightGuide(exercise) {
  const guide = weightGuideFor(weightKindOf(exercise));
  openModal({
    title: 'What weight to log',
    icon: 'info',
    body: h(
      'div',
      { class: 'portal-weight-guide' },
      h('div', { class: 'portal-weight-guide-ex' }, exercise.exercise_name ?? exercise.name),
      h('p', { class: 'portal-weight-guide-rule' }, guide.rule),
      guide.example ? h('div', { class: 'portal-weight-guide-example' }, guide.example) : null,
      guide.tips.length ? h('ul', {}, ...guide.tips.map((tip) => h('li', {}, tip))) : null,
      h('p', { class: 'muted' }, 'Whatever you count, count it the same way every session — your progress, records and suggestions compare against it.'),
    ),
  });
}

/** The weight column's heading, which opens that guide — the ⓘ says it can be
 * tapped. */
const weightHeading = (exercise) =>
  h(
    'button',
    {
      class: 'portal-set-header-help',
      type: 'button',
      title: 'What weight to log',
      'aria-label': `What weight to log for ${exercise.exercise_name}`,
      onclick: () => openWeightGuide(exercise),
    },
    weightUnit.get(),
    renderIcon('info', { size: 12, stroke: 2.2 }),
  );

/** One set as a line of text: "60 kg × 10", "12 reps", "1:00", "5 km · 25:00". */
function setSummary(set, type = logTypeOfSet(set)) {
  const seconds = Number(set.duration_seconds) || 0;
  const km = Number(set.distance_km) || 0;
  if (type === 'distance_duration') {
    return [km > 0 ? distanceLabel(km) : null, seconds > 0 ? durationLabel(seconds) : null].filter(Boolean).join(' · ') || '—';
  }
  if (type === 'duration') return seconds > 0 ? durationLabel(seconds) : '—';
  // A push-up logged with a weight before exercises had types keeps it.
  if (type === 'reps' && !(Number(set.weight_kg) > 0)) return `${Number(set.reps) || 0} reps`;
  return `${weightLabel(Number(set.weight_kg) || 0)} × ${Number(set.reps) || 0}`;
}

/**
 * A time box filled the way Hevy's is: digits type in from the right, so
 * "4", "5" reads 0:45 and "2", "5", "0", "0" reads 25:00 — one way to enter
 * both a 45-second hold and a 25-minute run without a separator key.
 */
function digitsToSeconds(digits) {
  const d = digits.padStart(6, '0').slice(-6);
  return Number(d.slice(0, 2)) * 3600 + Number(d.slice(2, 4)) * 60 + Number(d.slice(4, 6));
}

function formatTimeDigits(digits) {
  if (!digits) return '';
  const d = digits.padStart(3, '0');
  const ss = d.slice(-2);
  const rest = d.slice(0, -2);
  if (rest.length <= 2) return `${Number(rest)}:${ss}`;
  return `${Number(rest.slice(0, -2))}:${rest.slice(-2)}:${ss}`;
}

const timeDigitsOf = (text) => String(text).replace(/\D/g, '').replace(/^0+/, '').slice(-6);

/* ── The paywall ───────────────────────────────────────────────────────── */

/* Short strokes fanned either side of the price, like the price is shining. */
const paywallRays = (side) => h('span', { class: `portal-paywall-rays ${side}`, 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));

/**
 * The Diet & Workout paywall, in whichever of three shapes the operator has
 * chosen (see src/monetization.js): `desk` asks the front desk to switch it
 * on, `online` sells the three in-app tiers over Razorpay UPI, and `both`
 * offers the tiers with the desk as a second way in. The server has already
 * fallen back to `desk` where online payments are not set up — or, for a
 * GymVym account with no gym and so no desk, to `unavailable`.
 */
function upgradeSheet(status, { onRefresh } = {}) {
  const price = money(status.settings.monthly_price);
  const mode = status.monetization?.addon_collection_mode ?? 'desk';
  const tiers = status.monetization?.addon_tiers ?? [];
  const online = (mode === 'online' || mode === 'both') && tiers.length > 0;
  const both = online && mode === 'both';
  // No gym, no desk: say payments are not open yet rather than send them to one.
  const noDesk = mode === 'unavailable';

  const deskPricing = () => [
    h(
      'div',
      { class: 'portal-paywall-pricing' },
      h('div', { class: 'portal-paywall-price-badge' }, renderIcon('crown', { size: 14, stroke: 2.2 }), 'Affordable pricing'),
      h(
        'div',
        { class: 'portal-paywall-price' },
        paywallRays('left'),
        h('strong', {}, price),
        h('span', {}, '/ month'),
        paywallRays('right'),
      ),
      h(
        'p',
        { class: 'portal-paywall-cta-note' },
        noDesk
          ? 'In-app payment is not open yet. Check back soon.'
          : 'Ask the front desk to switch it on — they can activate it while you wait.',
      ),
    ),
    h(
      'button',
      { class: 'btn primary block portal-paywall-cta', type: 'button', onclick: onRefresh },
      renderIcon('refresh', { size: 20, stroke: 2.2 }),
      h('span', {}, noDesk ? 'Check again' : 'I have paid — check again'),
      renderIcon('arrowRight', { size: 20, stroke: 2.2 }),
    ),
  ];

  /* Three tier cards with the 3-month one picked to start, and one Unlock
     button that names the price it is about to charge. */
  function onlinePricing() {
    let selected = tiers.find((t) => t.key === '3m') ?? tiers[0];
    const ctaLabel = h('span', {});
    const paintCta = () => {
      ctaLabel.textContent = `Unlock now · ${money(selected.price)}`;
    };
    const cards = tiers.map((tier) => {
      const card = h(
        'button',
        {
          type: 'button',
          role: 'radio',
          class: `portal-paywall-tier${tier === selected ? ' selected' : ''}`,
          'aria-checked': String(tier === selected),
          onclick: () => {
            selected = tier;
            for (const el of cards) {
              el.classList.toggle('selected', el === card);
              el.setAttribute('aria-checked', String(el === card));
            }
            paintCta();
          },
        },
        tier.key === '3m' ? h('span', { class: 'portal-paywall-tier-flag' }, 'Most popular') : null,
        h('span', { class: 'portal-paywall-tier-term' }, `${tier.months} month${tier.months === 1 ? '' : 's'}`),
        h('strong', { class: 'portal-paywall-tier-price' }, money(tier.price)),
        h('span', { class: 'portal-paywall-tier-note' }, `${money(tier.per_month)}/mo`),
        tier.save_pct ? h('span', { class: 'portal-paywall-tier-save' }, `Save ${tier.save_pct}%`) : null,
      );
      return card;
    });
    paintCta();

    const cta = h(
      'button',
      {
        class: 'btn primary block portal-paywall-cta',
        type: 'button',
        onclick: async () => {
          cta.disabled = true;
          try {
            const { checkout } = await api.portal.fitnessCheckout(selected.key);
            const proof = await payWithRazorpay(checkout);
            await api.portal.fitnessVerify(proof);
            toast('Diet & Workout unlocked — enjoy!');
            onRefresh?.();
          } catch (err) {
            // Closing the sheet is a choice, not an error — unless a failed
            // attempt came before it, which is worth telling them about.
            if (!err.cancelled || err.message !== 'Payment cancelled') {
              toast(err.message || 'The payment did not go through', 'error');
            }
          } finally {
            cta.disabled = false;
          }
        },
      },
      renderIcon('unlock', { size: 20, stroke: 2.2 }),
      ctaLabel,
      renderIcon('arrowRight', { size: 20, stroke: 2.2 }),
    );

    return [
      h(
        'div',
        { class: 'portal-paywall-pricing portal-paywall-pricing-tiers' },
        h('div', { class: 'portal-paywall-price-badge' }, renderIcon('crown', { size: 14, stroke: 2.2 }), 'Pick your plan'),
        h('div', { class: 'portal-paywall-tiers', role: 'radiogroup', 'aria-label': 'Plan length' }, ...cards),
        h(
          'p',
          { class: 'portal-paywall-secure' },
          renderIcon('lock', { size: 13, stroke: 2.4 }),
          'Instant unlock · Secure UPI payment by Razorpay',
        ),
      ),
      cta,
    ];
  }

  /* The desk as the second way in, in `both` mode — quieter than the tiers. */
  const deskAlternative = () =>
    h(
      'div',
      { class: 'portal-paywall-desk' },
      h('span', { class: 'portal-paywall-desk-icon' }, renderIcon('desk', { size: 20, stroke: 2.2 })),
      h(
        'div',
        { class: 'portal-paywall-desk-text' },
        h('strong', {}, 'Prefer to pay at the gym?'),
        h('span', {}, `Ask the front desk to activate it — ${price} / month.`),
      ),
      h(
        'button',
        { class: 'btn sm ghost', type: 'button', onclick: onRefresh },
        renderIcon('refresh', { size: 15, stroke: 2.2 }),
        'Check again',
      ),
    );

  return h(
    'div',
    { class: 'portal-tab-body' },
    h(
      'div',
      { class: 'portal-paywall' },
      h(
        'section',
        { class: 'portal-paywall-hero' },
        h(
          'div',
          { class: 'portal-paywall-copy' },
          h('div', { class: 'portal-paywall-badge' }, renderIcon('crown', { size: 15, stroke: 2.2 }), 'Premium'),
          h('h2', { class: 'portal-paywall-title' }, 'Diet & Workout ', h('span', {}, 'Tracking')),
          h('p', { class: 'portal-paywall-sub' }, status.settings.description),
          h(
            'ul',
            { class: 'portal-paywall-ticks' },
            ...['Track', 'Improve', 'Stay Fit'].map((label) =>
              h('li', {}, h('span', { class: 'portal-paywall-tick' }, renderIcon('check', { size: 11, stroke: 3 })), label),
            ),
          ),
        ),
        h('img', {
          class: 'portal-paywall-art',
          src: '/images/portal/paywall-athlete.webp',
          alt: '',
          'aria-hidden': 'true',
          loading: 'lazy',
          decoding: 'async',
        }),
      ),
      h(
        'div',
        { class: 'portal-paywall-panel' },
        h(
          'div',
          { class: 'portal-paywall-features' },
          ...[
            ['blue', 'weight', 'Log every set', 'Weights, reps and rest timers, with your last session next to each set.'],
            ['violet', 'trophy', 'Chase your records', 'Automatic 1RM estimates and a personal-record wall that fills up as you lift.'],
            ['green', 'flame', 'Hit your macros', 'Calorie and protein rings, meal by meal, plus a water tracker.'],
            ['orange', 'members', 'Coached, not guessed', 'Your gym’s trainers assign the plan and can see how you are getting on.'],
          ].map(([tone, icon, title, body]) =>
            h(
              'div',
              { class: `portal-paywall-feature tone-${tone}` },
              h('div', { class: 'portal-paywall-feature-icon' }, artIcon(icon, { size: 38 })),
              h('div', { class: 'portal-paywall-feature-text' }, h('strong', {}, title), h('p', {}, body)),
              h('span', { class: 'portal-paywall-feature-chev', 'aria-hidden': 'true' }, renderIcon('chevronRight', { size: 14, stroke: 2.4 })),
            ),
          ),
        ),
        ...(online ? onlinePricing() : deskPricing()),
        both ? deskAlternative() : null,
      ),
    ),
  );
}

/* ── Exercise progress ─────────────────────────────────────────────────── */

/** What the progress chart can plot for each way of logging (see logTypeOf),
 * each read off one session of api.portal.exerciseHistory. Weights stay in
 * kilograms until they are drawn; `kind` picks the formatting. */
const PROGRESS_METRICS = {
  weight_reps: [
    { key: 'heaviest', label: 'Heaviest Weight', kind: 'weight', read: (s) => s.heaviest_weight_kg },
    { key: '1rm', label: 'One Rep Max', kind: 'weight', read: (s) => s.best_1rm_kg },
    { key: 'set_volume', label: 'Best Set Volume', kind: 'weight', read: (s) => s.best_set_volume_kg },
    { key: 'volume', label: 'Session Volume', kind: 'weight', read: (s) => s.volume_kg },
    { key: 'reps', label: 'Total Reps', kind: 'count', read: (s) => s.total_reps },
  ],
  reps: [
    { key: 'most_reps', label: 'Most Reps', kind: 'count', read: (s) => s.most_reps },
    { key: 'reps', label: 'Total Reps', kind: 'count', read: (s) => s.total_reps },
  ],
  duration: [
    { key: 'longest', label: 'Longest Time', kind: 'time', read: (s) => s.longest_duration_seconds },
    { key: 'time', label: 'Total Time', kind: 'time', read: (s) => s.duration_seconds },
  ],
  distance_duration: [
    { key: 'distance', label: 'Distance', kind: 'distance', read: (s) => s.distance_km },
    { key: 'time', label: 'Time', kind: 'time', read: (s) => s.duration_seconds },
    // Lower is better, so a falling line is the good news.
    { key: 'pace', label: 'Best Pace', kind: 'pace', lowerIsBetter: true, read: (s) => s.best_pace_seconds_per_km ?? 0 },
  ],
};

const PROGRESS_RANGES = [
  { key: '3m', label: '3 months', days: 92 },
  { key: '1y', label: 'Year', days: 366 },
  { key: 'all', label: 'All time', days: null },
];

const shortDate = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const longDate = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * A line chart for one metric over time, drawn for a thumb: the axis zooms to
 * the data (a bench going 80 → 85 kg must look like progress, not a flat line
 * on a 0-based axis) and dragging anywhere picks the nearest session.
 */
function progressChart(points, { format, onSelect }) {
  const W = 340;
  const H = 172;
  const left = 40;
  const right = 12;
  const top = 12;
  const bottom = H - 24;
  const values = points.map((p) => p.value);
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  const pad = (hi - lo) * 0.15 || Math.max(1, hi * 0.1);
  lo = Math.max(0, lo - pad);
  hi += pad;

  const x = (i) => (points.length === 1 ? (left + W - right) / 2 : left + (i * (W - left - right)) / (points.length - 1));
  const y = (v) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);
  const coords = points.map((p, i) => [x(i), y(p.value)]);

  const ticks = [hi, (hi + lo) / 2, lo];
  const marker = svg('circle', { class: 'portal-prog-marker', r: 5.5 });
  const guide = svg('line', { class: 'portal-prog-guide', y1: top, y2: bottom });

  const select = (index) => {
    const [cx, cy] = coords[index];
    marker.setAttribute('cx', cx);
    marker.setAttribute('cy', cy);
    guide.setAttribute('x1', cx);
    guide.setAttribute('x2', cx);
    onSelect(index);
  };

  const labelIdx = points.length <= 2 ? points.map((_, i) => i) : [0, Math.floor((points.length - 1) / 2), points.length - 1];
  const chart = svg(
    'svg',
    { class: 'portal-prog-chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Progress chart' },
    ...ticks.map((v) =>
      svg(
        'g',
        {},
        svg('line', { class: 'portal-prog-grid', x1: left, x2: W - right, y1: y(v), y2: y(v) }),
        svg('text', { class: 'portal-prog-axis', x: left - 6, y: y(v) + 3.5, 'text-anchor': 'end' }, format(v, true)),
      ),
    ),
    points.length > 1
      ? svg('path', {
        class: 'portal-prog-area',
        d: `M${coords.map(([cx, cy]) => `${cx.toFixed(1)},${cy.toFixed(1)}`).join(' L')} L${coords.at(-1)[0]},${bottom} L${coords[0][0]},${bottom} Z`,
      })
      : null,
    points.length > 1 ? svg('path', { class: 'portal-prog-line', d: `M${coords.map(([cx, cy]) => `${cx.toFixed(1)},${cy.toFixed(1)}`).join(' L')}` }) : null,
    ...coords.map(([cx, cy]) => svg('circle', { class: 'portal-prog-dot', cx, cy, r: 3 })),
    ...labelIdx.map((i) =>
      svg(
        'text',
        { class: 'portal-prog-axis', x: x(i), y: H - 6, 'text-anchor': points.length === 1 ? 'middle' : i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle' },
        shortDate(points[i].date),
      ),
    ),
    guide,
    marker,
  );

  // Pointer events cover mouse, pen and touch alike; the chart is the only
  // thing on the sheet that wants a horizontal drag.
  const pick = (event) => {
    const rect = chart.getBoundingClientRect();
    const px = ((event.clientX - rect.left) / rect.width) * W;
    let best = 0;
    for (let i = 1; i < coords.length; i++) if (Math.abs(coords[i][0] - px) < Math.abs(coords[best][0] - px)) best = i;
    select(best);
  };
  chart.addEventListener('pointerdown', (event) => {
    chart.setPointerCapture?.(event.pointerId);
    pick(event);
  });
  chart.addEventListener('pointermove', (event) => {
    if (event.buttons || event.pointerType === 'mouse') pick(event);
  });

  select(points.length - 1);
  return chart;
}

/**
 * Hevy's exercise screen: Summary (a chart of any metric, the records and the
 * lifetime totals), History (every session's sets) and How to (the demo).
 * Opens from the logger card, the Add Exercise sheet and the records wall.
 */
function openExerciseDetail(exercise, { tab = 'summary' } = {}) {
  const name = exercise.exercise_name ?? exercise.name;
  const item = { ...exercise, name, exercise_name: name };
  let active = tab;
  let history = null;
  let failed = null;
  const logType = logTypeOf(item);
  const metrics = PROGRESS_METRICS[logType];
  let metric = metrics[0].key;
  let range = 'all';

  const body = h('div', { class: 'portal-exd' });
  const panel = h('div', { class: 'portal-exd-panel' });
  const tabs = h('div', { class: 'portal-exd-tabs', role: 'tablist' });

  const weightOf = (kg, axis) => (axis ? `${Math.round(toDisplayWeight(kg))}` : weightLabel(Math.round(kg * 10) / 10));
  const setText = (set) => setSummary(set, logType);
  const formatters = {
    weight: weightOf,
    count: (v) => String(Math.round(v)),
    time: (v) => durationLabel(v),
    distance: (v, axis) => (axis ? String(Math.round(v * 10) / 10) : distanceLabel(v)),
    pace: (v, axis) => (axis ? durationLabel(v) : `${durationLabel(v)} /km`),
  };

  // Leaderboards rank by weight, so only weighted exercises get the tab.
  const hasLeaderboard = logType === 'weight_reps' && leaderboardsOn;
  if (active === 'leaderboard' && !hasLeaderboard) active = 'summary';
  let boardPanel = null;
  const tabList = [
    ['summary', 'Summary'],
    ['history', 'History'],
    ['howto', 'How to'],
    ...(hasLeaderboard ? [['leaderboard', 'Leaderboard']] : []),
  ];
  if (hasLeaderboard) tabs.classList.add('is-4');

  function paintTabs() {
    clear(tabs).append(
      ...tabList.map(([key, label]) =>
        h(
          'button',
          {
            class: `portal-exd-tab${active === key ? ' active' : ''}`,
            type: 'button',
            role: 'tab',
            'aria-selected': String(active === key),
            onclick: () => {
              active = key;
              paint();
            },
          },
          label,
        ),
      ),
    );
  }

  function emptyHistory() {
    return h(
      'div',
      { class: 'portal-exd-empty' },
      h('span', { class: 'portal-exd-empty-icon' }, artIcon('trendUp', { size: 38 })),
      h('strong', {}, 'No history yet'),
      h('span', {}, `Log ${name} in a workout and your progress shows up here.`),
    );
  }

  /** The Personal Records list, in the terms this exercise is logged in. */
  function recordRows(records, recordRow) {
    if (logType === 'reps') {
      const bestSession = Math.max(0, ...history.sessions.map((s) => s.total_reps));
      return [recordRow('refresh', 'Most Reps', String(records.most_reps)), recordRow('barChart', 'Best Session Reps', String(bestSession))];
    }
    if (logType === 'duration') {
      return [
        recordRow('timer', 'Longest Time', durationLabel(records.longest_duration_seconds)),
        recordRow('barChart', 'Best Session Time', durationLabel(records.best_session_duration_seconds)),
      ];
    }
    if (logType === 'distance_duration') {
      return [
        recordRow('trendUp', 'Longest Distance', distanceLabel(records.longest_distance_km)),
        recordRow('timer', 'Longest Time', durationLabel(records.longest_duration_seconds)),
        records.best_pace_seconds_per_km ? recordRow('activity', 'Best Pace', `${durationLabel(records.best_pace_seconds_per_km)} /km`) : null,
      ];
    }
    return [
      recordRow('weight', 'Heaviest Weight', weightLabel(records.heaviest_weight_kg)),
      recordRow('target', 'Best 1RM (est.)', weightLabel(records.best_1rm_kg)),
      records.best_set
        ? recordRow('crown', 'Best Set', setText(records.best_set), `${weightLabel(records.best_set.volume_kg)} · ${shortDate(records.best_set.log_date)}`)
        : null,
      recordRow('barChart', 'Best Session Volume', weightLabel(records.best_session_volume_kg)),
      recordRow('refresh', 'Most Reps', String(records.most_reps)),
    ];
  }

  function lifetimeTotals(records) {
    const workouts = [String(records.total_sessions), records.total_sessions === 1 ? 'Workout' : 'Workouts'];
    const sets = [String(records.total_sets), 'Sets'];
    if (logType === 'reps') return [workouts, sets, [String(records.total_reps), 'Reps']];
    if (logType === 'duration') return [workouts, sets, [durationLabel(records.total_duration_seconds), 'Time']];
    if (logType === 'distance_duration') {
      return [workouts, [distanceLabel(records.total_distance_km), 'Distance'], [durationLabel(records.total_duration_seconds), 'Time']];
    }
    return [workouts, sets, [String(records.total_reps), 'Reps'], [weightLabel(records.total_volume_kg), 'Volume']];
  }

  function summaryPanel() {
    const records = history.records;
    const def = metrics.find((m) => m.key === metric);
    const cutoff = PROGRESS_RANGES.find((r) => r.key === range).days;
    const since = cutoff ? addDays(today(), -cutoff) : null;
    const points = [...history.sessions]
      .reverse()
      .filter((s) => !since || s.log_date >= since)
      .map((s) => ({ date: s.log_date, value: def.read(s) }))
      .filter((p) => p.value > 0);

    const format = formatters[def.kind];
    const valueNode = h('div', { class: 'portal-exd-value' });
    const dateNode = h('div', { class: 'portal-exd-date' });
    const changeNode = h('div', { class: 'portal-exd-change' });

    const chartCard = h(
      'div',
      { class: 'portal-exd-card' },
      h('div', { class: 'portal-exd-readout' }, h('div', {}, valueNode, dateNode), changeNode),
    );
    if (points.length) {
      const first = points[0].value;
      chartCard.append(
        progressChart(points, {
          format,
          onSelect: (index) => {
            const point = points[index];
            valueNode.textContent = format(point.value);
            dateNode.textContent = longDate(point.date);
            const delta = point.value - first;
            clear(changeNode);
            if (index > 0 && Math.abs(delta) >= 0.05) {
              const better = def.lowerIsBetter ? delta < 0 : delta > 0;
              changeNode.className = `portal-exd-change ${better ? 'up' : 'down'}`;
              changeNode.append(
                renderIcon(delta > 0 ? 'trendUp' : 'trendDown', { size: 14 }),
                `${delta > 0 ? '+' : '−'}${format(Math.abs(delta))}`,
              );
            }
          },
        }),
      );
    } else {
      valueNode.textContent = '—';
      dateNode.textContent = 'Nothing logged in this period';
    }
    chartCard.append(
      h(
        'div',
        { class: 'portal-exd-ranges' },
        ...PROGRESS_RANGES.map((r) =>
          h(
            'button',
            {
              class: `portal-exd-range${r.key === range ? ' active' : ''}`,
              type: 'button',
              onclick: () => {
                range = r.key;
                paint();
              },
            },
            r.label,
          ),
        ),
      ),
    );

    const metricChips = h(
      'div',
      { class: 'portal-exd-metrics' },
      ...metrics.map((m) =>
        h(
          'button',
          {
            class: `portal-pick-chip${m.key === metric ? ' active' : ''}`,
            type: 'button',
            onclick: () => {
              metric = m.key;
              paint();
            },
          },
          m.label,
        ),
      ),
    );

    const recordRow = (icon, label, value, sub) =>
      h(
        'div',
        { class: 'portal-exd-record' },
        h('span', { class: 'portal-exd-record-icon' }, artIcon(icon, { size: 22 })),
        h('span', { class: 'portal-exd-record-label' }, label),
        h('span', { class: 'portal-exd-record-value' }, value, sub ? h('small', {}, sub) : null),
      );

    return h(
      'div',
      { class: 'portal-exd-summary' },
      metricChips,
      chartCard,
      h('h3', { class: 'portal-exd-heading' }, renderIcon('trophy', { size: 17 }), 'Personal Records'),
      h('div', { class: 'portal-exd-card is-list' }, ...recordRows(records, recordRow)),
      h('h3', { class: 'portal-exd-heading' }, renderIcon('activity', { size: 17 }), 'Lifetime'),
      h(
        'div',
        { class: 'portal-exd-totals' },
        ...lifetimeTotals(records).map(([value, label]) => h('div', {}, h('strong', {}, value), h('span', {}, label))),
      ),
      records.first_logged_on
        ? h('p', { class: 'portal-exd-foot' }, `First logged ${longDate(records.first_logged_on)} · last ${longDate(records.last_logged_on)}`)
        : null,
    );
  }

  function historyPanel() {
    // The set column, the small figure beside it and the session's footer.
    const pace = (set) =>
      set.distance_km > 0 && set.duration_seconds > 0 ? `${durationLabel(set.duration_seconds / set.distance_km)} /km` : '';
    const column = {
      weight_reps: {
        label: 'Weight & reps',
        extra: '1RM',
        extraOf: (set) => (set.set_type === 'warmup' ? '—' : weightLabel(set.est_1rm_kg)),
        foot: (s) => `Volume ${weightLabel(s.volume_kg)} · ${s.total_reps} reps`,
      },
      reps: { label: 'Reps', extra: '', extraOf: () => '', foot: (s) => `${s.total_reps} reps` },
      duration: { label: 'Time', extra: '', extraOf: () => '', foot: (s) => `Total ${durationLabel(s.duration_seconds)}` },
      distance_duration: {
        label: 'Distance & time',
        extra: 'Pace',
        extraOf: pace,
        foot: (s) => `${distanceLabel(s.distance_km)} · ${durationLabel(s.duration_seconds)}`,
      },
    }[logType];
    return h(
      'div',
      { class: 'portal-exd-history' },
      ...history.sessions.map((session) => {
        let working = 0;
        return h(
          'div',
          { class: 'portal-exd-card portal-exd-session' },
          h(
            'div',
            { class: 'portal-exd-session-head' },
            h('div', {}, h('strong', {}, session.workout_name), h('span', {}, longDate(session.log_date))),
            session.has_pr ? h('span', { class: 'portal-exd-pr' }, renderIcon('trophy', { size: 13 }), 'PR') : null,
          ),
          h('div', { class: 'portal-exd-set is-head' }, h('span', {}, 'Set'), h('span', {}, column.label), h('span', {}, column.extra)),
          ...session.sets.map((set) => {
            if (set.set_type !== 'warmup') working += 1;
            const type = SET_TYPES.find((t) => t.key === set.set_type);
            return h(
              'div',
              { class: `portal-exd-set${set.is_pr ? ' is-pr' : ''}` },
              h('span', { class: `portal-set-type t-${set.set_type}` }, set.set_type === 'normal' ? String(working) : (type?.short ?? '')),
              h('span', {}, setText(set), set.is_pr ? renderIcon('trophy', { size: 13 }) : null),
              h('span', { class: 'muted' }, column.extraOf(set)),
            );
          }),
          h('div', { class: 'portal-exd-session-foot' }, column.foot(session)),
        );
      }),
    );
  }

  function paint() {
    paintTabs();
    clear(panel);
    if (active === 'summary') panel.append(...[summaryDemo, summaryActions].filter(Boolean));
    if (active === 'howto') {
      panel.append(exerciseDemoBody(item));
      return;
    }
    if (active === 'leaderboard') {
      // Built once so switching tabs keeps the chosen metric and period.
      boardPanel ??= leaderboardPanel(item);
      panel.append(boardPanel);
      return;
    }
    if (failed) {
      panel.append(h('div', { class: 'portal-empty' }, failed));
      return;
    }
    if (!history) {
      panel.append(h('div', { class: 'portal-loading' }, 'Loading…'));
      return;
    }
    if (!history.sessions.length) {
      panel.append(emptyHistory());
      return;
    }
    panel.append(active === 'summary' ? summaryPanel() : historyPanel());
  }

  // Built once and moved between paints, so tapping a metric or a range
  // doesn't restart the clip.
  const summaryDemo = demoStage(item);
  const summaryActions = h('div', { class: 'portal-demo-actions' }, youtubeHowToLink(item));

  const subtitle = [item.muscle_group, item.equipment].filter(Boolean).map(titleCase).join(' · ');
  body.append(
    h(
      'div',
      { class: 'portal-exd-hero' },
      summaryDemo ? null : pickerThumb(item),
      h('div', { class: 'portal-pick-text' }, h('span', { class: 'portal-pick-sub' }, subtitle), h('span', { class: 'portal-exd-hint' }, 'Tap the chart to see any session')),
    ),
    tabs,
    panel,
  );
  paint();
  openModal({ title: name, className: 'portal-pick-modal portal-exd-modal', body });

  api.portal
    .exerciseHistory(name)
    .then((res) => {
      history = res;
      paint();
    })
    .catch((err) => {
      failed = err.message || 'Could not load this exercise’s history';
      paint();
    });
}

/* ── Gym leaderboards ──────────────────────────────────────────────────── */

/** Whether this gym has leaderboards on; refreshed every time the Workout tab
 * loads (from /workouts/prs). Starts on so a deep link still shows the tab. */
let leaderboardsOn = true;

const LB_METRICS = [
  { key: 'heaviest', label: 'Heaviest Weight', short: 'Heaviest' },
  { key: 'e1rm', label: 'One Rep Max', short: '1RM' },
  { key: 'volume', label: 'Best Set (Volume)', short: 'Volume' },
];
const LB_PERIODS = [
  { key: 'month', label: 'This month' },
  { key: 'all', label: 'All time' },
];

function lbAvatar(row, className = '') {
  const [first = '', second = ''] = String(row?.name ?? '').split(' ');
  return row?.photo_url
    ? h('img', { class: `portal-lb-avatar ${className}`, src: row.photo_url, alt: '', loading: 'lazy' })
    : h('span', { class: `portal-lb-avatar is-initials ${className}` }, initials(first, second));
}

const ordinal = (n) => {
  const tail = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
  return h('span', { class: 'portal-lb-ordinal' }, String(n), h('sup', {}, tail));
};

/** The one-time "show me on the board?" sheet, with a nickname field. */
function openLeaderboardJoin(settings, onSaved) {
  const nameInput = h('input', {
    class: 'input',
    type: 'text',
    maxlength: 30,
    placeholder: settings.default_name,
    value: settings.display_name ?? '',
  });
  const save = async (show) => {
    try {
      const saved = await api.portal.saveLeaderboardSettings({ show_on_leaderboard: show, display_name: nameInput.value.trim() });
      closeModal();
      toast(show ? 'You’re on your gym’s leaderboard' : 'You’re hidden from the leaderboard');
      onSaved?.(saved);
    } catch (err) {
      toast(err.message || 'Could not save', 'error');
    }
  };
  openModal({
    title: 'Gym leaderboard',
    icon: 'trophy',
    className: 'portal-lb-join-modal',
    body: h(
      'div',
      { class: 'portal-lb-join' },
      h('p', {}, 'Show your best lifts on your gym’s leaderboard? Only members of your gym can see it, and you can hide yourself any time.'),
      h('label', { class: 'portal-lb-join-label' }, 'Name others see'),
      nameInput,
      h('small', { class: 'muted' }, `Leave blank to show as “${settings.default_name}”.`),
    ),
    footer: h(
      'div',
      { class: 'portal-lb-join-actions' },
      h('button', { class: 'btn', type: 'button', onclick: () => save(false) }, settings.show_on_leaderboard ? 'Hide me' : 'Not now'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => save(true) }, settings.show_on_leaderboard ? 'Save' : 'Join leaderboard'),
    ),
  });
}

function lbSegment(options, current, onPick, className = '') {
  return h(
    'div',
    { class: `portal-lb-seg ${className}` },
    ...options.map((o) =>
      h('button', { class: `portal-pick-chip${o.key === current ? ' active' : ''}`, type: 'button', onclick: () => onPick(o.key) }, o.short ?? o.label),
    ),
  );
}

/** One ranked row; `onOpen` is null for the viewer's own row. */
function lbRow(row, onOpen) {
  const medal = row.rank <= 3 ? ` medal-${row.rank}` : '';
  return h(
    onOpen ? 'button' : 'div',
    { class: `portal-lb-row${row.is_me ? ' is-me' : ''}`, type: onOpen ? 'button' : undefined, onclick: onOpen ?? undefined },
    h('span', { class: `portal-lb-rank${medal}` }, String(row.rank)),
    lbAvatar(row),
    h('span', { class: 'portal-lb-name' }, row.name),
    h('span', { class: 'portal-lb-value' }, weightLabel(row.value_kg)),
  );
}

/**
 * The Leaderboard tab of the exercise screen: this gym's members ranked on one
 * exercise. Tapping someone opens the head-to-head.
 */
function leaderboardPanel(item) {
  const name = item.exercise_name ?? item.name;
  let metric = 'heaviest';
  let period = 'month';
  let data = null;
  let failed = null;
  let seq = 0;
  const root = h('div', { class: 'portal-lb' });

  async function load() {
    const mine = ++seq;
    data = null;
    failed = null;
    paint();
    try {
      const res = await api.portal.leaderboard({ exercise: name, metric, period });
      if (mine !== seq) return;
      data = res;
    } catch (err) {
      if (mine !== seq) return;
      failed = err.message || 'Could not load the leaderboard';
    }
    paint();
  }

  async function openJoin() {
    try {
      openLeaderboardJoin(await api.portal.leaderboardSettings(), load);
    } catch (err) {
      toast(err.message || 'Could not load your settings', 'error');
    }
  }

  function paint() {
    const def = LB_METRICS.find((m) => m.key === metric);
    clear(root).append(
      lbSegment(LB_METRICS, metric, (key) => {
        metric = key;
        load();
      }),
      lbSegment(LB_PERIODS, period, (key) => {
        period = key;
        load();
      }, 'is-period'),
      h(
        'div',
        { class: 'portal-lb-head' },
        h('h3', {}, `Leaderboard · ${def.label}`),
        data?.joined ? h('button', { class: 'portal-lb-settings', type: 'button', onclick: openJoin, 'aria-label': 'Leaderboard settings' }, renderIcon('settings', { size: 16 })) : null,
      ),
      h('p', { class: 'portal-lb-sub' }, `Members of your gym · ${LB_PERIODS.find((p) => p.key === period).label}`),
    );
    if (failed) return root.append(h('div', { class: 'portal-empty' }, failed));
    if (!data) return root.append(h('div', { class: 'portal-loading' }, 'Loading…'));

    if (data.blocked) {
      root.append(
        h(
          'div',
          { class: 'portal-lb-joincard is-blocked' },
          h('span', { class: 'portal-lb-joincard-icon' }, renderIcon('eyeOff', { size: 20 })),
          h('div', {}, h('strong', {}, 'You’re not on the leaderboard'), h('span', {}, 'Your gym has taken you off it. Ask the front desk if you think this is a mistake.')),
        ),
      );
    } else if (!data.joined) {
      root.append(
        h(
          'div',
          { class: 'portal-lb-joincard' },
          h('span', { class: 'portal-lb-joincard-icon' }, artIcon('trophy', { size: 28 })),
          h(
            'div',
            {},
            h('strong', {}, data.me ? `You’d be #${data.me.rank} here` : 'Join your gym’s leaderboard'),
            h('span', {}, 'Others at your gym can’t see you until you join.'),
          ),
          h('button', { class: 'btn primary sm', type: 'button', onclick: openJoin }, 'Join'),
        ),
      );
    }

    if (!data.items.length) {
      root.append(
        h(
          'div',
          { class: 'portal-exd-empty' },
          h('span', { class: 'portal-exd-empty-icon' }, artIcon('trophy', { size: 38 })),
          h('strong', {}, 'No one on the board yet'),
          h('span', {}, period === 'month' ? `Log ${name} this month to take first place.` : `Log ${name} to take first place.`),
        ),
      );
      return root;
    }

    const list = h('div', { class: 'portal-lb-list' });
    for (const row of data.items) list.append(lbRow(row, row.is_me ? null : () => openLeaderboardCompare(item, row.member_id, period)));
    // The viewer below the cut, or ranked-if-joined, pinned at the bottom.
    if (data.me && !data.items.some((r) => r.is_me)) {
      list.append(h('div', { class: 'portal-lb-gap' }, '•••'), lbRow({ ...data.me, name: data.joined ? 'You' : 'You (hidden)' }, null));
    }
    root.append(list);
    return root;
  }

  load();
  return root;
}

/** Opened from a leaderboard row: the comparison on that exercise. */
function openLeaderboardCompare(item, memberId, period = 'all') {
  return openMemberCompare(memberId, { exercise: item.exercise_name ?? item.name, period });
}

/**
 * Head-to-head with one gym member, in the order Hevy lays it out: the two of
 * you with VS between, the exercise (tap to switch to another you've both
 * logged), three pairs of bars, and where you both sit on that board.
 * Without `exercise`, the server picks the lift you both trained most recently.
 */
async function openMemberCompare(memberId, { exercise = null, period = 'all' } = {}) {
  let res;
  try {
    res = await api.portal.leaderboardCompare({ exercise: exercise || undefined, member_id: memberId, period });
  } catch (err) {
    toast(err.message || 'Could not load the comparison', 'error');
    return;
  }
  const body = h('div', { class: 'portal-cmp' });
  let seq = 0;

  async function reload(next) {
    const mine = ++seq;
    body.classList.add('is-loading');
    try {
      const fresh = await api.portal.leaderboardCompare({ member_id: memberId, ...next });
      if (mine !== seq) return;
      res = fresh;
      paint();
    } catch (err) {
      toast(err.message || 'Could not load the comparison', 'error');
    } finally {
      if (mine === seq) body.classList.remove('is-loading');
    }
  }

  const exerciseItem = () => ({ name: res.exercise_name, exercise_name: res.exercise_name, muscle_group: res.muscle_group, equipment: res.equipment });

  function pickExercise() {
    const list = h(
      'div',
      { class: 'portal-lb-boards' },
      ...res.shared_exercises.map((e) => {
        const item = { name: e.exercise_name, muscle_group: e.muscle_group, equipment: e.equipment };
        const current = res.exercise_name && e.exercise_name.toLowerCase() === res.exercise_name.toLowerCase();
        return h(
          'button',
          {
            class: `portal-lb-board${current ? ' is-current' : ''}`,
            type: 'button',
            onclick: () => {
              closeModal();
              reload({ exercise: e.exercise_name, period: res.period });
            },
          },
          pickerThumb(item),
          h('div', { class: 'portal-lb-board-text' }, h('strong', {}, e.exercise_name), e.muscle_group ? h('span', {}, titleCase(e.muscle_group)) : null),
          renderIcon(current ? 'check' : 'chevronRight', { size: 16 }),
        );
      }),
    );
    openModal({
      title: 'Exercises you both do',
      className: 'portal-pick-modal portal-lb-modal',
      body: res.shared_exercises.length ? list : h('div', { class: 'portal-empty' }, 'You haven’t logged any of the same exercises yet.'),
    });
  }

  function side(person, who) {
    return h(
      'div',
      { class: `portal-cmp-side${who === 'me' ? ' is-me' : ''}` },
      lbAvatar(person, 'is-large'),
      h('strong', {}, who === 'me' ? 'You' : person.name),
      res.stronger === who ? h('span', { class: 'portal-cmp-badge' }, 'STRONGER') : null,
    );
  }

  function bars() {
    // 1RM first, as Hevy orders it: the "stronger" call is made on it.
    const order = ['e1rm', 'heaviest', 'volume'];
    return [...res.metrics]
      .sort((a, b) => order.indexOf(a.metric) - order.indexOf(b.metric))
      .map((m) => {
        const def = LB_METRICS.find((d) => d.key === m.metric);
        const top = Math.max(m.mine, m.theirs) || 1;
        const bar = (value, me) =>
          h(
            'div',
            { class: `portal-cmp-bar${me ? ' is-me' : ''}` },
            lbAvatar(me ? res.me : res.them, 'is-tiny'),
            h('div', { class: 'portal-cmp-track' }, h('i', { style: `width:${Math.max(4, (value / top) * 100)}%` })),
            h('span', {}, value ? weightLabel(value) : '—'),
          );
        let change = null;
        if (m.gap_pct !== 0 && m.mine && m.theirs) {
          const behind = m.gap_pct > 0;
          change = h(
            'span',
            { class: `portal-cmp-change ${behind ? 'down' : 'up'}` },
            renderIcon(behind ? 'trendDown' : 'trendUp', { size: 14 }),
            `${Math.abs(m.gap_pct)}%`,
          );
        }
        return h('div', { class: 'portal-cmp-metric' }, h('div', { class: 'portal-cmp-metric-head' }, def.label, change), bar(m.mine, true), bar(m.theirs, false));
      });
  }

  /** Their row and yours on this exercise's board, "•••" between when apart. */
  function miniBoard() {
    const { them, me } = res.board ?? {};
    if (!them && !me) return null;
    const card = (row, isMe) =>
      h(
        'div',
        { class: `portal-cmp-rankcard${isMe ? ' is-me' : ''}` },
        h('span', { class: 'portal-cmp-rank' }, ordinal(row.rank)),
        lbAvatar(row),
        h('span', { class: 'portal-lb-name' }, isMe ? 'You' : row.name),
        h('span', { class: 'portal-lb-value' }, weightLabel(row.value_kg)),
      );
    const rows = [them && { row: them, isMe: false }, me && { row: me, isMe: true }].filter(Boolean).sort((a, b) => a.row.rank - b.row.rank);
    const out = [];
    rows.forEach((r, i) => {
      if (i > 0 && r.row.rank - rows[i - 1].row.rank > 1) out.push(h('div', { class: 'portal-lb-gap is-plain' }, '•••'));
      out.push(card(r.row, r.isMe));
    });
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'portal-cmp-section-head' },
        h('h3', { class: 'portal-cmp-section' }, 'Gym Leaderboard'),
        h(
          'button',
          { class: 'portal-section-link', type: 'button', onclick: () => openExerciseDetail(exerciseItem(), { tab: 'leaderboard' }) },
          'View all',
          renderIcon('arrowRight', { size: 14 }),
        ),
      ),
      h('p', { class: 'portal-lb-sub is-tight' }, `Heaviest weight · ${res.board.total} ${res.board.total === 1 ? 'member' : 'members'}`),
      h('div', { class: 'portal-cmp-ranks' }, ...out),
    );
  }

  function paint() {
    const hero = h('div', { class: 'portal-cmp-hero' }, side(res.me, 'me'), h('span', { class: 'portal-cmp-vs' }, 'VS'), side(res.them, 'them'));
    const periods = lbSegment(LB_PERIODS, res.period, (key) => reload({ exercise: res.exercise_name || undefined, period: key }), 'is-period');

    if (!res.exercise_name) {
      clear(body).append(
        hero,
        periods,
        h(
          'div',
          { class: 'portal-exd-empty' },
          h('span', { class: 'portal-exd-empty-icon' }, artIcon('weight', { size: 38 })),
          h('strong', {}, 'Nothing to compare yet'),
          h(
            'span',
            {},
            res.period === 'month'
              ? `You and ${res.them.name} haven’t logged the same exercise this month. Try All time.`
              : `You and ${res.them.name} haven’t logged the same weighted exercise yet.`,
          ),
        ),
      );
      return;
    }

    const item = exerciseItem();
    clear(body).append(
      hero,
      h('h3', { class: 'portal-cmp-section' }, 'Exercise'),
      h(
        'button',
        { class: 'portal-cmp-exercise', type: 'button', onclick: pickExercise, title: 'Compare another exercise' },
        pickerThumb(item),
        h('div', { class: 'portal-pick-text' }, h('strong', {}, res.exercise_name), res.muscle_group ? h('span', { class: 'portal-pick-sub' }, titleCase(res.muscle_group)) : null),
        res.shared_exercises.length > 1 ? h('span', { class: 'portal-cmp-more' }, `${res.shared_exercises.length} shared`) : null,
        renderIcon('chevronRight', { size: 18 }),
      ),
      h('div', { class: 'portal-cmp-section-head' }, h('h3', { class: 'portal-cmp-section' }, 'Comparison'), periods),
      ...bars(),
      miniBoard(),
    );
  }

  paint();
  openModal({ title: 'Comparison', className: 'portal-pick-modal portal-cmp-modal', body });
}

/** Search this gym's leaderboard members and pick one to compare with. */
async function openCompareMemberPicker() {
  const search = h('input', { class: 'input portal-cmp-search', type: 'search', placeholder: 'Search members', autocomplete: 'off' });
  const list = h('div', { class: 'portal-lb-list' });
  const body = h('div', { class: 'portal-lb' }, search, list);
  let seq = 0;
  let timer = null;

  async function load() {
    const mine = ++seq;
    let res;
    try {
      res = await api.portal.leaderboardMembers({ q: search.value.trim() || undefined });
    } catch (err) {
      if (mine === seq) clear(list).append(h('div', { class: 'portal-empty' }, err.message || 'Could not load members'));
      return;
    }
    if (mine !== seq) return;
    clear(list);
    if (!res.items.length) {
      list.append(
        h(
          'div',
          { class: 'portal-empty' },
          search.value.trim() ? 'No one by that name on the leaderboard.' : 'No one else at your gym has joined the leaderboard yet.',
        ),
      );
      return;
    }
    for (const m of res.items) {
      list.append(
        h(
          'button',
          { class: 'portal-lb-row is-member', type: 'button', onclick: () => openMemberCompare(m.member_id) },
          lbAvatar(m),
          h(
            'span',
            { class: 'portal-lb-name' },
            m.name,
            h('small', {}, m.last_workout ? `${m.workouts} ${m.workouts === 1 ? 'workout' : 'workouts'} · last ${shortDate(m.last_workout)}` : 'No workouts yet'),
          ),
          h('span', { class: 'portal-lb-vs' }, 'VS'),
        ),
      );
    }
  }

  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(load, 220);
  });
  openModal({ title: 'Compare with a member', className: 'portal-pick-modal portal-lb-modal', body });
  load();
}

/** Every board at the gym: the featured lifts and anything enough members train. */
async function openLeaderboardHub() {
  let metric = 'heaviest';
  let period = 'month';
  const body = h('div', { class: 'portal-lb portal-lb-hub' });
  openModal({ title: 'Gym leaderboard', className: 'portal-pick-modal portal-lb-modal', body });

  async function load() {
    clear(body).append(h('div', { class: 'portal-loading' }, 'Loading…'));
    let res;
    try {
      res = await api.portal.leaderboardHub({ metric, period });
    } catch (err) {
      clear(body).append(h('div', { class: 'portal-empty' }, err.message || 'Could not load the leaderboard'));
      return;
    }
    clear(body).append(
      lbSegment(LB_METRICS, metric, (key) => {
        metric = key;
        load();
      }),
      lbSegment(LB_PERIODS, period, (key) => {
        period = key;
        load();
      }, 'is-period'),
      res.settings.show_on_leaderboard
        ? h(
          'button',
          { class: 'portal-lb-visibility', type: 'button', onclick: () => openLeaderboardJoin(res.settings, load) },
          renderIcon('eye', { size: 15 }),
          `Visible as ${res.settings.display_name || res.settings.default_name}`,
        )
        : h(
          'div',
          { class: 'portal-lb-joincard' },
          h('span', { class: 'portal-lb-joincard-icon' }, artIcon('trophy', { size: 28 })),
          h('div', {}, h('strong', {}, 'Join your gym’s leaderboard'), h('span', {}, 'See where you rank and compare lifts with other members.')),
          h('button', { class: 'btn primary sm', type: 'button', onclick: () => openLeaderboardJoin(res.settings, load) }, 'Join'),
        ),
      h(
        'button',
        { class: 'portal-lb-entry is-compare', type: 'button', onclick: openCompareMemberPicker },
        h('span', { class: 'portal-lb-entry-icon is-vs' }, 'VS'),
        h('span', { class: 'portal-lb-entry-text' }, h('strong', {}, 'Compare with a member'), h('span', {}, 'Go head to head with anyone at your gym')),
        renderIcon('chevronRight', { size: 18 }),
      ),
      h(
        'div',
        { class: 'portal-lb-boards' },
        ...res.items.map((board) =>
          h(
            'button',
            {
              class: 'portal-lb-board',
              type: 'button',
              onclick: () => openExerciseDetail({ name: board.exercise_name, muscle_group: board.muscle_group, equipment: board.equipment }, { tab: 'leaderboard' }),
            },
            pickerThumb({ name: board.exercise_name, muscle_group: board.muscle_group, equipment: board.equipment }),
            h(
              'div',
              { class: 'portal-lb-board-text' },
              h('strong', {}, board.exercise_name),
              h(
                'span',
                {},
                board.leader
                  ? `👑 ${board.leader.name} · ${weightLabel(board.leader.value_kg)}`
                  : 'No one yet. Take first place',
              ),
            ),
            board.me ? h('span', { class: 'portal-lb-board-rank' }, ordinal(board.me.rank)) : null,
            renderIcon('chevronRight', { size: 16 }),
          ),
        ),
      ),
    );
  }
  load();
}

/* ── Rest timer ────────────────────────────────────────────────────────── */

/**
 * The floating countdown between sets.
 *
 * One instance per active session rather than one per set: only one rest can be
 * running at a time, and a per-set timer would leave stray intervals behind
 * every time the set table repainted.
 *
 * The running rest is handed to `save` as `{ ends_at, total }` and read back
 * through `load`, so it lives in the session state: a trip to the Diet or
 * Store tab and back picks the countdown up where the clock says it is,
 * instead of losing it. detach() is what the session's teardown calls — it
 * stops the interval without forgetting the rest; stop() forgets it.
 */
function restTimer({ load = () => null, save = () => { } } = {}) {
  const label = h('div', { class: 'portal-rest-time' }, '0:00');
  const bar = h('i');
  const node = h(
    'div',
    { class: 'portal-rest-timer hidden' },
    h(
      'div',
      { class: 'portal-rest-row' },
      h('button', { class: 'portal-rest-adj', type: 'button', title: 'Take off 15 seconds', onclick: () => extend(-15) }, '−15'),
      label,
      h('button', { class: 'portal-rest-adj', type: 'button', title: 'Add 15 seconds', onclick: () => extend(15) }, '+15'),
      h('button', { class: 'portal-rest-skip', type: 'button', title: 'Skip rest', onclick: () => stop() }, 'Skip'),
    ),
    h('div', { class: 'portal-rest-bar' }, bar),
  );

  let interval = null;
  let hideTimeout = null;
  let endsAt = 0;
  let total = 0;
  // Runs every 250ms, so a plain "remaining === 3" check would fire the tick
  // sound up to four times for the same second — this remembers the last
  // second it already sounded for.
  let lastTickSecond = null;

  function tick() {
    const remaining = Math.max(0, Math.round((endsAt - Date.now()) / 1000));
    label.textContent = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
    bar.style.width = `${total ? Math.min(remaining / total, 1) * 100 : 0}%`;
    node.classList.toggle('urgent', remaining <= 10 && remaining > 0);

    if (remaining !== lastTickSecond) {
      lastTickSecond = remaining;
      if ((remaining === 3 || remaining === 2 || remaining === 1) && !appInBackground()) {
        sound.playRestTick();
        node.classList.add('tick');
        setTimeout(() => node.classList.remove('tick'), 220);
      }
    }

    if (remaining <= 0) {
      clearInterval(interval);
      interval = null;
      save(null);
      node.classList.add('done');
      if (!appInBackground()) sound.playRestEnd();
      // Only hides: the rest is already forgotten above, and a delayed save
      // could land after Finish has cleared the session.
      hideTimeout = setTimeout(hide, 2500);
    }
  }

  function hide() {
    clearTimeout(hideTimeout);
    hideTimeout = null;
    node.classList.add('hidden');
    node.classList.remove('done', 'urgent');
  }

  function run() {
    clearInterval(interval);
    clearTimeout(hideTimeout);
    lastTickSecond = null;
    node.classList.remove('hidden', 'done');
    tick();
    // Wall-clock driven, not a decrementing counter: a phone that sleeps
    // mid-rest must come back showing the real remaining time.
    interval = setInterval(tick, 250);
  }

  function start(seconds) {
    if (!seconds) return;
    total = seconds;
    endsAt = Date.now() + seconds * 1000;
    save({ ends_at: endsAt, total });
    if (!appInBackground()) sound.playRestStart();
    run();
  }

  /** Picks up a rest saved before the member left the tab. One that ran out
   * while they were away is simply dropped — no late beep on return. */
  function resume() {
    const saved = load();
    if (!saved || !(saved.ends_at > Date.now())) {
      if (saved) save(null);
      return;
    }
    endsAt = saved.ends_at;
    total = saved.total || Math.ceil((endsAt - Date.now()) / 1000);
    run();
  }

  function extend(seconds) {
    if (!interval) return seconds > 0 ? start(seconds) : undefined;
    endsAt += seconds * 1000;
    total = Math.max(1, total + seconds);
    // −15 past zero is the same as skipping.
    if (endsAt <= Date.now()) return stop();
    save({ ends_at: endsAt, total });
    return tick();
  }

  function detach() {
    clearInterval(interval);
    interval = null;
    clearTimeout(hideTimeout);
  }

  function stop() {
    detach();
    save(null);
    hide();
  }

  return { node, start, stop, resume, detach, extend };
}

/* ── Active workout session ────────────────────────────────────────────── */

/** A session in progress, kept on the device and mirrored to the account.
 *
 * Workout history only takes a finished workout (see the POST in
 * routes/portal.js), so a closed tab or a dropped connection mid-session would
 * otherwise lose an hour of logging. Restoring it is what makes leaving the tab
 * to check a plan safe, and the account copy is what lets a session started on
 * one phone carry on from another. The longer delay batches the burst of
 * writes a set's weight and reps make as they are typed. */
const syncedSession = memberSynced('active_workout', 'portal.activeWorkout', {
  delay: 1500,
  legacyKey: 'gymbook.portal.activeWorkout',
});
const activeSession = {
  read() {
    const state = syncedSession.read();
    if (!state || !Array.isArray(state.exercises)) return null;
    // The typed weight boxes hold this device's unit, but the unit is a
    // per-device choice and the session follows the account: a set typed in
    // kg on one phone arrives here as "17.69" under an lb header. The kilograms
    // are the truth, so any box that no longer matches them is re-derived.
    for (const set of state.exercises.flatMap((ex) => ex.sets ?? [])) {
      const shown = set.weight_display;
      if (shown === '' || shown == null || !(Number(set.weight_kg) > 0)) continue;
      if (Math.abs(toKg(Number(shown)) - Number(set.weight_kg)) > 0.05) {
        set.weight_display = String(toDisplayWeight(Number(set.weight_kg)));
      }
    }
    return state;
  },
  // Every change goes through here, so this is also where the phone's
  // workout notification (liveWorkout.js) is kept in step.
  write: (state) => {
    syncedSession.write(state);
    syncLiveWorkout(liveNotificationContent(state));
  },
  clear: () => {
    syncedSession.write(null);
    syncLiveWorkout(null);
  },
  /** Picks up a session started, changed or finished on another device. */
  async pull() {
    const changed = await syncedSession.pull();
    if (changed) syncLiveWorkout(liveNotificationContent(activeSession.read()));
    return changed;
  },
};

/**
 * The greyed-out placeholders in a set are last session's numbers, and a box
 * left blank means "same as last time" — so ticking the set copies them in for
 * real. Shared by the logger's tick and the notification's Complete Set.
 */
function fillSetFromPrevious(exercise, set) {
  const type = logTypeOf(exercise);
  const previous = exercise.previous;
  if (!previous || setSummary(previous, type) === '—') return;
  const isBlank = (value) => value === '' || value == null || Number(value) === 0;
  if (type === 'weight_reps' && (set.weight_display === '' || set.weight_display == null)) {
    set.weight_display = String(toDisplayWeight(previous.weight_kg));
    set.weight_kg = previous.weight_kg;
  }
  if ((type === 'weight_reps' || type === 'reps') && isBlank(set.reps)) set.reps = previous.reps;
  if ((type === 'duration' || type === 'distance_duration') && isBlank(set.duration_seconds) && !set.timer_started_at) {
    set.duration_seconds = previous.duration_seconds || 0;
  }
  if (type === 'distance_duration' && isBlank(set.distance_km) && previous.distance_km) {
    set.distance_km = String(previous.distance_km);
  }
}

/** The set the member is on: the first not yet ticked in the exercise they
 * last ticked a set of, or — that one done — in the next exercise down that
 * still has one, coming back round to any they skipped. Plan order alone would
 * pin an exercise the member skipped to the notification. Null once every set
 * is done. */
function currentSetOf(state) {
  const { exercises } = state;
  const open = (ex) => ex.sets.some((set) => !set.completed);
  let lastAt = 0;
  let last = -1;
  exercises.forEach((ex, i) => {
    for (const set of ex.sets) {
      if (set.completed && Number(set.completed_at) > lastAt) {
        lastAt = Number(set.completed_at);
        last = i;
      }
    }
  });
  const from = Math.max(last, 0);
  const order = [...exercises.slice(from), ...exercises.slice(0, from)];
  const exercise = order.find(open);
  if (!exercise) return null;
  const index = exercise.sets.findIndex((set) => !set.completed);
  return { exercise, set: exercise.sets[index], index };
}

/** The app is open but not on screen. The workout notification rings the end
 * of a rest then, so the page's own beeps would only double it up. */
const appInBackground = () => isNativeApp && document.visibilityState === 'hidden';

/** The exercise's picture for the notification: the gym's uploaded demo (a
 * video gives a frame of itself), else the bundled drawing. */
function exercisePicture(exercise) {
  if (exercise.media_url) return { url: exercise.media_url, type: exercise.media_type };
  const thumb = EXERCISE_THUMBS[String(exercise.exercise_name).trim().toLowerCase()];
  return thumb ? { url: `/images/workout/ex-${thumb}.png`, type: 'image' } : null;
}

/**
 * What the Android app's ongoing notification says about a session (see
 * liveWorkout.js), Hevy's two faces: "Squat (Barbell) / Set 1/3 - 37 kg x 11
 * reps" with Complete Set, and while resting "Next: Set 2 of 3 (37 kg x 10
 * reps)" over a "Rest 1:03" bar with Skip, -15s and +15s. The session
 * stopwatch runs in the header throughout. The numbers are what a tick would
 * log — typed in, or last session's.
 */
function liveNotificationContent(state) {
  if (!state) return null;
  if (state.paused_at) {
    return { title: state.workout_name, body: `Workout paused at ${clockFrom(sessionSeconds(state))}`, actions: [] };
  }
  const stopwatch = { base: state.started_at + (state.paused_ms || 0), countDown: false };
  const current = currentSetOf(state);
  if (!current) {
    const anySets = state.exercises.some((ex) => ex.sets.length);
    return {
      title: state.workout_name,
      body: anySets ? 'All sets done — open the app to finish' : 'Workout in progress',
      chronometer: stopwatch,
      actions: [],
    };
  }

  const { exercise, set, index } = current;
  const planned = { ...set };
  fillSetFromPrevious(exercise, planned);
  const type = logTypeOf(exercise);
  let what;
  if (type === 'weight_reps' || type === 'reps') {
    const kg = type === 'weight_reps' ? Number(planned.weight_kg) || 0 : 0;
    const reps = Number(planned.reps) || 0;
    what = [kg > 0 ? weightLabel(kg) : null, reps > 0 ? `${reps} reps` : null].filter(Boolean).join(' x ');
  } else {
    const summary = setSummary(planned, type);
    what = summary === '—' ? '' : summary;
  }
  const warmup = set.set_type === 'warmup' ? ' (warm-up)' : '';
  const label = `Set ${index + 1}/${exercise.sets.length}${warmup}`;
  const setLine = what ? `${label} - ${what}` : label;
  const nextLine = `Next: Set ${index + 1} of ${exercise.sets.length}${warmup}${what ? ` (${what})` : ''}`;

  const lifting = {
    title: exercise.exercise_name,
    body: setLine,
    picture: exercisePicture(exercise),
    chronometer: stopwatch,
    actions: [{ id: 'complete', label: 'Complete Set' }],
  };
  const restEndsAt = state.rest?.ends_at > Date.now() ? state.rest.ends_at : null;
  if (!restEndsAt) return lifting;
  // What it goes back to when the countdown runs out, even with the page
  // asleep — the app swaps it in itself (WorkoutNotifier).
  const { picture, ...afterRest } = lifting;
  return {
    title: exercise.exercise_name,
    body: nextLine,
    picture,
    chronometer: stopwatch,
    rest: {
      endsAt: restEndsAt,
      // Rests saved before `total` existed: the time left is the best guess.
      total: state.rest.total || Math.ceil((restEndsAt - Date.now()) / 1000),
    },
    actions: [
      { id: 'rest_skip', label: 'Skip' },
      { id: 'rest_sub', label: '-15s' },
      { id: 'rest_add', label: '+15s' },
    ],
    afterRest,
    restAlert: { title: 'Rest over', body: `${exercise.exercise_name} · ${setLine}` },
  };
}


/* ── Macro rings ───────────────────────────────────────────────────────── */

/** The hero calorie ring: eaten against target, with what is left in the
 * middle — the one number a member opens the Diet tab to read. */
function calorieRing(eaten, target, { size = 168, stroke = 13, compact = false, icon = null } = {}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = target > 0 ? Math.min(eaten / target, 1) : 0;
  const remaining = Math.max(0, Math.round(target - eaten));
  const over = eaten > target;

  return h(
    'div',
    { class: `portal-cal-ring${compact ? ' sm' : ''}` },
    svg(
      'svg',
      { viewBox: `0 0 ${size} ${size}`, width: size, height: size },
      svg('circle', { class: 'portal-cal-track', cx: size / 2, cy: size / 2, r, 'stroke-width': stroke, fill: 'none' }),
      svg('circle', {
        class: `portal-cal-fill${over ? ' over' : ''}`,
        cx: size / 2,
        cy: size / 2,
        r,
        'stroke-width': stroke,
        fill: 'none',
        'stroke-linecap': 'round',
        'stroke-dasharray': c.toFixed(2),
        'stroke-dashoffset': (c * (1 - pct)).toFixed(2),
        transform: `rotate(-90 ${size / 2} ${size / 2})`,
      }),
    ),
    h(
      'div',
      { class: 'portal-cal-center' },
      icon ? h('span', { class: 'portal-cal-icon' }, artIcon(icon, { size: 26 })) : null,
      h('strong', {}, String(over ? Math.round(eaten - target) : remaining)),
      h('span', {}, over ? 'kcal over' : 'kcal left'),
      h('small', {}, `${Math.round(eaten)} of ${target}`),
    ),
  );
}

function macroBar(label, eaten, target, tone, icon = null) {
  const pct = target > 0 ? Math.min((eaten / target) * 100, 100) : 0;
  const body = h(
    'div',
    { class: 'portal-macro-body' },
    h(
      'div',
      { class: 'portal-macro-top' },
      h('span', { class: 'portal-macro-label' }, label),
      h('span', { class: 'portal-macro-value' }, `${Math.round(eaten)} / ${target}g`),
    ),
    h('div', { class: `portal-macro-bar ${tone}` }, h('i', { style: `width:${pct}%` })),
  );
  return h('div', { class: `portal-macro${icon ? ' has-icon' : ''}` }, icon ? h('span', { class: 'portal-macro-icon' }, artIcon(icon, { size: 30 })) : null, body);
}

/* ── Quick track sheet ─────────────────────────────────────────────────── */

/** "150 g" for 1.5 × a per-100 g food — how scanned packs are logged — and
 * "2 × 1 egg (50g)" for anything counted in servings. */
function portionLabel(entry) {
  // Logged by portion ("2 rotis (80g)", "1.5 katori (225g)"): the server's words.
  if (entry.portion_label) return entry.portion_label;
  const per100 = /^100\s?(g|ml)$/i.exec(entry.serving_unit || '');
  if (per100) return `${Math.round(entry.quantity * 100)} ${per100[1].toLowerCase()}`;
  return `${entry.quantity === 1 ? '' : `${entry.quantity} × `}${entry.serving_unit}`;
}

/** The meal a new entry most likely belongs to, by the clock — what Quick
 * track opens on. One tap on the meal row changes it. */
function mealForNow(now = new Date()) {
  const hour = now.getHours();
  if (hour < 11) return 'breakfast';
  if (hour < 15) return 'lunch';
  if (hour < 18) return 'snack';
  return 'dinner';
}

const round1 = (n) => Math.round(n * 10) / 10;

/** A library food's figures for `q` × its serving_unit — the same arithmetic
 * the entries POST does, for the live preview. */
const scaleFood = (food, q) => ({
  calories: Math.round(food.calories * q),
  protein_g: round1(food.protein_g * q),
  carbs_g: round1(food.carbs_g * q),
  fats_g: round1(food.fats_g * q),
  fiber_g: round1((food.fiber_g || 0) * q),
  sugar_g: round1((food.sugar_g || 0) * q),
});

const macrosOf = (row) => ({
  calories: row.calories || 0,
  protein_g: row.protein_g || 0,
  carbs_g: row.carbs_g || 0,
  fats_g: row.fats_g || 0,
  fiber_g: row.fiber_g || 0,
  sugar_g: row.sugar_g || 0,
});

/**
 * How an amount can be entered for `food`, each turned into a multiple of its
 * serving_unit (what the server scales by). A per-100 g food — every scanned
 * pack, and much of the library — is entered in grams, or in the pack's own
 * servings when the label gives one; anything else in servings.
 */
function unitsFor(food) {
  const per100 = /^100\s?(g|ml)$/i.exec(food.serving_unit || '');
  // The food's own portions — katori, bowl, piece, tbsp (src/foodPortions.js) —
  // logged as "portion + how many" so the diary keeps the words.
  const portions = foodPortions(food);
  if (!per100) {
    return [
      { key: 'serving', label: 'Servings', hint: `× ${food.serving_unit}`, start: 1, step: 0.25, nudge: 0.5, toQty: (n) => n },
      ...(portions.length ? [portionUnit(portions[0])] : []),
    ];
  }
  const measure = per100[1].toLowerCase();
  const units = [];
  if (portions.length) units.push(portionUnit(portions[0]));
  if (food.serving_size_g && !portions.some((p) => Math.abs(p.grams - food.serving_size_g) < 0.5)) {
    units.push({
      key: 'pack',
      label: 'Servings',
      hint: `× ${food.serving_label || `${food.serving_size_g} ${measure}`}`,
      start: 1,
      step: 0.5,
      nudge: 0.5,
      toQty: (n) => (n * food.serving_size_g) / 100,
    });
  }
  units.push({
    key: 'amount',
    label: measure === 'ml' ? 'Millilitres' : 'Grams',
    hint: measure,
    start: 100,
    step: 5,
    nudge: 10,
    toQty: (n) => n / 100,
  });
  return units;
}

/** A library food's portions other than its plain serving (for a food
 * already counted in pieces, "1 roti" is the serving itself). */
function foodPortions(food) {
  if (!food?.id || !Array.isArray(food.portions)) return [];
  return food.portions.filter((p) => p.qty > 0 && Math.abs(p.qty - 1) > 0.001);
}

/** An amount entered as a number of one portion — "1.5 × 1 katori (150g)". */
function portionUnit(portion) {
  return {
    key: 'portion',
    label: 'Portions',
    hint: `× ${portion.label}`,
    start: 1,
    step: 0.25,
    nudge: 0.5,
    toQty: (n) => n * portion.qty,
    portion,
  };
}

/** "Raw" or "Cooked" beside a food whose numbers depend on it — 100 g of raw
 * rice is about three times the calories of 100 g cooked. */
function prepPill(food) {
  if (food?.prep !== 'raw' && food?.prep !== 'cooked') return null;
  return h('span', { class: `food-prep ${food.prep}`, title: food.prep === 'raw' ? 'Weighed raw / uncooked' : 'Weighed cooked, as served' }, food.prep === 'raw' ? 'Raw' : 'Cooked');
}

/** Where a food's numbers come from, when that is somewhere other than the
 * gym or the platform catalogue: USDA's whole foods or a pack's label. */
function foodOriginBadge(food) {
  if (food.source === 'usda') return h('span', { class: 'food-origin usda', title: 'USDA FoodData Central' }, 'USDA');
  if (food.source === 'openfoodfacts' || food.barcode) {
    return h('span', { class: 'food-origin pack', title: food.source === 'member' ? 'Typed off the label by a member' : 'Open Food Facts' }, 'Packaged');
  }
  return null;
}

/** A food's A–E quality grade as a small coloured square (public/js/foodQuality.js);
 * nothing when the food carries no weight to grade it by. */
function qualityBadge(quality, { large = false } = {}) {
  if (!quality) return null;
  const label = `Food quality ${quality.grade}: ${GRADE_LABELS[quality.grade]}`;
  return h(
    'span',
    { class: `food-grade grade-${quality.grade.toLowerCase()}${large ? ' lg' : ''}`, title: label, role: 'img', 'aria-label': label },
    quality.grade,
  );
}

/** One-tap amounts for the detail view: the pack's or the food's own serving,
 * then everyday weights. Only for per-100 g / ml foods — a food logged in
 * servings already starts at one. */
function portionPresets(food, units) {
  const presets = [];
  // Each of the food's portions first: "1 katori (150g)", "1 bowl (250g)".
  const portionBase = units.find((u) => u.key === 'portion');
  if (portionBase) {
    for (const portion of foodPortions(food)) {
      presets.push({ unit: portion.key === portionBase.portion.key ? portionBase : portionUnit(portion), amount: 1, label: portion.label });
    }
  }
  for (const unit of units) {
    if (unit.key === 'pack') presets.push({ unit, amount: 1, label: food.serving_label || `1 serving (${food.serving_size_g} ${unit.hint})` });
    if (unit.key === 'amount') {
      for (const n of [50, 100, 150, 200]) presets.push({ unit, amount: n, label: `${n} ${unit.hint}` });
    }
  }
  return presets;
}

/**
 * Library matches in the order the server ranked them (Indian staples, then
 * ticked foods, then the rest — see src/foodSearch.js) once its answer for
 * this query is in; until then, a close local guess: ticked first, whole-word
 * matches ("egg", not "eggplant") next, shorter names first.
 */
function rankFoods(matches, needle, rankedIds) {
  const order = new Map((rankedIds ?? []).map((id, i) => [id, i]));
  const word = new RegExp(`(^|[^a-z0-9])${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`);
  const guess = (f) => (f.verified ? 2 : 0) + (word.test(f.name.toLowerCase()) ? 1 : 0);
  return [...matches].sort((a, b) => {
    const ra = order.get(a.id) ?? Infinity;
    const rb = order.get(b.id) ?? Infinity;
    if (ra !== rb) return ra - rb;
    return guess(b) - guess(a) || a.name.length - b.name.length;
  });
}

/** Track food's empty-state pictures that have arrived (public/images/empty/
 * <key>.webp): recent, favorites, meals, plans. A key goes in only once its
 * file exists, so a missing picture is never requested. */
const QT_EMPTY_ART = new Set(['recent', 'favorites', 'meals', 'plans']);

const QUICK_TRACK_TABS = [
  { key: 'recent', label: 'Recent' },
  { key: 'favorites', label: 'Favourites' },
  { key: 'all', label: 'All foods' },
  { key: 'meals', label: 'Meals' },
  { key: 'plans', label: 'Plans' },
];

/** Which foods of a saved meal plan were tracked on `logDate`, kept on this
 * phone: the ticks are a checklist for the member, not a record — the food
 * log itself is the record. */
function planTicks(logDate) {
  // Scoped by gym as well: member ids restart at 1 in every gym, and one
  // phone can be signed in to two of them.
  const key = `gymbook.planTicks${pathSlug ? `.${pathSlug}` : ''}.${memberSession.member?.id ?? 'anon'}.${logDate}`;
  let set;
  try {
    set = new Set(JSON.parse(localStorage.getItem(key) || '[]'));
  } catch {
    set = new Set();
  }
  return {
    has: (tick) => set.has(tick),
    add(tick) {
      set.add(tick);
      try {
        localStorage.setItem(key, JSON.stringify([...set]));
      } catch {
        // Storage blocked: the tick lasts as long as the sheet.
      }
    },
  };
}

/* ── Diet → store: "available near you" ──────────────────────────────── */

/**
 * When a pack a member searches, scans, opens or keeps logging is on a shelf
 * near them, the food sheet says so in one quiet card: at the gym's front
 * desk (keep one for me), and/or in the gym's store — "⚡ in 10 mins" when its
 * shop does express. The server decides whether there is anything to say
 * (src/foodDemand.js); this decides how often: a card closed with × stays
 * away for that pack for a week, and the after-log card shows once a day.
 */
/**
 * The plan editor's unsaved work, kept on this phone: switching tabs, a locked
 * phone or a closed app does not lose a half-built plan. The Workout tab
 * reopens the editor on it until the member saves or discards. Scoped by gym
 * and member like planTicks.
 */
const planDraftStore = {
  key: () => `gymbook.planDraft${pathSlug ? `.${pathSlug}` : ''}.${memberSession.member?.id ?? 'anon'}`,
  read() {
    try {
      const saved = JSON.parse(localStorage.getItem(planDraftStore.key()) || 'null');
      return saved && saved.draft && Array.isArray(saved.draft.days) ? saved : null;
    } catch {
      return null;
    }
  },
  write(planId, draft) {
    try {
      localStorage.setItem(planDraftStore.key(), JSON.stringify({ plan_id: planId ?? null, draft, saved_at: Date.now() }));
    } catch {
      // Storage blocked or full: the draft lasts as long as the editor.
    }
  },
  clear() {
    try {
      localStorage.removeItem(planDraftStore.key());
    } catch {
      // Nothing to clear.
    }
  },
};

const shopKey = () => `gymbook.diet.shopSnooze${pathSlug ? `.${pathSlug}` : ''}.${memberSession.member?.id ?? 'anon'}`;
function shopSnoozes() {
  try {
    return JSON.parse(localStorage.getItem(shopKey()) || '{}') ?? {};
  } catch {
    return {};
  }
}
const matchKey = (match) => (match.store ? `p${match.store.product_id}` : match.desk ? `d${match.desk.product_id}` : `t${match.title}`);
const shopSnoozed = (key) => (shopSnoozes()[key] ?? 0) > Date.now();
function snoozeShop(key, ms) {
  const all = shopSnoozes();
  const now = Date.now();
  for (const [k, until] of Object.entries(all)) if (until < now) delete all[k];
  all[key] = now + ms;
  try {
    localStorage.setItem(shopKey(), JSON.stringify(all));
  } catch {
    // Storage blocked: the card simply comes back next time.
  }
}
const DAY_MS = 86400000;

/** Opens the Store tab from the food sheet; set by each portal instance. */
let openStoreTab = null;

function goToCart(offer, method) {
  queueStoreIntent({ productId: offer.product_id, variantId: offer.variant_id, method });
  closeModal();
  if (openStoreTab) openStoreTab();
  else toast('Added to your cart — open the Store tab to check out');
}

/** "Held at the desk until …" in the member's own words. */
const heldUntil = (instant) =>
  new Date(`${String(instant).replace(' ', 'T')}Z`).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/** How the member's own supply is doing, in one line — or null. */
function supplyLine(supply) {
  if (!supply) return null;
  if (supply.pct_used !== null && supply.pct_used !== undefined) {
    const left = supply.days_left;
    const when = left === null ? '' : left <= 0 ? ' — about to run out' : ` — runs out in ~${left} day${left === 1 ? '' : 's'}`;
    return `Your ${supply.pack_label ?? 'pack'} from ${date(supply.bought_on)}: ~${supply.pct_used}% used${when}`;
      }
      if (supply.lasts_days) return `You log this ${supply.per_week}× a week — a ${supply.pack_label} pack lasts you ~${supply.lasts_days} days`;
      if (supply.recurring) return `You log this ${supply.per_week}× a week`;
      return null;
    }

    /**
     * The card itself. `compact` for the search list, where it sits above
     * results instead of on a food's own page.
     */
    function shopMatchCard(match, { compact = false, onClose = null } = {}) {
      const { desk, store } = match;
      const express = store?.express;
      const key = matchKey(match);
      const card = h('div', { class: `qt-shop${express ? ' express' : ''}${compact ? ' compact' : ''}`, role: 'note' });

      function paint() {
        const headline = store
          ? express
            ? [`Available in ${express.eta_minutes} mins from ${store.seller_name ?? 'your gym’s store'}`, desk ? ' (or grab it at the front desk)' : '']
            : [`In your gym’s store · ${store.delivery_eta}`, desk ? ' · or at the front desk' : '']
          : ['At your gym’s front desk', desk.available ? ` · ${desk.available} left` : ''];
        const title = store ? [store.brand && !store.title.toLowerCase().includes(store.brand.toLowerCase()) ? `${store.brand} ` : '', store.title].join('') : desk.name;
        const price = store ? store.price : desk.price;
        const supply = supplyLine(match.supply);

        const actions = [];
        if (store) {
          actions.push(
            h(
              'button',
              { class: `btn sm ${express ? 'primary' : ''} qt-shop-cta`, type: 'button', onclick: () => goToCart(store, express ? 'express' : 'delivery') },
              renderIcon(express ? 'zap' : 'cart', { size: 15, stroke: 2.4 }),
              express ? `Get it in ${express.eta_minutes} min` : 'Add to cart',
            ),
          );
        }
        if (desk) {
          actions.push(
            desk.hold_id
              ? h(
                'button',
                {
                  class: 'btn sm ghost qt-shop-held',
                  type: 'button',
                  title: 'Let it go',
                  onclick: async (event) => {
                    event.currentTarget.disabled = true;
                    try {
                      await api.portal.releaseDeskHold(desk.hold_id);
                      desk.hold_id = null;
                      desk.available += 1;
                      toast('Hold cancelled');
                    } catch (err) {
                      toast(err.message || 'Could not cancel that', 'error');
                    }
                    paint();
                  },
                },
                renderIcon('check', { size: 15, stroke: 2.6 }),
                'Kept for you at the desk',
              )
              : h(
                'button',
                {
                  class: `btn sm ${store ? 'ghost' : 'primary'}`,
                  type: 'button',
                  disabled: !desk.available,
                  onclick: async (event) => {
                    event.currentTarget.disabled = true;
                    try {
                      const res = await api.portal.holdAtDesk(desk.product_id);
                      desk.hold_id = res.hold.id;
                      desk.available = Math.max(0, desk.available - res.hold.quantity);
                      toast(`Kept at the front desk until ${heldUntil(res.hold.hold_until)} — pay when you pick it up`);
                    } catch (err) {
                      toast(err.message || 'Could not hold one for you', 'error');
                    }
                    paint();
                  },
                },
                renderIcon('building', { size: 15 }),
                `Keep one at the desk · ${money(desk.price)}`,
              ),
          );
        }

        clear(card).append(
          h(
            'div',
            { class: 'qt-shop-head' },
            h('span', { class: 'qt-shop-mark' }, renderIcon(express ? 'zap' : store ? 'truck' : 'building', { size: 16, stroke: 2.4 })),
            h('span', { class: 'qt-shop-headline' }, h('strong', {}, headline[0]), headline[1] ? h('span', {}, headline[1]) : null),
            h(
              'button',
              {
                class: 'qt-shop-close',
                type: 'button',
                'aria-label': 'Not now',
                title: 'Not now — hide this for a week',
                onclick: () => {
                  snoozeShop(key, 7 * DAY_MS);
                  card.remove();
                  onClose?.();
                },
              },
              renderIcon('close', { size: 15 }),
            ),
          ),
          h(
            'div',
            { class: 'qt-shop-body' },
            store?.image_url && !compact ? h('img', { class: 'qt-shop-img', src: store.image_url, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : null,
            h(
              'div',
              { class: 'qt-shop-text' },
              h('strong', {}, title),
              h(
                'span',
                { class: 'qt-shop-price' },
                store?.variant_label ? h('small', {}, `${store.variant_label} · `) : null,
                money(price),
                store && store.mrp > store.price ? h('s', {}, money(store.mrp)) : null,
                express?.fee ? h('small', {}, ` + ${money(express.fee)} express`) : null,
              ),
              supply ? h('span', { class: 'qt-shop-supply' }, renderIcon('history', { size: 13 }), supply) : null,
            ),
          ),
          h('div', { class: 'qt-shop-actions' }, ...actions),
        );
      }
      paint();
      return card;
    }

    /**
     * Asks whether `params` (a food, barcode or search) is near the member and,
     * if it is and has not been closed lately, fills `slot` with the card.
     * `stillWanted` is checked once the answer is back: the member may have moved
     * on to another food by then. Never throws — this is a courtesy.
     */
    async function showShopMatch(slot, params, { stillWanted = () => true, compact = false, oncePerDay = false } = {}) {
      try {
        const { match } = await api.portal.shopMatch(params);
        if (!match || !slot.isConnected || !stillWanted()) return null;
        const key = matchKey(match);
        if (shopSnoozed(key)) return null;
        if (oncePerDay) snoozeShop(key, DAY_MS);
        clear(slot).append(shopMatchCard(match, { compact }));
        return match;
      } catch {
        return null;
      }
    }

    /** The Diet tab's "close the protein gap" card: the best pick near them. */
    function gapPickCard(res, { onClose }) {
      const pick = res.picks[0];
      const others = res.picks.slice(1);
      const channel = {
        desk: ['building', 'At the front desk'],
        express: ['zap', pick.eta ?? 'Delivery in 10 mins'],
        delivery: ['truck', pick.eta ?? 'From the store'],
      };
      const [icon, where] = channel[pick.channel];
      const card = h('section', { class: `portal-gap-card${pick.channel === 'express' ? ' express' : ''}` });
      const act = () => {
        if (pick.channel === 'desk') {
          return h(
            'button',
            {
              class: 'btn sm primary',
              type: 'button',
              disabled: Boolean(pick.hold_id),
              onclick: async (event) => {
                event.currentTarget.disabled = true;
                try {
                  const held = await api.portal.holdAtDesk(pick.desk_product_id);
                  pick.hold_id = held.hold.id;
                  toast(`Kept at the front desk until ${heldUntil(held.hold.hold_until)}`);
                  paint();
                } catch (err) {
                  toast(err.message || 'Could not hold one for you', 'error');
                  event.currentTarget.disabled = false;
                }
              },
            },
            pick.hold_id ? 'Kept for you' : 'Keep one at the desk',
          );
        }
        return h(
          'button',
          { class: 'btn sm primary', type: 'button', onclick: () => goToCart(pick, pick.channel === 'express' ? 'express' : 'delivery') },
          renderIcon(pick.channel === 'express' ? 'zap' : 'cart', { size: 15, stroke: 2.4 }),
          pick.channel === 'express' ? 'Get it now' : 'Add to cart',
        );
      };
      function paint() {
        clear(card).append(
          h(
            'div',
            { class: 'portal-gap-head' },
            h('span', { class: 'portal-gap-mark' }, renderIcon('target', { size: 17, stroke: 2.2 })),
            h('strong', {}, `${Math.round(res.protein_left)} g of protein to go today`),
            h(
              'button',
              { class: 'qt-shop-close', type: 'button', 'aria-label': 'Not today', title: 'Not today', onclick: onClose },
              renderIcon('close', { size: 15 }),
            ),
          ),
          h(
            'div',
            { class: 'portal-gap-body' },
            h(
              'div',
              {},
              h('strong', {}, pick.title),
              h('small', {}, `${pick.protein_g} g protein ${pick.per} · ${money(pick.price)}`),
              h('small', { class: 'portal-gap-where' }, renderIcon(icon, { size: 12, stroke: 2.4 }), where),
              others.length ? h('small', { class: 'muted' }, `Also near you: ${others.map((o) => o.title).join(', ')}`) : null,
            ),
            act(),
          ),
        );
      }
      paint();
      return card;
      }

      /**
       * Quick track: the one sheet every food goes in through — recents and
       * favourites for one-tap logging, the library, a barcode, numbers typed off a
       * packet, or a meal plan saved from Ask Coach. Opened from the Diet tab's
       * floating button, on the meal the clock suggests.
       *
       * A saved plan is tracked food by food, never in one go: tapping a food sets
       * its meal and searches the library and the online databases for it, so what
       * goes in the log is a real food at the amount actually eaten rather than the
       * coach's estimate. Once it is logged the sheet returns to the plan with that
       * food ticked.
       *
       * The sheet stays open after each add, so a whole plate goes in one visit;
       * the Diet tab repaints once, when it closes. Serving arithmetic is previewed
       * live but recomputed on the server (see the entries POST) — the preview is a
       * courtesy, not the source of truth.
       */
      function openFoodSearch({ logDate, onAdded, mealType = mealForNow(), startOn = 'list', startTab, openPlanId = null }) {
        let foods = [];
        let recent = [];
        let favorites = [];
        let loaded = false;
        let meal = MEAL_SLOTS.find((slot) => slot.key === mealType) ?? MEAL_SLOTS[0];
        let tab = startTab ?? 'recent';
        let plans = [];
        let plansLoaded = false;
        /** Saved meals (src/foodRecipes.js): the member's own, then the gym's. */
        let savedMeals = [];
        /** The unfolded plan, kept across repaints. */
        let openPlan = openPlanId;
        /** The plan food being searched for: { plan, item, tick }. */
        let planPick = null;
        const ticks = planTicks(logDate);
        let query = '';
        /** Where the detail view's back arrow goes: the list or the scanner. */
        let detailFrom = 'list';
        /** Repaints the open detail view's button when the meal changes. */
        let onMealChange = null;
        /** What this visit logged, newest last, so it can be reviewed and taken
         * back out before Done. `changed` stays set once anything was logged, so
         * the Diet tab repaints even if every item was removed again. */
        const tracked = { items: [], changed: false, open: false };
        const trackedTotal = (key) => Math.round(tracked.items.reduce((sum, item) => sum + item[key], 0) * 10) / 10;
        /** Online results (USDA, Open Food Facts) for the search in `query`: shown
         * under the library's, and copied into it when one is picked. */
        const online = { query: '', status: null, results: [], ranked: [], loading: '', forced: false, spelling: false };
        /** Quick-add suggestions for the chosen meal (src/foodSuggestions.js):
         * the member's usual foods for it and around now, and yesterday's same
         * meal to copy. `for` is the meal they were fetched for. */
        const suggest = { for: null, usual: [], yesterday: null, copying: false };
        let suggestSeq = 0;

        /* ── Favourites ── */

        const keyOf = (food) => (food.id ? `lib:${food.id}` : `name:${food.name.toLowerCase()}`);
        const favoriteFor = (food) =>
          food.id
            ? favorites.find((f) => f.food_id === food.id)
            : favorites.find((f) => !f.food_id && f.food_name.toLowerCase() === food.name.toLowerCase());
        const favButtons = new Map();

        /** Every heart on screen for `food` follows its state, list and detail alike. */
        function paintHearts() {
          for (const [button, food] of favButtons) {
            if (!button.isConnected) {
              favButtons.delete(button);
              continue;
            }
            const on = Boolean(favoriteFor(food));
            button.classList.toggle('on', on);
            button.setAttribute('aria-pressed', String(on));
            button.setAttribute('aria-label', on ? `Remove ${food.name} from favourites` : `Add ${food.name} to favourites`);
          }
        }

        function heartButton(food, className = 'qt-fav') {
          const button = h(
            'button',
            { class: className, type: 'button', onclick: () => toggleFavorite(food) },
            renderIcon('heart', { size: 19, stroke: 2 }),
          );
          favButtons.set(button, food);
          const on = Boolean(favoriteFor(food));
          button.classList.toggle('on', on);
          button.setAttribute('aria-pressed', String(on));
          button.setAttribute('aria-label', on ? `Remove ${food.name} from favourites` : `Add ${food.name} to favourites`);
          return button;
        }

        async function toggleFavorite(food) {
          const existing = favoriteFor(food);
          if (existing) {
            favorites = favorites.filter((f) => f !== existing);
            paintHearts();
            if (tab === 'favorites') paintList();
            try {
              await api.portal.removeFavoriteFood(existing.favorite_id);
            } catch (err) {
              favorites = [existing, ...favorites];
              paintHearts();
              if (tab === 'favorites') paintList();
              toast(err.message || 'Could not update your favourites', 'error');
            }
            return;
          }
          try {
            const saved = await api.portal.addFavoriteFood(
              food.id
                ? { food_id: food.id }
                : { food_name: food.name, serving_unit: food.serving_unit, ...macrosOf(food) },
            );
            favorites = [saved, ...favorites.filter((f) => f.favorite_id !== saved.favorite_id)];
            paintHearts();
            if (tab === 'favorites') paintList();
            toast(`${food.name} saved to favourites`);
          } catch (err) {
            toast(err.message || 'Could not update your favourites', 'error');
          }
        }

        /* ── Rows: every list item is a food to open, plus a one-tap add ── */

        const snapshotFood = (row) => ({
          id: null,
          name: row.food_name,
          serving_unit: portionLabel({ quantity: row.quantity ?? 1, serving_unit: row.serving_unit }),
          ...macrosOf(row),
        });
        const libraryByName = (name) => foods.find((f) => f.name.toLowerCase() === name.toLowerCase());
        // In a row's grey line only when the name doesn't already say it.
        const prepLabel = (food) =>
          food.prep && !new RegExp(food.prep === 'raw' ? 'raw|uncooked' : 'cooked|boiled|steamed|fried|roasted|grilled', 'i').test(food.name)
            ? food.prep === 'raw' ? 'raw' : 'cooked'
            : null;

        /** A library food at its first unit's starting amount — what opening it
         * and pressing Add would log. */
        function libraryItem(food) {
          const [unit] = unitsFor(food);
          const q = unit.toQty(unit.start);
          const scaled = scaleFood(food, q);
          const portionName = unit.key === 'portion' ? unit.portion.label : unit.key === 'pack' && food.serving_label ? food.serving_label : null;
          return {
            food,
            name: food.name,
            // "1 katori (150g)" reads better than "150 g" when the food names its portion.
            meta: [food.brand, food.source === 'recipe' ? 'Saved meal' : null, prepLabel(food), portionName ?? portionLabel({ quantity: q, serving_unit: food.serving_unit })]
              .filter(Boolean)
              .join(' · '),
            kcal: scaled.calories,
            payload: {
              food_id: food.id,
              quantity: Math.round(q * 1000) / 1000,
              ...(unit.key === 'portion' ? { portion: unit.portion.key, amount: 1 } : {}),
            },
            scaled,
          };
        }

        /** A recent entry, re-logged exactly as it was last time. Hand-typed ones
         * (and entries from before food_id was stored) re-send their own figures. */
        function recentItem(row) {
          if (row.food) {
            const scaled = scaleFood(row.food, row.quantity);
            return {
              food: row.food,
              name: row.food.name,
              meta: portionLabel({ quantity: row.quantity, serving_unit: row.food.serving_unit, portion_label: row.portion_label }),
              kcal: scaled.calories,
              payload: { food_id: row.food.id, quantity: row.quantity },
              scaled,
            };
          }
          const scaled = macrosOf(row);
          return {
            food: libraryByName(row.food_name) ?? snapshotFood(row),
            name: row.food_name,
            meta: portionLabel(row),
            kcal: scaled.calories,
            payload: { food_name: row.food_name, serving_unit: row.serving_unit, quantity: row.quantity, ...scaled },
            scaled,
          };
        }

        function favoriteItem(fav) {
          if (fav.food) return libraryItem(fav.food);
          const scaled = macrosOf(fav);
          return {
            food: snapshotFood({ ...fav, quantity: 1 }),
            name: fav.food_name,
            meta: portionLabel({ quantity: 1, serving_unit: fav.serving_unit }),
            kcal: scaled.calories,
            payload: { food_name: fav.food_name, serving_unit: fav.serving_unit, quantity: 1, ...scaled },
            scaled,
          };
        }

        /** Logs one entry to the chosen meal and keeps the sheet open. */
        async function track(food, payload, scaled) {
          const entry = await api.portal.addFoodEntry({ meal_type: meal.key, log_date: logDate, ...payload });
          sound.playFoodLogged();
          tracked.changed = true;
          tracked.items.push({
            id: entry.id,
            name: food.name,
            meal: meal.label,
            mealKey: meal.key,
            portion: portionLabel(entry),
            calories: scaled.calories,
            protein_g: scaled.protein_g,
          });
          // Newest first in Recent, without a refetch.
          const row = payload.food_id
            ? { food_id: food.id, food_name: food.name, quantity: entry.quantity ?? payload.quantity, serving_unit: food.serving_unit, portion_label: entry.portion_label ?? null, ...scaled, food }
            : { food_id: null, food_name: payload.food_name, quantity: payload.quantity, serving_unit: payload.serving_unit, ...scaled, food: null };
          recent = [row, ...recent.filter((r) => r.food_name.toLowerCase() !== row.food_name.toLowerCase())];
          if (planPick) {
            // Found and logged: tick it and go back to the plan for the next food.
            ticks.add(planPick.tick);
            openPlan = planPick.plan.id;
            planPick = null;
            tab = 'plans';
            query = '';
            searchInput.value = '';
            clearSearch.classList.add('hidden');
            if (currentView === 'list') paintList();
          }
          paintTrackedBar();
          if (food.id && (food.barcode || food.brand)) {
            showShopMatch(listShopSlot, { food_id: food.id, context: 'log' }, { oncePerDay: true });
          }
        }

        async function quickAdd(item, button) {
          button.disabled = true;
          try {
            await track(item.food, item.payload, item.scaled);
            // A tick in place of the plus, rather than a repaint that would
            // reorder the list under the member's thumb.
            button.classList.add('done');
            clear(button).append(renderIcon('check', { size: 18, stroke: 2.6 }));
            setTimeout(() => {
              if (!button.isConnected) return;
              button.classList.remove('done');
              clear(button).append(renderIcon('plus', { size: 18, stroke: 2.4 }));
              button.disabled = false;
            }, 1400);
          } catch (err) {
            toast(err.message || 'Could not log that', 'error');
            button.disabled = false;
          }
        }

        function row(item) {
          return h(
            'div',
            { class: 'qt-row' },
            h(
              'button',
              { class: 'qt-row-main', type: 'button', onclick: () => openDetail(item.food, 'list') },
              h(
                'span',
                { class: 'qt-row-text' },
                h('span', { class: 'qt-row-name' }, h('span', {}, item.name), item.food.verified ? verifiedTick({ size: 15 }) : null),
                h(
                  'span',
                  { class: 'qt-row-meta' },
                  qualityBadge(item.food.id ? foodQuality(item.food) : entryQuality(item.food)),
                  item.tag ? h('span', { class: 'qt-row-tag' }, item.tag) : null,
                  foodOriginBadge(item.food),
                  item.meta,
                ),
              ),
              h('span', { class: 'qt-row-kcal' }, String(item.kcal), h('small', {}, 'kcal')),
            ),
            h(
              'button',
              {
                class: 'qt-add',
                type: 'button',
                'aria-label': `Add ${item.name}`,
                onclick: (event) => quickAdd(item, event.currentTarget),
              },
              renderIcon('plus', { size: 18, stroke: 2.4 }),
            ),
          );
        }

        /* ── Online results: picked into the library, then logged like any food ── */

        /** Copies an online result into the gym's library and hands back that
         * row, which from then on is an ordinary library food. */
        async function pickOnline(result) {
          const food = await api.portal.selectFood(result.ref);
          if (!foods.some((f) => f.id === food.id)) foods = [...foods, food];
          online.results = online.results.filter((r) => r.ref !== result.ref);
          return food;
        }

        function onlineRow(result) {
          const per = /ml$/i.test(result.serving_unit) ? '100 ml' : '100 g';
          const open = async (button) => {
            button.disabled = true;
            try {
              const food = await pickOnline(result);
              paintList();
              openDetail(food, 'list');
            } catch (err) {
              toast(err.message || 'Could not add that food', 'error');
              button.disabled = false;
            }
          };
          return h(
            'div',
            { class: 'qt-row' },
            h(
              'button',
              { class: 'qt-row-main', type: 'button', onclick: (event) => open(event.currentTarget) },
              h(
                'span',
                { class: 'qt-row-text' },
                h('span', { class: 'qt-row-name' }, h('span', {}, result.name), result.verified ? verifiedTick({ size: 15 }) : null),
                h(
                  'span',
                  { class: 'qt-row-meta' },
                  qualityBadge(foodQuality(result)),
                  foodOriginBadge(result),
                  [result.brand, result.serving_label ? `1 serving = ${result.serving_label}` : `per ${per}`].filter(Boolean).join(' · '),
                ),
              ),
              h('span', { class: 'qt-row-kcal' }, String(result.calories), h('small', {}, `kcal/${per.replace(' ', '')}`)),
            ),
            h(
              'button',
              {
                class: 'qt-add',
                type: 'button',
                'aria-label': `Add ${result.name}`,
                onclick: async (event) => {
                  const button = event.currentTarget;
                  button.disabled = true;
                  try {
                    const food = await pickOnline(result);
                    await quickAdd(libraryItem(food), button);
                  } catch (err) {
                    toast(err.message || 'Could not add that food', 'error');
                    button.disabled = false;
                  }
                },
              },
              renderIcon('plus', { size: 18, stroke: 2.4 }),
            ),
          );
        }

        /** The online half of a search: its results, a button to ask when the
         * library had enough that it wasn't asked, or why it has nothing. */
        function onlineSection(needle, localCount) {
          const nodes = [];
          const current = online.query.toLowerCase() === needle;
          const results = current ? online.results : [];
          if (results.length) nodes.push(section('Online food database'), ...results.map(onlineRow));

          const status = current ? online.status : null;
          const down = status?.searched && ['usda', 'openfoodfacts'].every((s) => ['unavailable', 'rate_limited'].includes(status[s]));
          const stale = status?.searched && results.length && ['usda', 'openfoodfacts'].some((s) => status[s] === 'stale');
          if (stale) nodes.push(h('div', { class: 'qt-online-note' }, 'Some online results are from an earlier search — the databases are busy right now.'));
          // The server goes online by itself when the library has under 5 matches;
          // only then (or when asked) is there something to wait for.
          const waiting =
            online.loading.toLowerCase() === needle && needle.length >= 3 && (online.forced || localCount < 5) && !results.length;
          if (waiting) {
            nodes.push(h('div', { class: 'qt-online-note' }, h('span', { class: 'qt-spinner', 'aria-hidden': 'true' }), 'Searching USDA and Open Food Facts…'));
          } else if (down) {
            nodes.push(h('div', { class: 'qt-online-note' }, 'The online food databases are not answering right now — try again shortly.'));
          } else if (current && status && !status.searched && needle.length >= 3) {
            nodes.push(
              h(
                'button',
                { class: 'qt-online-btn', type: 'button', onclick: () => runSearch(online.query, { external: true }) },
                renderIcon('globe', { size: 16 }),
                'Search online food database',
              ),
            );
          }
          return nodes;
        }

        /* ── Header: the day's budget, and the meal picker ── */

        /** The day as the Diet tab has it (api dietDay): what each meal already
         * holds and the calorie budget. Null until it loads, or if it can't. */
        let day = null;
        /** Calories in a meal: what was logged before, plus this visit's. */
        const slotKcal = (key) =>
          Math.round(
            (day?.meals?.[key] ?? []).reduce((sum, entry) => sum + (entry.calories || 0), 0)
            + tracked.items.reduce((sum, item) => sum + (item.mealKey === key ? item.calories : 0), 0),
          );

        const budgetValue = h('strong', {});
        const budgetLabel = h('small', {});
        const budgetFill = h('i', {});
        const budgetBox = h(
          'div',
          { class: 'qt-budget hidden', role: 'status', 'aria-live': 'polite' },
          budgetValue,
          budgetLabel,
          h('span', { class: 'qt-budget-bar', 'aria-hidden': 'true' }, budgetFill),
        );
        /** "640 kcal left", counting down as foods go in. */
        function paintBudget() {
          if (!day?.budget) return;
          const total = (day.budget.goal || 0) + (day.budget.exercise || 0);
          if (!(total > 0)) return;
          const eaten = Math.round(day.totals.calories + trackedTotal('calories'));
          const left = Math.round(total - eaten);
          budgetBox.classList.remove('hidden');
          budgetBox.classList.toggle('over', left < 0);
          budgetValue.textContent = Math.abs(left).toLocaleString();
          budgetLabel.textContent = left < 0 ? 'kcal over' : 'kcal left';
          budgetFill.style.width = `${Math.min(100, Math.max(0, (eaten / total) * 100)).toFixed(1)}%`;
        }

        const mealRow = h('div', { class: 'qt-meals', role: 'radiogroup', 'aria-label': 'Meal' });
        function paintMeals() {
          clear(mealRow).append(
            ...MEAL_SLOTS.map((slot) => {
              const kcal = slotKcal(slot.key);
              return h(
                'button',
                {
                  class: `qt-meal${slot.key === meal.key ? ' active' : ''}`,
                  type: 'button',
                  role: 'radio',
                  'aria-checked': String(slot.key === meal.key),
                  onclick: () => {
                    meal = slot;
                    paintMeals();
                    onMealChange?.();
                    loadSuggestions();
                  },
                },
                slot.art
                  ? h('img', { class: 'qt-meal-art', src: `/images/meals/${slot.art}.webp`, alt: '', width: 30, height: 30, decoding: 'async' })
                  : h('span', { class: 'qt-meal-ico' }, renderIcon(slot.icon, { size: 16, stroke: 2 })),
                h(
                  'span',
                  { class: 'qt-meal-text' },
                  h('span', {}, slot.label),
                  h('small', {}, day ? (kcal ? `${kcal.toLocaleString()} kcal` : 'Not logged') : ' '),
                ),
              );
            }),
          );
        }
        paintMeals();

        /* ── List view ── */

        const searchInput = h('input', {
          class: 'qt-search-input',
          type: 'search',
          placeholder: 'Search foods',
          autocomplete: 'off',
          enterkeyhint: 'search',
          'aria-label': 'Search foods',
        });
        const clearSearch = h(
          'button',
          { class: 'qt-search-clear hidden', type: 'button', 'aria-label': 'Clear search' },
          renderIcon('close', { size: 14, stroke: 2.4 }),
        );
        const searchBox = h(
          'div',
          { class: 'qt-search' },
          renderIcon('search', { size: 18 }),
          searchInput,
          clearSearch,
          h(
            'button',
            { class: 'qt-search-scan', type: 'button', 'aria-label': 'Scan a barcode', title: 'Scan a barcode', onclick: () => show('scan') },
            renderIcon('scan', { size: 19 }),
          ),
        );

        const tabRow = h('div', { class: 'qt-tabs', role: 'tablist' });
        function paintTabs() {
          clear(tabRow).append(
            ...QUICK_TRACK_TABS.map((t) =>
              h(
                'button',
                {
                  class: `qt-tab${t.key === tab ? ' active' : ''}`,
                  type: 'button',
                  role: 'tab',
                  'aria-selected': String(t.key === tab),
                  onclick: () => {
                    tab = t.key;
                    paintList();
                    listBody.scrollTop = 0;
                  },
                },
                t.label,
                t.key === 'favorites' && favorites.length ? h('span', { class: 'qt-tab-count' }, String(favorites.length)) : null,
              ),
            ),
          );
        }

        const listBody = h('div', { class: 'qt-list' });
        const section = (label) => h('div', { class: 'qt-section' }, label);
        /** `art` names a picture in /images/empty/, used once it is listed in
         * QT_EMPTY_ART (art-requests skill, references/track-food-empty-art.md);
         * until then the line icon stands in. */
        const emptyState = (icon, title, text, art = null) =>
          h(
            'div',
            { class: 'qt-empty' },
            art && QT_EMPTY_ART.has(art)
              ? h('img', { class: 'qt-empty-art', src: `/images/empty/${art}.webp`, alt: '', width: 120, height: 120, decoding: 'async' })
              : h('span', { class: 'qt-empty-ico' }, renderIcon(icon, { size: 24, stroke: 1.8 })),
            h('strong', {}, title),
            h('p', {}, text),
          );
        const listFooter = () =>
          h(
            'div',
            { class: 'qt-list-foot' },
            h('span', {}, query.trim() ? `Can't find “${query.trim()}”?` : 'Not in the list?'),
            h(
              'div',
              { class: 'qt-list-foot-actions' },
              planPick && query.trim() ? createFromPlanButton('qt-chip-btn is-primary') : null,
              h('button', { class: 'qt-chip-btn', type: 'button', onclick: () => show('custom') }, renderIcon('edit', { size: 15 }), 'Custom food'),
              h('button', { class: 'qt-chip-btn', type: 'button', onclick: () => show('scan') }, renderIcon('scan', { size: 15 }), 'Scan barcode'),
            ),
          );
        const prettyCategory = (c) => (c || 'Other').replace(/[_-]+/g, ' ').replace(/^./, (ch) => ch.toUpperCase());

        /* ── Saved meal plans: each food looked up and logged on its own ── */

        const slotLabel = (key) => MEAL_SLOTS.find((slot) => slot.key === key)?.label ?? 'Meal';

        /** Sets the food's meal and searches for it; track() comes back here. */
        function pickPlanFood(plan, planMeal, item, tick) {
          planPick = { plan, item, tick };
          meal = MEAL_SLOTS.find((slot) => slot.key === planMeal.meal_type) ?? meal;
          paintMeals();
          searchInput.value = searchTermFor(item.food_name);
          searchInput.dispatchEvent(new Event('input'));
        }

        /** The plan's food as something a search can match: "Paneer (Cottage
         * Cheese)" searches for "Paneer" — every word must match, and "(cottage"
         * never does. */
        const searchTermFor = (name) =>
          name
            .replace(/\([^)]*\)/g, ' ')
            .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
            .replace(/\s+/g, ' ')
            .trim() || name;

        /** Not in the library or online, or not close enough: the plan's food as a
         * custom food, its figures already filled in from the coach. */
        function createFromPlan() {
          if (!planPick) return;
          customFrom = planPick.item;
          show('custom');
        }
        const createFromPlanButton = (className) =>
          h(
            'button',
            { class: className, type: 'button', onclick: createFromPlan },
            renderIcon('sparkle', { size: 15 }),
            'Create with plan’s nutrition',
          );

        function backToPlan() {
          planPick = null;
          tab = 'plans';
          searchInput.value = '';
          searchInput.dispatchEvent(new Event('input'));
        }

        /** What is being looked for, above its search results. */
        const planPickNote = () =>
          h(
            'div',
            { class: 'qt-plan-pick' },
            h(
              'div',
              { class: 'qt-plan-pick-text' },
              h('strong', {}, `${planPick.item.food_name} · ${planPick.item.portion}`),
              h('small', {}, `Plan says about ${planPick.item.calories} kcal, ${Math.round(planPick.item.protein_g)}g protein. Pick the closest food and set what you ate — or create it with the plan’s numbers.`),
              createFromPlanButton('qt-plan-create'),
            ),
            h('button', { class: 'qt-chip-btn', type: 'button', onclick: backToPlan }, renderIcon('arrowLeft', { size: 15 }), 'Plan'),
          );

        function planDeleteButton(plan) {
          let armed = 0;
          const button = h('button', { class: 'qt-plan-delete', type: 'button' }, renderIcon('trash', { size: 15 }), h('span', {}, 'Delete plan'));
          button.addEventListener('click', async () => {
            // Two taps: a dialog would close this sheet.
            if (!armed) {
              button.lastChild.textContent = 'Tap again to delete';
              button.classList.add('armed');
              armed = setTimeout(() => {
                armed = 0;
                button.lastChild.textContent = 'Delete plan';
                button.classList.remove('armed');
              }, 3000);
              return;
            }
            clearTimeout(armed);
            button.disabled = true;
            try {
              await api.portal.deleteMealPlan(plan.id);
              plans = plans.filter((other) => other !== plan);
              toast(`${plan.name} deleted`);
              paintList();
            } catch (err) {
              button.disabled = false;
              toast(err.message || 'Could not delete that plan', 'error');
            }
          });
          return button;
        }

        function planCard(plan) {
          const rows = [];
          let total = 0;
          let done = 0;
          plan.meals.forEach((planMeal, mi) => {
            const kcal = planMeal.items.reduce((sum, item) => sum + item.calories, 0);
            rows.push(
              h(
                'div',
                { class: 'qt-plan-meal' },
                h('span', {}, slotLabel(planMeal.meal_type), planMeal.name ? h('small', {}, ` · ${planMeal.name}`) : null),
                h('span', {}, `${kcal} kcal`),
              ),
            );
            planMeal.items.forEach((item, ii) => {
              const tick = `${plan.id}:${mi}:${ii}`;
              const isDone = ticks.has(tick);
              total += 1;
              if (isDone) done += 1;
              rows.push(
                h(
                  'button',
                  {
                    class: `qt-plan-food${isDone ? ' done' : ''}`,
                    type: 'button',
                    'aria-label': `${isDone ? 'Tracked: ' : 'Find and track '}${item.food_name}, ${item.portion}`,
                    onclick: () => pickPlanFood(plan, planMeal, item, tick),
                  },
                  h('span', { class: 'qt-plan-check' }, renderIcon(isDone ? 'check' : 'plus', { size: 14, stroke: 2.6 })),
                  h(
                    'span',
                    { class: 'qt-row-text' },
                    h('span', { class: 'qt-row-name' }, h('span', {}, item.food_name)),
                    h('span', { class: 'qt-row-meta' }, `${item.portion} · ${Math.round(item.protein_g)}g protein`),
                  ),
                  h('span', { class: 'qt-row-kcal' }, String(item.calories), h('small', {}, 'kcal')),
                ),
              );
            });
          });
          const card = h(
            'details',
            { class: 'qt-plan', open: openPlan === plan.id || plans.length === 1 ? '' : null },
            h(
              'summary',
              {},
              h('span', { class: 'qt-plan-ico' }, renderIcon('utensils', { size: 17, stroke: 2.2 })),
              h(
                'span',
                { class: 'qt-row-text' },
                h('span', { class: 'qt-row-name' }, h('span', {}, plan.name)),
                h('span', { class: 'qt-row-meta' }, `${plan.totals.calories.toLocaleString()} kcal · ${Math.round(plan.totals.protein_g)}g protein`),
              ),
              h('span', { class: `qt-plan-progress${done === total ? ' all' : ''}` }, `${done}/${total}`),
              renderIcon('chevronDown', { size: 17 }),
            ),
            ...rows,
            planDeleteButton(plan),
          );
          card.addEventListener('toggle', () => {
            if (card.open) openPlan = plan.id;
            else if (openPlan === plan.id) openPlan = null;
          });
          return card;
        }

        function paintPlans() {
          if (!plansLoaded) {
            listBody.append(...Array.from({ length: 4 }, () => h('div', { class: 'qt-skel' }, h('i'), h('i'))));
            return;
          }
          if (!plans.length) {
            listBody.append(
              emptyState('utensils', 'No meal plans yet', 'Ask Coach on the Diet tab for a meal plan and tap Save — it shows up here to track food by food.', 'plans'),
            );
            return;
          }
          listBody.append(
            h('p', { class: 'qt-plan-hint' }, 'Tap a food to find it in the food library or online, then log what you actually ate.'),
            ...plans.map(planCard),
          );
        }

        /* ── Suggestions: usual foods for this meal and time, yesterday's meal ── */

        async function loadSuggestions() {
          const seq = ++suggestSeq;
          const forMeal = meal.key;
          const now = new Date();
          const isToday = logDate === today();
          try {
            const res = await api.portal.foodSuggestions({
              meal_type: forMeal,
              log_date: logDate,
              // "Around now" only means something for today's log.
              minutes: isToday ? now.getHours() * 60 + now.getMinutes() : undefined,
              tz: -now.getTimezoneOffset(),
            });
            if (seq !== suggestSeq) return;
            Object.assign(suggest, { for: forMeal, usual: res.usual ?? [], yesterday: res.yesterday ?? null });
          } catch {
            if (seq !== suggestSeq) return;
            // Suggestions are a shortcut: without them the sheet works as before.
            Object.assign(suggest, { for: forMeal, usual: [], yesterday: null });
          }
          if (currentView === 'list' && !query.trim() && (tab === 'recent' || tab === 'favorites')) paintList();
        }

        async function copyYesterday(button) {
          const from = suggest.yesterday;
          if (!from || suggest.copying) return;
          suggest.copying = true;
          button.disabled = true;
          const into = meal;
          try {
            const res = await api.portal.copyMeal({
              from_date: from.log_date,
              meal_type: from.meal_type,
              to_date: logDate,
              to_meal_type: into.key,
            });
            sound.playFoodLogged();
            tracked.changed = true;
            for (const entry of res.entries) {
              tracked.items.push({
                id: entry.id,
                name: entry.food_name,
                meal: into.label,
                mealKey: into.key,
                portion: portionLabel(entry),
                calories: entry.calories,
                protein_g: entry.protein_g,
              });
            }
            toast(`Copied ${res.copied} ${res.copied === 1 ? 'food' : 'foods'} to ${into.label}`);
            suggest.yesterday = null;
            paintTrackedBar();
            paintList();
            loadSuggestions();
          } catch (err) {
            toast(err.message || 'Could not copy that meal', 'error');
            button.disabled = false;
          } finally {
            suggest.copying = false;
          }
        }

        /** The "copy yesterday" card and usual-food rows, shown above Recent and
         * Favourites until the member types. Empty while they load or when the
         * diary has nothing to go on. */
        function suggestionNodes() {
          if (planPick || suggest.for !== meal.key) return [];
          const nodes = [];
          const from = suggest.yesterday;
          if (from || suggest.usual.length) nodes.push(section(`Suggested for ${meal.label.toLowerCase()}`));
          if (from) {
            const when = logDate === today() ? `yesterday's ${meal.label.toLowerCase()}` : `${meal.label.toLowerCase()} from ${shortDate(from.log_date)}`;
            const names = from.items.map((item) => item.food_name);
            nodes.push(
              h(
                'button',
                { class: 'qt-copy-meal', type: 'button', onclick: (event) => copyYesterday(event.currentTarget) },
                h('span', { class: 'qt-copy-ico' }, renderIcon('history', { size: 18 })),
                h(
                  'span',
                  { class: 'qt-row-text' },
                  h('span', { class: 'qt-row-name' }, h('span', {}, `Copy ${when}`)),
                  h(
                    'span',
                    { class: 'qt-row-meta' },
                    `${names.length} ${names.length === 1 ? 'food' : 'foods'} · ${from.totals.calories} kcal · ${names.join(', ')}`,
                  ),
                ),
                h('span', { class: 'qt-copy-go' }, 'Copy'),
              ),
            );
          }
          for (const s of suggest.usual) {
            const item = recentItem(s);
            item.tag = s.reason === 'meal' ? (s.times > 1 ? `Usual · ${s.times}×` : 'Usual') : 'Around now';
            nodes.push(row(item));
          }
          return nodes;
        }

        function paintList() {
          const needle = query.trim().toLowerCase();
          tabRow.classList.toggle('hidden', Boolean(needle));
          paintTabs();
          clear(listBody);

          if (!needle && tab === 'plans') {
            paintPlans();
            return;
          }
          if (!needle && tab === 'meals') {
            paintSavedMeals();
            return;
          }

          if (!loaded) {
            listBody.append(...Array.from({ length: 6 }, () => h('div', { class: 'qt-skel' }, h('i'), h('i'))));
            return;
          }

          if (needle) {
            if (planPick) listBody.append(planPickNote());
            // Every word, in any order — as the server matches — so "chicken
            // breast grilled" still finds "Grilled Chicken Breast".
            const terms = needle.split(/\s+/);
            const matches = (name) => {
              const lower = name.toLowerCase();
              return terms.every((term) => lower.includes(term));
            };
            // Their own foods first — a search for "shake" should find the cafe
            // shake they log daily before the library's generic one.
            const seen = new Set();
            const mine = [...favorites.map(favoriteItem), ...recent.map(recentItem)].filter((item) => {
              const key = keyOf(item.food);
              if (seen.has(key) || !matches(item.name)) return false;
              seen.add(key);
              return true;
            });
            // The server's answer also has foods found by another name — "curd"
            // for "dahi", "roti" for "chapathi" — and by close spellings.
            const current = online.query.toLowerCase() === needle;
            const ranked = new Set(current ? online.ranked : []);
            const library = rankFoods(
              foods.filter((f) => (matches(f.name) || ranked.has(f.id)) && !seen.has(keyOf(f))),
              needle,
              online.query.toLowerCase() === needle ? online.ranked : null,
            )
              .slice(0, 80)
              .map(libraryItem);
            // Not what they meant? Online is one tap away, above the results.
            if (current && online.status && !online.status.searched && needle.length >= 3 && (mine.length || library.length)) {
              listBody.append(
                h(
                  'button',
                  { class: 'qt-online-chip', type: 'button', onclick: () => runSearch(online.query, { external: true }) },
                  renderIcon('globe', { size: 14 }),
                  `Not here? Search online for “${online.query}”`,
                ),
              );
            }
            if (current && online.spelling && library.length) {
              listBody.append(h('p', { class: 'qt-pane-note' }, `No exact match for “${online.query}” — showing close spellings.`));
            }
            if (mine.length) listBody.append(section('Your foods'), ...mine.map(row));
            if (library.length) listBody.append(section('Food library'), ...library.map(row));
            const onlineNodes = onlineSection(needle, mine.length + library.length);
            if (!mine.length && !library.length && !onlineNodes.length) {
              listBody.append(emptyState('search', 'No matches', 'Check the spelling, scan the pack, or add it as a custom food.'));
            }
            listBody.append(...onlineNodes);
          } else if (tab === 'recent') {
            listBody.append(...suggestionNodes());
            if (recent.length) listBody.append(section('Recently tracked'), ...recent.map(recentItem).map(row));
            else listBody.append(emptyState('history', 'Nothing tracked yet', 'Foods you log show up here, ready to add again in one tap.', 'recent'));
          } else if (tab === 'favorites') {
            listBody.append(...suggestionNodes());
            if (favorites.length) listBody.append(...favorites.map(favoriteItem).map(row));
            else listBody.append(emptyState('heart', 'No favourites yet', 'Open any food and tap its heart to keep it here for one-tap tracking.', 'favorites'));
          } else {
            let category = null;
            for (const food of foods.slice(0, 200)) {
              if (food.category !== category) {
                category = food.category;
                listBody.append(section(prettyCategory(category)));
              }
              listBody.append(row(libraryItem(food)));
            }
            if (!foods.length) listBody.append(emptyState('apple', 'The food library is empty', 'Add what you ate as a custom food instead.'));
          }
          listBody.append(listFooter());
        }

        // The first 300 library foods come with the sheet; a search also asks the
        // server, so a gym whose library has grown past that still finds the rest —
        // and, when the library has little, the online databases (USDA, Open Food
        // Facts) answer too.
        // Two steps while typing: the library alone after a short pause (fast,
        // and finds synonyms and misspellings), then — once they stop — the
        // full search, which goes online when the library had little.
        async function runSearch(asked, { external, localOnly } = {}) {
          if (!localOnly) {
            online.loading = asked;
            online.forced = Boolean(external);
            paintList();
          }
          try {
            const res = await api.portal.foodSearch({ q: asked, external: localOnly ? 0 : external ? 1 : undefined });
            const known = new Set(foods.map((f) => f.id));
            const fresh = res.items.filter((f) => !known.has(f.id));
            foods = [...foods, ...fresh];
            if (query.trim() !== asked) return;
            if (asked.length >= 4) {
              showShopMatch(listShopSlot, { q: asked, context: 'search' }, { compact: true, stillWanted: () => query.trim() === asked });
            }
            // A quick library pass never overwrites the full answer for the same words.
            if (localOnly && online.query === asked && online.status) return;
            online.query = asked;
            online.status = localOnly ? null : res.online;
            online.results = localOnly ? [] : res.remote;
            online.ranked = res.items.map((f) => f.id);
            online.spelling = Boolean(res.spelling);
          } catch (err) {
            if (external) toast(err.message || 'Could not search online', 'error');
          } finally {
            if (!localOnly && online.loading === asked) online.loading = '';
          }
          if (query.trim() === asked) paintList();
        }

        let searchTimer = null;
        let fullSearchTimer = null;
        searchInput.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          const asked = query.trim();
          if (asked.length < 2) return;
          clearTimeout(searchTimer);
          clearTimeout(fullSearchTimer);
          runSearch(asked);
        });
        searchInput.addEventListener('input', () => {
          query = searchInput.value;
          clear(listShopSlot);
          // Searching for something else entirely: no longer looking for the plan's food.
          if (!query.trim()) planPick = null;
          clearSearch.classList.toggle('hidden', !query);
          paintList();
          listBody.scrollTop = 0;
          clearTimeout(searchTimer);
          clearTimeout(fullSearchTimer);
          const asked = query.trim();
          if (asked.length < 2) return;
          searchTimer = setTimeout(() => runSearch(asked, { localOnly: true }), 250);
          fullSearchTimer = setTimeout(() => runSearch(asked), 800);
        });
        clearSearch.addEventListener('click', () => {
          searchInput.value = '';
          searchInput.dispatchEvent(new Event('input'));
          searchInput.focus();
        });

        // "Available near you" for what is being searched, above the results.
        const listShopSlot = h('div', { class: 'qt-shop-slot' });
        const listPane = h('div', { class: 'qt-pane qt-pane-list' }, searchBox, tabRow, listShopSlot, listBody);

        /* ── Detail view ── */

        const detailPane = h('div', { class: 'qt-pane hidden' });

        function openDetail(food, from) {
          detailFrom = from;
          const units = unitsFor(food);
          let unit = units[0];
          let amount = unit.start;
          const qty = () => unit.toQty(amount);

          const kcalValue = h('strong', {});
          const macroCells = {
            protein_g: h('strong', {}),
            carbs_g: h('strong', {}),
            fats_g: h('strong', {}),
          };
          const splitBar = h('div', { class: 'qt-split', 'aria-hidden': 'true' });
          const extra = h('div', { class: 'qt-extra' });

          // Only the numbers repaint as the member types: rebuilding the input on
          // every keystroke would drop its focus between "1" and "1.5".
          const paintNumbers = () => {
            const scaled = scaleFood(food, qty() || 0);
            kcalValue.textContent = String(scaled.calories);
            macroCells.protein_g.textContent = `${scaled.protein_g} g`;
            macroCells.carbs_g.textContent = `${scaled.carbs_g} g`;
            macroCells.fats_g.textContent = `${scaled.fats_g} g`;
            extra.textContent = `Fibre ${scaled.fiber_g} g · Sugar ${scaled.sugar_g} g`;
            // Where the energy comes from, as a share of the calories in the macros.
            const energy = [scaled.protein_g * 4, scaled.carbs_g * 4, scaled.fats_g * 9];
            const total = energy.reduce((a, b) => a + b, 0) || 1;
            clear(splitBar).append(
              ...['protein', 'carbs', 'fats'].map((tone, i) => h('i', { class: tone, style: `flex-grow:${energy[i] / total}` })),
            );
          };

          const qtyInput = h('input', {
            class: 'qt-qty-input',
            type: 'number',
            inputmode: 'decimal',
            'aria-label': 'Amount',
            oninput: (event) => {
              amount = Number(event.target.value) || 0;
              paintNumbers();
            },
          });
          const qtyHint = h('span', { class: 'qt-qty-hint' });
          const nudge = (dir) => {
            const next = Math.round((amount + dir * unit.nudge) * 100) / 100;
            amount = Math.max(unit.step, next);
            qtyInput.value = String(amount);
            paintNumbers();
          };
          const unitRow = h('div', { class: 'qt-units' });
          const setUnit = (u) => {
            unit = u;
            amount = u.start;
            qtyInput.min = String(u.step);
            qtyInput.step = String(u.step);
            qtyInput.value = String(amount);
            qtyHint.textContent = u.hint;
            clear(unitRow).append(
              ...units.map((other) =>
                h(
                  'button',
                  { class: `qt-unit${other.key === u.key ? ' active' : ''}`, type: 'button', onclick: () => setUnit(other) },
                  other.label,
                ),
              ),
            );
            paintNumbers();
          };

          const cta = h('button', { class: 'btn primary block qt-cta', type: 'button' });
          const detailShopSlot = h('div', { class: 'qt-shop-slot' });
          if (food.id && (food.barcode || food.brand)) {
            showShopMatch(detailShopSlot, { food_id: food.id, context: from === 'scan' ? 'scan' : 'detail' }, {
              stillWanted: () => currentView === 'detail' && detailPane.contains(detailShopSlot),
            });
          }
          onMealChange = () => {
            clear(cta).append(renderIcon('plus', { size: 17, stroke: 2.4 }), `Add to ${meal.label}`);
          };
          onMealChange();
          cta.addEventListener('click', async () => {
            const q = qty();
            if (!(q >= 0.05)) {
              toast(unit.key === 'amount' ? `Enter at least 5 ${unit.hint}` : 'Enter how much you had', 'error');
              return;
            }
            const quantity = Math.round(q * 1000) / 1000;
            const scaled = scaleFood(food, quantity);
            const payload = food.id
              ? { food_id: food.id, quantity, ...(unit.key === 'portion' ? { portion: unit.portion.key, amount } : {}) }
              : { food_name: food.name, serving_unit: food.serving_unit, quantity, ...scaled };
            cta.disabled = true;
            try {
              await track(food, payload, scaled);
              show('list');
            } catch (err) {
              toast(err.message || 'Could not log that', 'error');
              cta.disabled = false;
            }
          });

          const sourceNote = food.source === 'openfoodfacts'
            ? 'From Open Food Facts'
            : food.source === 'member'
              ? 'Added by a member from the label'
              : food.source === 'usda'
                ? 'From USDA FoodData Central'
                : null;
          const sub = [food.brand, sourceNote].filter(Boolean).join(' · ');

          const presetButtons = portionPresets(food, units).map((preset) =>
            h(
              'button',
              {
                class: 'qt-portion',
                type: 'button',
                onclick: () => {
                  if (unit !== preset.unit) {
                    // Another of the food's portions takes the "Portions" slot.
                    if (preset.unit.key === 'portion') units[units.findIndex((u) => u.key === 'portion')] = preset.unit;
                    setUnit(preset.unit);
                  }
                  amount = preset.amount;
                  qtyInput.value = String(amount);
                  paintNumbers();
                },
              },
              preset.label,
            ),
          );

          clear(detailPane).append(
            h(
              'div',
              { class: 'qt-subhead' },
              h(
                'button',
                { class: 'qt-back', type: 'button', 'aria-label': 'Back', onclick: () => show(detailFrom) },
                renderIcon('arrowLeft', { size: 19 }),
              ),
              h('span', { class: 'qt-subhead-title' }, 'Food details'),
              heartButton(food, 'qt-fav qt-fav-lg'),
            ),
            h(
              'div',
              { class: 'qt-detail-head' },
              h('h3', {}, food.name, food.verified ? verifiedTick({ size: 20 }) : null),
              food.verified || food.prep || food.source === 'recipe'
                ? h(
                    'p',
                    { class: 'qt-verified-note' },
                    food.verified ? 'Verified nutrition info' : food.source === 'recipe' ? 'Saved meal · per serving' : null,
                    prepPill(food),
                  )
                : null,
              (() => {
                const quality = food.id ? foodQuality(food) : entryQuality(food);
                return quality
                  ? h('p', { class: 'qt-grade-note' }, qualityBadge(quality, { large: true }), `${GRADE_LABELS[quality.grade]} · per 100 ${/ml/i.test(food.serving_unit) ? 'ml' : 'g'}`)
                  : null;
              })(),
              sub ? h('p', {}, food.source ? renderIcon(food.source === 'usda' ? 'globe' : 'scan', { size: 12 }) : null, sub) : null,
            ),
            h(
              'div',
              { class: 'qt-hero' },
              h('div', { class: 'qt-kcal' }, kcalValue, h('span', {}, 'kcal')),
              splitBar,
              h(
                'div',
                { class: 'qt-macros' },
                ...[
                  ['protein', 'Protein', macroCells.protein_g],
                  ['carbs', 'Carbs', macroCells.carbs_g],
                  ['fats', 'Fat', macroCells.fats_g],
                ].map(([tone, label, value]) => h('div', { class: `qt-macro ${tone}` }, h('span', {}, h('i'), label), value)),
              ),
              extra,
            ),
            h(
              'div',
              { class: 'qt-amount' },
              h('div', { class: 'qt-amount-label' }, 'Amount'),
              units.length > 1 ? unitRow : null,
              h(
                'div',
                { class: 'qt-stepper' },
                h('button', { class: 'qt-step', type: 'button', 'aria-label': 'Less', onclick: () => nudge(-1) }, renderIcon('minus', { size: 18, stroke: 2.4 })),
                h('div', { class: 'qt-qty' }, qtyInput, qtyHint),
                h('button', { class: 'qt-step', type: 'button', 'aria-label': 'More', onclick: () => nudge(1) }, renderIcon('plus', { size: 18, stroke: 2.4 })),
              ),
              presetButtons.length ? h('div', { class: 'qt-portions', role: 'group', 'aria-label': 'Quick amounts' }, ...presetButtons) : null,
            ),
            cta,
            detailShopSlot,
            ...(food.id ? [reportForm(food)] : []),
          );
          setUnit(unit);
          show('detail');
        }

        /* ── Custom view ── */

        const customBody = h('div', {});
        const customNote = h('p', { class: 'qt-pane-note' });
        const customPane = h(
          'div',
          { class: 'qt-pane hidden' },
          h(
            'div',
            { class: 'qt-subhead' },
            h('button', { class: 'qt-back', type: 'button', 'aria-label': 'Back', onclick: () => show('list') }, renderIcon('arrowLeft', { size: 19 })),
            h('span', { class: 'qt-subhead-title' }, 'Custom food'),
          ),
          customNote,
          customBody,
        );
        /** A meal-plan food to open the form on, filled in from the coach's
         * figures — set just before show('custom'), used once. */
        let customFrom = null;
        function paintCustom(planItem = null) {
          customNote.textContent = planItem
            ? 'Filled in from your meal plan — the coach’s estimate for this portion. Check it, change anything, then track it.'
            : 'Type the numbers for what you actually ate — the whole portion, not per 100 g.';
          clear(customBody).append(
            buildForm(
              [
                {
                  name: 'food_name',
                  label: 'What did you eat?',
                  required: true,
                  full: true,
                  placeholder: 'e.g. Cafe protein shake',
                  value: planItem?.food_name ?? query.trim(),
                },
                // The plan's portion rides along as the serving, so the diary reads "100 g" under it.
                planItem ? { name: 'serving_unit', label: 'Portion', full: true, value: planItem.portion } : null,
                { name: 'calories', label: 'Calories', type: 'number', required: true, min: 0, value: planItem?.calories },
                { name: 'protein_g', label: 'Protein (g)', type: 'number', min: 0, step: '0.1', value: planItem?.protein_g },
                { name: 'carbs_g', label: 'Carbs (g)', type: 'number', min: 0, step: '0.1', value: planItem?.carbs_g },
                { name: 'fats_g', label: 'Fats (g)', type: 'number', min: 0, step: '0.1', value: planItem?.fats_g },
                { name: 'fiber_g', label: 'Fibre (g)', type: 'number', min: 0, step: '0.1' },
                { name: 'sugar_g', label: 'Sugar (g)', type: 'number', min: 0, step: '0.1' },
              ].filter(Boolean),
              {
                submitLabel: 'Track food',
                onSubmit: async (values) => {
                  const scaled = {
                    calories: Number(values.calories || 0),
                    protein_g: Number(values.protein_g || 0),
                    carbs_g: Number(values.carbs_g || 0),
                    fats_g: Number(values.fats_g || 0),
                    fiber_g: Number(values.fiber_g || 0),
                    sugar_g: Number(values.sugar_g || 0),
                  };
                  const payload = { food_name: values.food_name, serving_unit: values.serving_unit?.trim() || 'serving', quantity: 1, ...scaled };
                  await track({ id: null, name: values.food_name }, payload, scaled);
                  show('list');
                },
              },
            ),
          );
        }

        /* ── Scan view: camera or typed digits → the library food, or "add it" ── */

        const cameraIssue = cameraProblem();
        const scanVideo = h('video', { class: 'portal-scan-video', playsinline: '', muted: '', 'aria-label': 'Camera view' });
        const scanStage = h(
          'div',
          { class: 'portal-scan-stage' },
          scanVideo,
          h('div', { class: 'portal-scan-guide', 'aria-hidden': 'true' }, h('i')),
        );
        const scanStatus = h('div', { class: 'portal-scan-status', role: 'status' });
        const scanResult = h('div', {});
        const scanAgain = h('button', { class: 'btn block hidden', type: 'button' }, renderIcon('scan', { size: 16 }), 'Scan again');
        let stopCamera = null;
        let scanPane;

        function stopScan() {
          stopCamera?.();
          stopCamera = null;
          scanStage.classList.remove('live');
        }

        async function startScan() {
          if (cameraIssue || stopCamera) return;
          clear(scanResult);
          scanAgain.classList.add('hidden');
          scanStatus.textContent = 'Starting camera…';
          try {
            stopCamera = await startBarcodeScan(scanVideo, {
              onCode: (code) => {
                stopCamera = null;
                scanStage.classList.remove('live');
                lookupBarcode(code);
              },
            });
          } catch (err) {
            stopCamera = null;
            scanAgain.classList.remove('hidden');
            scanStatus.textContent = err?.name === 'NotAllowedError'
              ? 'Camera access was blocked — allow it in your browser settings, or type the digits below.'
              : err?.message || 'Could not start the camera — type the digits below instead.';
            return;
          }
          // The member may have left the scanner or closed the sheet while the
          // camera was starting; it must not keep running behind their back.
          if (scanPane.classList.contains('hidden') || !scanVideo.isConnected) {
            stopScan();
            return;
          }
          scanStage.classList.add('live');
          scanStatus.textContent = 'Hold the barcode level inside the frame';
        }
        scanAgain.addEventListener('click', startScan);

        /** A found food, opened ready to log. */
        function showFood(food) {
          if (!foods.some((f) => f.id === food.id)) foods = [food, ...foods];
          openDetail(food, 'scan');
        }

        async function lookupBarcode(code) {
          clear(scanResult);
          scanAgain.classList.add('hidden');
          scanStatus.textContent = `Looking up ${code}…`;
          try {
            const res = await api.portal.barcodeFood(code);
            scanStatus.textContent = '';
            if (res.found) {
              showFood(res.food);
              return;
            }
            const scanShopSlot = h('div', { class: 'qt-shop-slot' });
            scanResult.append(scanShopSlot, addProductForm(res));
            showShopMatch(scanShopSlot, { barcode: res.barcode, context: 'scan' }, { stillWanted: () => scanResult.contains(scanShopSlot) });
            scanAgain.classList.toggle('hidden', Boolean(cameraIssue));
          } catch (err) {
            scanStatus.textContent = err.message || 'Could not look that up';
            scanAgain.classList.toggle('hidden', Boolean(cameraIssue));
          }
        }

        /** The label, typed in: saved to the gym's library so the next member with
         * the same pack finds it, then shown ready to log like any other food. */
        function addProductForm({ barcode, product }) {
          return h(
            'div',
            { class: 'portal-scan-missing' },
            h('strong', {}, product?.name ? `${product.name} has no nutrition info yet` : 'Not in the food database yet'),
            h(
              'p',
              { class: 'muted' },
              `Barcode ${barcode}. Copy the nutrition panel from the pack (the per 100 g / 100 ml column) and it is saved for everyone at your gym.`,
            ),
            buildForm(
              [
                { name: 'name', label: 'Product name', required: true, full: true, value: product?.name || '' },
                { name: 'brand', label: 'Brand', value: product?.brand || '' },
                {
                  name: 'basis',
                  label: 'Values per',
                  type: 'select',
                  options: [
                    { value: '100g', label: '100 g' },
                    { value: '100ml', label: '100 ml' },
                  ],
                },
                { name: 'calories', label: 'Calories (kcal)', type: 'number', required: true, min: 0 },
                { name: 'protein_g', label: 'Protein (g)', type: 'number', min: 0, step: '0.1' },
                { name: 'carbs_g', label: 'Carbs (g)', type: 'number', min: 0, step: '0.1' },
                { name: 'fats_g', label: 'Fat (g)', type: 'number', min: 0, step: '0.1' },
                { name: 'fiber_g', label: 'Fibre (g)', type: 'number', min: 0, step: '0.1' },
                { name: 'sugar_g', label: 'Sugar (g)', type: 'number', min: 0, step: '0.1' },
                { name: 'serving_size_g', label: 'One serving (g or ml)', type: 'number', min: 0, hint: 'Optional — if the pack states one' },
              ],
              {
                submitLabel: 'Save product',
                onSubmit: async (values) => {
                  const number = (key) => (values[key] === '' ? undefined : Number(values[key]));
                  const food = await api.portal.addBarcodeFood({
                    barcode,
                    name: values.name,
                    brand: values.brand || undefined,
                    basis: values.basis,
                    calories: number('calories'),
                    protein_g: number('protein_g'),
                    carbs_g: number('carbs_g'),
                    fats_g: number('fats_g'),
                    fiber_g: number('fiber_g'),
                    sugar_g: number('sugar_g'),
                    serving_size_g: number('serving_size_g') || undefined,
                  });
                  toast('Saved — thanks for adding it');
                  showFood(food);
                },
              },
            ),
          );
        }

        const digits = h('input', {
          class: 'portal-input',
          type: 'text',
          inputmode: 'numeric',
          autocomplete: 'off',
          placeholder: 'Or type the barcode digits',
          maxlength: 18,
        });
        const lookupTyped = () => {
          const code = digits.value.replace(/\D/g, '');
          if (code.length < 8) {
            toast('A barcode has 8 to 14 digits', 'error');
            return;
          }
          stopScan();
          lookupBarcode(code);
        };
        digits.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') lookupTyped();
        });

        scanPane = h(
          'div',
          { class: 'qt-pane portal-scan-pane hidden' },
          h(
            'div',
            { class: 'qt-subhead' },
            h('button', { class: 'qt-back', type: 'button', 'aria-label': 'Back', onclick: () => show('list') }, renderIcon('arrowLeft', { size: 19 })),
            h('span', { class: 'qt-subhead-title' }, 'Scan barcode'),
          ),
          cameraIssue ? h('div', { class: 'portal-scan-status' }, cameraIssue) : scanStage,
          cameraIssue ? null : scanStatus,
          scanAgain,
          h(
            'div',
            { class: 'portal-scan-manual' },
            digits,
            h('button', { class: 'btn', type: 'button', onclick: lookupTyped }, 'Look up'),
          ),
          cameraIssue ? scanStatus : null,
          scanResult,
        );

        /* ── Saved meals: built from library foods, totals worked out ── */

        /** The Meals tab: their own meals (editable), then the gym's. */
        function paintSavedMeals() {
          if (!loaded) {
            listBody.append(...Array.from({ length: 4 }, () => h('div', { class: 'qt-skel' }, h('i'), h('i'))));
            return;
          }
          listBody.append(
            h(
              'button',
              { class: 'qt-online-btn', type: 'button', onclick: () => openMealBuilder() },
              renderIcon('plus', { size: 16 }),
              'Build a meal',
            ),
          );
          if (!savedMeals.length) {
            listBody.append(
              emptyState('utensils', 'No saved meals yet', 'Put together a meal you eat often — your usual thali, a shake — and log it in one tap. The totals add up from its foods.', 'meals'),
            );
            return;
          }
          const mine = savedMeals.filter((m) => m.mine);
          const gyms = savedMeals.filter((m) => !m.mine);
          const savedMealRow = (meal) => {
            const node = row(libraryItem(meal));
            if (meal.mine) {
              node.insertBefore(
                h(
                  'button',
                  { class: 'qt-fav', type: 'button', 'aria-label': `Edit ${meal.name}`, title: 'Edit', onclick: () => openMealBuilder(meal) },
                  renderIcon('edit', { size: 16 }),
                ),
                node.lastChild,
              );
            }
            return node;
          };
          if (mine.length) listBody.append(section('Your meals'), ...mine.map(savedMealRow));
          if (gyms.length) listBody.append(section('From your gym'), ...gyms.map(savedMealRow));
        }

        /** Replaces (or adds) a saved meal everywhere the sheet keeps foods. */
        function keepMeal(meal) {
          savedMeals = [...savedMeals.filter((m) => m.id !== meal.id), meal].sort(
            (a, b) => Number(b.mine) - Number(a.mine) || a.name.localeCompare(b.name),
          );
          foods = [...foods.filter((f) => f.id !== meal.id), meal];
        }

        const mealPane = h('div', { class: 'qt-pane hidden' });

        /**
         * The meal builder: a name, how many servings it makes, and its foods —
         * each by one of its portions or by weight — with the totals live. The
         * server recomputes everything from the library (src/foodRecipes.js).
         */
        function openMealBuilder(existing = null) {
          const lines = (existing?.items ?? []).map((item) => ({
            food: foods.find((f) => f.id === item.food_id) ?? {
              id: item.food_id,
              name: item.food_name,
              serving_unit: item.serving_unit,
              calories: item.quantity ? item.calories / item.quantity : 0,
              protein_g: item.quantity ? item.protein_g / item.quantity : 0,
              carbs_g: item.quantity ? item.carbs_g / item.quantity : 0,
              fats_g: item.quantity ? item.fats_g / item.quantity : 0,
              portions: [],
            },
            unitKey: 'quantity',
            amount: item.quantity,
          }));
          const nameInput = h('input', { class: 'input', type: 'text', maxlength: '80', placeholder: 'e.g. My lunch thali', value: existing?.name?.replace(/ \(mine( \d+)?\)$/, '') ?? '' });
          const servingsInput = h('input', { class: 'input', type: 'number', min: '0.5', max: '50', step: '0.5', value: String(existing?.servings ?? 1) });
          const totals = h('div', { class: 'qt-meal-totals', role: 'status' });
          const lineList = h('div', { class: 'qt-meal-lines' });
          const results = h('div', { class: 'qt-meal-results' });
          const findInput = h('input', { class: 'qt-search-input', type: 'search', placeholder: 'Add a food…', autocomplete: 'off', 'aria-label': 'Add a food to the meal' });

          // How each line can be measured: the food's portions, its own serving
          // or grams for a per-100 g food.
          const choicesFor = (food) => {
            const per100 = /^100\s?(g|ml)$/i.exec(food.serving_unit || '');
            const list = (food.portions ?? []).map((p) => ({ key: `portion:${p.key}`, label: p.label, qty: p.qty, portion: p.key, step: 0.5 }));
            if (per100) list.push({ key: 'grams', label: per100[1].toLowerCase(), qty: 0.01, step: 10, grams: true });
            else if (!list.some((c) => Math.abs(c.qty - 1) < 0.001)) list.unshift({ key: 'quantity', label: food.serving_unit, qty: 1, step: 0.5 });
            return list;
          };
          const qtyOf = (line) => {
            if (line.unitKey === 'quantity') return line.amount;
            const choice = choicesFor(line.food).find((c) => c.key === line.unitKey);
            return choice ? choice.qty * line.amount : line.amount;
          };

          const paintTotals = () => {
            const servings = Math.max(0.5, Number(servingsInput.value) || 1);
            const sum = lines.reduce(
              (acc, line) => {
                const s = scaleFood(line.food, qtyOf(line) || 0);
                return { calories: acc.calories + s.calories, protein_g: acc.protein_g + s.protein_g, carbs_g: acc.carbs_g + s.carbs_g, fats_g: acc.fats_g + s.fats_g };
              },
              { calories: 0, protein_g: 0, carbs_g: 0, fats_g: 0 },
            );
            clear(totals).append(
              h('strong', {}, `${Math.round(sum.calories / servings)} kcal`),
              ` per serving · P ${round1(sum.protein_g / servings)} g · C ${round1(sum.carbs_g / servings)} g · F ${round1(sum.fats_g / servings)} g`,
              ...(servings !== 1 ? [h('small', {}, ` (whole meal ${Math.round(sum.calories)} kcal)`)] : []),
            );
          };

          const paintLines = () => {
            clear(lineList);
            if (!lines.length) lineList.append(h('p', { class: 'qt-pane-note' }, 'Search below and tap a food to add it.'));
            lines.forEach((line, index) => {
              const choices = choicesFor(line.food);
              if (line.unitKey !== 'quantity' && !choices.some((c) => c.key === line.unitKey)) line.unitKey = choices[0]?.key ?? 'quantity';
              const amountInput = h('input', {
                class: 'input qt-meal-amount',
                type: 'number',
                min: '0.1',
                step: String(choices.find((c) => c.key === line.unitKey)?.step ?? 0.5),
                value: String(line.amount),
                'aria-label': `Amount of ${line.food.name}`,
                oninput: (event) => {
                  line.amount = Number(event.target.value) || 0;
                  paintTotals();
                },
              });
              const unitSelect = h(
                'select',
                {
                  class: 'input qt-meal-unit',
                  'aria-label': `Measure for ${line.food.name}`,
                  onchange: (event) => {
                    line.unitKey = event.target.value;
                    line.amount = choices.find((c) => c.key === line.unitKey)?.grams ? 100 : 1;
                    paintLines();
                  },
                },
                ...(line.unitKey === 'quantity' && !choices.some((c) => c.key === 'quantity')
                  ? [h('option', { value: 'quantity', selected: true }, `× ${line.food.serving_unit}`)]
                  : []),
                ...choices.map((c) => h('option', { value: c.key, selected: c.key === line.unitKey }, c.grams ? c.label : `× ${c.label}`)),
              );
              lineList.append(
                h(
                  'div',
                  { class: 'qt-meal-line' },
                  h('span', { class: 'qt-meal-line-name' }, line.food.name),
                  amountInput,
                  unitSelect,
                  h(
                    'button',
                    {
                      class: 'qt-step',
                      type: 'button',
                      'aria-label': `Remove ${line.food.name}`,
                      onclick: () => {
                        lines.splice(index, 1);
                        paintLines();
                      },
                    },
                    renderIcon('close', { size: 16 }),
                  ),
                ),
              );
            });
            paintTotals();
          };

          const addLine = (food) => {
            const [first] = choicesFor(food);
            lines.push({ food, unitKey: first?.key ?? 'quantity', amount: first?.grams ? 100 : 1 });
            findInput.value = '';
            clear(results);
            paintLines();
          };

          let findTimer = null;
          let findSeq = 0;
          findInput.addEventListener('input', () => {
            clearTimeout(findTimer);
            const asked = findInput.value.trim();
            if (asked.length < 2) {
              clear(results);
              return;
            }
            findTimer = setTimeout(async () => {
              const seq = ++findSeq;
              try {
                // The library only: a meal is built from foods already in it.
                const res = await api.portal.foodSearch({ q: asked, external: 0, limit: 12 });
                if (seq !== findSeq) return;
                clear(results).append(
                  ...res.items
                    .filter((f) => f.source !== 'recipe' && f.id !== existing?.id)
                    .map((food) =>
                      h(
                        'button',
                        { class: 'qt-meal-result', type: 'button', onclick: () => addLine(food) },
                        h('span', {}, food.name, food.verified ? verifiedTick({ size: 13 }) : null, prepPill(food)),
                        h('small', {}, `${food.calories} kcal / ${food.serving_unit}`),
                      ),
                    ),
                );
                if (!results.childElementCount) results.append(h('p', { class: 'qt-pane-note' }, 'Nothing in the library by that name.'));
              } catch {
                /* the next keystroke tries again */
              }
            }, 250);
          });
          servingsInput.addEventListener('input', paintTotals);

          const save = h('button', { class: 'btn primary block qt-cta', type: 'button' }, existing ? 'Save changes' : 'Save meal');
          save.addEventListener('click', async () => {
            const name = nameInput.value.trim();
            if (name.length < 2) {
              toast('Give the meal a name', 'error');
              nameInput.focus();
              return;
            }
            if (!lines.length) {
              toast('Add at least one food', 'error');
              return;
            }
            const items = lines.map((line) => {
              const choice = choicesFor(line.food).find((c) => c.key === line.unitKey);
              if (choice?.portion) return { food_id: line.food.id, portion: choice.portion, amount: line.amount };
              return { food_id: line.food.id, quantity: Math.round(qtyOf(line) * 10000) / 10000 };
            });
            save.disabled = true;
            try {
              const meal = await api.portal.saveRecipe({ name, servings: Number(servingsInput.value) || 1, items }, existing?.id);
              keepMeal(meal);
              toast(existing ? 'Meal updated' : `Saved “${meal.name}”`);
              tab = 'meals';
              show('list');
            } catch (err) {
              toast(err.message || 'Could not save the meal', 'error');
              save.disabled = false;
            }
          });

          const remove = existing
            ? h(
                'button',
                {
                  class: 'btn ghost block',
                  type: 'button',
                  onclick: () =>
                    confirmDialog({
                      title: 'Delete this meal?',
                      message: `“${existing.name}” goes from your meals. What you already logged stays in your diary.`,
                      confirmLabel: 'Delete meal',
                      danger: true,
                      onConfirm: async () => {
                        await api.portal.deleteRecipe(existing.id);
                        savedMeals = savedMeals.filter((m) => m.id !== existing.id);
                        foods = foods.filter((f) => f.id !== existing.id);
                        toast('Meal deleted');
                        show('list');
                      },
                    }),
                },
                'Delete meal',
              )
            : null;

          clear(mealPane).append(
            h(
              'div',
              { class: 'qt-subhead' },
              h('button', { class: 'qt-back', type: 'button', 'aria-label': 'Back', onclick: () => show('list') }, renderIcon('arrowLeft', { size: 19 })),
              h('span', { class: 'qt-subhead-title' }, existing ? 'Edit meal' : 'Build a meal'),
            ),
            h('label', { class: 'portal-nutri-field' }, h('span', {}, 'Name'), nameInput),
            h('label', { class: 'portal-nutri-field' }, h('span', {}, 'Makes how many servings?'), servingsInput),
            h('div', { class: 'qt-amount-label' }, 'Foods'),
            lineList,
            h('div', { class: 'qt-search' }, renderIcon('search', { size: 17 }), findInput),
            results,
            totals,
            save,
            ...(remove ? [remove] : []),
          );
          paintLines();
          show('meal');
          nameInput.focus();
        }

        /* ── "These numbers look wrong" ── */

        const REPORT_REASON_LABELS = [
          ['calories', 'Calories are wrong'],
          ['macros', 'Protein, carbs or fat are wrong'],
          ['serving', 'Serving size or portion is wrong'],
          ['name', 'Name or spelling is wrong'],
          ['duplicate', 'Same food listed twice'],
          ['other', 'Something else'],
        ];

        /** A small form under a library food's details: the gym's staff see the
         * report, and the platform team too for a catalogue food. */
        function reportForm(food) {
          const wrap = h('div', { class: 'qt-report' });
          const openForm = () => {
            const reason = h('select', { class: 'input', 'aria-label': 'What is wrong?' }, ...REPORT_REASON_LABELS.map(([v, l]) => h('option', { value: v }, l)));
            const note = h('textarea', { class: 'input', rows: '2', maxlength: '500', placeholder: 'What should it be? e.g. "The pack says 120 kcal per 100 g"' });
            const send = h('button', { class: 'btn primary', type: 'button' }, 'Send report');
            send.addEventListener('click', async () => {
              send.disabled = true;
              try {
                await api.portal.reportFood(food.id, { reason: reason.value, note: note.value.trim() || undefined });
                clear(wrap).append(h('p', { class: 'qt-pane-note' }, 'Thanks — your gym will check this food.'));
              } catch (err) {
                toast(err.message || 'Could not send the report', 'error');
                send.disabled = false;
              }
            });
            clear(wrap).append(
              h('div', { class: 'qt-amount-label' }, 'Report a problem'),
              reason,
              note,
              h('div', { class: 'qt-report-actions' }, h('button', { class: 'btn ghost', type: 'button', onclick: () => clear(wrap).append(link) }, 'Cancel'), send),
            );
            reason.focus();
          };
          const link = h('button', { class: 'qt-report-link', type: 'button', onclick: openForm }, renderIcon('alert', { size: 13 }), 'Numbers look wrong? Report it');
          wrap.append(link);
          return wrap;
        }

        /* ── Views, and the running tally ── */

        const panes = { list: listPane, detail: detailPane, scan: scanPane, custom: customPane, meal: mealPane };
        let currentView = 'list';
        /** Off the list, the phone's back does what the view's own back arrow
         * does, rather than closing the whole sheet. */
        let viewLayer = null;
        function show(view) {
          currentView = view;
          if (view === 'list') {
            removeBackLayer(viewLayer);
            viewLayer = null;
          } else if (!viewLayer) {
            viewLayer = pushBackLayer(() => {
              viewLayer = null;
              if (!sheet.isConnected) return false;
              show(currentView === 'detail' ? detailFrom : 'list');
            });
          }
          for (const [key, pane] of Object.entries(panes)) pane.classList.toggle('hidden', key !== view);
          paintTrackedBar();
          if (view !== 'detail') onMealChange = null;
          if (view === 'list') paintList();
          if (view === 'custom') {
            paintCustom(customFrom);
            customFrom = null;
          }
          if (view === 'scan') {
            clear(scanResult);
            digits.value = '';
            startScan();
          } else {
            stopScan();
          }
          // Each view scrolls inside the page; the list keeps its own scroller.
          panes[view].scrollTop = 0;
        }

        const trackedBar = h('div', { class: 'qt-tracked hidden', role: 'status' });
        /** Takes one of this visit's entries back out of the log. */
        async function untrack(item, button) {
          button.disabled = true;
          try {
            await api.portal.deleteFoodEntry(item.id);
            tracked.items = tracked.items.filter((other) => other !== item);
            sound.playFoodRemoved();
            if (!tracked.items.length) tracked.open = false;
            paintTrackedBar();
          } catch (err) {
            toast(err.message || 'Could not remove that', 'error');
            button.disabled = false;
          }
        }

        /** The tally and its Done button, on the list only — the other views have
         * their own button in the same spot. Tapping the tally opens what this
         * visit added, each with a remove button. */
        function paintTrackedBar() {
          // The budget and each meal's total move with what this visit added.
          paintBudget();
          paintMeals();
          const { items } = tracked;
          trackedBar.classList.toggle('hidden', !items.length || currentView !== 'list');
          trackedBar.classList.toggle('open', tracked.open);
          if (!items.length) return;
          const last = items[items.length - 1];
          const count = `${items.length} ${items.length === 1 ? 'item' : 'items'} · ${trackedTotal('calories')} kcal`;

          clear(trackedBar).append(
            ...(tracked.open
              ? [
                h(
                  'div',
                  { class: 'qt-tracked-list' },
                  h('div', { class: 'qt-tracked-head' }, 'Added this visit'),
                  ...[...items].reverse().map((item) => {
                    const remove = h(
                      'button',
                      {
                        class: 'qt-tracked-remove',
                        type: 'button',
                        'aria-label': `Remove ${item.name} from ${item.meal}`,
                        title: 'Remove',
                        onclick: (event) => untrack(item, event.currentTarget),
                      },
                      renderIcon('trash', { size: 16 }),
                    );
                    return h(
                      'div',
                      { class: 'qt-tracked-row' },
                      h(
                        'span',
                        { class: 'qt-tracked-row-text' },
                        h('strong', {}, item.name),
                        h('small', {}, `${item.meal} · ${item.portion} · ${item.calories} kcal`),
                      ),
                      remove,
                    );
                  }),
                ),
              ]
              : []),
            h(
              'div',
              { class: 'qt-tracked-main' },
              h(
                'button',
                {
                  class: 'qt-tracked-toggle',
                  type: 'button',
                  'aria-expanded': String(tracked.open),
                  onclick: () => {
                    tracked.open = !tracked.open;
                    paintTrackedBar();
                  },
                },
                h('span', { class: 'qt-tracked-ico' }, renderIcon('check', { size: 15, stroke: 2.8 })),
                h(
                  'span',
                  { class: 'qt-tracked-text' },
                  h('strong', {}, tracked.open ? 'Review or remove' : `${last.name} added to ${last.meal}`),
                  h('small', {}, count),
                ),
                renderIcon(tracked.open ? 'chevronDown' : 'chevronUp', { size: 18 }),
              ),
              h('button', { class: 'btn primary', type: 'button', onclick: closeModal }, 'Done'),
            ),
          );
        }

        const sheet = h('div', { class: 'qt-sheet' }, mealRow, listPane, detailPane, scanPane, customPane, mealPane, trackedBar);

        openModal({
          title: 'Track food',
          subtitle: logDate === today() ? 'Today' : longDate(logDate),
          className: 'qt-modal',
          // A full page, not a sheet: members stay a while, adding food after food.
          page: true,
          action: budgetBox,
          body: sheet,
          onClose: () => {
            removeBackLayer(viewLayer);
            stopScan();
            clearTimeout(searchTimer);
            if (tracked.changed) onAdded({ calories: trackedTotal('calories'), protein_g: trackedTotal('protein_g') });
          },
        });
        // openModal focuses the first input; on a phone that is the keyboard
        // sliding up over the recents the sheet opened to show.
        if (window.matchMedia?.('(pointer: coarse)').matches) searchInput.blur();
        // An evening snack or a post-workout meal sits past the phone's edge;
        // centre whichever the clock chose so the member sees where it will go.
        requestAnimationFrame(() => {
          const chip = mealRow.querySelector('.qt-meal.active');
          if (!chip) return;
          const row = mealRow.getBoundingClientRect();
          const box = chip.getBoundingClientRect();
          mealRow.scrollLeft += box.left - row.left - (row.width - box.width) / 2;
        });

        if (startOn === 'scan') show('scan');
        else paintList();

        api.portal
          .foods()
          .then((res) => {
            foods = res.items;
            recent = res.recent ?? [];
            favorites = res.favorites ?? [];
            savedMeals = res.meals ?? [];
            loaded = true;
            // Nothing tracked yet: open on the library instead of an empty tab.
            if (!recent.length && tab === 'recent') tab = favorites.length ? 'favorites' : 'all';
            paintList();
          })
          .catch((err) => {
            clear(listBody).append(h('div', { class: 'portal-empty' }, err.message || 'Could not load the food library'));
          });
        loadSuggestions();
        // The header's budget and each meal's total; the page works without them.
        api.portal
          .dietDay(logDate)
          .then((res) => {
            day = res;
            paintTrackedBar();
          })
          .catch(() => { });
        api.portal
          .mealPlans()
          .then((res) => {
            plans = res.items;
          })
          .catch(() => { })
          .finally(() => {
            plansLoaded = true;
            if (tab === 'plans' && !query.trim()) paintList();
          });
      }

      /* ── Shared sheet helpers ──────────────────────────────────────────────── */

      // Diet settings and the guided diet setup live in portalNutrition.js.

      /** A label only around a real input: a <label> wrapped round a segmented
       * control would press its first button whenever the caption is tapped. */
      const nutriField = (label, control, hint) =>
        h(
          ['INPUT', 'SELECT'].includes(control.tagName) ? 'label' : 'div',
          { class: 'portal-nutri-field' },
          h('span', {}, label),
          control,
          hint ? h('small', {}, hint) : null,
        );

      const numberInput = (value, { step = 1, min = 0, placeholder = '', oninput } = {}) =>
        h('input', {
          class: 'portal-input',
          type: 'number',
          inputmode: 'decimal',
          step,
          min,
          placeholder,
          value: value ?? '',
          oninput,
        });

      /**
       * openModal for a long sheet: no autofocus — on a phone that opens the
       * keyboard over the first section, and focusing mid slide-up scrolls the
       * backdrop to the bottom — so it starts at the top instead.
       */
      function openTallSheet(options) {
        const backdrop = openModal(options);
        backdrop.querySelector(':focus')?.blur();
        backdrop.scrollTop = 0;
        return backdrop;
      }

      /* ── Exercise & weigh-in sheets ───────────────────────────────────────── */

      /**
       * Exercise outside the logger. The estimate is previewed with the same net-MET
       * arithmetic the server uses (src/nutrition.js); typing over it sends the
       * member's own number, which the server keeps as given.
       */
      async function openActivitySheet({ logDate, onAdded }) {
        const { items, weight_kg: weightKg } = await api.portal.activityTypes();
        let selected = items.find((a) => a.key === 'walking') ?? items[0];
        let minutes = 30;
        let typedKcal = null;

        const estimate = () => Math.round(Math.max(0, selected.met - 1) * (weightKg || 70) * (minutes / 60));
        const kcalIn = numberInput(estimate(), {
          oninput: (event) => (typedKcal = event.target.value === '' ? null : Number(event.target.value)),
        });
        const refreshKcal = () => {
          if (typedKcal === null) kcalIn.value = estimate();
        };
        const nameIn = h('input', { class: 'portal-input', placeholder: 'What did you do?', maxlength: 80 });
        const nameField = nutriField('Name', nameIn);

        const grid = h('div', { class: 'portal-act-grid' });
        const paintGrid = () => {
          clear(grid).append(
            ...items.map((type) =>
              h(
                'button',
                {
                  class: `portal-act-chip${type.key === selected.key ? ' active' : ''}`,
                  type: 'button',
                  onclick: () => {
                    selected = type;
                    nameField.hidden = type.key !== 'other';
                    paintGrid();
                    refreshKcal();
                  },
                },
                renderIcon(type.icon, { size: 16 }),
                type.label,
              ),
            ),
          );
        };
        paintGrid();
        nameField.hidden = true;

        const minutesIn = numberInput(minutes, {
          min: 1,
          oninput: (event) => {
            minutes = Number(event.target.value) || 0;
            refreshKcal();
          },
        });
        const quick = h(
          'div',
          { class: 'portal-chip-row' },
          ...[15, 30, 45, 60, 90].map((m) =>
            h(
              'button',
              {
                class: 'portal-act-quick',
                type: 'button',
                onclick: () => {
                  minutes = m;
                  minutesIn.value = m;
                  refreshKcal();
                },
              },
              `${m} min`,
            ),
          ),
        );

        const addBtn = h('button', { class: 'btn primary block', type: 'button' }, 'Add activity');
        addBtn.addEventListener('click', async () => {
          if (!minutes) {
            toast('How long did it take?', 'error');
            return;
          }
          addBtn.disabled = true;
          try {
            await api.portal.logActivity({
              activity: selected.key,
              name: selected.key === 'other' ? nameIn.value.trim() || undefined : undefined,
              duration_minutes: Math.round(minutes),
              calories: typedKcal ?? undefined,
              log_date: logDate,
            });
            closeModal();
            toast(`${selected.label} logged`);
            await onAdded();
          } catch (err) {
            toast(err.message || 'Could not log that', 'error');
            addBtn.disabled = false;
          }
        });

        openTallSheet({
          title: 'Log activity',
          body: h(
            'div',
            { class: 'portal-nutri' },
            grid,
            nameField,
            h('div', { class: 'portal-nutri-grid' }, nutriField('Minutes', minutesIn), nutriField('Calories burned', kcalIn)),
            quick,
            h(
              'small',
              { class: 'portal-nutri-hint' },
              weightKg
                ? 'Estimated from your weight. Got a number from a watch? Type it in instead.'
                : 'Estimated for 70 kg — log your weight on the Diet tab for a closer number.',
            ),
            addBtn,
          ),
        });
      }

      /* -------------------------------------------------------------------- app */

      /**
       * The bottom bar, built at render time rather than held as a module constant.
       *
       * isLibrary() is only correct after boot() has called setVertical(), and this
       * module is imported well before that runs (see the t()-at-top-level trap in
       * vertical.js) — so a constant here would freeze the gym's labels onto a study
       * hall's portal, and would decide the Workout/Diet tabs against the wrong
       * product too. Those two only exist for a gym: the fitness module is not part
       * of SeatBook, and their API 404s there.
       *
       * Capped at 5 tabs (4 for a library) on purpose. Pass and Pay stay real
       * screens — TAB_RENDERERS below still has both — but they are reached from
       * the topbar QR button and Home's quick actions / Profile hub rather than
       * from a bottom slot, so a gym with Workout and Diet on top of the base set
       * never has to squeeze seven labels into a thumb-width strip.
       *
       * A gym's Schedule is not a bottom slot either: Home already carries today's
       * classes with "View all" and a Book Class quick action, so the slot goes to
       * the Store. TAB_HOME_OF maps such off-bar screens to the tab that should
       * stay lit while one is showing.
       *
       * The Store follows the operator's switch (see src/monetization.js): a "Soon"
       * badge while it is coming soon, no badge once live, and no slot at all when
       * the operator has turned it off.
       *
       * Any tab can also carry a badge the operator pinned from the console
       * ("Offer", "New" — see src/navBadges.js). That one wins over the built-in
       * "Soon", and one marked hide-when-seen stays off on a phone that has already
       * opened the tab since the badge was last edited.
       */
      function buildTabs(storeStatus = 'coming_soon', navBadges = {}) {
        // CoachBook: Home, Batches, Tests, Fees, Profile (views/portalCoaching.js)
        // — and, while its store is not switched off, the Store in Fees' slot. Fees
        // stays a real screen, reached from Home's fee banner and Profile's tile.
        const store = storeStatus === 'disabled' ? null : { key: 'store', label: 'Store', icon: 'bag', badge: storeStatus === 'live' ? null : 'Soon' };
        const tabs = isCoaching()
          ? COACHING_PORTAL_TABS.map((tab) => (tab.key === 'fees' && store ? store : { ...tab }))
          : isLibrary()
            ? [
              { key: 'home', label: 'Home', icon: 'home' },
              { key: 'pass', label: 'Pass', icon: 'idCard' },
              { key: 'schedule', label: 'Shift', icon: 'seat' },
              { key: 'profile', label: 'Profile', icon: 'person' },
            ]
            : [
              { key: 'home', label: 'Home', icon: 'home' },
              { key: 'workout', label: 'Workout', icon: 'dumbbell' },
              { key: 'diet', label: 'Diet', icon: 'leaf' },
              store,
              { key: 'profile', label: 'Profile', icon: 'person' },
            ].filter(Boolean);
        for (const tabDef of tabs) {
          const pinned = navBadges?.[tabDef.key];
          if (!pinned || (pinned.hide_when_seen && seenNavBadges.has(tabDef.key, pinned.version))) continue;
          tabDef.badge = pinned.label;
          tabDef.badgeTone = pinned.tone;
          tabDef.badgeImage = pinned.image_url || null;
          tabDef.badgeOnce = pinned.hide_when_seen ? pinned.version : null;
        }
        return tabs;
      }

      /** Which operator badges this phone has already opened the tab for, by
       * badge version — so editing a badge brings it back for everyone. */
      const SEEN_NAV_BADGES_KEY = 'gymbook.portal.seenNavBadges';

      const seenNavBadges = {
        read() {
          try {
            return JSON.parse(localStorage.getItem(SEEN_NAV_BADGES_KEY)) || {};
          } catch {
            return {};
          }
        },
        has(tab, version) {
          return this.read()[tab] === version;
        },
        mark(tab, version) {
          try {
            localStorage.setItem(SEEN_NAV_BADGES_KEY, JSON.stringify({ ...this.read(), [tab]: version }));
          } catch {
            // Storage blocked: the badge just shows again on the next launch.
          }
        },
      };

      // CoachBook's Fees is off the bar while its store holds the slot (buildTabs).
      const TAB_HOME_OF = { schedule: 'home', pass: 'home', pay: 'profile', attendance: 'home', materials: 'home', fees: 'profile', live: 'home' };

      function renderPortalApp(ctx, initialMe, { offline = false } = {}) {
        // A GymVym account with no gym: the gym's own screens (pass, membership,
        // classes, machines, invoices) have nothing behind them here.
        const personal = isPersonalApp(ctx);
        // A gym whose own GymVym account lapsed: the member keeps their
        // workouts, diet and add-on, and the gym's screens close (src/tenant.js).
        const gymLapsed = !personal && Boolean(initialMe.gym_lapsed);
        /** Whether the gym's own screens — membership, pass, classes, visits,
         * machines — are there to show. */
        const gymScreens = !personal && !gymLapsed;
        const TABS = buildTabs(gymLapsed ? 'disabled' : initialMe.monetization?.store_status, initialMe.nav_badges);
        let me = initialMe;
        let active = 'home';
        // The Workout tab's view (Today, Progress, History), kept while the app is
        // open so coming back to the tab lands where the member left it.
        let workoutView = 'today';
        let tickInterval = null;
        let unsubscribeInstall;
        // Teardown callbacks a tab registers for anything it starts and must stop —
        // the workout stopwatch and its rest timer, alongside the pass ticker below.
        let cleanups = [];
        const registerCleanup = (fn) => cleanups.push(fn);

        /**
         * Rings the end of a rest the member left the Workout tab during.
         *
         * The on-screen countdown (restTimer) only lives while the Workout tab is
         * open; this covers the rest of the app. The Workout tab disarms it on the
         * way in and arms it on the way out, and it is armed at start-up too, for a
         * reload that lands on another tab mid-rest. It reads the rest back from the
         * session when it fires, so a Skip, a Finish or a Discard since it was armed
         * leaves it silent.
         */
        let restAlarmTimeout = null;
        const restAlarm = {
          arm() {
            restAlarm.disarm();
            const rest = activeSession.read()?.rest;
            if (!rest || !(rest.ends_at > Date.now())) return;
            restAlarmTimeout = setTimeout(ringRestAlarm, rest.ends_at - Date.now());
          },
          disarm() {
            clearTimeout(restAlarmTimeout);
            restAlarmTimeout = null;
          },
        };
        function ringRestAlarm() {
          restAlarmTimeout = null;
          // Signed out, or replaced by a fresh portal with an alarm of its own.
          if (!content.isConnected) return;
          const state = activeSession.read();
          if (!state?.rest) return;
          // Extended on another device since this was armed.
          if (state.rest.ends_at > Date.now() + 500) return restAlarm.arm();
          const overBy = Date.now() - state.rest.ends_at;
          state.rest = null;
          activeSession.write(state);
          // A phone that slept through the end wakes the timer late; a beep for a
          // rest that ended minutes ago would only confuse.
          if (overBy > 30_000 || appInBackground()) return;
          sound.playRestEnd();
          toast('Rest over — time for your next set');
        }
        /**
         * The workout notification's buttons (liveWorkout.js). With the logger open
         * they go to it (loggerControls, which it sets and clears); otherwise they
         * change the saved session directly, as the logger would on its next open.
         */
        let loggerControls = null;
        function applyNotificationAction(id, { repaint = true } = {}) {
          if (loggerControls) return loggerControls(id);
          const state = activeSession.read();
          if (!state) return;
          if (id === 'complete') {
            const current = currentSetOf(state);
            if (!current) return;
            const { exercise, set } = current;
            if (set.timer_started_at) {
              set.duration_seconds = (Number(set.duration_seconds) || 0) + Math.floor((Date.now() - set.timer_started_at) / 1000);
              set.timer_started_at = null;
            }
            set.completed = true;
            set.completed_at = Date.now();
            fillSetFromPrevious(exercise, set);
            const restFor = exercise.rest_seconds ?? 90;
            state.rest = restFor > 0 ? { ends_at: Date.now() + restFor * 1000, total: restFor } : null;
            if (!appInBackground()) sound.playSetComplete();
          } else if ((id === 'rest_add' || id === 'rest_sub') && state.rest?.ends_at > Date.now()) {
            const by = id === 'rest_add' ? 15 : -15;
            const endsAt = state.rest.ends_at + by * 1000;
            // −15 past zero is the same as skipping, as on the logger's own timer.
            state.rest = endsAt > Date.now() ? { ends_at: endsAt, total: Math.max(1, (state.rest.total || 0) + by) } : null;
          } else if (id === 'rest_skip') {
            state.rest = null;
          } else {
            return;
          }
          activeSession.write(state);
          restAlarm.arm();
          // Home's running-workout card counts sets.
          if (repaint && active === 'home' && !screenOpen) refreshTab('home');
        }

        /** Which day the Diet tab is showing. Held here rather than inside the tab so
         * scrolling back to yesterday and then logging a meal repaints yesterday,
         * not today. */
        let dietDate = today();

        const stopTicking = () => {
          if (tickInterval) {
            clearInterval(tickInterval);
            tickInterval = null;
          }
          for (const fn of cleanups) fn();
          cleanups = [];
        };
        // Tab switches never change the hash (see the module header), so the only
        // hashchange a mounted portal instance will ever see is leaving it outright
        // — exactly when a still-running pass ticker needs to stop.
        window.addEventListener('hashchange', stopTicking);

        const content = h('div', { class: 'portal-content' });
        // The tracking tabs say what they are under the gym's name; the rest keep
        // the header to the name alone.
        const TOPBAR_SUBTITLES = { workout: 'Workout tracking', diet: 'Diet tracking' };
        const topbarSub = h('div', { class: 'portal-topbar-sub' });

        /**
         * Tapping a tab opens it. Tapping the one already open goes back to its top
         * (or out of a pushed screen) instead of reloading it, the way native apps
         * behave.
         */
        function onTabTap(tabDef) {
          sound.tapHaptic();
          if (tabDef.key === active && !screenOpen) {
            content.scrollTo({ top: 0, behavior: 'smooth' });
            window.scrollTo({ top: 0, behavior: 'smooth' });
            return;
          }
          // Leaving the logger through the tab bar tucks it away, as Hevy does: the
          // Workout tab then opens on its overview, with the floating bar to resume.
          if (loggerShowing()) workoutMinimized = true;
          switchTab(tabDef.key);
        }

        const tabbar = navBar({ tabs: TABS, label: 'Main', class: 'portal-tabbar', onSelect: onTabTap });

        /* ── Minimised workout ─────────────────────────────────────────────────
         * A running session doesn't have to own the Workout tab. Back, the
         * logger's chevron or another tab tuck it away: the Workout tab then shows
         * its overview (plans, routines, history) and a floating bar above the tab
         * bar — on every tab — keeps the clock in view and brings the logger back
         * with one tap. */
        let workoutMinimized = false;
        const loggerShowing = () => active === 'workout' && !screenOpen && !workoutMinimized && Boolean(activeSession.read());

        function minimizeWorkout() {
          workoutMinimized = true;
          switchTab('workout');
        }
        function resumeWorkout() {
          workoutMinimized = false;
          switchTab('workout');
        }

        const liveBarTitle = h('span', { class: 'portal-live-bar-clock' });
        const liveBarSub = h('span', { class: 'portal-live-bar-sub' });
        const liveBarDot = h('span', { class: 'portal-live-dot' });
        const liveBar = h(
          'div',
          { class: 'portal-live-bar', hidden: true },
          h(
            'button',
            { class: 'portal-live-bar-main', type: 'button', 'aria-label': 'Resume workout', onclick: resumeWorkout },
            h('span', { class: 'portal-live-bar-up' }, renderIcon('chevronUp', { size: 22, stroke: 2.2 })),
            h('span', { class: 'portal-live-bar-text' }, h('span', { class: 'portal-live-bar-title' }, liveBarDot, liveBarTitle), liveBarSub),
          ),
          h(
            'button',
            {
              class: 'portal-live-bar-discard',
              type: 'button',
              title: 'Discard workout',
              'aria-label': 'Discard workout',
              onclick: () =>
                confirmDialog({
                  title: 'Discard this workout?',
                  message: 'Everything logged in this session is thrown away. This cannot be undone.',
                  confirmLabel: 'Discard',
                  danger: true,
                  onConfirm: () => {
                    activeSession.clear();
                    restAlarm.disarm();
                    reportWorkoutEnded();
                    workoutMinimized = false;
                    paintLiveBar();
                    if (active === 'workout' || active === 'home') refreshTab(active);
                  },
                }),
            },
            renderIcon('trash', { size: 20, stroke: 2 }),
          ),
        );
        let liveBarInterval = null;
        function paintLiveBarClock() {
          const state = activeSession.read();
          if (!state) return paintLiveBar();
          const total = Math.max(0, Math.floor(sessionSeconds(state)));
          const hours = Math.floor(total / 3600);
          const mins = Math.floor((total % 3600) / 60);
          const secs = total % 60;
          liveBarTitle.textContent = `${state.paused_at ? 'Paused' : 'Workout'} ${hours ? `${hours}h ` : ''}${hours || mins ? `${mins}min ` : ''}${secs}s`;
          liveBarDot.hidden = Boolean(state.paused_at);
          const current = currentSetOf(state);
          liveBarSub.textContent = current
            ? current.exercise.exercise_name
            : state.exercises.length
              ? 'All sets done — tap to finish'
              : state.workout_name || 'Add an exercise';
        }
        /** Shows the bar while a session runs and the logger isn't on screen.
         * Never on the Store: its cart bar and add buttons own the bottom strip
         * there, and the floating bar sat right on top of them. */
        function paintLiveBar() {
          const state = activeSession.read();
          if (!state) workoutMinimized = false;
          const show = Boolean(state) && !loggerShowing() && active !== 'store';
          liveBar.hidden = !show;
          if (show) {
            paintLiveBarClock();
            liveBarInterval ??= setInterval(() => {
              // A portal replaced by a re-render (or a sign-out) stops its own clock.
              if (liveBar.dataset.mounted && !liveBar.isConnected) {
                clearInterval(liveBarInterval);
                liveBarInterval = null;
                return;
              }
              if (liveBar.isConnected) liveBar.dataset.mounted = '1';
              paintLiveBarClock();
            }, 1000);
          } else if (liveBarInterval) {
            clearInterval(liveBarInterval);
            liveBarInterval = null;
          }
        }
        // The bar sits just above the tab bar, whose height changes with the
        // safe-area inset and the label size. Set on .portal-app so the Diet +
        // and coach button can step up over the bar too.
        if ('ResizeObserver' in window) {
          new ResizeObserver(() =>
            (liveBar.parentElement || liveBar).style.setProperty('--tabbar-h', `${tabbar.node.offsetHeight}px`),
          ).observe(tabbar.node);
        }

        function paintTabbar() {
          const open = TABS.find((tabDef) => tabDef.key === active);
          tabbar.setActive(open ? active : TAB_HOME_OF[active]);
          // A hide-when-seen badge goes once the member has actually opened its tab.
          if (open?.badgeOnce) {
            seenNavBadges.mark(open.key, open.badgeOnce);
            open.badgeOnce = null;
            tabbar.removeBadge(open.key);
          }
        }

        /**
         * A full screen pushed over the current tab — a page of its own with a back
         * arrow, as opposed to a bottom sheet — for detail that needs room to read.
         * The tab bar stays put, Lifesum-style.
         *
         * Opening one registers a back layer (see pushBackLayer in ui.js) so the
         * phone's back button or gesture pops it rather than closing the app.
         *
         * A screen opened from another one (Edit workout from its detail) passes
         * `onBack`: back then re-arms the layer and hands over to it, so the arrow
         * and the phone's gesture both land on the screen it came from.
         */
        let screenOpen = false;
        let screenLayer = null;
        let screenBack = null;

        // A portal instance replaced by a re-render (or a sign-out) answers false,
        // so the press goes to whatever is under it instead of repainting a
        // detached tab.
        function onScreenBack() {
          screenLayer = null;
          if (!content.isConnected) return false;
          if (screenOpen && screenBack) {
            const back = screenBack;
            screenLayer = pushBackLayer(onScreenBack);
            back();
            return;
          }
          if (screenOpen) {
            screenOpen = false;
            switchTab(active);
          }
        }

        /**
         * Back from a tab other than Home goes Home (or from Invoices back to
         * Profile, the tab it opened from) — the way native bottom-tab apps
         * behave — and only back on Home leaves the app.
         */
        let tabLayer = null;
        function syncTabLayer() {
          if (active === 'home') {
            removeBackLayer(tabLayer);
            tabLayer = null;
          } else if (!tabLayer) {
            tabLayer = pushBackLayer(() => {
              tabLayer = null;
              if (!content.isConnected) return false;
              switchTab(TAB_HOME_OF[active] ?? 'home');
            });
          }
        }

        async function openScreen({ title, subtitle, render, action = null, onBack = null }) {
          stopTicking();
          screenBack = onBack;
          if (!screenOpen) {
            screenLayer = pushBackLayer(onScreenBack);
            screenOpen = true;
          }
          const head = h(
            'div',
            { class: 'portal-screen-head pin-top' },
            h(
              'button',
              { class: 'portal-screen-back', type: 'button', 'aria-label': 'Back', onclick: goBack },
              renderIcon('arrowLeft', { size: 20 }),
            ),
            h('div', { class: 'portal-screen-title' }, h('h2', {}, title), subtitle ? h('p', {}, subtitle) : null),
            action,
          );
          content.classList.remove('is-refresh');
          // One pinned header at a time: the screen's own takes the app's place.
          topbar.classList.add('is-screen-hidden');
          clear(content).append(h('div', { class: 'portal-tab-body portal-screen' }, head, portalLoader()));
          content.scrollTop = 0;
          syncPins(content);
          try {
            const node = await render();
            if (!screenOpen) return; // Backed out while it was loading.
            // is-loaded: the screen already slid in with its loader, so the content
            // only cross-fades rather than sliding in a second time.
            clear(content).append(h('div', { class: 'portal-tab-body portal-screen is-loaded' }, head, node));
            content.scrollTop = 0;
          } catch (err) {
            if (!screenOpen) return;
            clear(content).append(
              h(
                'div',
                { class: 'portal-tab-body portal-screen' },
                head,
                h(
                  'div',
                  { class: 'portal-error' },
                  h('p', {}, err.message || 'Could not load this page'),
                  h('button', { class: 'btn', type: 'button', onclick: () => openScreen({ title, subtitle, render, action, onBack }) }, 'Try again'),
                ),
              ),
            );
          }
        }

        /** Forgets a pushed screen without painting anything: its back layer goes
         * too, so the next back press is not swallowed by a screen already gone. */
        function dropScreen() {
          screenBack = null;
          screenOpen = false;
          removeBackLayer(screenLayer);
          screenLayer = null;
        }

        /** The top bar steps aside only for a tab that draws its own pinned header.
         * One showing something else — the tracker's paywall, a store still to open
         * — keeps it, so no screen scrolls with nothing held at the top. */
        function keepHeader() {
          const own = Boolean(content.querySelector('.pin-top, .portal-session-head'));
          const tracker = active === 'workout' || active === 'diet';
          topbar.classList.toggle('is-store-hidden', active === 'store' && own);
          topbar.classList.toggle('is-tracker-hidden', tracker && own);
          content.classList.toggle('is-store', active === 'store' && own);
          content.classList.toggle('is-tracker', tracker && own);
          syncPins(content);
        }

        async function switchTab(key) {
          // Leaving a pushed screen through the tab bar.
          dropScreen();
          stopTicking();
          active = key;
          syncTabLayer();
          lastTab.set(key);
          paintTabbar();
          paintLiveBar();
          topbarSub.textContent = TOPBAR_SUBTITLES[key] ?? '';
          // The Store draws its own header (delivery address, search, cart), so the
          // app's topbar steps aside while it is open.
          topbar.classList.toggle('is-store-hidden', key === 'store');
          // Workout and Diet are full-screen trackers: the gym header (logo, name,
          // pass and bell) would only push the logging rows down, so it hides too.
          topbar.classList.toggle('is-tracker-hidden', key === 'workout' || key === 'diet');
          content.classList.toggle('is-tracker', key === 'workout' || key === 'diet');
          tabbar.node.classList.toggle('is-store', key === 'store');
          content.classList.toggle('is-store', key === 'store');
          topbar.classList.remove('is-screen-hidden');
          content.classList.remove('is-refresh');
          clear(content).append(portalLoader());
          try {
            const node = await TAB_RENDERERS[key]();
            // Another tab was asked for while this one loaded (a notification tap
            // landing during start-up): that one paints instead.
            if (active !== key) return;
            clear(content).append(node);
            content.scrollTop = 0;
            keepHeader();
            // The tab may have just finished, discarded or picked up a session.
            paintLiveBar();
          } catch (err) {
            if (active !== key) return;
            clear(content).append(
              h(
                'div',
                { class: 'portal-error' },
                h('p', {}, err.message || 'Could not load this page'),
                h('button', { class: 'btn', type: 'button', onclick: () => switchTab(key) }, 'Try again'),
              ),
            );
          }
        }

        /** Re-renders the open tab in place after an edit made on it: the old view
         * stays up while the new one loads and the scroll position is kept, so a
         * water tap or a removed food doesn't flash "Loading…" and jump to the top.
         * A pushed screen shares `content`, so that case takes the full switch. */
        async function refreshTab(key) {
          if (screenOpen || active !== key) return switchTab(key);
          const scroll = content.scrollTop;
          try {
            const node = await TAB_RENDERERS[key]();
            if (screenOpen || active !== key) return; // The member moved on meanwhile.
            content.classList.add('is-refresh'); // Same page, so skip the fade-in.
            clear(content).append(node);
            content.scrollTop = scroll;
            keepHeader();
            paintLiveBar();
          } catch (err) {
            toast(err.message || 'Could not refresh this page', 'error');
          }
        }

        /**
         * Starts a workout session and jumps to the Workout tab, already logging.
         * Lives here — not nested inside renderWorkoutTab — so Home's "Start
         * workout" button can fire the exact same 1-tap flow the Workout tab uses
         * instead of routing the member through an extra tap into that tab first.
         */
        function startWorkoutSession(args) {
          // The overview stays usable with a session tucked away, so a plan's
          // Start can be tapped while one runs: never overwrite it silently.
          if (activeSession.read()) {
            confirmDialog({
              title: 'Workout in progress',
              message: 'You already have a workout running. Resume it, or discard it and start this one.',
              confirmLabel: 'Discard & start new',
              danger: true,
              secondaryLabel: 'Resume',
              onSecondary: () => {
                closeModal();
                resumeWorkout();
              },
              onConfirm: () => {
                activeSession.clear();
                restAlarm.disarm();
                reportWorkoutEnded();
                startWorkoutSession(args);
              },
            });
            return;
          }
          const { name, day, planId, previous, lastSession, loggedWeights } = args;
          workoutMinimized = false;
          const state = {
            // The session's id in history: a finish queued offline and sent
            // twice, or finished on two phones, is still one workout.
            client_id: newWorkoutClientId(),
            workout_name: name,
            plan_id: planId ?? null,
            day_id: day?.id ?? null,
            started_at: Date.now(),
            exercises: (day?.exercises ?? []).map((exercise) => ({
              exercise_name: exercise.exercise_name,
              muscle_group: exercise.muscle_group,
              ...demoFields(exercise),
              log_type: exercise.log_type,
              target_sets: exercise.target_sets,
              target_reps: exercise.target_reps,
              rest_seconds: exercise.rest_seconds,
              previous: previous?.[exercise.exercise_name] ?? null,
              // Every set of last time, for the next-set suggestion (nextSet.js).
              last_session: lastSession?.[exercise.exercise_name] ?? null,
              // Recent weights used on it, from which nextSet.js learns the kit's step.
              logged_weights: loggedWeights?.[exercise.exercise_name] ?? null,
              // A copied workout brings its own sets; a plan day only says how many.
              sets:
                exercise.sets ??
                Array.from({ length: exercise.target_sets }, () => ({
                  set_type: 'normal',
                  weight_display: '',
                  weight_kg: 0,
                  reps: '',
                  completed: false,
                })),
            })),
          };
          activeSession.write(state);
          reportWorkoutStarted(state);
          // Started by a tap, which is when Android lets the app ask to post.
          askLiveWorkoutPermission();
          switchTab('workout');
        }

        /* ── Machine QR stickers (portalMachine.js) ─────────────────────────── */

        /** Only a gym has an equipment floor with stickers on it. */
        const hasMachines = () => !isLibrary() && !isCoaching() && gymScreens;

        /** A machine's page, as a pushed screen: the demo, the member's last sets
         * and best on each exercise, "add to workout" and "report a problem". */
        function openMachine(id) {
          const paint = () =>
            openScreen({
              title: 'Machine',
              subtitle: 'From its QR sticker',
              render: async () => {
                const data = await api.portal.machine(id);
                const session = activeSession.read();
                const inSession = new Set((session?.exercises ?? []).map((e) => e.exercise_name.toLowerCase()));
                return machinePage(data, {
                  weightLabel,
                  inWorkout: Boolean(session),
                  alreadyIn: (names) => names.some((n) => inSession.has(n.toLowerCase())),
                  onAdd: (exercise) => addMachineExercise(exercise, data.machine),
                  onReported: paint,
                });
              },
            });
          return paint();
        }

        /** "Add to workout" from a machine: into the running session, or a new
         * one named after the machine when there is none. */
        function addMachineExercise(exercise, machine) {
          const entry = {
            exercise_name: exercise.name,
            muscle_group: exercise.muscle_group,
            ...demoFields(exercise),
            target_sets: 3,
            target_reps: '',
            rest_seconds: logTypeOf(exercise) === 'distance_duration' ? 0 : 90,
            previous: exercise.previous ?? null,
            last_session: exercise.last_session ?? null,
            logged_weights: exercise.logged_weights ?? null,
          };
          const state = activeSession.read();
          if (!state) {
            startWorkoutSession({ name: machine.name, day: { exercises: [entry] } });
            return;
          }
          state.exercises.push({ ...entry, sets: [{ set_type: 'normal', weight_display: '', weight_kg: 0, reps: '', completed: false }] });
          activeSession.write(state);
          toast(`${exercise.name} added to your workout`);
          resumeWorkout();
        }

        const scanMachine = () => openMachineScanner({ onMachine: openMachine });

        /**
         * Where a home-screen widget's tap lands: the Diet tab, the food search over
         * it, the Workout tab, or — for Start — today's workout already logging,
         * just as Home's own Start button does.
         */
        async function openFromWidget(target) {
          if (target === 'start_workout' && !activeSession.read()) {
            const current = await api.portal.currentWorkout().catch(() => null);
            if (current?.today_day) {
              startWorkoutSession({
                name: current.today_day.day_name,
                day: current.today_day,
                planId: current.plan.id,
                previous: current.previous,
                lastSession: current.last_session,
                loggedWeights: current.logged_weights,
              });
              return;
            }
          }
          const tab = target === 'diet' || target === 'food' ? 'diet' : 'workout';
          // Neither tab exists in a study-hall portal; the widgets ask to unlock there.
          if (!TABS.some((tabDef) => tabDef.key === tab)) return switchTab('home');
          // A widget tap on Workout mid-session means the logger, not the overview.
          if (tab === 'workout') workoutMinimized = false;
          await switchTab(tab);
          if (target === 'food' && active === 'diet' && !screenOpen) {
            openFoodSearch({ logDate: today(), onAdded: () => refreshTab('diet') });
          }
        }

        /* -------------------------------------------------------------- Home tab */

        /**
         * Home's "today" snippet for the fitness add-on: a 1-tap Start Workout card
         * and a compact calorie ring, so a member with the add-on sees today's plan
         * without leaving Home. Resolves to null — never a paywall — for a library,
         * a member without the add-on, or on any fetch hiccup: Home is a dashboard,
         * not the place to chase someone into an upsell.
         */
        /**
         * Home's card for a session already under way: the live stopwatch, how far
         * through the sets the member is and what comes next, with one tap back into
         * the logger. Read straight from the device copy (see activeSession), so it
         * shows the same state the Workout tab will resume.
         */
        function runningWorkoutCard(state) {
          const sets = state.exercises.flatMap((ex) => ex.sets);
          const doneSets = sets.filter((set) => set.completed);
          const doneExercises = state.exercises.filter((ex) => ex.sets.length && ex.sets.every((set) => set.completed)).length;
          const volume = doneSets.reduce((sum, set) => sum + (Number(set.weight_kg) || 0) * (Number(set.reps) || 0), 0);
          const pct = sets.length ? doneSets.length / sets.length : 0;

          const nextExercise = state.exercises.find((ex) => ex.sets.some((set) => !set.completed));
          const nextSet = nextExercise ? nextExercise.sets.findIndex((set) => !set.completed) + 1 : 0;

          const clockNode = h('strong', { class: 'portal-live-clock' }, '00:00:00');
          const paintClock = () => {
            // A refreshTab repaint replaces this card without a stopTicking, so an
            // orphaned card stops its own interval.
            if (clockNode.dataset.mounted && !clockNode.isConnected) {
              clearInterval(clockInterval);
              return;
            }
            if (clockNode.isConnected) clockNode.dataset.mounted = '1';
            clockNode.textContent = clockFrom(sessionSeconds(state));
          };
          paintClock();
          const clockInterval = setInterval(paintClock, 1000);
          registerCleanup(() => clearInterval(clockInterval));

          const stat = (value, label) => h('div', { class: 'portal-live-stat' }, h('strong', {}, value), h('span', {}, label));

          return h(
            'div',
            { class: 'portal-focus-card portal-focus-workout portal-focus-live' },
            h(
              'div',
              { class: 'portal-focus-kicker' },
              state.paused_at ? null : h('span', { class: 'portal-live-dot' }),
              h('span', {}, state.paused_at ? 'Workout paused' : 'Workout in progress'),
            ),
            h('div', { class: 'portal-focus-title' }, state.workout_name),
            h('div', { class: 'portal-live-time' }, renderIcon('timer', { size: 22, stroke: 2 }), clockNode),
            h(
              'div',
              { class: 'portal-live-progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': sets.length, 'aria-valuenow': doneSets.length },
              h('span', { style: `width:${Math.round(pct * 100)}%` }),
            ),
            h(
              'div',
              { class: 'portal-live-stats' },
              stat(`${doneSets.length}/${sets.length}`, 'Sets'),
              stat(`${doneExercises}/${state.exercises.length}`, 'Exercises'),
              stat(weightLabel(Math.round(volume * 10) / 10), 'Volume'),
            ),
            nextExercise
              ? h(
                'div',
                { class: 'portal-live-next' },
                h('span', { class: 'muted' }, 'Up next'),
                h('span', {}, `${nextExercise.exercise_name} · Set ${nextSet}`),
              )
              : sets.length
                ? h('div', { class: 'portal-live-next' }, h('span', {}, 'All sets done — finish to save it'))
                : null,
            h(
              'button',
              { class: 'btn primary portal-start-btn', type: 'button', onclick: resumeWorkout },
              renderIcon('play', { size: 14 }),
              ' Resume workout',
            ),
          );
        }

        async function renderTodaysFocus() {
          if (isLibrary()) return null;
          let status = null;
          try {
            [status] = await Promise.all([api.portal.fitnessStatus(), activeSession.pull()]);
          } catch {
            // Fall through: a session already on the device still gets its card.
          }
          const running = activeSession.read();
          // The add-on was switched off: the Workout tab is a paywall now, so a
          // session left on the device has nowhere to resume to. The device copy is
          // kept, so re-activating the add-on brings it back.
          if (status && !status.has_access) return null;
          if (!status) {
            if (!running) return null;
            return h(
              'div',
              { class: 'portal-section' },
              sectionHead("Today's focus", 'Resume', resumeWorkout),
              h('div', { class: 'portal-focus-grid' }, runningWorkoutCard(running)),
            );
          }

          const [current, dietPlan, dietDayRes] = await Promise.all([
            running ? null : api.portal.currentWorkout().catch(() => null),
            api.portal.currentDiet().catch(() => null),
            api.portal.dietDay(today()).catch(() => null),
          ]);
          if (current) offlinePlan.write(current);

          const cards = [];

          if (running) {
            cards.push(runningWorkoutCard(running));
          } else if (current?.today_day) {
            const groups = [...new Set(current.today_day.exercises.map((e) => e.muscle_group))];
            cards.push(
              h(
                'div',
                { class: 'portal-focus-card portal-focus-workout' },
                h('img', { class: 'portal-focus-art', src: '/images/portal/portal-workout-pull.webp', alt: '' }),
                h('div', { class: 'portal-focus-kicker' }, renderIcon('weight', { size: 16 }), h('span', {}, current.plan.name)),
                h('div', { class: 'portal-focus-title' }, current.today_day.day_name),
                h(
                  'div',
                  { class: 'portal-focus-chips' },
                  ...groups.slice(0, 4).map((g) => h('span', { class: 'portal-muscle-badge' }, g.replace('_', ' '))),
                  h('span', { class: 'muted' }, `${current.today_day.exercises.length} exercises`),
                ),
                h(
                  'button',
                  {
                    class: 'btn primary portal-start-btn',
                    type: 'button',
                    onclick: () =>
                      startWorkoutSession({
                        name: current.today_day.day_name,
                        day: current.today_day,
                        planId: current.plan.id,
                        previous: current.previous,
                        lastSession: current.last_session,
                        loggedWeights: current.logged_weights,
                      }),
                  },
                  renderIcon('play', { size: 14 }),
                  ' Start workout',
                ),
              ),
            );
          } else if (personal) {
            // Personal Mode leads with training: with no plan yet, an empty
            // session is one tap away, and the Workout tab has the plans.
            cards.push(
              h(
                'div',
                { class: 'portal-focus-card portal-focus-workout' },
                h('img', { class: 'portal-focus-art', src: '/images/portal/portal-workout-pull.webp', alt: '' }),
                h('div', { class: 'portal-focus-kicker' }, renderIcon('weight', { size: 16 }), h('span', {}, 'No plan yet')),
                h('div', { class: 'portal-focus-title' }, 'Start a workout'),
                h('div', { class: 'portal-focus-chips' }, h('span', { class: 'muted' }, 'Add exercises and log sets as you go')),
                h(
                  'button',
                  {
                    class: 'btn primary portal-start-btn',
                    type: 'button',
                    onclick: () => startWorkoutSession({ name: 'Freestyle workout', day: null }),
                  },
                  renderIcon('play', { size: 14 }),
                  ' Start workout',
                ),
              ),
            );
          }

          if (dietPlan && dietDayRes) {
            const targets = dietPlan.targets;
            const totals = dietDayRes.totals;
            cards.push(
              h(
                'button',
                { class: 'portal-focus-card portal-focus-diet', type: 'button', onclick: () => switchTab('diet') },
                calorieRing(totals.calories, targets.target_calories, { size: 104, stroke: 9, compact: true, icon: 'flame' }),
                h(
                  'div',
                  { class: 'portal-macro-stack' },
                  macroBar('Protein', totals.protein_g, targets.target_protein_g, 'protein', 'protein'),
                  macroBar('Carbs', totals.carbs_g, targets.target_carbs_g, 'carbs', 'carbs'),
                  macroBar('Fats', totals.fats_g, targets.target_fats_g, 'fats', 'fats'),
                ),
              ),
            );
          }

          if (!cards.length) return null;
          return h(
            'div',
            { class: 'portal-section' },
            sectionHead("Today's focus", running ? 'Resume' : 'View plan', running ? resumeWorkout : () => switchTab('workout')),
            h('div', { class: 'portal-focus-grid' }, ...cards),
          );
        }

        async function renderTodaySection() {
          if (!gymScreens) return null;
          if (isLibrary()) {
            const seatRes = await api.portal.seat().catch(() => ({ items: [] }));
            if (!seatRes.items.length) {
              return h(
                'div',
                { class: 'portal-section' },
                h('h3', {}, 'Your shift'),
                h('div', { class: 'portal-empty' }, 'No seat assigned yet — visit the desk to get seated.'),
              );
            }
            return h('div', { class: 'portal-section' }, h('h3', {}, 'Your shift today'), ...seatRes.items.map(seatCard));
          }

          const todayIso = today();
          const schedule = await api.portal.classes({ week_start: todayIso }).catch(() => ({ items: [] }));
          const mine = schedule.items.filter((c) => c.class_date === todayIso && c.my_booking_id);
          const head = sectionHead("Today's schedule", 'View all', () => switchTab('schedule'));
          if (!mine.length) {
            return h(
              'div',
              { class: 'portal-section' },
              head,
              h(
                'div',
                { class: 'portal-schedule-empty' },
                h('img', { class: 'portal-schedule-empty-art', src: '/images/portal/portal-schedule-empty.svg', alt: '' }),
                h('div', { class: 'portal-schedule-empty-title' }, 'No classes booked for today.'),
                h('div', { class: 'portal-schedule-empty-sub' }, 'Take the next step towards a healthier you!'),
                h(
                  'button',
                  { class: 'btn primary portal-browse-btn', type: 'button', onclick: () => switchTab('schedule') },
                  renderIcon('classes', { size: 16 }),
                  ' Browse classes',
                ),
              ),
            );
          }
          return h('div', { class: 'portal-section' }, head, ...mine.map((c) => classCard(c)));
        }

        async function renderHomeTab() {
          const sub = me.subscription;
          const daysLeft = me.days_left ?? 0;
          const pct = sub && sub.duration_days ? daysLeft / sub.duration_days : 0;

          const heroCard = h(
            'div',
            { class: 'portal-hero-card' },
            h('div', { class: 'portal-hero-glow' }),
            h(
              'div',
              { class: 'portal-hero-top' },
              h(
                'div',
                { class: 'portal-hero-info' },
                h(
                  'div',
                  { class: 'portal-hero-label' },
                  h('span', { class: 'portal-hero-crown' }, artIcon('crown', { size: 24 })),
                  h('span', {}, sub ? t('membership') : 'No active plan'),
                ),
                h('div', { class: 'portal-hero-plan' }, sub ? sub.plan_name : `Pick a ${isLibrary() ? 'pass' : 'plan'} to join`),
                sub
                  ? h(
                    'div',
                    { class: 'portal-hero-bottom' },
                    h('span', {}, `Valid until ${date(sub.end_date)}`),
                    me.sessions_left !== null && me.sessions_left !== undefined
                      ? h('span', { class: 'portal-hero-pill' }, `${me.sessions_left} sessions left`)
                      : null,
                  )
                  : h(
                    'div',
                    { class: 'portal-hero-bottom' },
                    h('button', { class: 'btn sm ghost', type: 'button', onclick: () => switchTab('pay') }, `See ${isLibrary() ? 'passes' : 'plans'}`),
                  ),
              ),
              sub
                ? h(
                  'div',
                  { class: 'portal-hero-ring' },
                  h(
                    'div',
                    { style: 'position:relative' },
                    progressRing(pct, { size: 88, stroke: 8 }),
                    h(
                      'div',
                      { class: 'portal-hero-ring-text' },
                      h('strong', {}, String(Math.max(daysLeft, 0))),
                      h('span', {}, 'Days left'),
                    ),
                  ),
                  h(
                    'button',
                    { class: 'portal-hero-go', type: 'button', 'aria-label': 'Invoices & renewal', onclick: () => switchTab('pay') },
                    renderIcon('chevronRight', { size: 16, stroke: 2.5 }),
                  ),
                )
                : null,
            ),
          );

          const quickActions = h(
            'div',
            { class: 'portal-quick-grid' },
            quickAction('idCard', 'Digital Pass', () => switchTab('pass'), 'orange'),
            quickAction(isLibrary() ? 'seats' : 'classes', isLibrary() ? 'My Shift' : 'Book Class', () => switchTab('schedule'), 'purple'),
            quickAction('billing', 'Invoices', () => switchTab('pay'), 'green'),
            quickAction('support', 'Support', openSupportModal, 'blue'),
          );

          // A gym counts its streak in weeks against the member's own goal (see
          // portalConsistency.js); a library keeps its days in a row.
          const consistency = me.consistency;
          const statsRow = h(
            'div',
            { class: 'portal-stat-row' },
            consistency
              ? miniStat('flame', consistency.streak_weeks, `Week${consistency.streak_weeks === 1 ? '' : 's'} streak`, 'green')
              : miniStat(isLibrary() ? 'activity' : 'flame', me.stats.streak_days, `Day${me.stats.streak_days === 1 ? '' : 's'} streak`, 'green'),
            miniStat(isLibrary() ? 'seats' : 'weight', me.stats.visits_this_month, `${isLibrary() ? 'Sittings' : 'Workouts'} this month`, 'purple'),
            miniStat('trendUp', me.stats.total_visits, 'Total visits', 'orange'),
          );

          const [todaysFocus, activityCard, todaySection] = await Promise.all([
            renderTodaysFocus(),
            renderActivityCard(),
            renderTodaySection(),
          ]);

          return h(
            'div',
            { class: 'portal-tab-body' },
            h(
              'div',
              { class: `portal-greeting${isLibrary() ? '' : ' has-art'}` },
              isLibrary()
                ? null
                : h('div', { class: 'portal-greeting-art' }, h('img', { src: '/images/portal/portal-hero-athlete.webp', alt: '' })),
              // First name only: beside the athlete art a full name split mid-word on small phones.
              h('h2', {}, `Hi, ${me.member.first_name} 👋`),
              h('p', {}, isLibrary() ? 'Have a productive day.' : 'Ready for today’s workout?'),
            ),
            // Personal Mode (no gym) and a gym whose own account has lapsed
            // have no desk behind the membership card, gate pass, classes or
            // visit count: Home is the member's own training and food.
            gymScreens ? heroCard : null,
            pushPrimerSlot(),
            installPrimerSlot(),
            // The tiles a member taps at the door come first; the coach follows.
            gymScreens ? quickActions : null,
            gymLapsed ? gymLapsedNote() : null,
            coachHomeCard(),
            // Weekly check-in streaks are counted at the gym's door.
            gymScreens ? consistencyCard(consistency, () => openConsistencySheet(me.consistency, { onChange: updateConsistency })) : null,
            todaysFocus,
            activityCard,
            // Visits are counted at a gym's door.
            gymScreens ? statsRow : null,
            todaySection,
            // Last, and quiet: Personal Mode's way into a gym.
            gymInviteCard(),
          );
        }

        /**
         * Today's steps against the goal, with active calories, distance and
         * exercise minutes — for a member who connected a watch (Connected apps).
         * Nothing for anyone else, or without the add-on.
         */
        async function renderActivityCard() {
          if (isLibrary()) return null;
          const summary = await api.portal.wearables().catch(() => null);
          // Personal Mode leads with the member's own tracking, so a GymVym
          // account with the tracker but no watch yet gets one short line
          // pointing at Connected apps. A gym's Home stays as it was.
          if (personal && summary && !summary.connections.length) {
            return h(
              'div',
              { class: 'portal-section' },
              sectionHead("Today's activity"),
              h(
                'button',
                { class: 'portal-gym-invite portal-activity-empty', type: 'button', onclick: openConnectedAppsScreen },
                h('span', { class: 'portal-gym-invite-ico' }, renderIcon('heartPulse', { size: 22 })),
                h(
                  'span',
                  { class: 'portal-gym-invite-text' },
                  h('strong', {}, 'See your steps and active burn'),
                  h('small', {}, 'Connect Health Connect or your watch'),
                ),
                renderIcon('chevronRight', { size: 18 }),
              ),
            );
          }
          if (!summary?.connections.length) return null;

          const day = summary.days.find((d) => d.log_date === today());
          const steps = day?.steps ?? 0;
          const lastSync = summary.connections.map((c) => c.last_synced_at).filter(Boolean).sort().at(-1);
          const stat = (icon, value, label) =>
            h('div', { class: 'portal-activity-stat' }, renderIcon(icon, { size: 16 }), h('strong', {}, value), h('small', {}, label));

          return h(
            'div',
            { class: 'portal-section' },
            sectionHead("Today's activity", 'Details', openConnectedAppsScreen),
            h(
              'button',
              { class: 'portal-focus-card portal-activity-card', type: 'button', onclick: openConnectedAppsScreen },
              h(
                'div',
                { style: 'position:relative' },
                progressRing(steps / summary.step_goal, { size: 96, stroke: 8 }),
                h(
                  'div',
                  { class: 'portal-hero-ring-text' },
                  h('strong', { class: 'portal-activity-steps' }, steps.toLocaleString()),
                  h('span', {}, `of ${summary.step_goal.toLocaleString()}`),
                ),
              ),
              h(
                'div',
                { class: 'portal-activity-stats' },
                stat('flame', day?.active_calories != null ? `${day.active_calories.toLocaleString()} kcal` : '—', 'Active burn'),
                stat('mapPin', day?.distance_m != null ? `${(day.distance_m / 1000).toFixed(1)} km` : '—', 'Distance'),
                stat('timer', day?.active_minutes != null ? `${day.active_minutes} min` : '—', 'Exercise'),
                h('small', { class: 'portal-activity-sync muted' }, lastSync ? `Synced ${relativeTime(lastSync).toLowerCase()}` : 'Not synced yet'),
              ),
            ),
          );
        }

        /* ------------------------------------------ Personal Mode: join a gym */

        const GYM_INVITE_HIDDEN_KEY = 'gymbook.personal.gymInviteHidden';

        /**
         * Personal Mode → a gym: the finder (scan the desk poster, type the gym
         * code, or search), where a gym's preview offers linking a membership,
         * a free trial pass or joining online — all as this account
         * (views/findGym.js). This account stays signed in throughout; only
         * opening the gym switches the app to it.
         */
        function connectGym() {
          if (!isNativeApp) {
            window.location.assign('/#/portal/find-gym');
            return;
          }
          window.location.hash = '#/portal/find-gym';
        }

        /** The store app shows one account at a time: before switching to
         * another, this one's reminders stop and its unsent changes go up. */
        async function leaveThisAccount() {
          await push.disablePush().catch(() => { });
          await flushMemberSync();
          syncLiveWorkout(null);
        }

        /** Personal Mode → Your gyms → a linked gym: open it, or disconnect. */
        function openLinkedGymSheet(gym) {
          const open = async () => {
            try {
              const res = await api.gyms.session(gym.slug);
              saveMemberSessionFor(gym.slug, res.token, res.member);
              closeModal();
              if (isNativeApp) await leaveThisAccount();
              openGym({ slug: gym.slug, gym_name: gym.gym_name, gym_code: gym.gym_code });
            } catch (err) {
              toast(err.message, 'error');
            }
          };
          const disconnect = () =>
            confirmDialog({
              title: `Disconnect from ${gym.gym_name}?`,
              message:
                `Your workouts, diet log, weigh-ins, watch data and orders stay in this account. ${gym.gym_name} stops seeing them, and the plan its trainer set moves to your past plans. Your membership there isn’t cancelled — ask the front desk about that.`,
              confirmLabel: 'Disconnect',
              danger: true,
              onConfirm: async () => {
                await api.gyms.disconnect(gym.slug);
                clearMemberSessionFor(gym.slug);
                removeRecentGym(gym.slug);
                closeModal();
                toast(`Disconnected from ${gym.gym_name}`);
                refreshTab('profile');
              },
            });
          const reachable = gym.state !== 'closed';
          openModal({
            title: gym.gym_name,
            subtitle: gym.state === 'open' ? `Linked ${date(String(gym.linked_at).slice(0, 10))}` : 'Your history is safe in this account',
            icon: 'building',
            body: h(
              'div',
              { class: 'portal-gym-sheet' },
              gym.state === 'lapsed'
                ? h('p', { class: 'muted' }, `${gym.gym_name}’s own app is paused, so its pass and classes are closed. Your workouts and diet carry on here.`)
                : null,
              gym.state === 'closed' ? h('p', { class: 'muted' }, `${gym.gym_name} is no longer on GymVym. Remove it from this list; nothing you logged goes with it.`) : null,
              reachable ? h('button', { class: 'btn primary block', type: 'button', onclick: open }, `Open ${gym.gym_name}`) : null,
              h(
                'button',
                { class: `btn ${reachable ? 'ghost' : 'primary'} block`, type: 'button', onclick: disconnect },
                reachable ? 'Disconnect' : 'Remove from your gyms',
              ),
            ),
          });
        }

        /** Personal Mode → Your gyms → a free trial: its QR, to show at the desk. */
        async function openTrialPassSheet(trial) {
          try {
            const { trial: trialPass } = await api.gyms.relation(trial.slug);
            if (!trialPass) {
              toast('This trial pass is no longer valid', 'error');
              return;
            }
            const used = !['active', 'upcoming'].includes(trialPass.state);
            const from = date(trialPass.valid_from);
            const until = date(trialPass.valid_until);
            openModal({
              title: `Free trial · ${trial.gym_name}`,
              subtitle: from === until ? from : `${dayMonth(trialPass.valid_from)} – ${until}`,
              icon: 'idCard',
              body: h(
                'div',
                { class: 'portal-trial-pass' },
                used
                  ? h('p', { class: 'muted' }, trialPass.state === 'used' ? 'Every visit on this pass is used.' : 'This pass has ended.')
                  : h('div', { class: 'portal-trial-pass-qr', html: trialPass.svg, role: 'img', 'aria-label': `Trial pass QR code ${trialPass.code}` }),
                h('strong', { class: 'portal-trial-pass-code' }, trialPass.code),
                h('p', { class: 'muted' }, `${trialPass.visits_left} of ${trialPass.visits_allowed} visits left · show this at the front desk`),
              ),
            });
          } catch (err) {
            toast(err.message, 'error');
          }
        }

        /**
         * A gym login → Profile → Your gym: switch gyms, pause (Personal Mode,
         * still linked), or leave for good. Leaving needs the history saved to a
         * GymVym account first — that is where it lives once linked, so neither
         * pausing nor disconnecting moves or loses any of it (src/personal.js).
         */
        function openYourGymScreen() {
          const wrap = h('div', { class: 'portal-prof portal-prof-screen' });
          const gymName = gymDisplayName(ctx);

          const pause = () =>
            confirmDialog({
              title: 'Switch to Personal Mode?',
              message: personalSession.token
                ? `You stay a member of ${gymName}, and linked. Come back any time from Profile → Your gyms.`
                : `You stay a member of ${gymName}, and linked. Sign in to GymVym with your account’s email or phone; come back any time from Profile → Your gyms.`,
              confirmLabel: 'Switch',
              onConfirm: async () => {
                if (isNativeApp) await leaveThisAccount();
                usePersonalMode();
              },
            });

          function disconnect(account) {
            const form = buildForm(
              [{ name: 'password', label: `Your ${gymName} app password`, type: 'password', required: true, full: true }],
              {
                submitLabel: 'Disconnect',
                cancel: false,
                onSubmit: async ({ password }) => {
                  await api.portal.disconnectGym(password);
                  if (isNativeApp) await leaveThisAccount();
                  removeRecentGym(pathSlug);
                  memberSession.clear();
                  closeModal();
                  usePersonalMode();
                },
              },
            );
            openModal({
              title: `Leave ${gymName}?`,
              icon: 'logout',
              body: h(
                'div',
                { class: 'portal-gym-sheet' },
                h(
                  'p',
                  {},
                  `Your workouts, diet log, weigh-ins, watch data and orders stay in GymVym account ${account.code}. ${gymName} stops seeing them, and the plan its trainer set moves to your past plans.`,
                ),
                h('p', { class: 'muted' }, 'Your membership isn’t cancelled — ask the front desk about that.'),
                form,
              ),
            });
          }

          async function paint() {
            const info = await api.portal.account();
            const linked = info.linked;
            wrap.replaceChildren(
              ...[
                h(
                  'div',
                  { class: 'portal-prof-card' },
                  linked
                    ? profileRow({ icon: 'checkCircle', tone: 'green', title: 'History saved to GymVym', sub: `Account ${info.account.code} · it goes wherever you train` })
                    : profileRow({
                      icon: 'alert', tone: 'orange', title: 'History only at this gym',
                      sub: 'Save it to a GymVym account before you pause or leave', onclick: openAccountScreen,
                    }),
                ),
                linked ? null : h('button', { class: 'btn primary block', type: 'button', onclick: openAccountScreen }, 'Save my history'),
                h('h3', { class: 'portal-prof-label' }, 'Options'),
                h(
                  'div',
                  { class: 'portal-prof-card' },
                  linked
                    ? profileRow({
                      icon: 'pause', tone: 'blue', title: 'Pause — use Personal Mode',
                      sub: 'Stay a member and linked; come back any time', onclick: pause,
                    })
                    : null,
                  isNativeApp
                    ? profileRow({ icon: 'building', tone: 'blue', title: `Switch ${t('org')}`, sub: 'Open another gym on this phone', onclick: confirmSwitchGym })
                    : null,
                  linked
                    ? profileRow({
                      icon: 'logout', tone: 'rose', title: `Disconnect from ${gymName}`,
                      sub: 'Back to Personal Mode with all your history', onclick: () => disconnect(info.account),
                    })
                    : null,
                ),
              ].filter(Boolean),
            );
          }

          openScreen({
            title: `Your ${t('org')}`,
            subtitle: gymName,
            render: async () => {
              await paint();
              return wrap;
            },
          });
        }

        /** Home, while the gym's own account has lapsed: what still works, and
         * — for a login not yet linked — the way to keep its history for good. */
        function gymLapsedNote() {
          const linked = Boolean(me.account?.linked);
          return h(
            'div',
            { class: 'portal-gym-invite' },
            h('span', { class: 'portal-gym-invite-ico' }, renderIcon('info', { size: 22 })),
            h(
              'span',
              { class: 'portal-gym-invite-text' },
              h('strong', {}, `${gymDisplayName(ctx)}’s screens are paused`),
              h(
                'small',
                {},
                'Your workouts, diet and progress still work. Your membership, pass and classes come back here once the gym renews its app.',
              ),
              linked || isLibrary() || isCoaching()
                ? null
                : h(
                  'button',
                  { class: 'btn sm portal-gym-invite-go', type: 'button', onclick: openAccountScreen },
                  'Keep your history in a GymVym account',
                ),
            ),
          );
        }

        /** Home's quiet invitation to connect a gym, for a GymVym account with
         * none. Hidden for good with its ×; Profile keeps the same way in. */
        function gymInviteCard() {
          if (!personal || localStorage.getItem(GYM_INVITE_HIDDEN_KEY)) return null;
          const card = h(
            'div',
            { class: 'portal-gym-invite' },
            h('span', { class: 'portal-gym-invite-ico' }, renderIcon('building', { size: 22 })),
            h(
              'span',
              { class: 'portal-gym-invite-text' },
              h('strong', {}, 'Training at a gym?'),
              h('small', {}, 'Connect it for your trainer’s plans, class booking and a gate pass. Your history comes along.'),
              h('button', { class: 'btn sm portal-gym-invite-go', type: 'button', onclick: connectGym }, `Connect a ${t('org')}`),
            ),
            h(
              'button',
              {
                class: 'portal-gym-invite-close',
                type: 'button',
                'aria-label': 'Hide this card',
                onclick: () => {
                  try {
                    localStorage.setItem(GYM_INVITE_HIDDEN_KEY, '1');
                  } catch {
                    // Storage blocked: it just comes back next launch.
                  }
                  card.remove();
                  toast('Hidden — connect a gym anytime from Profile');
                },
              },
              renderIcon('close', { size: 16 }),
            ),
          );
          return card;
        }

        /* -------------------------------------------------------------- Pass tab */

        async function renderPassTab() {
          const pass = await api.portal.pass();
          const body = h('div', { class: 'portal-tab-body portal-pass-tab' }, h('h2', { class: 'portal-tab-title' }, isCoaching() ? 'Student ID' : 'Digital Pass'));

          const ticker = h('div', { class: 'portal-qr-ticker' });
          const walletCard = h(
            'div',
            { class: 'portal-wallet-card' },
            h(
              'div',
              { class: 'portal-wallet-top' },
              me.member.photo_url
                ? h('img', { class: 'portal-wallet-avatar', src: me.member.photo_url, alt: '' })
                : h('div', { class: 'portal-wallet-avatar portal-wallet-avatar-fallback' }, initials(me.member.first_name, me.member.last_name)),
              h(
                'div',
                { class: 'portal-wallet-meta' },
                h('div', { class: 'portal-wallet-name' }, `${me.member.first_name} ${me.member.last_name || ''}`.trim()),
                h('div', { class: 'portal-wallet-code' }, me.member.code),
              ),
              statusBadge(me.member.status),
            ),
            h('div', { class: 'portal-qr-wrap' }, h('div', { class: 'portal-qr-radar' }), h('div', { class: 'portal-qr-img', html: pass.svg })),
            ticker,
            h(
              'button',
              { class: 'btn primary block', type: 'button', onclick: () => openFullscreenPass(pass, me.member) },
              renderIcon('maximize', { size: 16 }),
              ' Full screen for scanning',
            ),
          );
          body.append(walletCard);

          const mountedAt = Date.now();
          const anchor = Date.parse(pass.server_time) || Date.now();
          const paintTick = () => {
            const now = new Date(anchor + (Date.now() - mountedAt));
            ticker.textContent = `SECURE · ${now.toISOString().slice(11, 19)} UTC`;
          };
          paintTick();
          tickInterval = setInterval(paintTick, 1000);

          // The phone is in their hand at the door: celebrate the scan the moment
          // it lands, notifications on or off.
          if (me.consistency) registerCleanup(startCheckinPulse(onDoorCheckIn));

          return body;
        }

        /** Keeps Home's streak card in step after the sheet or a check-in changed it. */
        function updateConsistency(next) {
          if (!next) return;
          me = { ...me, consistency: next };
          if (active === 'home' && !screenOpen) refreshTab('home');
        }

        /** A scan at the door went through: celebrate it, then refresh the streak. */
        function onDoorCheckIn(celebration) {
          celebrateCheckIn(celebration);
          api.portal
            .consistency()
            .then((res) => updateConsistency(res.consistency))
            .catch(() => { });
        }

        /* ---------------------------------------------------------- Schedule tab */

        async function renderGymSchedule() {
          // The strip shows seven days from `weekStart`; the arrows page it a week
          // at a time, but never back past today, since a past class can't be booked.
          let weekStart = today();
          let selectedDay = weekStart;
          let weekView = false;
          let res = await api.portal.classes({ week_start: weekStart });

          const prevBtn = h('button', { class: 'portal-sched-nav', type: 'button', 'aria-label': 'Previous week' }, renderIcon('chevronLeft', { size: 20 }));
          const nextBtn = h('button', { class: 'portal-sched-nav', type: 'button', 'aria-label': 'Next week' }, renderIcon('chevronRight', { size: 20 }));
          const strip = h('div', { class: 'portal-sched-days' });
          const dayTitle = h('h3', {});
          const viewBtn = h('button', { class: 'portal-sched-view', type: 'button' });
          const listWrap = h('div', { class: 'portal-sched-list' });

          // Built from parts: ICU versions disagree on the comma after the weekday.
          const fmt = (iso, opts) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', opts);
          const dayMonth = (iso) => fmt(iso, { day: 'numeric', month: 'short' });
          const longDate = (iso) => `${fmt(iso, { weekday: 'long' })}, ${fmt(iso, { day: 'numeric', month: 'short', year: 'numeric' })}`;
          const shortDate = (iso) => `${fmt(iso, { weekday: 'short' })}, ${dayMonth(iso)}`;

          async function reload() {
            res = await api.portal.classes({ week_start: weekStart });
            paint();
          }

          async function bookClass(c) {
            try {
              await api.portal.bookClass(c.id, { class_date: c.class_date });
              sound.playSaved();
              toast(`Booked ${c.name}!`);
              await reload();
            } catch (err) {
              toast(err.message || 'Could not book this class', 'error');
            }
          }
          function cancelClass(c) {
            confirmDialog({
              title: 'Cancel this booking?',
              message: `Your spot in ${c.name} on ${shortDate(c.class_date)} goes back to the class.`,
              confirmLabel: 'Cancel booking',
              danger: true,
              onConfirm: async () => {
                await api.portal.cancelBooking(c.my_booking_id);
                toast('Booking cancelled');
                await reload();
              },
            });
          }
          const handlers = { onBook: bookClass, onCancel: cancelClass };

          async function goToWeek(start) {
            weekStart = start;
            selectedDay = start;
            prevBtn.disabled = nextBtn.disabled = true;
            try {
              await reload();
            } catch (err) {
              toast(err.message || 'Could not load this week', 'error');
              paint();
            }
          }
          prevBtn.addEventListener('click', () => goToWeek(addDays(weekStart, -7) < today() ? today() : addDays(weekStart, -7)));
          nextBtn.addEventListener('click', () => goToWeek(addDays(weekStart, 7)));
          viewBtn.addEventListener('click', () => {
            weekView = !weekView;
            paint();
          });

          function emptyDay(message) {
            return h(
              'div',
              { class: 'portal-schedule-empty' },
              h('img', { class: 'portal-schedule-empty-art', src: '/images/portal/portal-schedule-empty.svg', alt: '' }),
              h('div', { class: 'portal-schedule-empty-title' }, message),
              h('div', { class: 'portal-schedule-empty-sub' }, 'Pick another day, or check the next week.'),
            );
          }

          function paint() {
            const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
            prevBtn.disabled = weekStart <= today();
            nextBtn.disabled = false;

            clear(strip).append(
              ...days.map((iso) => {
                const lbl = dayLabel(iso);
                const hasBooking = res.items.some((c) => c.class_date === iso && c.my_booking_id);
                return h(
                  'button',
                  {
                    class: `portal-sched-day${iso === selectedDay && !weekView ? ' active' : ''}${hasBooking ? ' has-booking' : ''}`,
                    type: 'button',
                    'aria-pressed': iso === selectedDay && !weekView ? 'true' : 'false',
                    onclick: () => {
                      selectedDay = iso;
                      weekView = false;
                      paint();
                    },
                  },
                  h('span', {}, lbl.weekday),
                  h('strong', {}, String(lbl.day)),
                  h('i', { 'aria-hidden': 'true' }),
                );
              }),
            );

            clear(viewBtn).append(renderIcon(weekView ? 'list' : 'calendar', { size: 18 }), weekView ? 'View day' : 'View week');
            clear(listWrap);

            if (weekView) {
              dayTitle.textContent = `${dayMonth(days[0])} – ${fmt(days[6], { day: 'numeric', month: 'short', year: 'numeric' })}`;
              const groups = days
                .map((iso) => ({ iso, items: res.items.filter((c) => c.class_date === iso) }))
                .filter((g) => g.items.length);
              if (!groups.length) {
                listWrap.append(emptyDay('No classes this week.'));
                return;
              }
              for (const g of groups) {
                listWrap.append(
                  h('div', { class: 'portal-sched-group' }, `${fmt(g.iso, { weekday: 'long' })}, ${dayMonth(g.iso)}`),
                  ...g.items.map((c, i) => scheduleCard(c, i, handlers)),
                );
              }
              return;
            }

            dayTitle.textContent = longDate(selectedDay);
            const items = res.items.filter((c) => c.class_date === selectedDay);
            append(listWrap, items.length ? items.map((c, i) => scheduleCard(c, i, handlers)) : [emptyDay('No classes on this day.')]);
          }
          paint();

          return h(
            'div',
            { class: 'portal-tab-body portal-sched' },
            h(
              'div',
              { class: 'portal-page-head' },
              h('h2', {}, 'Schedule'),
              h('p', {}, 'Book your favorite classes and manage your fitness routine.'),
            ),
            h('div', { class: 'portal-sched-week' }, prevBtn, strip, nextBtn),
            h('div', { class: 'portal-sched-dayhead' }, dayTitle, viewBtn),
            listWrap,
          );
        }

        /* ------------------------------------------------------------- Store tab */

        /**
         * The live shop once the operator opens it, and the coming-soon screen until
         * then. Asked fresh on every visit rather than read off `me`, so a store
         * that opens while the app is already running shows up on the next tap.
         */
        async function renderStoreTab() {
          let store = null;
          try {
            [store] = await Promise.all([api.portal.store(), pullStoreState()]);
          } catch (err) {
            // Offline with a store that was live: say so and offer a retry. One that
            // was never live can keep showing its placeholder, as it always has.
            if (me.monetization?.store_status === 'live') throw err;
          }
          if (store?.status === 'live') return renderLiveStore({ store, memberId: me.member.id, openScreen });
          return renderStoreComingSoon();
        }

        /** Holds the Store's slot until the shop itself ships: what is coming, and
         * nothing that can be tapped into a dead end (the chevrons are decoration).
         * An institute's says what the CoachBook store will carry instead. */
        function renderStoreComingSoon() {
          const coaching = isCoaching();
          /* Product shots are optional files: a missing one takes its whole slot
             (the halo or blob behind it too) with it, and the card closes up. The
             coaching teasers have none, so their cards start closed up. */
          const art = (name, className, ...backdrop) =>
            h(
              'span',
              { class: className, 'aria-hidden': 'true' },
              ...backdrop,
              h('img', {
                src: `/images/portal/${name}.png`,
                alt: '',
                decoding: 'async',
                onerror: (e) => {
                  e.currentTarget.parentElement.parentElement?.classList.add('no-art');
                  e.currentTarget.parentElement.remove();
                },
              }),
            );
          const teaser = (icon, tone, title, sub, image) =>
            h(
              'div',
              { class: `portal-store-item tone-${tone}${image ? '' : ' no-art'}` },
              h('span', { class: 'portal-store-item-icon' }, artIcon(icon, { size: 34 })),
              h('div', { class: 'portal-store-item-text' }, h('strong', {}, title), h('span', {}, sub)),
              image ? art(image, 'portal-store-item-art') : null,
              h('span', { class: 'portal-store-item-chev', 'aria-hidden': 'true' }, renderIcon('chevronRight', { size: 16, stroke: 2.4 })),
            );
          /* The hand-drawn stroke under "is on its way". */
          const swash = svg(
            'svg',
            { class: 'portal-store-swash', viewBox: '0 0 160 14', 'aria-hidden': 'true', focusable: 'false' },
            svg('path', { d: 'M4 11C38 5 92 2 156 4', fill: 'none', stroke: 'currentColor', 'stroke-width': 5, 'stroke-linecap': 'round' }),
          );
          return h(
            'div',
            { class: 'portal-tab-body portal-store' },
            h(
              'section',
              { class: `portal-store-hero${coaching ? ' cbs-soon' : ''}` },
              coaching
                ? h('span', { class: 'portal-store-hero-art', 'aria-hidden': 'true' }, h('span', { class: 'portal-store-blob' }), coachingHeroArt())
                : art('store-hero', 'portal-store-hero-art', h('span', { class: 'portal-store-blob' })),
              h(
                'div',
                { class: 'portal-store-hero-copy' },
                h('span', { class: 'portal-store-hero-icon' }, artIcon(coaching ? 'book' : 'store', { size: 48 })),
                h('span', { class: 'portal-store-chip' }, 'Coming soon'),
                h('h2', {}, coaching ? 'The study store ' : personal ? 'The GymVym store ' : 'The gym store ', h('span', {}, 'is on its way')),
                swash,
                h('p', {}, coaching ? 'Soon you can buy books, test prep and stationery for your course — right here in the app.' : personal ? 'Soon you can shop supplements, gear and merchandise, delivered to your door — right here in the app.' : 'Soon you can shop supplements, gear and merchandise from your gym — right here in the app.'),
              ),
            ),
            h(
              'div',
              { class: 'portal-store-list' },
              ...(coaching
                ? [
                  teaser('book', 'blue', 'Books & test prep', 'Reference books, guides and PYQs for your exam'),
                  teaser('pencil', 'purple', 'Stationery', 'Notebooks, pens, calculators and more'),
                  teaser('building', 'green', 'Pick up at the office', 'Order in the app, collect at your institute'),
                ]
                : [
                  teaser('zap', 'blue', 'Supplements', 'Protein, pre-workout and more', 'store-supplements'),
                  teaser('shirt', 'purple', 'Gear & apparel', 'Gym wear, shakers and accessories', 'store-apparel'),
                  // No gym, no desk: delivery is the only way it arrives.
                  personal
                    ? teaser('truck', 'green', 'Doorstep delivery', 'Order in the app, delivered to your door')
                    : teaser('cart', 'green', 'Pick up at the desk', 'Order in the app, collect at your gym', 'store-pickup'),
                ]),
            ),
          );
        }

        async function renderLibrarySchedule() {
          const seatRes = await api.portal.seat();
          const body = h('div', { class: 'portal-tab-body' }, h('h2', { class: 'portal-tab-title' }, 'My shifts'));
          body.append(
            seatRes.items.length
              ? h('div', { class: 'portal-section' }, ...seatRes.items.map(seatCard))
              : h('div', { class: 'portal-empty' }, 'No seat assigned yet — visit the desk to get seated.'),
          );
          if (me.locker) {
            body.append(
              h('h3', { class: 'portal-section-title' }, 'Locker'),
              h(
                'div',
                { class: 'portal-locker-card' },
                h('div', { class: 'portal-locker-icon' }, artIcon('lockers', { size: 30 })),
                h(
                  'div',
                  {},
                  h('div', { class: 'portal-locker-code' }, me.locker.code),
                  h('div', { class: 'muted' }, `Held until ${date(me.locker.held_until)} · ${me.locker.key_issued ? 'Key issued' : 'No key yet'}`),
                ),
              ),
            );
          }
          return body;
        }

        /* --------------------------------------------------------------- Pay tab */

        /** What the gym takes in the app (upiPay.js): set by renderPayTab, read by renewalTile. */
        let payState = { enabled: false, dues: [], requests: [] };
        const refreshPayTab = () => {
          if (active === 'pay') switchTab('pay');
        };
        const payOnline = (payload) =>
          startMemberPayment(api, payload, { onChange: refreshPayTab }).catch((err) => toast(err.message || 'Could not start the payment', 'error'));

        async function renderPayTab() {
          const [paymentsRes, plansRes, payRes] = await Promise.all([
            api.portal.payments(),
            api.portal.plans(),
            // An older server, or a hiccup, just means "pay at the desk" as before.
            api.portal.pay.state().catch(() => null),
          ]);
          payState = payRes ?? { enabled: false, dues: [], requests: [] };
          const sub = me.subscription;
          const payments = paymentsRes.items;
          const body = h(
            'div',
            { class: 'portal-tab-body portal-pay' },
            h(
              'div',
              { class: 'portal-page-head portal-pay-head' },
              payArt('header-athlete', 'portal-pay-head-art'),
              h('h2', {}, isLibrary() ? 'Passes & Payments' : 'Invoices & Payments'),
              h('p', {}, `View your ${t('plan').toLowerCase()} details, invoices and payment history.`),
            ),
          );

          /* Current plan */
          const { symbol } = currencyInfo();
          body.append(
            h(
              'section',
              { class: `portal-pay-plan${sub ? '' : ' is-empty'}` },
              h(
                'div',
                { class: 'portal-pay-plan-top' },
                payArt('plan-hero', 'portal-pay-plan-art'),
                h('span', { class: 'portal-pay-plan-ico' }, artIcon('crown', { size: 44 })),
                h(
                  'div',
                  { class: 'portal-pay-plan-who' },
                  h('strong', {}, sub ? sub.plan_name : `No active ${t('plan').toLowerCase()}`),
                  h('small', {}, sub ? `Current ${isLibrary() ? 'pass' : 'membership plan'}` : payState.enabled ? 'Pick one below and pay online' : 'Pick one below and renew at the front desk'),
                  sub ? h('span', { class: 'portal-prof-status tone-green' }, h('i'), 'Active') : null,
                ),
              ),
              sub
                ? h(
                  'div',
                  { class: 'portal-pay-plan-facts' },
                  h(
                    'div',
                    { class: 'portal-pay-fact' },
                    h('span', { class: 'portal-pay-fact-ico portal-pay-currency' }, symbol),
                    h(
                      'div',
                      {},
                      h('small', {}, 'Price'),
                      h('strong', {}, money(sub.price - (sub.discount || 0))),
                      sub.discount ? h('em', {}, `${money(sub.discount)} off ${money(sub.price)}`) : null,
                    ),
                  ),
                  h(
                    'div',
                    { class: 'portal-pay-fact' },
                    h('span', { class: 'portal-pay-fact-ico' }, artIcon('calendar', { size: 30 })),
                    h('div', {}, h('small', {}, 'Valid till'), h('strong', {}, `${date(sub.start_date)} – ${date(sub.end_date)}`)),
                  ),
                )
                : null,
            ),
          );
          if (payState.enabled && payState.dues.length) {
            for (const due of payState.dues) {
              body.append(
                h(
                  'button',
                  {
                    class: 'portal-due-banner is-payable',
                    type: 'button',
                    onclick: () => payOnline({ kind: 'dues', subscription_id: due.subscription_id }),
                  },
                  renderIcon('outgoing', { size: 16 }),
                  h('span', {}, ` ${money(due.due)} due on ${due.plan_name}`),
                  h('b', {}, 'Pay now'),
                ),
              );
            }
          } else if (sub && sub.due > 0) {
            body.append(
              h('div', { class: 'portal-due-banner' }, renderIcon('outgoing', { size: 16 }), ` ${money(sub.due)} due — pay at the front desk`),
            );
          }

          /* Online payments started here: waiting for the gym, confirmed, or not found */
          const recent = payState.requests.filter((r) => r.status !== 'expired' && r.status !== 'pending');
          if (recent.length) {
            const label = { claimed: 'Waiting for the gym', confirmed: 'Confirmed', rejected: 'Not found' };
            body.append(
              h('div', { class: 'portal-pay-section-head' }, h('h3', { class: 'portal-prof-label' }, 'Online payments')),
              h(
                'div',
                { class: 'portal-pay-list' },
                ...recent.slice(0, 5).map((r) =>
                  h(
                    'button',
                    {
                      class: `portal-pay-row upipay-row is-${r.status}`,
                      type: 'button',
                      onclick: () => openMemberPayment(api, r.id, { onChange: refreshPayTab }).catch((err) => toast(err.message, 'error')),
                    },
                    h('span', { class: 'portal-pay-row-ico' }, artIcon('wallet', { size: 30 })),
                    h('div', { class: 'portal-pay-row-meta' }, h('strong', {}, r.title), h('small', {}, `${label[r.status]} · ref ${r.ref_code}`)),
                    h('div', { class: 'portal-pay-row-amount' }, money(r.amount)),
                  ),
                ),
              ),
            );
          }

          /* Payment history: the latest three, "See all" opens the rest in place */
          const PREVIEW = 3;
          const historyList = h('div', { class: 'portal-pay-list' });
          let showAll = false;
          const seeAll = h('button', { class: 'portal-pay-seeall', type: 'button' });
          const paintHistory = () => {
            const rows = showAll ? payments : payments.slice(0, PREVIEW);
            clear(historyList).append(
              ...(rows.length ? rows.map(paymentRow) : [h('div', { class: 'portal-pay-empty' }, 'No payments yet — they show up here once the desk records one.')]),
            );
            clear(seeAll).append(showAll ? 'Show less' : 'See all', renderIcon(showAll ? 'chevronUp' : 'chevronRight', { size: 16 }));
            seeAll.hidden = payments.length <= PREVIEW;
          };
          seeAll.addEventListener('click', () => {
            showAll = !showAll;
            paintHistory();
          });
          paintHistory();
          body.append(
            h(
              'div',
              { class: 'portal-pay-section-head' },
              h('h3', { class: 'portal-prof-label' }, 'Payment history'),
              h('span', { class: 'portal-pay-count' }, `${payments.length} payment${payments.length === 1 ? '' : 's'}`),
              seeAll,
            ),
            historyList,
          );

          /* Renewal plans */
          const plans = plansRes.items;
          if (plans.length) {
            const perDay = (p) => p.price / Math.max(1, p.duration_days);
            const base = plans.reduce((a, b) => (b.duration_days < a.duration_days ? b : a));
            body.append(
              h(
                'div',
                { class: 'portal-pay-section-head is-stacked' },
                h('h3', { class: 'portal-prof-label' }, 'Renewal plans'),
                h('p', {}, `Choose a ${t('plan').toLowerCase()} that fits your ${isLibrary() ? 'study routine' : 'fitness journey'}.`),
              ),
              h(
                'div',
                { class: `portal-pay-plans${plans.length % 2 ? ' is-odd' : ''}` },
                ...plans.map((p, i) => {
                  const look = RENEWAL_LOOKS[i % RENEWAL_LOOKS.length];
                  const savePct = p.id !== base.id ? Math.round((1 - perDay(p) / perDay(base)) * 100) : 0;
                  return renewalTile(p, look, {
                    perks: planPerks(p, savePct, base),
                    current: sub && sub.plan_id === p.id,
                  });
                }),
              ),
            );
          }

          body.append(
            h(
              'div',
              { class: 'portal-pay-note' },
              h('span', { class: 'portal-pay-note-ico' }, renderIcon('info', { size: 18, stroke: 2.4 })),
              h(
                'span',
                {},
                payState.enabled
                  ? `Tap a ${t('plan').toLowerCase()} to pay online with any UPI app — or renew at the front desk.`
                  : `Ask the front desk to renew or switch your ${t('plan').toLowerCase()}.`,
              ),
              h('span', { class: 'portal-pay-note-mark', 'aria-hidden': 'true' }, renderIcon('barbell', { size: 64, stroke: 1.6 })),
            ),
          );

          return body;
        }

        function paymentRow(p) {
          const cash = String(p.method).toLowerCase() === 'cash';
          return h(
            'div',
            { class: 'portal-pay-row' },
            h('span', { class: 'portal-pay-row-ico' }, artIcon(cash ? 'revenue' : 'fileText', { size: 30 })),
            h(
              'div',
              { class: 'portal-pay-row-meta' },
              h('strong', {}, p.plan_name ? `${p.plan_name} ${isLibrary() ? 'Pass' : 'Membership'}` : 'Payment'),
              h('small', {}, `${date(p.paid_on)} · ${String(p.method || '').toUpperCase()}`),
            ),
            h('div', { class: 'portal-pay-row-amount' }, money(p.amount)),
            h(
              'button',
              {
                class: 'portal-pay-row-dl',
                type: 'button',
                title: 'Download PDF receipt',
                'aria-label': 'Download PDF receipt',
                onclick: async (event) => {
                  const btn = event.currentTarget;
                  btn.disabled = true;
                  try {
                    const saved = await api.portal.downloadReceipt(p.id);
                    if (saved) toast(saved);
                  } catch (err) {
                    toast(err.message || 'Could not download receipt', 'error');
                  } finally {
                    btn.disabled = false;
                  }
                },
              },
              renderIcon('download', { size: 20 }),
            ),
          );
        }

        function renewalTile(p, look, { perks, current }) {
          const open = () =>
            openModal({
              title: p.name,
              subtitle: `${money(p.price)} · ${p.duration_days} days`,
              icon: look.icon,
              body: h(
                'div',
                { class: 'portal-pay-plan-modal' },
                p.description ? h('p', {}, p.description) : null,
                h('ul', { class: 'portal-pay-perks' }, ...perks.map((perk) => h('li', {}, renderIcon('check', { size: 12, stroke: 3 }), perk))),
                payState.enabled
                  ? h(
                    'p',
                    { class: 'muted' },
                    current
                      ? `Renewing now adds ${p.duration_days} days after your current ${t('plan').toLowerCase()} ends — you lose no days.`
                      : `Pay online with any UPI app. The gym confirms it, then your new ${t('plan').toLowerCase()} starts.`,
                  )
                  : h(
                    'p',
                    { class: 'muted' },
                    current
                      ? `This is your current ${t('plan').toLowerCase()}. Renew it at the front desk before it runs out.`
                      : `Renewals and switches are done at the front desk — show them this screen and they'll set it up.`,
                  ),
              ),
              footer: payState.enabled
                ? h(
                  'button',
                  {
                    class: 'btn primary',
                    type: 'button',
                    onclick: () => {
                      closeModal();
                      payOnline({ kind: 'membership', plan_id: p.id });
                    },
                  },
                  `Pay ${money(p.price)} online`,
                )
                : null,
            });
          return h(
            'button',
            { class: `portal-pay-tile tone-${look.tone}`, type: 'button', onclick: open },
            payArt(look.art, 'portal-pay-tile-art'),
            h(
              'div',
              { class: 'portal-pay-tile-top' },
              h('span', { class: 'portal-pay-tile-ico' }, artIcon(look.icon, { size: 32 })),
              h(
                'div',
                { class: 'portal-pay-tile-price' },
                h('strong', {}, p.name),
                h('b', {}, money(p.price)),
                h('small', {}, `${p.duration_days} days${p.sessions ? ` · ${p.sessions} sessions` : ''}`),
                current ? h('span', { class: 'portal-pay-tile-current' }, 'Your plan') : null,
              ),
            ),
            h('ul', { class: 'portal-pay-perks' }, ...perks.map((perk) => h('li', {}, renderIcon('check', { size: 11, stroke: 3.2 }), perk))),
            h('span', { class: 'portal-pay-tile-go' }, renderIcon('arrowRight', { size: 20, stroke: 2.4 })),
          );
        }

        /* ----------------------------------------------------------- Workout tab */

        /**
         * The active-session logger.
         *
         * Everything here is local state until Finish: the set table is a scratchpad,
         * and a round trip per checkbox would put a spinner between the member and
         * their next set. It is mirrored into localStorage on every change so a
         * locked phone or a closed tab does not lose the session — see activeSession.
         */
        function renderActiveWorkout(state, { onFinish, onDiscard }) {
          const persist = () => activeSession.write(state);
          // The finish summary's pictures, fetched while there may still be a
          // signal, so the service worker has them for a finish in a dead zone.
          for (const name of ['weight', 'layers', 'refreshCw', 'clock']) artIcon(name);
          const rest = restTimer({
            load: () => state.rest,
            save: (saved) => {
              state.rest = saved;
              persist();
            },
          });
          const body = h('div', { class: 'portal-tab-body portal-session' });
          const clockNode = h('div', { class: 'portal-session-clock' }, '00:00:00');
          let clockInterval = null;

          // detach, not stop: leaving for the Diet tab mid-rest keeps the rest in
          // the session so it is still counting on the way back, and the shell's
          // alarm rings its end if the member is still away.
          // The phone's back (or gesture) tucks the session away to the Workout
          // overview instead of leaving the tab for Home.
          let minimizeLayer = pushBackLayer(() => {
            minimizeLayer = null;
            if (!content.isConnected) return false;
            minimizeWorkout();
          });
          const teardown = () => {
            removeBackLayer(minimizeLayer);
            minimizeLayer = null;
            loggerControls = null;
            rest.detach();
            restAlarm.arm();
            if (clockInterval) clearInterval(clockInterval);
            clockInterval = null;
          };
          // The tab shell stops the pass ticker on hashchange the same way; a running
          // rest timer and a stopwatch need exactly the same treatment.
          registerCleanup(teardown);

          const totals = () =>
            state.exercises
              .flatMap((ex) => ex.sets)
              .reduce(
                (acc, set) =>
                  set.completed
                    ? {
                      sets: acc.sets + 1,
                      reps: acc.reps + (Number(set.reps) || 0),
                      volume: acc.volume + (Number(set.weight_kg) || 0) * (Number(set.reps) || 0),
                    }
                    : acc,
                { sets: 0, reps: 0, volume: 0 },
              );

          // The set ticked by the last tap, so only its check pops — not every done
          // check on each repaint.
          let justTicked = null;

          // The set whose "how did it feel?" row is open: the last one ticked, until
          // the member picks an effort or ticks another set.
          let effortSet = null;

          // Whether this gym has Ask Coach, for the suggestion's "why?" sheet; false
          // until the status arrives.
          let coachOn = false;

          /** The row the suggestion chip sits on: the first working set not yet done. */
          const suggestionIndex = (exercise) =>
            exercise.sets.findIndex((set) => !set.completed && (set.set_type === 'normal' || set.set_type === 'failure'));

          /** What nextSet.js proposes for this exercise's next set, from this
           * session's ticked sets and every set of last time. */
          const suggestionFor = (exercise) =>
            suggestNextSet({
              targetReps: exercise.target_reps,
              equipment: exercise.equipment,
              unit: weightUnit.get(),
              logType: logTypeOf(exercise),
              doneThisSession: exercise.sets
                .filter((set) => set.completed)
                .map((set) => ({ set_type: set.set_type, weight_kg: Number(set.weight_kg) || 0, reps: Number(set.reps) || 0, rpe: set.rpe ?? null })),
              // A session started before last_session existed still has the one
              // "previous" set, which is enough for a first suggestion.
              lastSession: exercise.last_session ?? (exercise.previous ? [exercise.previous] : []),
              loggedWeights: exercise.logged_weights ?? [],
            });

          /** Puts a weight and reps into this exercise's next set — from the chip or
           * from the coach's "use this" button. */
          const fillSet = (exercise, { weight_kg: kg, reps }) => {
            const index = suggestionIndex(exercise);
            let set = exercise.sets[index >= 0 ? index : exercise.sets.findIndex((s) => !s.completed)];
            if (!set) {
              // Every planned set is done and the coach says go again: that is one
              // more set, as if the member had tapped Add set.
              set = { set_type: 'normal', weight_display: '', weight_kg: 0, reps: '', completed: false };
              exercise.sets.push(set);
            }
            if (logTypeOf(exercise) === 'weight_reps' && kg > 0) {
              set.weight_display = String(toDisplayWeight(kg));
              set.weight_kg = kg;
            }
            set.reps = reps;
            persist();
            paint();
            return true;
          };

          /** The live session as the coach sees it: what is planned, what is done,
           * how hard it felt, and what the chip is suggesting. */
          const sessionSnapshot = () => {
            // The one the member is on — what "this exercise" means to the coach:
            // the first with a set still to do, or the last once all are done.
            const open = state.exercises.findIndex((exercise) => exercise.sets.some((set) => !set.completed));
            const current = open >= 0 ? open : state.exercises.length - 1;
            return {
              workout_name: state.workout_name,
              elapsed_seconds: Math.round(sessionSeconds(state)),
              exercises: state.exercises.map((exercise, index) => {
                const suggestion = suggestionFor(exercise);
                return {
                  name: exercise.exercise_name,
                  muscle_group: exercise.muscle_group ?? undefined,
                  equipment: exercise.equipment ?? undefined,
                  current: index === current || undefined,
                  target_sets: exercise.target_sets,
                  target_reps: exercise.target_reps || undefined,
                  rest_seconds: exercise.rest_seconds,
                  sets: exercise.sets.map((set) => ({
                    set_type: set.set_type,
                    weight_kg: Number(set.weight_kg) || 0,
                    reps: Number(set.reps) || 0,
                    rpe: set.rpe ?? undefined,
                    completed: Boolean(set.completed),
                  })),
                  suggestion: suggestion ? { weight_kg: suggestion.weight_kg, reps: suggestion.reps } : undefined,
                  // Only a step learned from their own logs: the defaults are already
                  // in the coach's rules.
                  weight_step: suggestion?.step_learned ? `${suggestion.step} ${weightUnit.get()}` : undefined,
                };
              }),
            };
          };

          const sameName = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

          /** A library exercise by name, with the member's last sets of it: the
           * picker's cached list first, then the server; offline, just the name and
           * muscle group the coach gave. */
          async function libraryExercise(name, muscleGroup) {
            const find = (items) => items?.find((item) => sameName(item.name, name));
            const cached = exerciseLibraryCache?.token === memberSession.token ? find(exerciseLibraryCache.res.items) : null;
            if (cached) return cached;
            try {
              const found = find((await api.portal.exercises({ q: name })).items);
              if (found) return found;
            } catch { }
            return { name, muscle_group: muscleGroup };
          }

          /** The coach's swap made in the plan day this workout came from, when the
           * plan is one of the member's own — a trainer's plan is theirs to change,
           * so it 404s here and only today changes. Resolves to the plan's name, or
           * null when the plan was left alone. */
          async function swapInPlan(from, next) {
            if (!state.plan_id || !state.day_id) return null;
            try {
              const plan = await api.portal.routine(state.plan_id);
              const dayIndex = plan.days.findIndex((day) => day.id === state.day_id);
              const day = plan.days[dayIndex];
              const at = day ? day.exercises.findIndex((e) => sameName(e.exercise_name, from)) : -1;
              if (at < 0) return null;
              day.exercises[at] = { ...day.exercises[at], exercise_name: next.exercise_name, muscle_group: next.muscle_group };
              const saved = await api.portal.updateRoutine(plan.id, routinePayload(plan));
              // Saving writes the plan's days afresh with new ids: keep this workout
              // pointed at its day, so Finish still moves the rotation on from it.
              const savedDay = saved.days?.[dayIndex];
              if (savedDay) {
                state.day_id = savedDay.id;
                persist();
              }
              return plan.name;
            } catch {
              return null;
            }
          }

          /** The coach's "Swap to …": `to` takes `from`'s place with the same
           * targets and rest. Sets already done stay logged under `from`; only the
           * sets left move over, as a new exercise straight after it. */
          async function swapExercise({ from, to, muscle_group: muscleGroup }) {
            const item = await libraryExercise(to, muscleGroup);
            // Found after the await: the session may have changed meanwhile.
            const index = state.exercises.findIndex((ex) => sameName(ex.exercise_name, from));
            if (index < 0) return false;
            const old = state.exercises[index];
            const done = old.sets.filter((set) => set.completed);
            const next = {
              exercise_name: item.name,
              muscle_group: item.muscle_group ?? old.muscle_group,
              ...demoFields(item),
              log_type: item.log_type,
              target_sets: old.target_sets,
              target_reps: old.target_reps,
              rest_seconds: old.rest_seconds,
              previous: item.previous ?? null,
              last_session: item.last_session ?? null,
              logged_weights: item.logged_weights ?? null,
              sets: Array.from({ length: Math.max(1, old.sets.length - done.length) }, () => ({
                set_type: 'normal',
                weight_display: '',
                weight_kg: 0,
                reps: '',
                completed: false,
              })),
            };
            if (done.length) {
              old.sets = done;
              state.exercises.splice(index + 1, 0, next);
            } else {
              state.exercises.splice(index, 1, next);
            }
            persist();
            paint();
            const planName = await swapInPlan(old.exercise_name, next);
            return planName ? `Swapped to ${next.exercise_name} — today and in ${planName}` : `Swapped to ${next.exercise_name} for today`;
          }

          /** What "@" lists in the coach: this workout's exercises, then each
           * other day of the plan it came from, each exercise once. */
          async function coachExercises() {
            const seen = new Set();
            const fresh = (exercises) =>
              exercises
                .filter((ex) => {
                  const key = ex.exercise_name.trim().toLowerCase();
                  if (!key || seen.has(key)) return false;
                  seen.add(key);
                  return true;
                })
                .map((ex) => ({ name: ex.exercise_name.trim(), muscle_group: ex.muscle_group ? muscleLabel(ex.muscle_group) : undefined }));
            const groups = [{ label: 'This workout', items: fresh(state.exercises) }];
            if (state.plan_id) {
              try {
                const plan = await api.portal.routine(state.plan_id);
                for (const day of plan.days ?? []) {
                  groups.push({ label: day.day_name, items: fresh(day.exercises ?? []) });
                }
              } catch {
                // Offline or the plan is gone: this workout's exercises still list.
              }
            }
            return groups;
          }

          const askCoach = (initialQuestion) =>
            openCoachSheet({
              ...coachHandlers(),
              screen: 'workout',
              getSession: sessionSnapshot,
              getExercises: coachExercises,
              initialQuestion,
              onApply: (suggestion) => {
                const name = suggestion.exercise.trim().toLowerCase();
                const exercise = state.exercises.find((ex) => ex.exercise_name.trim().toLowerCase() === name);
                return exercise ? fillSet(exercise, suggestion) : false;
              },
              onSwap: swapExercise,
            });

          /** The chip's "why?": the rule behind the number, with the coach one tap
           * further for anything the rule doesn't cover. */
          function openSuggestionWhy(exercise, suggestion) {
            const numbers =
              suggestion.weight_kg > 0 ? `${weightLabel(suggestion.weight_kg)} × ${suggestion.reps}` : `${suggestion.reps} reps`;
            openModal({
              title: 'Suggested next set',
              icon: 'sparkle',
              body: h(
                'div',
                { class: 'portal-suggest-why' },
                h('div', { class: 'portal-suggest-why-num' }, numbers),
                h('p', {}, suggestion.reason),
                h('p', { class: 'muted' }, 'Worked out from your target, your last session and the sets you have done today. Tap the chip to fill it in.'),
              ),
              footer: [
                coachOn
                  ? h(
                    'button',
                    {
                      class: 'btn ghost',
                      type: 'button',
                      onclick: () => {
                        closeModal();
                        askCoach(`Why ${numbers} for my next set of ${exercise.exercise_name}?`);
                      },
                    },
                    renderIcon('sparkle', { size: 15 }),
                    ' Ask Coach',
                  )
                  : null,
                h(
                  'button',
                  {
                    class: 'btn primary',
                    type: 'button',
                    onclick: () => {
                      closeModal();
                      fillSet(exercise, suggestion);
                    },
                  },
                  'Use it',
                ),
              ].filter(Boolean),
            });
          }

          // Holds whose stopwatch is running. The session clock's tick rewrites just
          // their boxes rather than repainting, so a box being typed in elsewhere
          // keeps its caret. Rebuilt on every paint.
          let runningHolds = [];

          // The close() of the set row swiped open on its Delete button, if any
          // (see swipeToDelete). A tap anywhere outside that row closes it.
          let openSetSwipe = null;
          body.addEventListener(
            'pointerdown',
            (event) => {
              if (openSetSwipe && !event.target.closest('.portal-set-swipe.is-open')) openSetSwipe();
            },
            true,
          );

          // A stopwatch is its banked seconds plus however long it has been running.
          // The start instant is persisted with the session, so a hold keeps timing
          // through a locked phone or a reload just as the session clock does.
          const elapsedOf = (set) =>
            (Number(set.duration_seconds) || 0) + (set.timer_started_at ? Math.floor((Date.now() - set.timer_started_at) / 1000) : 0);

          const stopHold = (set) => {
            if (!set.timer_started_at) return;
            set.duration_seconds = elapsedOf(set);
            set.timer_started_at = null;
          };

          const isBlank = (value) => value === '' || value == null || Number(value) === 0;

          /** A set's tick box — and the notification's Complete Set, which is the
           * same tap made from the phone's notification shade. */
          function toggleSet(exercise, set) {
            const type = logTypeOf(exercise);
            // Ticking a hold mid-count is the member saying "that's it".
            stopHold(set);
            set.completed = !set.completed;
            // Where the member is in the workout, for the notification (currentSetOf).
            if (set.completed) set.completed_at = Date.now();
            else delete set.completed_at;
            justTicked = set.completed ? set : null;
            // Ask how it felt — the one thing the next suggestion can't read
            // off the numbers. Only for counted sets: a plank's effort is its time.
            if (set.completed && (type === 'weight_reps' || type === 'reps')) effortSet = set;
            else if (effortSet === set) effortSet = null;
            if (set.completed) fillSetFromPrevious(exercise, set);
            persist();
            if (set.completed) {
              if (!appInBackground()) sound.playSetComplete();
              // Ticking a set is what starts the rest clock — that is the
              // moment the member actually stops lifting. A rest of 0 is the
              // plan saying none (a single cardio block).
              const restFor = exercise.rest_seconds ?? 90;
              if (restFor > 0) rest.start(restFor);
            } else {
              sound.playSetUncheck();
            }
            paint();
            justTicked = null;
          }

          // The notification's buttons, while this logger is open — the same calls
          // its own controls make, so the screen and the shade never disagree.
          loggerControls = (id) => {
            if (id === 'complete') {
              const current = currentSetOf(state);
              if (current) toggleSet(current.exercise, current.set);
            } else if (id === 'rest_add') {
              rest.extend(15);
            } else if (id === 'rest_sub') {
              rest.extend(-15);
            } else if (id === 'rest_skip') {
              rest.stop();
            }
          };

          function setRow(exercise, set, index) {
            const type = logTypeOf(exercise);
            // Like Hevy, PREVIOUS is this row's own set from last session: working
            // set 2 shows last time's set 2 (warmups aren't in last_session, so they
            // fall back to the single last set). Timed types only have that one.
            const previous = previousSetOf(exercise, set, index);
            // Last session's set in this exercise's own terms. A row from before the
            // exercise had a type (a plank logged as 0 kg × 0) says nothing, so it is
            // shown as no history rather than as a dash dressed up as a button.
            const previousSummary = previous ? setSummary(previous, type) : null;
            const hasPrevious = Boolean(previousSummary) && previousSummary !== '—';
            const previousText = hasPrevious && Number(previous.rpe) > 0 ? `${previousSummary} @ ${Number(previous.rpe)} rpe` : previousSummary;
            // Like Hevy, the badge is the set number and doubles as the set-type
            // switch: warmups don't count towards the numbering and show a W, drop
            // and failure sets their own letter.
            const workingNumber = exercise.sets.slice(0, index + 1).filter((s) => s.set_type !== 'warmup').length;
            const typeInfo = SET_TYPES.find((t) => t.key === set.set_type);
            const typeButton = h(
              'button',
              {
                class: `portal-set-type t-${set.set_type}`,
                type: 'button',
                title: `${typeInfo?.label ?? 'Normal'} set — tap to change type`,
                'aria-label': `Set ${index + 1}, ${typeInfo?.label ?? 'Normal'}. Change set type`,
                onclick: () =>
                  openSetTypeSheet({
                    current: set.set_type,
                    number: exercise.sets.slice(0, index).filter((s) => s.set_type !== 'warmup').length + 1,
                    onPick: (key) => {
                      set.set_type = key;
                      persist();
                      paint();
                    },
                    // The last set stays: an exercise with no rows is removed from
                    // its menu, not by emptying it.
                    onRemove:
                      exercise.sets.length > 1
                        ? () => {
                          exercise.sets.splice(exercise.sets.indexOf(set), 1);
                          persist();
                          paint();
                        }
                        : null,
                  }),
              },
              set.set_type === 'normal' ? String(workingNumber) : (typeInfo?.short ?? String(workingNumber)),
            );

            const oneRm = type === 'weight_reps' ? estimate1rm(Number(set.weight_kg) || 0, Number(set.reps) || 0) : 0;
            const beatsPrevious = previous && oneRm > estimate1rm(previous.weight_kg, previous.reps);

            const fillFromPrevious = () => {
              if (previous && previous !== exercise.previous && (type === 'weight_reps' || type === 'reps')) {
                if (type === 'weight_reps') {
                  set.weight_kg = Number(previous.weight_kg) || 0;
                  set.weight_display = String(toDisplayWeight(set.weight_kg));
                }
                set.reps = Number(previous.reps) || 0;
              } else {
                fillSetFromPrevious(exercise, set);
              }
            };

            const check = h(
              'button',
              {
                class: `portal-set-check${set.completed ? ' done' : ''}${set.completed && justTicked === set ? ' pop' : ''}`,
                type: 'button',
                'aria-label': set.completed ? 'Mark set as not done' : 'Mark set as done',
                onclick: () => {
                  const unusual = set.completed || set.unusual_ok ? null : unusualValueOf(exercise, set, previous);
                  if (!unusual) return toggleSet(exercise, set);
                  openUnusualSheet({
                    exercise,
                    set,
                    index,
                    unusual,
                    onEdit: () => {
                      const node = unusual.field === 'weight' ? weightNode : repsNode;
                      node?.focus();
                      node?.select?.();
                    },
                    onDismiss: () => {
                      set.unusual_ok = true;
                      toggleSet(exercise, set);
                    },
                  });
                },
              },
              renderIcon('check', { size: 18, stroke: 2.4 }),
            );

            let weightNode = null;
            let repsNode = null;
            // Every box the keypad types into says which set and field it is, so
            // the keypad can find it again after a repaint rebuilds the rows.
            const kp = (field) => ({ 'data-kp': `${state.exercises.indexOf(exercise)}:${index}:${field}` });
            // Read-only text, not inputmode="none": Gboard still opens over a number
            // box that asks for no keyboard, and a number box drops a half-typed "60.".
            const padInput = (field) =>
              padTouch
                ? {
                  type: 'text',
                  inputmode: 'none',
                  readonly: true,
                  'data-pad': '1',
                  onfocus: (event) => keypad.open(event.target, field),
                  // The tap's own caret lands after focus; select the value again.
                  onclick: () => keypad.highlight(),
                }
                : {};
            const weightInput = () =>
            (weightNode = h('input', {
              class: 'portal-set-input',
              type: 'number',
              inputmode: 'decimal',
              min: 0,
              step: 0.5,
              'aria-label': `Weight in ${weightUnit.get()}`,
              ...kp('weight'),
              ...padInput('weight'),
              placeholder: hasPrevious ? String(toDisplayWeight(previous.weight_kg)) : '0',
              value: set.weight_display ?? '',
              oninput: (event) => {
                set.weight_display = event.target.value;
                set.weight_kg = toKg(event.target.value);
                set.unusual_ok = false;
                persist();
                paintMeta();
              },
            }));

            const repsInput = () =>
            (repsNode = h('input', {
              class: 'portal-set-input',
              type: 'number',
              inputmode: 'numeric',
              min: 0,
              step: 1,
              'aria-label': 'Reps',
              ...kp('reps'),
              ...padInput('reps'),
              placeholder: hasPrevious && previous.reps ? String(previous.reps) : '0',
              value: set.reps ?? '',
              oninput: (event) => {
                set.reps = Number(event.target.value);
                set.unusual_ok = false;
                persist();
                paintMeta();
              },
            }));

            const distanceInput = () =>
              h('input', {
                class: 'portal-set-input',
                type: 'number',
                inputmode: 'decimal',
                min: 0,
                step: 0.01,
                'aria-label': 'Distance in km',
                ...kp('distance'),
                ...padInput('distance'),
                placeholder: hasPrevious && previous.distance_km ? String(previous.distance_km) : '0',
                value: set.distance_km ?? '',
                oninput: (event) => {
                  set.distance_km = event.target.value;
                  persist();
                },
              });

            const running = Boolean(set.timer_started_at);
            const timeInput = h('input', {
              class: 'portal-set-input is-time',
              type: 'text',
              inputmode: 'numeric',
              autocomplete: 'off',
              'aria-label': 'Time — digits fill in from the right',
              ...kp('time'),
              ...(running ? {} : padInput('time')),
              placeholder: hasPrevious && previous.duration_seconds ? durationLabel(previous.duration_seconds) : '0:00',
              value: running || Number(set.duration_seconds) > 0 ? durationLabel(elapsedOf(set)) : '',
              readonly: running || padTouch,
              oninput: (event) => {
                const digits = timeDigitsOf(event.target.value);
                set.duration_seconds = digits ? digitsToSeconds(digits) : 0;
                event.target.value = formatTimeDigits(digits);
                persist();
              },
            });
            if (running) runningHolds.push({ set, node: timeInput });

            // Hevy's play button on a hold: count up while the member is in the
            // plank instead of making them watch a clock and type the result.
            const holdButton = h(
              'button',
              {
                class: `portal-set-hold${running ? ' running' : ''}`,
                type: 'button',
                disabled: set.completed,
                title: running ? 'Pause the stopwatch' : 'Start the stopwatch',
                'aria-label': running ? 'Pause stopwatch' : 'Start stopwatch',
                onclick: () => {
                  if (set.timer_started_at) {
                    stopHold(set);
                  } else {
                    // One hold at a time — starting this one banks any other.
                    for (const other of state.exercises.flatMap((ex) => ex.sets)) stopHold(other);
                    set.timer_started_at = Date.now();
                    rest.stop();
                  }
                  persist();
                  paint();
                },
              },
              renderIcon(running ? 'pause' : 'play', { size: 14, stroke: 2.4 }),
            );

            // RPE, Hevy's last column, for counted sets: what the next-set
            // suggestion reads to decide whether there was anything left in the tank.
            const rpeCell = h('button', {
              class: 'portal-set-rpe',
              type: 'button',
              ...kp('rpe'),
              onclick: (event) => keypad.open(event.currentTarget, 'rpe'),
            });
            paintRpeCell(rpeCell, set);
            const counted = type === 'weight_reps' || type === 'reps';

            const inputs = {
              weight_reps: () => [weightInput(), repsInput()],
              reps: () => [repsInput()],
              duration: () => [h('div', { class: 'portal-set-timefield' }, holdButton, timeInput)],
              distance_duration: () => [distanceInput(), timeInput],
            }[type]();

            // The row's lane: one line under the row, on the table's own columns.
            // An estimated max that beats last time sits under PREVIOUS (what it
            // beat); the next-set suggestion is a dashed "ghost" of the input
            // boxes, each number under the box it would fill, with its reason
            // under RPE. Only the next working set gets a suggestion. When the
            // boxes already hold it, the ghost gives way to a quiet "On target".
            const laneParts = [];
            if (oneRm > 0 && beatsPrevious) {
              laneParts.push(
                h(
                  'span',
                  { class: 'portal-set-lane-1rm', title: 'Estimated one-rep max — beats last session' },
                  h('strong', {}, weightLabel(oneRm)),
                  h('span', { class: 'portal-set-lane-cap' }, renderIcon('trendUp', { size: 12, stroke: 2.4 }), '1RM'),
                ),
              );
            }
            if (!set.completed && index === suggestionIndex(exercise)) {
              const suggestion = suggestionFor(exercise);
              const alreadyIn =
                suggestion &&
                Number(set.reps) === suggestion.reps &&
                (type !== 'weight_reps' || Math.abs((Number(set.weight_kg) || 0) - suggestion.weight_kg) < 0.05);
              if (suggestion) {
                const spoken =
                  type === 'weight_reps' ? `${weightLabel(suggestion.weight_kg)} for ${suggestion.reps} reps` : `${suggestion.reps} reps`;
                if (!laneParts.length && !alreadyIn) {
                  laneParts.push(h('span', { class: 'portal-set-lane-cap is-try' }, 'Try'));
                }
                laneParts.push(
                  alreadyIn
                    ? h(
                      'span',
                      { class: 'portal-set-lane-match', title: 'These are the suggested numbers' },
                      renderIcon('check', { size: 13, stroke: 2.6 }),
                      'On target',
                    )
                    : h(
                      'button',
                      {
                        class: 'portal-set-ghost',
                        type: 'button',
                        title: 'Fill in the suggested set',
                        'aria-label': `Use suggested set: ${spoken}`,
                        onclick: () => fillSet(exercise, suggestion),
                      },
                      type === 'weight_reps'
                        ? h(
                          'span',
                          { class: 'portal-set-ghost-cell' },
                          h('strong', {}, String(toDisplayWeight(suggestion.weight_kg))),
                          h('small', {}, weightUnit.get()),
                        )
                        : null,
                      h('span', { class: 'portal-set-ghost-cell' }, h('strong', {}, String(suggestion.reps)), h('small', {}, 'reps')),
                    ),
                  h(
                    'button',
                    {
                      class: 'portal-set-lane-why',
                      type: 'button',
                      title: 'Why this suggestion?',
                      'aria-label': 'Why this suggestion?',
                      onclick: () => openSuggestionWhy(exercise, suggestion),
                    },
                    renderIcon('info', { size: 17, stroke: 2 }),
                  ),
                );
              }
            }
            const laneNode = laneParts.length ? h('div', { class: 'portal-set-lane' }, ...laneParts) : null;

            const row = h(
              'div',
              {
                class: `portal-set-row${inputs.length === 1 ? ' is-single' : ''}${counted ? ' has-rpe' : ''}${set.completed ? ' completed' : ''}`,
              },
              typeButton,
              hasPrevious
                ? h(
                  'button',
                  {
                    class: 'portal-set-prev',
                    type: 'button',
                    title: 'Use last session’s numbers',
                    onclick: () => {
                      fillFromPrevious();
                      persist();
                      paint();
                    },
                  },
                  previousText,
                )
                : h('div', { class: 'portal-set-prev is-empty' }, '—'),
              ...inputs,
              counted ? rpeCell : null,
              check,
              // Only a set that beats last time earns a 1RM: an estimate on every
              // row is noise between the numbers the member is actually typing.
              laneNode,
            );

            // Like Hevy, swiping a set left reveals Delete; a long swipe deletes it
            // outright. The last set stays, as on the set number's sheet.
            if (exercise.sets.length < 2) return row;
            return swipeToDelete(row, () => {
              const at = exercise.sets.indexOf(set);
              if (at < 0) return;
              if (set.timer_started_at) stopHold(set);
              exercise.sets.splice(at, 1);
              persist();
              paint();
            });
          }

          /**
           * Wraps a set row so it can be swiped left. Past DELETE_OPEN the row
           * rests open on its Delete button; past half its width, letting go
           * deletes. Only one row is open at a time, and a tap anywhere closes it.
           */
          function swipeToDelete(row, onDelete) {
            const DELETE_OPEN = 88;
            const action = h(
              'button',
              { class: 'portal-set-swipe-action', type: 'button', 'aria-label': 'Delete set', tabindex: '-1' },
              renderIcon('trash', { size: 18, stroke: 2.2 }),
              h('span', {}, 'Delete'),
            );
            const wrap = h('div', { class: 'portal-set-swipe' }, action, row);

            let startX = 0;
            let startY = 0;
            let base = 0; // offset when the gesture began (0, or -DELETE_OPEN when open)
            let offset = 0;
            let tracking = false;
            let swiping = false;
            let pointerId = null;
            let swallowClick = false;

            const setOffset = (px, animate) => {
              offset = px;
              row.style.transition = animate ? 'transform 0.22s ease' : 'none';
              row.style.transform = px ? `translateX(${px}px)` : '';
              action.style.width = `${Math.max(0, -px)}px`;
              action.style.transition = animate ? 'width 0.22s ease' : 'none';
              wrap.classList.toggle('is-armed', -px > wrap.offsetWidth * 0.5);
              wrap.classList.toggle('is-open', px < 0);
            };
            const close = () => {
              setOffset(0, true);
              if (openSetSwipe === close) openSetSwipe = null;
            };
            const remove = () => {
              if (openSetSwipe === close) openSetSwipe = null;
              const width = wrap.offsetWidth;
              setOffset(-width, true);
              wrap.style.height = `${wrap.offsetHeight}px`;
              requestAnimationFrame(() => {
                wrap.classList.add('is-removing');
                wrap.style.height = '0px';
              });
              setTimeout(onDelete, 240);
            };

            action.addEventListener('click', (event) => {
              event.stopPropagation();
              remove();
            });

            row.addEventListener('pointerdown', (event) => {
              if (event.pointerType === 'mouse' && event.button !== 0) return;
              if (openSetSwipe && openSetSwipe !== close) openSetSwipe();
              tracking = true;
              swiping = false;
              pointerId = event.pointerId;
              startX = event.clientX;
              startY = event.clientY;
              base = offset;
            });
            row.addEventListener('pointermove', (event) => {
              if (!tracking || event.pointerId !== pointerId) return;
              const dx = event.clientX - startX;
              const dy = event.clientY - startY;
              if (!swiping) {
                if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
                  tracking = false; // a scroll, not a swipe
                  return;
                }
                if (Math.abs(dx) < 10) return;
                swiping = true;
                try {
                  row.setPointerCapture(pointerId);
                } catch {
                  /* the pointer may already be gone */
                }
              }
              // Rightwards past closed gets a little resistance instead of moving.
              const next = base + dx;
              setOffset(next > 0 ? Math.min(next / 4, 12) : next, false);
            });
            const end = (event) => {
              if (!tracking || event.pointerId !== pointerId) return;
              tracking = false;
              if (!swiping) {
                // A tap on an open row closes it rather than editing the set.
                if (offset < 0) {
                  swallowClick = true;
                  close();
                }
                return;
              }
              swallowClick = true;
              const width = wrap.offsetWidth;
              if (-offset > width * 0.5) remove();
              else if (-offset > DELETE_OPEN / 2) {
                setOffset(-DELETE_OPEN, true);
                openSetSwipe = close;
              } else close();
            };
            row.addEventListener('pointerup', end);
            row.addEventListener('pointercancel', end);
            // A swipe that ended on an input or button isn't a tap on it.
            row.addEventListener(
              'click',
              (event) => {
                if (swallowClick) {
                  event.preventDefault();
                  event.stopPropagation();
                  swallowClick = false;
                }
              },
              true,
            );
            return wrap;
          }

          /** This row's set from last session (see setRow), or null. */
          function previousSetOf(exercise, set, index) {
            const type = logTypeOf(exercise);
            const last = exercise.last_session;
            if ((type === 'weight_reps' || type === 'reps') && Array.isArray(last) && last.length && set.set_type !== 'warmup') {
              const working = exercise.sets.slice(0, index).filter((s) => s.set_type !== 'warmup').length;
              if (last[working]) return last[working];
            }
            return exercise.previous ?? null;
          }

          /**
           * A number that's probably a typo — 58 reps where last time was 10, or
           * 250 kg where last time was 40. Ticking such a set asks first, the way
           * Hevy does, so one slipped digit doesn't become a PR in the history.
           */
          function unusualValueOf(exercise, set, previous) {
            const type = logTypeOf(exercise);
            if (type !== 'weight_reps' && type !== 'reps') return null;
            const reps = Number(set.reps) || 0;
            const prevReps = Number(previous?.reps) || 0;
            if (reps > 100 || (prevReps > 0 ? reps > Math.max(prevReps * 2.5, prevReps + 15) : reps > 50)) {
              return { field: 'reps', title: 'Unusual Reps Value', question: ['Did you really just do ', String(reps), ' reps?'] };
            }
            if (type === 'weight_reps') {
              const kg = Number(set.weight_kg) || 0;
              const prevKg = Number(previous?.weight_kg) || 0;
              if (kg > 500 || (prevKg > 0 && kg > prevKg * 2.5 && kg - prevKg > 20)) {
                return { field: 'weight', title: 'Unusual Weight Value', question: ['Did you really just lift ', weightLabel(kg), '?'] };
              }
            }
            return null;
          }

          function openUnusualSheet({ exercise, index, unusual, onEdit, onDismiss }) {
            openModal({
              title: unusual.title,
              className: 'portal-filter-modal portal-warn-modal',
              body: h(
                'div',
                { class: 'portal-warn' },
                h('span', { class: 'portal-warn-icon' }, renderIcon('alert', { size: 30, stroke: 2.2 })),
                h('h3', { class: 'portal-warn-title' }, unusual.title),
                h('p', { class: 'portal-warn-sub' }, `Set ${index + 1} – ${exercise.exercise_name}`),
                h('p', { class: 'portal-warn-q' }, unusual.question[0], h('strong', {}, unusual.question[1]), unusual.question[2]),
                h(
                  'button',
                  {
                    class: 'portal-warn-btn is-primary',
                    type: 'button',
                    onclick: () => {
                      closeModal();
                      onEdit();
                    },
                  },
                  'Edit Set',
                ),
                h(
                  'button',
                  {
                    class: 'portal-warn-btn',
                    type: 'button',
                    onclick: () => {
                      closeModal();
                      onDismiss();
                    },
                  },
                  'Dismiss warning',
                ),
              ),
            });
          }

          const RPE_SCALE = [
            [10, 'Max effort — no reps left'],
            [9.5, 'Maybe one more rep'],
            [9, 'One more rep left'],
            [8.5, 'One, maybe two more reps'],
            [8, 'Two more reps left'],
            [7.5, 'Two, maybe three more reps'],
            [7, 'Three more reps left'],
            [6, 'Four or more reps left'],
          ];
          function openRpeSheet(exercise, set, index) {
            const pick = (value) => {
              closeModal();
              set.rpe = value;
              persist();
              paint();
            };
            openModal({
              title: 'Log Set RPE',
              className: 'portal-filter-modal portal-rpe-modal',
              body: h(
                'div',
                { class: 'portal-rpe' },
                h('p', { class: 'portal-rpe-sub' }, `Set ${index + 1} – ${exercise.exercise_name}`),
                h(
                  'div',
                  { class: 'portal-rpe-list' },
                  ...RPE_SCALE.map(([value, text]) =>
                    h(
                      'button',
                      { class: `portal-rpe-row${Number(set.rpe) === value ? ' active' : ''}`, type: 'button', onclick: () => pick(value) },
                      h('strong', {}, String(value)),
                      h('span', {}, text),
                    ),
                  ),
                ),
                set.rpe != null ? h('button', { class: 'portal-warn-btn', type: 'button', onclick: () => pick(null) }, 'Clear RPE') : null,
              ),
            });
          }

          /** "1min 30s", "45s", "Off" — how Hevy writes a rest. */
          const restText = (seconds) => {
            if (!seconds) return 'Off';
            const m = Math.floor(seconds / 60);
            const sec = seconds % 60;
            return [m ? `${m}min` : '', sec || !m ? `${sec}s` : ''].filter(Boolean).join(' ');
          };
          function openRestPicker(exercise) {
            actionSheet(
              'Rest Timer',
              [0, 30, 45, 60, 90, 120, 150, 180, 240, 300].map((seconds) => ({
                icon: (exercise.rest_seconds ?? 90) === seconds ? 'check' : 'timer',
                label: restText(seconds),
                onClick: () => {
                  exercise.rest_seconds = seconds;
                  persist();
                  paint();
                },
              })),
            );
          }

          /** An RPE box: its number, or a gauge saying "not logged yet". */
          function paintRpeCell(cell, set) {
            const has = set.rpe != null;
            cell.classList.toggle('has-value', has);
            cell.setAttribute('aria-label', has ? `RPE ${Number(set.rpe)}, change` : 'Log RPE');
            clear(cell).append(has ? String(Number(set.rpe)) : renderIcon('gauge', { size: 20, stroke: 2 }));
          }

          const RPE_STEPS = [6, 7, 7.5, 8, 8.5, 9, 9.5, 10];
          // Each stop's colour along the effort bar, green (easy) to red (max).
          const RPE_COLORS = ['#34c759', '#7ccb3a', '#b8cc2a', '#e3c21c', '#f2a01c', '#f57a1f', '#f05424', '#e5302b'];
          const RPE_INFO = {
            10: ['Max Effort', 'No more reps left'],
            9.5: ['Near Max', 'Maybe 1 more rep'],
            9: ['Very Hard', 'Could do 1 more rep'],
            8.5: ['Hard', 'Could do 1-2 more reps'],
            8: ['Hard', 'Could do 2 more reps'],
            7.5: ['Moderate Effort', 'Could do 2-3 more reps'],
            7: ['Moderate Effort', 'Could do 3 more reps'],
            6: ['Moderate Effort', 'Could do 4 more reps'],
          };

          /**
           * The logger's own keypad, docked at the bottom like Hevy's: digits on the
           * left; hide, +, − and next on the right. Tapping an RPE box swaps the
           * digits for an effort slider and next for a green tick. The phone's
           * keyboard never opens (inputmode="none"); keys type into the box by
           * dispatching its own input event, so the box's handlers save as before.
           */
          const keypad = (() => {
            let target = null; // { key: "ex:set:field", field }
            let fresh = false; // the first key replaces what the box holds
            let refocusing = false;
            let padLayer = null; // its entry in the back stack while it is up
            const main = h('div', { class: 'wk-pad-main' });
            const side = h('div', { class: 'wk-pad-side' });
            const pad = h('div', { class: 'wk-pad hidden', role: 'group', 'aria-label': 'Keypad' }, main, side);
            // Keys never take the focus, so the box being typed into keeps it.
            pad.addEventListener('pointerdown', (event) => event.preventDefault());
            pad.addEventListener('mousedown', (event) => event.preventDefault());

            const appEl = () => body.closest('.portal-app');
            const node = () => (target ? body.querySelector(`[data-kp="${target.key}"]`) : null);
            const setOf = () => {
              const [ex, idx] = target.key.split(':').map(Number);
              return state.exercises[ex]?.sets[idx] ?? null;
            };
            const key = (content, onPress, cls = '') =>
              h('button', { class: `wk-key ${cls}`, type: 'button', onclick: () => (sound.tapHaptic?.(), onPress()) }, content);

            function write(value) {
              const el = node();
              if (!el) return;
              el.value = value;
              el.dispatchEvent(new Event('input', { bubbles: true }));
            }
            function typeDigit(d) {
              const el = node();
              if (!el) return;
              let v = fresh ? '' : el.value;
              fresh = false;
              if (d === '.') {
                if (!['weight', 'distance'].includes(target.field) || v.includes('.')) return;
                if (v === '') v = '0';
              }
              if (target.field === 'reps' && v.replace(/\D/g, '').length >= 4) return;
              // A lone 0 is replaced by the next digit: "0", "5" types 5, not 05.
              if (v === '0' && d !== '.' && target.field !== 'time') v = '';
              write(v + d);
            }
            function backspace() {
              const el = node();
              if (!el) return;
              const v = fresh ? '' : el.value.slice(0, -1);
              fresh = false;
              write(v);
            }
            function nudge(dir) {
              const el = node();
              if (!el) return;
              const step = { weight: weightUnit.get() === 'lb' ? 5 : 2.5, reps: 1, distance: 0.1 }[target.field];
              if (!step) return;
              const next = Math.max(0, Math.round(((Number(el.value) || Number(el.placeholder) || 0) + dir * step) * 100) / 100);
              fresh = false;
              write(String(next));
            }
            function goNext() {
              // KG -> REPS -> that set's RPE -> the next set's KG, as Hevy steps.
              const boxes = [...body.querySelectorAll('input[data-pad], .portal-set-rpe[data-kp]')].filter(
                (el) => !el.closest('.portal-set-row.completed'),
              );
              const at = boxes.indexOf(node());
              const next = at >= 0 ? boxes[at + 1] : null;
              if (!next) close();
              else if (next.matches('.portal-set-rpe')) open(next, 'rpe');
              else next.focus();
            }

            function digits() {
              const dot = ['weight', 'distance'].includes(target.field);
              clear(main).append(
                h(
                  'div',
                  { class: 'wk-pad-digits' },
                  ...['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => key(d, () => typeDigit(d))),
                  dot ? key('.', () => typeDigit('.')) : h('span'),
                  key('0', () => typeDigit('0')),
                  key(renderIcon('backspace', { size: 24, stroke: 1.8 }), backspace),
                ),
              );
              const timed = target.field === 'time';
              clear(side).append(
                key(renderIcon('keyboard', { size: 22 }), close, 'is-side'),
                key(renderIcon('plus', { size: 24 }), () => nudge(1), `is-side${timed ? ' is-off' : ''}`),
                key(renderIcon('minus', { size: 24 }), () => nudge(-1), `is-side${timed ? ' is-off' : ''}`),
                key(renderIcon('arrowRight', { size: 26, stroke: 2.2 }), goNext, 'is-next'),
              );
            }

            function rpePanel() {
              const set = setOf();
              const value = h('strong', { class: 'wk-rpe-value' });
              const title = h('div', { class: 'wk-rpe-title' });
              const sub = h('div', { class: 'wk-rpe-sub' });
              const stops = RPE_STEPS.map((v) => h('span', { class: 'wk-rpe-stop' }, String(v)));
              // Hevy's bar: a green-to-red gradient filled up to the picked stop,
              // with a big thumb in that stop's colour sitting on it.
              const fill = h('div', { class: 'wk-rpe-fill' });
              const thumb = h('div', { class: 'wk-rpe-thumb' });
              const track = h('div', { class: 'wk-rpe-track' }, fill, ...stops, thumb);
              const show = () => {
                const v = set?.rpe != null ? Number(set.rpe) : null;
                const at = v != null ? RPE_STEPS.indexOf(v) : -1;
                value.textContent = v != null ? String(v) : '–';
                title.textContent = v != null ? RPE_INFO[v]?.[0] ?? '' : 'Rate your effort';
                sub.textContent = v != null ? RPE_INFO[v]?.[1] ?? '' : 'Slide to how hard that set was';
                stops.forEach((el, i) => {
                  el.classList.toggle('on', i === at);
                  el.classList.toggle('filled', at >= 0 && i < at);
                });
                track.classList.toggle('has-value', at >= 0);
                const pos = at >= 0 ? ((at + 0.5) / RPE_STEPS.length) * 100 : 0;
                track.style.setProperty('--rpe-pos', `${pos}%`);
                track.style.setProperty('--rpe-color', at >= 0 ? RPE_COLORS[at] : 'transparent');
              };
              const pick = (v) => {
                if (!set || set.rpe === v) return;
                set.rpe = v;
                persist();
                const cell = node();
                if (cell) paintRpeCell(cell, set);
                show();
              };
              const fromX = (x) => {
                const r = track.getBoundingClientRect();
                const i = Math.round(((x - r.left) / r.width) * RPE_STEPS.length - 0.5);
                pick(RPE_STEPS[Math.max(0, Math.min(RPE_STEPS.length - 1, i))]);
              };
              track.addEventListener('pointerdown', (event) => {
                track.setPointerCapture(event.pointerId);
                fromX(event.clientX);
              });
              track.addEventListener('pointermove', (event) => {
                if (track.hasPointerCapture(event.pointerId)) fromX(event.clientX);
              });
              const [exIdx, setIdx] = target.key.split(':').map(Number);
              clear(main).append(
                h(
                  'div',
                  { class: 'wk-rpe' },
                  h(
                    'button',
                    {
                      class: 'wk-rpe-help',
                      type: 'button',
                      'aria-label': 'What is RPE?',
                      onclick: () => openRpeSheet(state.exercises[exIdx], set, setIdx),
                    },
                    '?',
                  ),
                  value,
                  title,
                  sub,
                  track,
                ),
              );
              const step = (dir) => {
                const cur = set?.rpe != null ? RPE_STEPS.indexOf(Number(set.rpe)) : dir > 0 ? -1 : RPE_STEPS.length;
                pick(RPE_STEPS[Math.max(0, Math.min(RPE_STEPS.length - 1, cur + dir))]);
              };
              clear(side).append(
                key(renderIcon('keyboard', { size: 22 }), close, 'is-side'),
                key(renderIcon('plus', { size: 24 }), () => step(1), 'is-side'),
                key(renderIcon('minus', { size: 24 }), () => step(-1), 'is-side'),
                key(renderIcon('check', { size: 26, stroke: 2.4 }), confirmRpe, 'is-done'),
              );
              show();
            }

            /** Focuses the first box of the next set still to do after `key`'s box;
             * the keypad stays up until the member puts it away. */
            function advanceFrom(fromKey) {
              const all = [...body.querySelectorAll('input[data-pad], .portal-set-rpe[data-kp]')];
              const at = all.findIndex((el) => el.dataset.kp === fromKey);
              const next = all.slice(at + 1).find((el) => el.matches('input') && !el.closest('.portal-set-row.completed'));
              if (next) next.focus();
              else close();
            }

            /** The RPE panel's green tick: ticks the set (asking first about a
             * typo-looking number, as the row's own tick does) and moves on. */
            function confirmRpe() {
              const fromKey = target.key;
              const [exIdx, setIdx] = fromKey.split(':').map(Number);
              const exercise = state.exercises[exIdx];
              const set = exercise?.sets[setIdx];
              if (!set || set.completed) return advanceFrom(fromKey);
              const unusual = set.unusual_ok ? null : unusualValueOf(exercise, set, previousSetOf(exercise, set, setIdx));
              if (!unusual) {
                toggleSet(exercise, set);
                return advanceFrom(fromKey);
              }
              close();
              openUnusualSheet({
                exercise,
                set,
                index: setIdx,
                unusual,
                onEdit: () => body.querySelector(`[data-kp="${exIdx}:${setIdx}:${unusual.field}"]`)?.focus(),
                onDismiss: () => {
                  set.unusual_ok = true;
                  toggleSet(exercise, set);
                  advanceFrom(fromKey);
                },
              });
            }

            function mark() {
              for (const el of body.querySelectorAll('.kp-active')) el.classList.remove('kp-active');
              node()?.classList.add('kp-active');
            }

            /** While the next key will replace the box's value, show it selected
             * (as Hevy does), so the member can see the old number will go. */
            function highlight() {
              const el = node();
              if (!fresh || !el?.matches?.('input') || document.activeElement !== el) return;
              try {
                el.setSelectionRange(0, el.value.length);
              } catch {
                /* not selectable */
              }
            }

            function open(el, field) {
              if (refocusing) return;
              const sameRpe = field === 'rpe' && target?.key === el.dataset.kp;
              target = { key: el.dataset.kp, field };
              fresh = true;
              if (field === 'rpe') {
                if (document.activeElement?.matches?.('input[data-kp]')) document.activeElement.blur();
                if (!sameRpe) rpePanel();
              } else {
                digits();
              }
              pad.classList.toggle('is-rpe', field === 'rpe');
              pad.classList.remove('hidden');
              appEl()?.classList.add('has-keypad');
              // The phone's back puts the keypad away first, like the system
              // keyboard, instead of leaving the workout (or the app).
              if (!padLayer) {
                padLayer = pushBackLayer(() => {
                  padLayer = null;
                  if (!pad.isConnected || (!target && pad.classList.contains('hidden'))) return false;
                  close();
                });
              }
              mark();
              // Keep the box in view above the keypad.
              requestAnimationFrame(() => {
                el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                highlight();
              });
            }

            function close() {
              if (padLayer) {
                removeBackLayer(padLayer);
                padLayer = null;
              }
              if (!target && pad.classList.contains('hidden')) return;
              target = null;
              pad.classList.add('hidden');
              appEl()?.classList.remove('has-keypad');
              for (const el of body.querySelectorAll('.kp-active')) el.classList.remove('kp-active');
              if (document.activeElement?.matches?.('input[data-kp]')) document.activeElement.blur();
            }

            /** After a repaint: point back at the rebuilt box, or close if it's gone. */
            function refresh() {
              if (!target) return;
              const el = node();
              if (!el) return close();
              mark();
              if (target.field !== 'rpe' && document.activeElement !== el) {
                refocusing = true;
                el.focus({ preventScroll: true });
                refocusing = false;
              }
              highlight();
            }

            // A tap anywhere but the keypad or another box puts it away.
            const onOutside = (event) => {
              if (!target || pad.contains(event.target) || event.target.closest?.('[data-kp]')) return;
              close();
            };
            document.addEventListener('pointerdown', onOutside, true);
            registerCleanup(() => {
              close();
              document.removeEventListener('pointerdown', onOutside, true);
            });

            return { node: pad, open, close, refresh, highlight };
          })();
          // Only touch screens get the keypad for the number boxes; a laptop keeps
          // its real keyboard. RPE always uses the panel.
          const padTouch = Boolean(window.matchMedia?.('(pointer: coarse)').matches);

          function moveExercise(from, to) {
            if (to < 0 || to >= state.exercises.length) return;
            const [moved] = state.exercises.splice(from, 1);
            state.exercises.splice(to, 0, moved);
            persist();
            paint();
          }

          function openExerciseMenu(exercise, exIndex) {
            actionSheet(exercise.exercise_name, [
              { icon: 'trendUp', label: 'Exercise progress', onClick: () => openExerciseDetail(exercise) },
              { icon: 'info', label: 'How to do it', onClick: () => openExerciseDetail(exercise, { tab: 'howto' }) },
              logTypeOf(exercise) === 'weight_reps' ? { icon: 'weight', label: 'What weight to log', onClick: () => openWeightGuide(exercise) } : null,
              exIndex > 0 ? { icon: 'arrowUp', label: 'Move up', onClick: () => moveExercise(exIndex, exIndex - 1) } : null,
              exIndex < state.exercises.length - 1
                ? { icon: 'arrowDown', label: 'Move down', onClick: () => moveExercise(exIndex, exIndex + 1) }
                : null,
              {
                icon: 'trash',
                label: 'Remove exercise',
                danger: true,
                onClick: () => {
                  state.exercises.splice(exIndex, 1);
                  persist();
                  paint();
                },
              },
            ]);
          }

          function exerciseCard(exercise, exIndex) {
            const type = logTypeOf(exercise);
            const counted = type === 'weight_reps' || type === 'reps';
            const columns = {
              weight_reps: [weightHeading(exercise), 'Reps'],
              reps: ['Reps'],
              duration: ['Time'],
              distance_duration: ['Km', 'Time'],
            }[type];
            // The note opens under the chips; one already started stays open.
            const noteBox =
              exercise.note != null
                ? h(
                  'label',
                  { class: 'portal-ex-note-row' },
                  renderIcon('notePage', { size: 22 }),
                  h('textarea', {
                    class: 'portal-ex-note',
                    rows: 1,
                    maxlength: 300,
                    placeholder: 'Add a session note',
                    'aria-label': 'Session note',
                    value: exercise.note,
                    oninput: (event) => {
                      exercise.note = event.target.value;
                      event.target.style.height = 'auto';
                      event.target.style.height = `${event.target.scrollHeight}px`;
                      persist();
                    },
                  }),
                )
                : null;
            return h(
              'div',
              { class: 'portal-ex-card' },
              h(
                'div',
                { class: 'portal-ex-head' },
                exerciseThumbButton(exercise),
                h(
                  'button',
                  { class: 'portal-ex-title', type: 'button', onclick: () => openExerciseDetail(exercise) },
                  h('span', { class: 'portal-ex-name' }, exercise.exercise_name),
                  exercise.target_reps ? h('span', { class: 'portal-ex-target' }, `Target ${exercise.target_sets} × ${exercise.target_reps}`) : null,
                ),
                h(
                  'button',
                  {
                    class: 'portal-ex-menu',
                    type: 'button',
                    title: 'Exercise options',
                    'aria-label': `${exercise.exercise_name} options`,
                    onclick: () => openExerciseMenu(exercise, exIndex),
                  },
                  renderIcon('more', { size: 22, stroke: 2.5 }),
                ),
              ),
              h(
                'div',
                { class: 'portal-ex-chips' },
                h(
                  'button',
                  { class: 'portal-ex-chip', type: 'button', title: 'Rest between sets', onclick: () => openRestPicker(exercise) },
                  renderIcon('timer', { size: 18 }),
                  h('span', {}, `Rest: ${restText(exercise.rest_seconds ?? 90)}`),
                ),
                noteBox
                  ? null
                  : h(
                    'button',
                    {
                      class: 'portal-ex-chip',
                      type: 'button',
                      onclick: () => {
                        exercise.note = '';
                        persist();
                        paint();
                        body.querySelectorAll('.portal-ex-card')[exIndex]?.querySelector('.portal-ex-note')?.focus();
                      },
                    },
                    renderIcon('edit', { size: 17 }),
                    h('span', {}, 'Note'),
                  ),
              ),
              noteBox,
              h(
                'div',
                { class: `portal-set-row portal-set-header${columns.length === 1 ? ' is-single' : ''}${counted ? ' has-rpe' : ''}` },
                h('span', {}, 'Set'),
                h('span', {}, 'Previous'),
                ...columns.map((label) => h('span', {}, label)),
                counted ? h('span', {}, 'RPE') : null,
                h('span', { class: 'portal-set-header-check' }, renderIcon('check', { size: 16, stroke: 2.4 })),
              ),
              ...exercise.sets.map((set, index) => setRow(exercise, set, index)),
              h(
                'button',
                {
                  class: 'portal-ex-add-set',
                  type: 'button',
                  onclick: () => {
                    const last = exercise.sets[exercise.sets.length - 1];
                    // A new set inherits the previous one's load: on a straight-sets
                    // day that is what it will be, and it is one fewer thing to type.
                    // Sets are removed by swiping them left or from the set
                    // number's sheet, as in Hevy.
                    exercise.sets.push({
                      set_type: 'normal',
                      weight_display: last?.weight_display ?? '',
                      weight_kg: last?.weight_kg ?? 0,
                      reps: last?.reps ?? '',
                      duration_seconds: last?.duration_seconds ?? 0,
                      distance_km: last?.distance_km ?? '',
                      completed: false,
                    });
                    persist();
                    paint();
                  },
                },
                renderIcon('plus', { size: 18, stroke: 2.2 }),
                h('span', {}, 'Add Set'),
              ),
            );
          }

          const openAddExercise = () =>
            openExercisePicker((items) => {
              for (const item of items) {
                state.exercises.push({
                  exercise_name: item.name,
                  muscle_group: item.muscle_group,
                  ...demoFields(item),
                  target_sets: 3,
                  target_reps: '',
                  // A run or a row is usually one block, with nothing to rest for.
                  rest_seconds: logTypeOf(item) === 'distance_duration' ? 0 : 90,
                  previous: item.previous ?? null,
                  last_session: item.last_session ?? null,
                  logged_weights: item.logged_weights ?? null,
                  sets: [{ set_type: 'normal', weight_display: '', weight_kg: 0, reps: '', completed: false }],
                });
              }
              persist();
              paint();
            });

          async function finish() {
            const sets = state.exercises.flatMap((exercise) => {
              const type = logTypeOf(exercise);
              // Only the fields this exercise logs are sent, so a plank row can never
              // carry a stray weight into the volume or a PR.
              const lifts = type === 'weight_reps';
              const counts = lifts || type === 'reps';
              const timed = type === 'duration' || type === 'distance_duration';
              return (
                exercise.sets
                  .map((set) => ({
                    set,
                    weight_kg: lifts ? Number(set.weight_kg) || 0 : 0,
                    reps: counts ? Number(set.reps) || 0 : 0,
                    // A stopwatch still running at Finish counts up to now.
                    duration_seconds: timed ? elapsedOf(set) : 0,
                    distance_km: type === 'distance_duration' ? Number(set.distance_km) || 0 : 0,
                  }))
                  // Untouched rows are dropped: a member who added three sets and did
                  // two should not have a 0 kg × 0 set in their history.
                  .filter((row) => row.set.completed || row.reps > 0 || row.duration_seconds > 0 || row.distance_km > 0)
                  .map(({ set, ...values }, index) => ({
                    // The exercise's note rides on its first set (sets carry notes).
                    notes: index === 0 && exercise.note?.trim() ? exercise.note.trim().slice(0, 300) : undefined,
                    exercise_name: exercise.exercise_name,
                    muscle_group: exercise.muscle_group,
                    set_number: index + 1,
                    set_type: set.set_type,
                    ...values,
                    // The effort tap, as RPE; it feeds the next session's suggestion
                    // and the calorie estimate.
                    rpe: set.completed && set.rpe != null ? Number(set.rpe) : null,
                    completed: Boolean(set.completed),
                  }))
              );
            });

            if (!sets.length) {
              toast('Tick at least one set before finishing', 'error');
              return;
            }

            // A session from before sessions had ids gets one now, kept on it so a
            // second tap of Finish is the same workout.
            if (!state.client_id) {
              state.client_id = newWorkoutClientId();
              persist();
            }
            const payload = {
              client_id: state.client_id,
              workout_name: state.workout_name,
              plan_id: state.plan_id ?? undefined,
              day_id: state.day_id ?? undefined,
              // A paused clock stops at the pause; a session left running past a
              // day is capped rather than rejected by the server.
              duration_seconds: Math.min(MAX_SESSION_SECONDS, Math.round(sessionSeconds(state))),
              // When it was finished, which is not when it arrives if the gym
              // floor has no signal: history files it under this day.
              ended_at: new Date().toISOString(),
              sets,
            };

            // Into the phone's queue before anything else, so from here on no
            // dropped signal or closed app can lose it (workoutOutbox.js). A phone
            // that will not store it sends it the old way, keeping the session
            // until the server has it.
            let res = null;
            if (queueWorkout(payload)) {
              teardown();
              activeSession.clear();
              const stillQueued = () => queuedWorkouts().find((entry) => entry.client_id === payload.client_id);
              // Twice at most: a background send already under way when this was
              // queued finishes without it, so it gets its own second pass.
              finishing = true;
              try {
                for (let pass = 0; pass < 2 && !res && stillQueued() && !stillQueued().error; pass += 1) {
                  const { sent } = await syncQueuedWorkouts().catch(() => ({ sent: new Map() }));
                  res = sent.get(payload.client_id) ?? null;
                  if (!res && navigator.onLine === false) break;
                }
              } finally {
                finishing = false;
              }
              // Refused outright — not a signal problem. It stays queued and is
              // retried, but the member hears why now.
              const refused = !res && stillQueued()?.error;
              if (refused) toast(`Saved on this phone, but not synced: ${refused}`, 'error');
            } else {
              try {
                res = await api.portal.saveWorkoutLog(payload);
              } catch (err) {
                throw isRetryable(err) ? new Error("You're offline and this phone's storage is full — reconnect to finish") : err;
              }
              teardown();
              activeSession.clear();
            }

            reportWorkoutEnded();
            // A rank-up gets its own moment first (with its own sound), then the
            // summary. A workout still queued on the phone has no ranks yet.
            if (res?.ranks?.celebrate) {
              celebrateRankUp(res.ranks).then(() => openSummary(res));
            } else {
              sound.playWorkoutComplete(Boolean(res?.prs?.length));
              openSummary(res ?? offlineSummary(payload));
            }
            await onFinish();
          }

          /** What the summary shows for a workout still queued on the phone: the
           * totals the server would work out (src/fitness.js summariseSets), and no
           * PRs or calories — those are decided by the server once it syncs. */
          function offlineSummary(payload) {
            const done = payload.sets.filter((set) => set.completed);
            return {
              offline: true,
              prs: [],
              log: {
                total_volume_kg: Math.round(done.reduce((sum, set) => sum + set.weight_kg * set.reps, 0) * 100) / 100,
                total_sets: done.length,
                total_reps: done.reduce((sum, set) => sum + set.reps, 0),
                duration_seconds: payload.duration_seconds,
                calories_burned: null,
              },
            };
          }

          function openSummary(res) {
            const stat = (tone, icon, value, label) =>
              h(
                'div',
                { class: 'portal-summary-stat', 'data-tone': tone },
                h('span', { class: 'portal-summary-stat-icon' }, artIcon(icon, { size: 32 })),
                h('div', {}, h('strong', {}, value), h('span', {}, label)),
              );
            openModal({
              title: 'Workout complete',
              className: 'portal-summary-modal',
              body: h(
                'div',
                { class: 'portal-summary' },
                h(
                  'div',
                  { class: 'portal-summary-hero' },
                  summaryConfetti(),
                  h('div', { class: 'portal-summary-burst' }, res.prs.length ? '🏆' : '💪'),
                ),
                h(
                  'h3',
                  {},
                  res.offline
                    ? 'Saved on this phone'
                    : res.prs.length
                      ? `${res.prs.length} new personal record${res.prs.length === 1 ? '' : 's'}!`
                      : 'Session logged',
                ),
                h(
                  'p',
                  { class: 'portal-summary-sub' },
                  res.offline
                    ? 'No connection right now. It goes to your history by itself once you’re back online.'
                    : res.prs.length
                      ? 'You beat your best. Great job!'
                      : 'Great job! You’ve completed your workout.',
                ),
                h(
                  'div',
                  { class: 'portal-summary-grid' },
                  stat('violet', 'weight', weightLabel(res.log.total_volume_kg), 'volume'),
                  stat('blue', 'layers', String(res.log.total_sets), 'sets'),
                  stat('red', 'refreshCw', String(res.log.total_reps), 'reps'),
                  stat('green', 'clock', minutesLabel(res.log.duration_seconds), 'duration'),
                ),
                res.log.calories_burned
                  ? h(
                    'div',
                    { class: 'portal-summary-kcal' },
                    summaryTicks(),
                    h(
                      'div',
                      { class: 'portal-summary-kcal-text' },
                      h(
                        'strong',
                        {},
                        h('span', { class: 'portal-summary-kcal-icon' }, artIcon('flame', { size: 34 })),
                        `~${res.log.calories_burned} kcal burned`,
                      ),
                      h('span', {}, 'counted on your Diet tab'),
                    ),
                    summaryTicks(),
                  )
                  : null,
                rankProgressBlock(res.ranks),
                res.prs.length
                  ? h(
                    'div',
                    { class: 'portal-summary-prs' },
                    ...res.prs.map((pr) =>
                      h(
                        'div',
                        { class: 'portal-pr-line' },
                        renderIcon('trophy', { size: 14 }),
                        h('strong', {}, pr.exercise_name),
                        h('span', {}, `${weightLabel(pr.weight_kg)} × ${pr.reps}`),
                        h(
                          'span',
                          { class: 'portal-pr-delta' },
                          pr.previous_est_1rm_kg
                            ? `+${Math.round((pr.est_1rm_kg - pr.previous_est_1rm_kg) * 10) / 10} kg 1RM`
                            : 'first record',
                        ),
                      ),
                    ),
                  )
                  : null,
              ),
              // Pinned under the scrolling stats, so Done stays in reach however
              // many PRs the session set.
              footer: [
                // The share cards are drawn from the stored log, which a queued
                // workout does not have yet.
                res.offline
                  ? null
                  : h(
                  'button',
                  {
                    class: 'btn block portal-summary-share',
                    type: 'button',
                    onclick: async () => {
                      try {
                        shareWorkoutLog(await api.portal.workoutLog(res.log.id));
                      } catch {
                        toast('Could not open the share cards', 'error');
                      }
                    },
                  },
                  renderIcon('upload', { size: 18, stroke: 2.2 }),
                  'Share workout',
                ),
                h(
                  'button',
                  { class: 'btn primary block portal-summary-done', type: 'button', onclick: closeModal },
                  'Done',
                  renderIcon('arrowRight', { size: 20, stroke: 2.2 }),
                ),
              ],
            });
          }

          const metaNode = h('div', { class: 'portal-session-totals' });
          const durationNode = h('strong', { class: 'portal-session-duration' });
          function paintMeta() {
            const t = totals();
            // The muscles this session works most, as the body-map thumbnails Hevy
            // keeps at the end of the strip.
            const weightOf = new Map();
            for (const ex of state.exercises) {
              const done = ex.sets.filter((s) => s.completed).length || 0.1;
              weightOf.set(ex.muscle_group, (weightOf.get(ex.muscle_group) ?? 0) + done);
            }
            const top = [...weightOf.entries()]
              .sort((a, b) => b[1] - a[1])
              .map(([key]) => muscleArtUrl(key))
              .filter(Boolean)
              .slice(0, 2);
            const stat = (label, value) => h('div', { class: 'portal-session-stat' }, h('span', {}, label), value);
            clear(metaNode).append(
              h(
                'button',
                {
                  class: `portal-session-stat is-duration${state.paused_at ? ' is-paused' : ''}`,
                  type: 'button',
                  title: 'Edit duration',
                  onclick: openDurationSheet,
                },
                h('span', {}, state.paused_at ? 'Paused' : 'Duration'),
                durationNode,
              ),
              stat('Volume', h('strong', {}, weightLabel(Math.round(t.volume * 10) / 10))),
              stat('Sets', h('strong', {}, String(t.sets))),
              top.length ? h('div', { class: 'portal-session-body' }, ...top.map((src) => h('img', { src, alt: '', decoding: 'async' }))) : null,
            );
            paintDuration();
            paintProgress();
          }
          /** "58s", "12min 5s", "1h 4min" — the strip's duration, as Hevy writes it. */
          function paintDuration() {
            const total = Math.max(0, Math.floor(sessionSeconds(state)));
            const hours = Math.floor(total / 3600);
            const mins = Math.floor((total % 3600) / 60);
            const secs = total % 60;
            durationNode.textContent = hours ? `${hours}h ${mins}min` : mins ? `${mins}min ${secs}s` : `${secs}s`;
            // The bar's copy keeps the seconds, as Hevy's scrolled header does.
            barClock.textContent = hours ? `${hours}h ${mins}min ${secs}s` : mins ? `${mins}min ${secs}s` : `${secs}s`;
            barClock.classList.toggle('is-paused', Boolean(state.paused_at));
          }

          // The bar's title: "Log Workout" at the top, the running clock once the
          // stats strip has scrolled under the bar.
          const barClock = h('span', { class: 'portal-session-title-clock' });
          const barTitle = h(
            'button',
            { class: 'portal-session-title', type: 'button', title: 'Edit duration', onclick: openDurationSheet },
            h('span', { class: 'portal-session-title-text' }, 'Log Workout'),
            barClock,
          );
          // How far through the planned sets the member is, as a line under the bar.
          const progressFill = h('i');
          const paintProgress = () => {
            const sets = state.exercises.flatMap((ex) => ex.sets);
            const done = sets.filter((s) => s.completed).length;
            progressFill.style.width = `${sets.length ? (done / sets.length) * 100 : 0}%`;
          };
          // metaNode is built once and re-appended on every paint, so one observer
          // follows it for the life of the logger. The negative top margin is the
          // bar's height: the strip counts as gone once it is behind the bar.
          if ('IntersectionObserver' in window) {
            const stripObserver = new IntersectionObserver(
              ([entry]) => barTitle.classList.toggle('is-scrolled', !entry.isIntersecting),
              { rootMargin: '-100px 0px 0px 0px', threshold: 0 },
            );
            stripObserver.observe(metaNode);
            registerCleanup(() => stripObserver.disconnect());
          }

          const finishBtn = h('button', { class: 'portal-session-btn is-finish', type: 'button' }, 'Finish');
          finishBtn.addEventListener('click', async () => {
            finishBtn.disabled = true;
            try {
              await finish();
            } catch (err) {
              toast(err.message || 'Could not save this workout', 'error');
              finishBtn.disabled = false;
            }
          });

          const confirmDiscard = () =>
            confirmDialog({
              title: 'Discard this workout?',
              message: 'Everything logged in this session is thrown away. This cannot be undone.',
              confirmLabel: 'Discard',
              danger: true,
              onConfirm: async () => {
                teardown();
                activeSession.clear();
                reportWorkoutEnded();
                await onDiscard();
              },
            });

          /** Pauses the session clock, or resumes it with the break banked so it
           * never counts towards the duration. */
          function togglePause() {
            const now = Date.now();
            if (state.paused_at) {
              state.paused_ms = (state.paused_ms || 0) + Math.max(0, now - state.paused_at);
              state.paused_at = null;
            } else {
              state.paused_at = now;
            }
            persist();
            paint();
            paintClock();
          }

          /**
           * Hevy's Duration sheet: the session's length and start, both editable
           * before Finish — for a member who started the clock late, or forgot to
           * stop it — and a pause for a break that shouldn't count.
           */
          function openDurationSheet() {
            const end = () => state.paused_at ?? Date.now();
            // Edits move the start, so the server's keep-alive nudge sees the same
            // session length the member does.
            const commit = () => {
              persist();
              reportWorkoutStarted(state);
              paintClock();
              refresh();
            };

            const durationText = h('span', {});

            const wheel = minuteWheel({
              onPick: (minutes) => {
                // The start moves back from now (or from the pause) by the new
                // length plus any break already banked.
                state.started_at = end() - minutes * 60_000 - (state.paused_ms || 0);
                commit();
              },
            });
            const editor = h('div', { class: 'portal-duration-editor' }, wheel.node);

            const durationBtn = h(
              'button',
              {
                class: 'portal-duration-value',
                type: 'button',
                'aria-label': 'Edit duration',
                onclick: () => {
                  if (editor.classList.toggle('is-open')) wheel.show(Math.floor(sessionSeconds(state) / 60));
                },
              },
              durationText,
            );

            // The start reads as text; the native picker sits invisibly on top of
            // it, so a tap opens the phone's own date-and-time wheel.
            const startText = h('span', {});
            const startInput = h('input', {
              class: 'portal-duration-start-input',
              type: 'datetime-local',
              'aria-label': 'Start time',
              onclick: () => {
                try {
                  startInput.showPicker?.();
                } catch {
                  // Already open, or a browser that opens it on its own.
                }
              },
              onchange: () => {
                const picked = new Date(startInput.value).getTime();
                if (!Number.isFinite(picked)) return refresh();
                if (picked > end()) {
                  toast('The start time can’t be in the future', 'error');
                  return refresh();
                }
                state.started_at = picked;
                // A break can't be longer than the session it sits in.
                state.paused_ms = Math.min(state.paused_ms || 0, end() - picked);
                commit();
              },
            });

            const startLabel = h('label', { class: 'portal-duration-value portal-duration-start' }, startText);

            const pauseBtn = h('button', {
              class: 'btn primary block portal-duration-pause',
              type: 'button',
              onclick: () => {
                togglePause();
                refresh();
              },
            });

            const note = h('p', { class: 'portal-duration-note' });

            function refresh() {
              note.textContent = state.paused_at ? 'Paused — the clock is stopped until you resume.' : '';
              durationText.textContent = longDurationLabel(sessionSeconds(state));
              startText.textContent = new Date(state.started_at).toLocaleString(undefined, {
                day: 'numeric',
                month: 'short',
                year: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              });
              // Not while the picker is open: a rewrite under it would reset the wheel.
              if (document.activeElement !== startInput) {
                startInput.value = localDateTimeValue(state.started_at);
                startInput.max = localDateTimeValue(end());
              }
              clear(pauseBtn).append(
                renderIcon(state.paused_at ? 'play' : 'pause', { size: 16, stroke: 2.4 }),
                h('span', {}, state.paused_at ? 'Resume Workout Timer' : 'Pause Workout Timer'),
              );
            }

            const tick = setInterval(() => {
              if (!pauseBtn.isConnected) return clearInterval(tick);
              durationText.textContent = longDurationLabel(sessionSeconds(state));
            }, 1000);

            refresh();
            openModal({
              title: 'Duration',
              className: 'portal-action-modal portal-duration-modal',
              onClose: () => clearInterval(tick),
              body: h(
                'div',
                { class: 'portal-duration-sheet' },
                h('div', { class: 'portal-duration-row' }, h('span', {}, 'Duration'), durationBtn),
                editor,
                h(
                  'div',
                  { class: 'portal-duration-row' },
                  h('span', {}, 'Start time'),
                  startLabel,
                ),
                note,
                pauseBtn,
              ),
            });
            // Only now, so openModal's autofocus can't land on the picker: left
            // focused, refresh() would stop keeping it in step with the wheel.
            startLabel.append(startInput);
          }

          function openSessionMenu() {
            const other = weightUnit.get() === 'kg' ? 'lb' : 'kg';
            actionSheet('Workout options', [
              { icon: 'timer', label: 'Edit duration', onClick: openDurationSheet },
              {
                icon: state.paused_at ? 'play' : 'pause',
                label: state.paused_at ? 'Resume workout timer' : 'Pause workout timer',
                onClick: togglePause,
              },
              {
                icon: 'weight',
                label: `Show weights in ${other}`,
                onClick: () => {
                  weightUnit.set(other);
                  // The typed boxes hold display units, so they are re-derived from
                  // the kilograms underneath rather than relabelled.
                  for (const set of state.exercises.flatMap((ex) => ex.sets)) {
                    if (set.weight_display !== '' && set.weight_display != null) {
                      set.weight_display = String(toDisplayWeight(Number(set.weight_kg) || 0));
                    }
                  }
                  persist();
                  paint();
                },
              },
              sound.getSoundEnabled()
                ? { icon: 'volumeX', label: 'Mute sounds', onClick: () => sound.setSoundEnabled(false) }
                : { icon: 'volume', label: 'Unmute sounds', onClick: () => sound.setSoundEnabled(true) },
              { icon: 'trash', label: 'Discard workout', danger: true, onClick: confirmDiscard },
            ]);
          }

          /** Hevy's clock button: start a rest of a chosen length, or end the one running. */
          function openRestPicker() {
            actionSheet('Rest timer', [
              ...REST_CHOICES.filter((s) => s > 0).map((s) => ({ icon: 'timer', label: restLabel(s), onClick: () => rest.start(s) })),
              { icon: 'close', label: 'Stop rest timer', onClick: () => rest.stop() },
            ]);
          }

          function paint() {
            runningHolds = [];
            openSetSwipe = null;
            clear(body).append(
              // Hevy's layout: only the bar pins; the stats strip scrolls away, and
              // once it has the bar's title turns into the running clock.
              h(
                'div',
                { class: 'portal-session-head' },
                h(
                  'div',
                  { class: 'portal-session-bar' },
                  h(
                    'button',
                    {
                      class: 'portal-session-min',
                      type: 'button',
                      title: 'Minimise workout',
                      'aria-label': 'Minimise workout',
                      onclick: minimizeWorkout,
                    },
                    renderIcon('chevronDown', { size: 26, stroke: 2.2 }),
                  ),
                  barTitle,
                  h(
                    'button',
                    { class: 'portal-session-icon', type: 'button', title: 'Rest timer', 'aria-label': 'Rest timer', onclick: openRestPicker },
                    renderIcon('timer', { size: 24, stroke: 2 }),
                  ),
                  h(
                    'button',
                    { class: 'portal-session-icon', type: 'button', title: 'Workout options', 'aria-label': 'Workout options', onclick: openSessionMenu },
                    renderIcon('more', { size: 22, stroke: 2.6 }),
                  ),
                  finishBtn,
                ),
                h('div', { class: 'portal-session-progress' }, progressFill),
              ),
              // Like Hevy, the logger never shows the workout's name: it is the
              // plan day's name (or the default) and is saved with the log at Finish.
              metaNode,
              ...state.exercises.map(exerciseCard),
              h(
                'button',
                { class: 'portal-add-ex', type: 'button', onclick: openAddExercise },
                renderIcon('plus', { size: 20, stroke: 2.2 }),
                h('span', {}, 'Add Exercise'),
              ),
              // At the machine already: its sticker adds what is done on it.
              hasMachines()
                ? h(
                  'button',
                  { class: 'portal-add-ex is-scan', type: 'button', onclick: scanMachine },
                  renderIcon('scan', { size: 20, stroke: 2.2 }),
                  h('span', {}, 'Scan Machine'),
                )
                : null,
              h('button', { class: 'portal-session-discard', type: 'button', onclick: confirmDiscard }, 'Discard Workout'),
              rest.node,
            );
            paintMeta();
            // A note box sized to what it already holds.
            for (const box of body.querySelectorAll('.portal-ex-note')) box.style.height = `${box.scrollHeight}px`;
            keypad.refresh();
          }

          const paintClock = () => {
            clockNode.textContent = clockFrom(sessionSeconds(state));
            paintDuration();
            for (const { set, node } of runningHolds) node.value = durationLabel(elapsedOf(set));
          };
          paintClock();
          clockInterval = setInterval(paintClock, 1000);

          paint();
          coachStatus().then((s) => {
            coachOn = Boolean(s.enabled);
          });
          // The on-screen countdown takes over from the shell's alarm.
          restAlarm.disarm();
          rest.resume();
          // The coach button is a sibling of the body for the same reason as the
          // Diet tab's +: the body's entry animation would pin it to the body. It
          // also stays out of paint(), so a repaint never rebuilds it.
          return h('div', { class: 'portal-session-wrap' }, body, keypad.node, coachFab('workout', () => askCoach()));
        }

        /* ---------------------------------------------------- Member-built plans */

        const REST_CHOICES = [0, 30, 45, 60, 90, 120, 150, 180, 240, 300];
        const restLabel = (seconds) =>
          seconds === 0 ? 'Off' : seconds < 60 ? `${seconds}s` : seconds % 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds / 60} min`;
        const daysLabel = (count) => `${count} day${count === 1 ? '' : 's'}`;

        /** An exercise as the plan editor holds it: the fields the server stores,
         * plus the demo fields so the thumbnails still show. Takes a plan row
         * (exercise_name) or a picker row (name). */
        const editableExercise = (exercise) => ({
          exercise_name: exercise.exercise_name ?? exercise.name,
          muscle_group: exercise.muscle_group,
          target_sets: exercise.target_sets ?? 3,
          target_reps: exercise.target_reps ?? '8-12',
          // Not edited here, but kept: a trainer's or the AI's effort target should
          // survive the member tweaking the plan.
          target_rpe: exercise.target_rpe ?? null,
          rest_seconds: exercise.rest_seconds ?? 90,
          notes: exercise.notes ?? null,
          ...demoFields(exercise),
        });

        /**
         * Hevy's "Create routine", stretched to a week: a named plan of up to seven
         * days, each a list of exercises with target sets, reps and rest. Takes over
         * the tab body the way the live logger does — a builder this size is a
         * screen, not a sheet — and hands back to the Workout tab on save or cancel.
         * `plan` is a full tree to edit, or null for a new one; a new plan's
         * `activate` sets where its "Train with this plan now" switch starts.
         * `unsaved` is for a plan handed in already changed (a workout saved as a
         * routine): Cancel then asks first even before the member touches it.
         * `showDay` scrolls that day into view once the editor is up.
         */
        function openPlanEditor(plan = null, { unsaved = false, showDay = null, restored = null } = {}) {
          stopTicking();
          // A screen it is opened from (a workout's detail) is left behind for good.
          dropScreen();
          const isNew = !plan?.id;
          // `restored` is a draft from planDraftStore, already in editor shape.
          const draft = restored ?? {
            name: plan?.name ?? '',
            description: plan?.description ?? '',
            days: plan?.days?.length
              ? plan.days.map((day) => ({ day_name: day.day_name, notes: day.notes ?? null, exercises: day.exercises.map(editableExercise) }))
              : [{ day_name: 'Day 1', notes: null, exercises: [] }],
            activate: plan?.activate ?? true,
          };
          const pristine = unsaved || restored ? null : JSON.stringify(draft);
          const body = h('div', { class: 'portal-tab-body portal-pe' });

          /** Mirrors the draft to the phone after every change, so leaving the
           * tab or closing the app keeps it. An untouched plan stores nothing. */
          let persistTimer = null;
          let finished = false;
          // Only ever clear a draft this editor wrote (or was opened on).
          let ownsStored = Boolean(restored);
          const persistNow = () => {
            clearTimeout(persistTimer);
            persistTimer = null;
            if (finished) return;
            if (JSON.stringify(draft) === pristine) {
              if (ownsStored) planDraftStore.clear();
              ownsStored = false;
            } else {
              planDraftStore.write(plan?.id, draft);
              ownsStored = true;
            }
          };
          const persist = () => {
            if (!persistTimer) persistTimer = setTimeout(persistNow, 300);
          };
          // The app can be killed straight from the background: write on the way out.
          const flushOnHide = () => {
            if (document.visibilityState === 'hidden') persistNow();
          };
          document.addEventListener('visibilitychange', flushOnHide);
          window.addEventListener('pagehide', persistNow);
          registerCleanup(() => {
            persistNow();
            document.removeEventListener('visibilitychange', flushOnHide);
            window.removeEventListener('pagehide', persistNow);
          });

          const leave = () => {
            finished = true;
            clearTimeout(persistTimer);
            if (ownsStored) planDraftStore.clear();
            return switchTab('workout');
          };

          const cancel = () => {
            if (JSON.stringify(draft) === pristine) return leave();
            return confirmDialog({
              title: 'Discard changes?',
              message: isNew ? 'This plan has not been saved.' : 'Your edits to this plan will be lost.',
              confirmLabel: 'Discard',
              danger: true,
              onConfirm: leave,
            });
          };

          /** The client-side half of the server's checks, so the common slips get a
           * message that names the day instead of a generic 400. */
          function problemWithDraft() {
            if (draft.name.trim().length < 2) return 'Give your plan a name';
            for (const [index, day] of draft.days.entries()) {
              if (!day.day_name.trim()) return `Give day ${index + 1} a name`;
              if (!day.exercises.length) return `Add at least one exercise to ${day.day_name.trim()}`;
            }
            return null;
          }

          const saveBtn = h('button', { class: 'portal-session-btn is-finish', type: 'button' }, 'Save');
          saveBtn.addEventListener('click', async () => {
            const problem = problemWithDraft();
            if (problem) {
              toast(problem, 'error');
              return;
            }
            const payload = routinePayload(draft);
            saveBtn.disabled = true;
            try {
              if (isNew) {
                const saved = await api.portal.createRoutine({ ...payload, activate: draft.activate });
                toast(saved.active ? `Saved — you're now training with ${saved.name}` : 'Plan saved');
              } else {
                await api.portal.updateRoutine(plan.id, payload);
                toast('Plan updated');
              }
              await leave();
            } catch (err) {
              toast(err.message || 'Could not save this plan', 'error');
              saveBtn.disabled = false;
            }
          });

          const move = (list, from, to) => {
            if (to < 0 || to >= list.length) return;
            list.splice(to, 0, list.splice(from, 1)[0]);
            paint();
          };

          /** The AI coach on this plan — the same Ask Coach sheet as the Workout
           * and Diet tabs, on its 'plan' screen: rate it, find what is missing, add
           * the exercises it suggests. Opened from the floating coach button. The
           * chat starts fresh for each plan opened, then lasts while it is edited. */
          resetCoachThread('plan');
          const openCoach = () =>
            openCoachSheet({
              screen: 'plan',
              // What "@" lists: the exercises on each day of this plan.
              getExercises: async () =>
                draft.days
                  .map((day, index) => ({
                    label: day.day_name.trim() || `Day ${index + 1}`,
                    items: day.exercises.map((e) => ({ name: e.exercise_name, muscle_group: e.muscle_group })),
                  }))
                  .filter((group) => group.items.length),
              plan: {
                getPlan: () => ({ name: draft.name, days: draft.days }),
                onAdd: (suggestion, dayIndex, newDayName) => {
                  // One past the last day: the coach's new day ("Legs"), added for it.
                  if (dayIndex === draft.days.length && draft.days.length < 7) {
                    draft.days.push({ day_name: newDayName, notes: null, exercises: [] });
                  }
                  draft.days[dayIndex]?.exercises.push(editableExercise(suggestion));
                  paint();
                },
                onReplace: (suggestion, dayIndex, replaces) => {
                  const list = draft.days[dayIndex]?.exercises ?? [];
                  const at = list.findIndex((e) => e.exercise_name.trim().toLowerCase() === replaces.trim().toLowerCase());
                  if (at === -1) return false;
                  list[at] = editableExercise(suggestion);
                  paint();
                  return true;
                },
              },
            });
          function openDayMenu(dayIndex) {
            const day = draft.days[dayIndex];
            const removeDay = () => {
              draft.days.splice(dayIndex, 1);
              paint();
            };
            actionSheet(day.day_name.trim() || `Day ${dayIndex + 1}`, [
              { icon: 'arrowUp', label: 'Move day up', disabled: dayIndex === 0, onClick: () => move(draft.days, dayIndex, dayIndex - 1) },
              { icon: 'arrowDown', label: 'Move day down', disabled: dayIndex === draft.days.length - 1, onClick: () => move(draft.days, dayIndex, dayIndex + 1) },
              {
                icon: 'copy',
                label: 'Duplicate day',
                disabled: draft.days.length >= 7,
                onClick: () => {
                  draft.days.splice(dayIndex + 1, 0, {
                    ...day,
                    day_name: `${day.day_name.trim()} (copy)`.slice(0, 120),
                    exercises: day.exercises.map((e) => ({ ...e })),
                  });
                  paint();
                },
              },
              {
                icon: 'trash',
                label: 'Delete day',
                danger: true,
                disabled: draft.days.length === 1,
                onClick: () =>
                  day.exercises.length
                    ? confirmDialog({
                      title: 'Delete this day?',
                      message: `${day.day_name.trim() || 'This day'} and its ${day.exercises.length} exercise${day.exercises.length === 1 ? '' : 's'} are removed from the plan.`,
                      confirmLabel: 'Delete',
                      danger: true,
                      onConfirm: removeDay,
                    })
                    : removeDay(),
              },
            ]);
          }

          function openExerciseMenu(day, exIndex) {
            actionSheet(day.exercises[exIndex].exercise_name, [
              { icon: 'arrowUp', label: 'Move up', disabled: exIndex === 0, onClick: () => move(day.exercises, exIndex, exIndex - 1) },
              { icon: 'arrowDown', label: 'Move down', disabled: exIndex === day.exercises.length - 1, onClick: () => move(day.exercises, exIndex, exIndex + 1) },
              {
                icon: 'trash',
                label: 'Remove exercise',
                danger: true,
                onClick: () => {
                  day.exercises.splice(exIndex, 1);
                  paint();
                },
              },
            ]);
          }

          /** Sets, reps and rest under one exercise. Edited in place — the draft
           * changes but nothing repaints, so typing never loses focus. */
          function targetFields(exercise) {
            const setsValue = h('strong', { class: 'portal-pe-sets-value' }, String(exercise.target_sets));
            const step = (delta) => {
              exercise.target_sets = Math.min(20, Math.max(1, exercise.target_sets + delta));
              setsValue.textContent = String(exercise.target_sets);
            };
            const rests = REST_CHOICES.includes(exercise.rest_seconds) ? REST_CHOICES : [...REST_CHOICES, exercise.rest_seconds].sort((a, b) => a - b);
            const field = (label, control) => h('label', { class: 'portal-pe-field' }, h('span', {}, label), control);

            return h(
              'div',
              { class: 'portal-pe-targets' },
              field(
                'Sets',
                h(
                  'div',
                  { class: 'portal-pe-stepper' },
                  h('button', { type: 'button', 'aria-label': 'One set fewer', onclick: () => step(-1) }, '−'),
                  setsValue,
                  h('button', { type: 'button', 'aria-label': 'One set more', onclick: () => step(1) }, '+'),
                ),
              ),
              field(
                'Reps',
                h('input', {
                  class: 'portal-pe-input',
                  type: 'text',
                  inputmode: 'text',
                  maxlength: 30,
                  placeholder: '8-12',
                  value: exercise.target_reps,
                  oninput: (event) => {
                    exercise.target_reps = event.target.value;
                  },
                }),
              ),
              field(
                'Rest',
                h(
                  'select',
                  {
                    class: 'portal-pe-input',
                    onchange: (event) => {
                      exercise.rest_seconds = Number(event.target.value);
                    },
                  },
                  ...rests.map((seconds) =>
                    h('option', { value: String(seconds), selected: seconds === exercise.rest_seconds }, restLabel(seconds)),
                  ),
                ),
              ),
            );
          }

          function exerciseRow(day, exercise, exIndex) {
            return h(
              'div',
              { class: 'portal-pe-ex' },
              h(
                'div',
                { class: 'portal-pe-ex-head' },
                exerciseThumbButton(exercise),
                h(
                  'div',
                  { class: 'portal-pe-ex-title' },
                  h('div', { class: 'portal-ex-name' }, exercise.exercise_name),
                  h('span', { class: 'portal-muscle-badge', 'data-m': exercise.muscle_group }, muscleLabel(exercise.muscle_group)),
                ),
                h(
                  'button',
                  { class: 'portal-ex-menu', type: 'button', 'aria-label': `${exercise.exercise_name} options`, onclick: () => openExerciseMenu(day, exIndex) },
                  renderIcon('more', { size: 20 }),
                ),
              ),
              targetFields(exercise),
            );
          }

          function dayCard(day, dayIndex) {
            return h(
              'section',
              { class: 'portal-pe-day' },
              h(
                'div',
                { class: 'portal-pe-day-head' },
                h('span', { class: 'portal-pe-day-num' }, String(dayIndex + 1)),
                h('input', {
                  class: 'portal-pe-day-name',
                  type: 'text',
                  maxlength: 120,
                  placeholder: 'Day name, e.g. Push',
                  'aria-label': `Day ${dayIndex + 1} name`,
                  value: day.day_name,
                  oninput: (event) => {
                    day.day_name = event.target.value;
                  },
                }),
                h(
                  'button',
                  { class: 'portal-ex-menu', type: 'button', 'aria-label': 'Day options', onclick: () => openDayMenu(dayIndex) },
                  renderIcon('more', { size: 20 }),
                ),
              ),
              ...(day.exercises.length
                ? day.exercises.map((exercise, exIndex) => exerciseRow(day, exercise, exIndex))
                : [h('p', { class: 'portal-pe-empty' }, 'No exercises yet — add the ones you want to train on this day.')]),
              h(
                'button',
                {
                  class: 'portal-add-ex',
                  type: 'button',
                  onclick: () =>
                    openExercisePicker(
                      (items) => {
                        day.exercises.push(...items.map(editableExercise));
                        paint();
                      },
                      { title: `Add to ${day.day_name.trim() || `day ${dayIndex + 1}`}` },
                    ),
                },
                renderIcon('plus', { size: 20, stroke: 2.2 }),
                h('span', {}, 'Add exercises'),
              ),
            );
          }

          function paint() {
            persist();
            append(clear(body), [
              h(
                'div',
                { class: 'portal-session-bar portal-pe-bar pin-top' },
                h(
                  'div',
                  { class: 'portal-session-row' },
                  h('button', { class: 'portal-session-btn is-discard', type: 'button', onclick: cancel }, 'Cancel'),
                  h('strong', { class: 'portal-pe-title' }, isNew ? 'New plan' : 'Edit plan'),
                  saveBtn,
                ),
              ),
              h(
                'div',
                { class: 'portal-pe-head' },
                h('input', {
                  class: 'portal-input portal-pe-name',
                  type: 'text',
                  maxlength: 100,
                  placeholder: 'Plan name, e.g. My Push Pull Legs',
                  'aria-label': 'Plan name',
                  value: draft.name,
                  oninput: (event) => {
                    draft.name = event.target.value;
                  },
                }),
                h(
                  'textarea',
                  {
                    class: 'portal-input portal-pe-notes',
                    rows: 2,
                    maxlength: 1000,
                    placeholder: 'Notes (optional)',
                    'aria-label': 'Plan notes',
                    oninput: (event) => {
                      draft.description = event.target.value;
                    },
                  },
                  draft.description,
                ),
              ),
              ...draft.days.map(dayCard),
              draft.days.length < 7
                ? h(
                  'button',
                  {
                    class: 'btn ghost block portal-pe-add-day',
                    type: 'button',
                    onclick: () => {
                      draft.days.push({ day_name: `Day ${draft.days.length + 1}`, notes: null, exercises: [] });
                      paint();
                      body.querySelectorAll('.portal-pe-day-name')[draft.days.length - 1]?.select();
                    },
                  },
                  renderIcon('plus', { size: 16 }),
                  ' Add day',
                )
                : h('p', { class: 'portal-pe-empty' }, 'A plan holds up to seven days.'),
              isNew
                ? h(
                  'div',
                  { class: 'portal-pe-toggle' },
                  h(
                    'div',
                    {},
                    h('strong', {}, 'Train with this plan now'),
                    h('small', {}, "Your trainer's plan stays — you can switch back any time."),
                  ),
                  settingsSwitch(draft.activate, 'Train with this plan now', () => {
                    draft.activate = !draft.activate;
                    paint();
                  }),
                )
                : null,
              isNew
                ? null
                : h(
                  'button',
                  {
                    class: 'btn danger block',
                    type: 'button',
                    onclick: () =>
                      confirmDialog({
                        title: 'Delete this plan?',
                        message: 'The plan is removed. Workouts you logged with it stay in your history.',
                        confirmLabel: 'Delete',
                        danger: true,
                        onConfirm: async () => {
                          await api.portal.deleteRoutine(plan.id);
                          toast('Plan deleted');
                          await leave();
                        },
                      }),
                  },
                  'Delete plan',
                ),
            ]);
          }

          // Typing and the sets stepper change the draft in place without a
          // repaint, so their events are what schedule the save.
          for (const type of ['input', 'change', 'click']) body.addEventListener(type, persist);
          paint();
          // The coach button beside the body, not in it, as on the Workout and Diet
          // tabs: the body's entry animation would pin the fixed button to it, and
          // paint() never rebuilds it.
          const wrap = h('div', { class: 'portal-pe-wrap' }, body, coachFab('plan', openCoach));
          clear(content).append(wrap);
          content.scrollTop = 0;
          // scrollIntoView rather than scrollTop: on a phone the document scrolls, not `content`.
          if (showDay !== null) body.querySelectorAll('.portal-pe-day')[showDay]?.scrollIntoView({ block: 'start' });
          // For the Workout tab's renderer, which reopens a stored draft.
          return wrap;
        }

        /** Points the Workout tab at a plan: one of the member's own, or null for
         * the trainer's. */
        async function useWorkoutPlan(planId, name) {
          try {
            await api.portal.setActivePlan(planId);
            toast(`Now training with ${name}`);
            await switchTab('workout');
          } catch (err) {
            toast(err.message || 'Could not switch plans', 'error');
          }
        }

        /** Copies a plan (the trainer's, or one of the member's own) into a new plan
         * of theirs and opens it in the editor — the trainer's copy is untouched. */
        async function copyPlanToEdit(planId) {
          try {
            const copy = await api.portal.copyRoutine({ plan_id: planId });
            toast('Copied to your plans — make it yours');
            openPlanEditor(copy);
          } catch (err) {
            toast(err.message || 'Could not copy that plan', 'error');
          }
        }

        async function editOwnPlan(planId) {
          try {
            openPlanEditor(await api.portal.routine(planId));
          } catch (err) {
            toast(err.message || 'Could not open that plan', 'error');
          }
        }

        const isActivePlan = (routines, source, planId) =>
          routines.active.source === source && (source === 'trainer' || routines.active.plan_id === planId);

        /** The "Switch" sheet on the routine card: every plan the member can follow,
         * a tick on the live one, and a way to start a new one. */
        /** Every plan the member can train with, in one screen off the Workout
         * tab's Today view: plans gym-mates sent, the trainer's and their own
         * (switch, edit, share, delete), a new one, or one made with AI. Read fresh,
         * so a plan saved a moment ago is already here. */
        function openPlansScreen() {
          openScreen({
            title: 'Plans',
            subtitle: 'Choose what you train with',
            render: async () => {
              const routines = await api.portal.routines();
              return h('div', { class: 'wo wo-screen' }, sharedPlansSection(routines), myPlansSection(routines, { grid: true }));
            },
          });
        }

        /** Sends one of the member's own plans to a gym-mate, named by the phone
         * number or member ID they would give you in person. */
        function openSharePlan(plan) {
          openModal({
            title: `Share ${plan.name}`,
            subtitle: 'They get their own copy to save — yours stays exactly as it is.',
            icon: 'userPlus',
            body: buildForm(
              [
                {
                  name: 'recipient',
                  label: 'Their phone number or member ID',
                  required: true,
                  full: true,
                  placeholder: 'e.g. 98765 43210',
                  hint: 'They need to be a member at this gym.',
                },
              ],
              {
                submitLabel: 'Share plan',
                onSubmit: async ({ recipient }) => {
                  const res = await api.portal.shareRoutine(plan.id, recipient.trim());
                  closeModal();
                  toast(res.already_shared ? `Already waiting for ${res.recipient_name}` : `Shared with ${res.recipient_name}`);
                },
              },
            ),
          });
        }

        /** Copies a shared plan into the member's own plans. */
        async function acceptSharedPlan(share, { activate = false, inModal = false } = {}) {
          try {
            const saved = await api.portal.acceptSharedRoutine(share.id, { activate });
            if (inModal) closeModal();
            toast(saved.active ? `Now training with ${saved.name}` : `${saved.name} saved to your plans`);
            await switchTab('workout');
          } catch (err) {
            toast(err.message || 'Could not save that plan', 'error');
          }
        }

        /** Turns a shared plan down. The sender isn't told — it just leaves the list. */
        async function declineSharedPlan(share, { inModal = false } = {}) {
          try {
            await api.portal.declineSharedRoutine(share.id);
            if (inModal) closeModal();
            toast('Shared plan dismissed');
            await switchTab('workout');
          } catch (err) {
            toast(err.message || 'Could not dismiss that plan', 'error');
          }
        }

        /** A shared plan, read-only, day by day — what the member is agreeing to
         * before it lands among their own. */
        async function openSharedPlan(share) {
          let preview;
          try {
            preview = await api.portal.sharedRoutine(share.id);
          } catch (err) {
            toast(err.message || 'Could not open that plan', 'error');
            return switchTab('workout');
          }
          const { plan, sender_name: senderName } = preview;
          const save = h(
            'button',
            {
              class: 'btn primary',
              type: 'button',
              onclick: () => {
                save.disabled = true;
                acceptSharedPlan(share, { inModal: true }).finally(() => (save.disabled = false));
              },
            },
            'Save to my plans',
          );
          openModal({
            title: plan.name,
            subtitle: `Shared by ${senderName} · ${daysLabel(plan.days.length)}`,
            icon: 'gift',
            className: 'portal-shared-modal',
            body: h(
              'div',
              { class: 'portal-shared-days' },
              plan.description ? h('p', { class: 'portal-shared-desc' }, plan.description) : null,
              ...plan.days.map((day) =>
                h(
                  'section',
                  { class: 'portal-shared-day' },
                  h('h3', {}, day.day_name),
                  day.notes ? h('p', { class: 'portal-shared-desc' }, day.notes) : null,
                  h('div', { class: 'portal-routine-exercises' }, ...day.exercises.map(routineExerciseRow)),
                ),
              ),
            ),
            footer: [
              h('button', { class: 'btn ghost', type: 'button', onclick: () => declineSharedPlan(share, { inModal: true }) }, 'Dismiss'),
              save,
            ],
          });
        }

        /** One plan in a list: icon, name and a line about it, then a quick action
         * and the "more" sheet. */
        const planRow = ({ icon, tone, title, sub, onUse, useLabel, actions }) =>
          h(
            'div',
            { class: `portal-myplan tone-${tone}` },
            h('span', { class: 'portal-myplan-ico' }, artIcon(icon, { size: 28 })),
            h('div', { class: 'portal-myplan-text' }, h('strong', {}, title), h('small', {}, sub)),
            h('button', { class: 'portal-myplan-use', type: 'button', onclick: onUse }, useLabel),
            h(
              'button',
              { class: 'portal-ex-menu', type: 'button', 'aria-label': `${title} options`, onclick: () => actionSheet(title, actions) },
              renderIcon('more', { size: 20 }),
            ),
          );

        /** Plans other members have sent, waiting to be previewed, saved or
         * dismissed. Absent when there are none. */
        function sharedPlansSection(routines) {
          if (!routines.shared?.length) return null;
          return h(
            'div',
            { class: 'portal-section portal-myplans' },
            workoutSection('Shared with you'),
            h(
              'div',
              { class: 'portal-myplan-list' },
              ...routines.shared.map((share) =>
                planRow({
                  icon: 'gift',
                  tone: 'blue',
                  title: share.plan_name,
                  sub: `From ${share.sender_name} · ${daysLabel(share.day_count)} · ${share.exercise_count} exercise${share.exercise_count === 1 ? '' : 's'}`,
                  useLabel: 'View',
                  onUse: () => openSharedPlan(share),
                  actions: [
                    { icon: 'list', label: 'Preview plan', onClick: () => openSharedPlan(share) },
                    { icon: 'save', label: 'Save to my plans', onClick: () => acceptSharedPlan(share) },
                    { icon: 'play', label: 'Save & train with it', onClick: () => acceptSharedPlan(share, { activate: true }) },
                    { icon: 'close', label: 'Dismiss', danger: true, onClick: () => declineSharedPlan(share) },
                  ],
                }),
              ),
            ),
          );
        }

        /** The member's plans on the Workout tab: the trainer's on top, their own
         * below, the live one marked and every other one a tap away. */
        /** The AI generator's draft goes straight into the plan builder: the member
         * sees every day, can swap or drop anything, and nothing is saved until Save. */
        function openAiPlan() {
          openPlanGenerator({
            onPlan: (plan, res) => {
              openPlanEditor(plan);
              const skipped = res.dropped?.length ? ` (${res.dropped.length} unknown exercise${res.dropped.length === 1 ? '' : 's'} left out)` : '';
              toast(`Your AI plan is ready${skipped} — check it over and tap Save`);
            },
          });
        }

        function myPlansSection(routines, { grid = false } = {}) {
          const { trainer, items } = routines;

          const plans = [];
          if (trainer) {
            const active = isActivePlan(routines, 'trainer');
            plans.push({
              icon: 'crown',
              title: trainer.plan_name,
              sub: [trainer.assigned_by_name ? `From ${trainer.assigned_by_name}` : 'From your trainer', daysLabel(trainer.day_count)].join(' · '),
              active,
              onUse: () => useWorkoutPlan(null, trainer.plan_name),
              onMenu: () => actionSheet(trainer.plan_name, [
                !active && { icon: 'check', label: 'Train with this plan', onClick: () => useWorkoutPlan(null, trainer.plan_name) },
                { icon: 'copy', label: 'Copy to my plans & edit', onClick: () => copyPlanToEdit(trainer.plan_id) },
              ]),
            });
          }
          for (const plan of items) {
            const active = isActivePlan(routines, 'own', plan.id);
            plans.push({
              icon: 'weight',
              title: plan.name,
              sub: `${daysLabel(plan.day_count)} · ${plan.exercise_count} exercise${plan.exercise_count === 1 ? '' : 's'}`,
              active,
              onUse: () => useWorkoutPlan(plan.id, plan.name),
              onMenu: () => actionSheet(plan.name, [
                !active && { icon: 'check', label: 'Train with this plan', onClick: () => useWorkoutPlan(plan.id, plan.name) },
                { icon: 'edit', label: 'Edit plan', onClick: () => editOwnPlan(plan.id) },
                { icon: 'copy', label: 'Duplicate', onClick: () => copyPlanToEdit(plan.id) },
                { icon: 'userPlus', label: 'Share with a gym member', onClick: () => openSharePlan(plan) },
                {
                  icon: 'trash',
                  label: 'Delete plan',
                  danger: true,
                  onClick: () =>
                    confirmDialog({
                      title: `Delete ${plan.name}?`,
                      message: active
                        ? `Workouts you logged with it stay in your history.${trainer ? " You'll go back to your trainer's plan." : ''}`
                        : 'Workouts you logged with it stay in your history.',
                      confirmLabel: 'Delete',
                      danger: true,
                      onConfirm: async () => {
                        await api.portal.deleteRoutine(plan.id);
                        toast('Plan deleted');
                        await switchTab('workout');
                      },
                    }),
                },
              ]),
            });
          }

          // Create with AI: shown once the coach status says this gym has it.
          const aiSlot = h('div', { class: 'portal-coach-slot' });
          coachStatus().then((s) => {
            if (!s.enabled) return;
            aiSlot.replaceChildren(
              h(
                'button',
                { class: 'portal-myplan-create is-ai', type: 'button', onclick: openAiPlan },
                h('span', { class: 'portal-myplan-ico' }, artIcon('sparkle', { size: 28 })),
                h(
                  'span',
                  { class: 'portal-myplan-text' },
                  h('strong', {}, 'Create a plan with AI'),
                  h('small', {}, 'Pick your goal, days and kit — get a full week from this gym’s exercises, ready to edit.'),
                ),
                h('span', { class: 'portal-myplan-chev' }, renderIcon('chevronRight', { size: 20, stroke: 2.4 })),
              ),
            );
          });

          // The live plan leads the rail, where it is in view without scrolling.
          plans.sort((a, b) => Number(b.active) - Number(a.active));
          return plansRail({ plans, onCreate: () => openPlanEditor(), footer: aiSlot, grid });
        }

        /**
         * The Workout tab with no signal. A session in progress opens straight into
         * the logger, which needs nothing from the server; otherwise today's plan
         * as it last loaded, ready to start, or a freestyle workout. Whatever is
         * finished is queued on the phone and synced later (workoutOutbox.js).
         */
        function renderOfflineWorkoutTab() {
          const resumed = activeSession.read();
          if (resumed && !workoutMinimized) {
            return renderActiveWorkout(resumed, {
              onFinish: () => switchTab('workout'),
              onDiscard: () => switchTab('workout'),
            });
          }
          const current = offlinePlan.read();
          const startSession = (name, day) =>
            startWorkoutSession({
              name,
              day,
              planId: current?.plan?.id,
              previous: current?.previous,
              lastSession: current?.last_session,
              loggedWeights: current?.logged_weights,
            });
          const queued = queuedWorkouts().length;

          const body = h(
            'div',
            { class: 'portal-tab-body wo' },
            workoutHeader(),
            h(
              'div',
              { class: 'portal-offline-note', role: 'status' },
              renderIcon('cloudOff', { size: 20 }),
              h(
                'div',
                {},
                h('strong', {}, 'You’re offline'),
                h(
                  'span',
                  {},
                  queued
                    ? `${queued} finished workout${queued === 1 ? ' is' : 's are'} saved on this phone and will sync when you reconnect.`
                    : 'Workouts you log are saved on this phone and sync when you reconnect.',
                ),
              ),
            ),
          );

          if (resumed) {
            body.append(runningWorkoutCard(resumed));
            return body;
          }
          if (current?.plan && current.today_day) {
            body.append(
              planCard({
                plan: current.plan,
                sourceLabel: current.source === 'own' ? 'Your own plan' : "Your trainer's plan",
                todayId: current.today_day.id,
                logs: [],
                accent: `rgb(${statsBrandRgb().join(',')})`,
                thumb: exerciseThumb,
                lastSet: (exercise) => {
                  const previous = current.previous?.[exercise.exercise_name];
                  const summary = previous ? setSummary(previous) : '—';
                  return summary === '—' ? null : summary;
                },
                onStart: (day) => startSession(day.day_name, day),
                onSwitch: () => toast('Reconnect to switch plans', 'error'),
                onExercise: openExerciseDemo,
              }),
            );
          }
          body.append(
            h(
              'button',
              {
                class: `btn block${current?.today_day ? '' : ' primary'} portal-start-btn`,
                type: 'button',
                onclick: () => startSession('Freestyle workout', null),
              },
              renderIcon('play', { size: 18 }),
              h('span', {}, 'Start a freestyle workout'),
            ),
          );
          return body;
        }

        async function renderWorkoutTab() {
          // The account's copies first, so a session or exercise from another phone
          // is here before anything reads them. pull() never rejects.
          let status;
          try {
            [status] = await Promise.all([
              api.portal.fitnessStatus(),
              activeSession.pull(),
              syncedCustomExercises.pull(),
              syncedRecentExercises.pull(),
            ]);
          } catch (err) {
            // No signal on the gym floor: everything a workout needs is on the
            // phone, so the tab carries on from there.
            if (!isOfflineError(err)) throw err;
            return renderOfflineWorkoutTab();
          }
          if (!status.has_access) return upgradeSheet(status, { onRefresh: () => switchTab('workout') });

          // A session interrupted by a locked phone, a closed tab or a switch to
          // another device resumes exactly where it was.
          // Unless the member tucked it away: then the tab shows its overview and
          // the floating bar (paintLiveBar) brings the logger back.
          const resumed = activeSession.read();
          if (resumed && !workoutMinimized) {
            // Re-reported on resume: the start may never have reached the server
            // (offline gym floor), and the same started_at does not re-arm a nudge.
            reportWorkoutStarted(resumed);
            return renderActiveWorkout(resumed, {
              onFinish: () => switchTab('workout'),
              onDiscard: () => switchTab('workout'),
            });
          }

          // A plan left half-edited (another tab, a closed app) reopens as it was,
          // until the member saves or discards it.
          const planDraft = planDraftStore.read();
          if (planDraft) {
            toast('Picked up your unsaved plan');
            return openPlanEditor(planDraft.plan_id ? { id: planDraft.plan_id } : null, { restored: planDraft.draft });
          }

          // The body map's statistics and the ranks are fetched only when the
          // Progress view first opens (progressView below).
          let current, history, prs, routines;
          try {
            [current, history, prs, routines] = await Promise.all([
              api.portal.currentWorkout(),
              api.portal.workoutLogs({ limit: 200 }),
              api.portal.personalRecords(),
              api.portal.routines(),
            ]);
          } catch (err) {
            // The signal went between the status check and here.
            if (!isOfflineError(err)) throw err;
            return renderOfflineWorkoutTab();
          }
          offlinePlan.write(current);
          const logs = history.items;
          const { plan } = current;

          const fmt = {
            weight: weightLabel,
            volume: (kg) => `${Math.round(toDisplayWeight(Number(kg) || 0)).toLocaleString()} ${weightUnit.get()}`,
          };
          const startSession = (name, day) =>
            startWorkoutSession({
              name,
              day,
              planId: plan?.id,
              previous: current.previous,
              lastSession: current.last_session,
              loggedWeights: current.logged_weights,
            });
          const freestyle = () => startSession('Freestyle workout', null);

          const openLog = async (log) => {
            try {
              const full = await api.portal.workoutLog(log.id);
              openWorkoutLogDetail(full, () => switchTab('workout'));
            } catch (err) {
              toast(err.message || 'Could not open that workout', 'error');
            }
          };
          /** A day of the week strip: straight into its workout, or a choice of them. */
          const openDay = (entries) =>
            entries.length === 1
              ? openLog(entries[0])
              : actionSheet(
                'Workouts',
                entries.map((log) => ({ icon: 'weight', label: log.workout_name, hint: minutesLabel(log.duration_seconds), onClick: () => openLog(log) })),
              );
          const openAllRecords = () =>
            openModal({
              title: 'Personal records',
              body: h(
                'div',
                { class: 'portal-pr-wall' },
                ...prs.items.map((pr) =>
                  h(
                    'button',
                    { class: 'portal-pr-card', type: 'button', title: 'See progress', onclick: () => openExerciseDetail(pr) },
                    h('div', { class: 'portal-pr-trophy' }, renderIcon('trophy', { size: 15 })),
                    h('div', { class: 'portal-pr-name' }, pr.exercise_name),
                    h('div', { class: 'portal-pr-value' }, `${weightLabel(pr.max_weight_kg)} × ${pr.max_reps}`),
                    h('div', { class: 'portal-pr-1rm' }, `~${weightLabel(pr.est_1rm_kg)} 1RM`),
                  ),
                ),
              ),
            });

          // Three views behind one switch, so each answers one question: what to
          // train today, how training is going, what was logged. Until the first
          // workout is logged there is only Today, and no switch.
          const VIEWS = [
            { key: 'today', label: 'Today' },
            { key: 'progress', label: 'Progress' },
            { key: 'history', label: 'History' },
          ];
          const multiView = logs.length > 0;
          // A session tucked away mid-workout comes back to today's plan.
          if (!multiView || activeSession.read()) workoutView = 'today';
          leaderboardsOn = prs.leaderboard_enabled !== false;
          const hasPlans = Boolean(routines.trainer || routines.items.length);

          /** One line for plans gym-mates sent: the plan itself when there is
           * one, else the Plans screen, where each can be previewed. */
          function sharedNotice() {
            const shared = routines.shared ?? [];
            if (!shared.length) return null;
            const [first] = shared;
            return shared.length === 1
              ? linkRow({ icon: 'gift', title: first.plan_name, sub: `Shared by ${first.sender_name} · tap to preview`, onClick: () => openSharedPlan(first) })
              : linkRow({ icon: 'gift', title: `${shared.length} plans shared with you`, sub: 'Preview, save or dismiss them', onClick: openPlansScreen });
          }

          /** Today: the week so far, today's plan with Start, the quieter ways in. */
          function todayView() {
            const nodes = [];
            if (plan || logs.length) nodes.push(weekCard({ logs, goal: plan?.days.length ?? 0, onOpenDay: openDay, streak: me.consistency?.streak_weeks }));
            if (current.today_day) {
              nodes.push(
                planCard({
                  plan,
                  sourceLabel: current.source === 'own' ? 'Your own plan' : "Your trainer's plan",
                  todayId: current.today_day.id,
                  logs,
                  accent: `rgb(${statsBrandRgb().join(',')})`,
                  thumb: exerciseThumb,
                  lastSet: (exercise) => {
                    const previous = current.previous[exercise.exercise_name];
                    const summary = previous ? setSummary(previous) : '—';
                    return summary === '—' ? null : summary;
                  },
                  onStart: (day) => startSession(day.day_name, day),
                  onSwitch: openPlansScreen,
                  onExercise: openExerciseDemo,
                }),
                secondaryActions([
                  { icon: 'zap', label: 'Empty workout', onClick: freestyle },
                  { icon: 'list', label: 'All plans', onClick: openPlansScreen },
                ]),
              );
            } else {
              nodes.push(
                h(
                  'div',
                  { class: 'portal-noroutine' },
                  h('img', { class: 'portal-noroutine-art', src: '/images/workout/no-routine-mascot.webp', alt: '', width: 542, height: 808 }),
                  h('span', { class: 'portal-noroutine-burst', 'aria-hidden': 'true' }, h('i'), h('i')),
                  h('h2', { class: 'portal-noroutine-title' }, 'No routine ', h('span', {}, 'yet')),
                  h(
                    'p',
                    { class: 'portal-noroutine-note' },
                    'Build your own plan, ask a trainer to put you on one — or start a freestyle session and log whatever you do today.',
                  ),
                  h(
                    'div',
                    { class: 'portal-noroutine-actions' },
                    h(
                      'button',
                      { class: 'btn primary block portal-start-btn portal-routine-start', type: 'button', onclick: freestyle },
                      renderIcon('play', { size: 18 }),
                      h('span', {}, 'Start a freestyle workout'),
                      renderIcon('arrowRight', { size: 18 }),
                    ),
                    h(
                      'button',
                      { class: 'btn block portal-noroutine-create', type: 'button', onclick: hasPlans ? openPlansScreen : () => openPlanEditor() },
                      renderIcon(hasPlans ? 'list' : 'plus', { size: 20, stroke: 2.6 }),
                      h('span', {}, hasPlans ? 'Choose a plan' : 'Create your own plan'),
                    ),
                  ),
                ),
              );
            }
            nodes.push(sharedNotice());
            return nodes;
          }

          // Fetched the first time Progress opens, then kept for this render.
          let progressData = null;
          const loadProgress = () =>
            (progressData ??= Promise.all([
              // Only feed the body card, so the view still opens without them.
              api.portal.workoutStats('week').catch(() => null),
              api.portal.workoutRanks().catch(() => null),
            ]));

          /** Progress: the weekly chart, the body (training and ranks), records,
           * and the gym's leaderboards. */
          function progressView() {
            const bodySlot = h('div', { class: 'wo-view' });
            loadProgress().then(([weekStats, ranks]) => {
              if (!weekStats) return;
              bodySlot.replaceChildren(
                musclesCard({
                  stats: weekStats,
                  load: (range) => api.portal.workoutStats(range),
                  figure: (sets, { blank = false } = {}) => {
                    const heat = muscleHeat(sets);
                    return heat || blank ? statsBodyPair(new Set(), heat?.fillFor) : null;
                  },
                  onMore: openMuscleHeatmap,
                  onError: (err) => toast(err.message || 'Could not load statistics', 'error'),
                  rankView: ranks ? () => rankMap({ ranks, drawBody: rankBodyPair }) : null,
                  rankLine: ranks ? rankLine({ ranks, onOpen: openRanks }) : null,
                }),
              );
            });
            return [
              progressCard({ logs, lifetime: history.stats, records: prs.items.length, fmt, onMore: openStatistics }),
              bodySlot,
              prs.items.length
                ? recordsRail({ records: prs.items, fmt, thumb: exerciseThumb, onOpen: openExerciseDetail, onAll: openAllRecords })
                : null,
              leaderboardsOn
                ? linkRow({ icon: 'trophy', title: 'Gym leaderboard', sub: 'See where your lifts place at this gym', onClick: openLeaderboardHub })
                : null,
            ];
          }

          /** History: every logged session, by month. */
          const historyView = () => [historyList({ logs, fmt, onOpen: openLog, first: 20, title: null })];

          const RENDER_VIEW = { today: todayView, progress: progressView, history: historyView };
          const viewSlot = h('div', { class: 'wo-view' });
          const showView = (key) => {
            workoutView = key;
            viewSlot.replaceChildren(...RENDER_VIEW[key]().filter(Boolean));
          };
          showView(RENDER_VIEW[workoutView] ? workoutView : 'today');

          return h(
            'div',
            { class: 'portal-tab-body wo' },
            workoutHeader(
              multiView
                ? {
                  views: VIEWS,
                  current: workoutView,
                  onView: (key) => {
                    showView(key);
                    // Each view starts at its top, under the pinned switch.
                    content.scrollTop = 0;
                    syncPins(content);
                  },
                }
                : undefined,
            ),
            viewSlot,
          );
        }

        /**
         * Hevy's share sheet for a finished session (`log` with its sets and
         * records, as the detail endpoint returns it): the cards to swipe through
         * and share as a picture, and the plain-text version for Copy.
         */
        function shareWorkoutLog(log) {
          const volume = `${Math.round(toDisplayWeight(Number(log.total_volume_kg) || 0)).toLocaleString()} ${weightUnit.get()}`;
          const text = [
            log.workout_name,
            `${workoutTimeLabel(log.duration_seconds)} · ${volume} · ${log.total_sets} sets`,
            '',
            ...[...setsByExercise(log.sets)].map(([name, sets]) => `${name}: ${sets.map((set) => setSummary(set)).join(', ')}`),
          ].join('\n');
          openWorkoutShare(log, {
            person: me.member,
            gym: { name: gymDisplayName(ctx), logoUrl: ctx.context?.tenant?.logo_url || '/icons/gym-logo.svg' },
            unit: weightUnit.get(),
            toDisplay: toDisplayWeight,
            text,
          });
        }

        /**
         * One finished session as a page of its own, laid out the way Hevy's
         * "Workout Detail" is: who and when, the headline numbers, the muscle split
         * and every exercise's sets. Delete lives behind the ⋯ in the header.
         */
        /* ── Statistics ─────────────────────────────────────────────────────
         * The 7-day body graph and the advanced statistics behind it (set count per
         * muscle, muscle distribution as a chart and as a body heat map, main
         * exercises, the leaderboard's lifts and a monthly report). Every sub-page
         * backs out to the overview, which remembers the day and range picked. */

        const STATS_RANGE_OPTIONS = [
          { key: 'week', label: '7 days' },
          { key: 'month', label: '30 days' },
          { key: '3months', label: '3 months' },
          { key: 'year', label: '1 year' },
        ];
        const STATS_PREV_LABEL = { week: 'previous 7 days', month: 'previous 30 days', '3months': 'previous 3 months', year: 'previous year' };
        let statsRange = 'week';
        let statsDay = null;
        let statsMonth = null;

        const statsNoun = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
        const statsDate = (iso) => new Date(`${iso}T00:00:00Z`);
        const statsEmpty = (text) =>
          h('div', { class: 'portal-stats-empty' }, renderIcon('barChart', { size: 28 }), h('p', {}, text));

        /** The theme's accent as [r, g, b], read off the page so the figures follow
         * whichever vertical/theme colour is live. */
        function statsBrandRgb() {
          const probe = h('span', { style: 'color: var(--brand); position: absolute; visibility: hidden' });
          document.body.append(probe);
          const parts = getComputedStyle(probe).color.match(/\d+(\.\d+)?/g)?.slice(0, 3).map(Number);
          probe.remove();
          return parts?.length === 3 ? parts : [249, 115, 22];
        }

        function statsBodyColors() {
          const dark = getAppMode() !== 'light';
          const brand = statsBrandRgb();
          // A light grey anatomy chart in both themes (it reads best on black too);
          // only the separation lines change, dark on dark and mid-grey on light.
          const muscle = dark ? [190, 195, 203] : [218, 222, 228];
          return {
            brand,
            muscleRgb: muscle,
            colors: {
              skin: dark ? '#9a9fa8' : '#bfc4cc',
              muscle: `rgb(${muscle.join(',')})`,
              accent: `rgb(${brand.join(',')})`,
              line: dark ? '#1c1d21' : '#80868f',
            },
          };
        }

        /** Front and back figures side by side, as one inline SVG. */
        function statsBodyPair(lit, fillFor = null, { attrsFor = null, label = 'Muscles worked' } = {}) {
          const { colors } = statsBodyColors();
          const gap = 30;
          const wrap = h('div', { class: 'portal-stats-body' });
          wrap.innerHTML =
            `<svg viewBox="0 0 ${BODY_W * 2 + gap} ${BODY_H}" role="img" aria-label="${label}">` +
            bodyFigure('front', lit, { colors, fillFor, attrsFor }) +
            bodyFigure('back', lit, { x: BODY_W + gap, colors, fillFor, attrsFor }) +
            '</svg>';
          return wrap;
        }

        /** The body for the rank map: muscles tagged with their tier, coloured
         * by the .rk-map-figure rules rather than the heat-map palette. */
        function rankBodyPair(attrsFor) {
          return statsBodyPair(new Set(), null, { attrsFor, label: 'Muscles coloured by rank tier' });
        }

        /** Statistics needs the Diet & Workout add-on: say so instead of an error. */
        async function statsRender(build) {
          try {
            return await build();
          } catch (err) {
            if (err.details?.code !== 'fitness_addon_required') throw err;
            return h(
              'div',
              { class: 'portal-error' },
              h('p', {}, 'Statistics are part of Diet & Workout tracking.'),
              h('button', { class: 'btn primary', type: 'button', onclick: () => switchTab('diet') }, 'See how to get it'),
            );
          }
        }

        /** Muscle ranks (views/portalRanks.js). The guide reads the rules from
         * the last load, so the header button waits for one. */
        function openRanks() {
          let loaded = null;
          const guide = h(
            'button',
            {
              class: 'portal-screen-action',
              type: 'button',
              'aria-label': 'How ranks work',
              onclick: () => loaded && openRanksGuide(loaded),
            },
            renderIcon('info', { size: 20 }),
          );
          openScreen({
            title: 'Muscle ranks',
            action: guide,
            render: () =>
              statsRender(async () => {
                loaded = await api.portal.workoutRanks();
                return ranksScreen(loaded, { drawBody: rankBodyPair });
              }),
          });
        }

        function openStatistics() {
          openScreen({
            title: 'Statistics',
            render: () => statsRender(async () => statisticsOverview(await api.portal.workoutStats('week'))),
          });
        }

        function statisticsOverview(stats) {
          const active = stats.week.filter((d) => d.workouts || Object.keys(d.muscles).length);
          if (!stats.week.some((d) => d.date === statsDay)) statsDay = active.at(-1)?.date ?? stats.today;

          const strip = h('div', { class: 'portal-stats-days' });
          const figure = h('div', { class: 'portal-stats-figure' });
          const caption = h('p', { class: 'portal-stats-caption' });

          const paint = () => {
            const day = stats.week.find((d) => d.date === statsDay);
            const trained = Object.entries(day.muscles).sort((a, b) => b[1] - a[1]);
            const total = trained.reduce((sum, [, n]) => sum + n, 0);
            strip.replaceChildren(
              ...stats.week.map((d) => {
                const when = statsDate(d.date);
                return h(
                  'button',
                  {
                    class: `portal-stats-day${d.date === statsDay ? ' active' : ''}${d.date === stats.today ? ' is-today' : ''}`,
                    type: 'button',
                    'aria-pressed': String(d.date === statsDay),
                    onclick: () => {
                      statsDay = d.date;
                      paint();
                    },
                  },
                  h('small', {}, 'SMTWTFS'[when.getUTCDay()]),
                  h('strong', {}, String(when.getUTCDate())),
                  h('i', { class: d.workouts ? 'has-workout' : '' }),
                );
              }),
            );
            figure.replaceChildren(statsBodyPair(musclesWorked(trained.map(([group]) => group))));
            if (total) {
              const names = trained.slice(0, 4).map(([group]) => titleCase(group));
              const more = trained.length > 4 ? ` +${trained.length - 4}` : '';
              caption.textContent = `${names.join(' · ')}${more} — ${statsNoun(total, 'set')}`;
            } else {
              caption.textContent = day.workouts ? 'Workout logged' : day.date === stats.today ? 'Nothing logged yet today' : 'Rest day';
            }
          };
          paint();

          const row = (icon, tone, title, sub, onclick) => profileRow({ icon, tone, title, sub, onclick });
          return h(
            'div',
            { class: 'portal-stats' },
            h(
              'div',
              { class: 'portal-stats-head' },
              h('h3', {}, 'Last 7 days body graph'),
              h(
                'button',
                {
                  class: 'portal-stats-help',
                  type: 'button',
                  'aria-label': 'What is this?',
                  onclick: () =>
                    openModal({
                      title: 'Body graph',
                      body: h(
                        'p',
                        { class: 'muted', style: 'margin:0' },
                        'Pick a day to see the muscles your working sets hit. Warm-up sets are not counted. A dot marks a day you logged a workout.',
                      ),
                    }),
                },
                renderIcon('info', { size: 18 }),
              ),
            ),
            strip,
            figure,
            caption,
            h('h3', { class: 'portal-prof-label' }, 'Advanced statistics'),
            h(
              'div',
              { class: 'portal-prof-card' },
              row('trendUp', 'orange', 'Set count per muscle group', 'Number of sets logged for each muscle group.', openSetCount),
              row('target', 'purple', 'Muscle distribution (Chart)', 'Compare your current and previous muscle distributions.', openMuscleChart),
              row('muscleArm', 'blue', 'Muscle distribution (Body)', 'Heat map of muscles worked.', openMuscleHeatmap),
              row('dumbbell', 'green', 'Main exercises', 'List of exercises you do most often.', openMainExercises),
              row('crown', 'purple', 'Muscle ranks', 'Rank for every muscle, pillar and your overall athlete rank.', openRanks),
              stats.leaderboard_enabled
                ? row('trophy', 'orange', 'Leaderboard exercises', 'List of the leaderboard-eligible exercises.', openLeaderboardHub)
                : null,
              row('fileText', 'rose', 'Monthly report', 'Recap of your monthly workouts and statistics.', () => openMonthlyReport()),
            ),
          );
        }

        /** A sub-page with the range picker on top; `build(stats)` gives its body. */
        function openStatsRanged(title, build) {
          openScreen({
            title,
            onBack: openStatistics,
            render: () =>
              statsRender(async () => {
                const wrap = h('div', { class: 'portal-stats' });
                const paint = async () => {
                  const stats = await api.portal.workoutStats(statsRange);
                  wrap.replaceChildren(
                    lbSegment(STATS_RANGE_OPTIONS, statsRange, (key) => {
                      statsRange = key;
                      paint().catch((err) => toast(err.message || 'Could not load statistics', 'error'));
                    }, 'is-period portal-stats-range'),
                    ...build(stats),
                  );
                };
                await paint();
                return wrap;
              }),
          });
        }

        const statsTotalLine = (stats) =>
          h(
            'p',
            { class: 'portal-stats-total' },
            h('strong', {}, statsNoun(stats.totals.sets, 'set')),
            ` across ${statsNoun(stats.totals.workouts, 'workout')}`,
          );

        const statsDelta = (now, prev) => {
          const diff = now - prev;
          if (!diff) return null;
          return h('em', { class: `portal-stats-delta ${diff > 0 ? 'is-up' : 'is-down'}` }, `${diff > 0 ? '+' : '−'}${Math.abs(diff).toLocaleString()}`);
        };

        function openSetCount() {
          openStatsRanged('Set count per muscle', (stats) => {
            const rows = stats.muscles.filter((m) => m.sets || m.prev_sets);
            if (!rows.length) return [statsEmpty('No working sets in this period yet. Log a workout to see your set counts.')];
            const max = Math.max(...rows.map((m) => Math.max(m.sets, m.prev_sets)));
            return [
              statsTotalLine(stats),
              h(
                'div',
                { class: 'portal-stats-legend' },
                h('span', {}, h('i', { class: 'is-now' }), 'This period'),
                h('span', {}, h('i', { class: 'is-prev' }), capitalise(STATS_PREV_LABEL[stats.range])),
              ),
              h(
                'div',
                { class: 'portal-stats-bars' },
                ...rows.map((m) =>
                  h(
                    'div',
                    { class: 'portal-stats-bar' },
                    h(
                      'div',
                      { class: 'portal-stats-bar-head' },
                      h('strong', {}, titleCase(m.group)),
                      h('span', {}, String(m.sets), statsDelta(m.sets, m.prev_sets)),
                    ),
                    h(
                      'div',
                      { class: 'portal-stats-bar-track' },
                      h('i', { class: 'is-prev', style: `width:${(m.prev_sets / max) * 100}%` }),
                      h('i', { class: 'is-now', style: `width:${(m.sets / max) * 100}%` }),
                    ),
                  ),
                ),
              ),
            ];
          });
        }

        /** Sets per radar region (Chest, Arms, Core, Shoulders, Back, Legs). */
        const radarValues = (muscles, key) => {
          const totals = new Map();
          for (const m of muscles) {
            const region = SPLIT_REGIONS[m.group];
            if (region) totals.set(region, (totals.get(region) ?? 0) + m[key]);
          }
          return RADAR.map(([label]) => totals.get(label) ?? 0);
        };

        function openMuscleChart() {
          openStatsRanged('Muscle distribution', (stats) => {
            const now = radarValues(stats.muscles, 'sets');
            const prev = radarValues(stats.muscles, 'prev_sets');
            const shared = Math.max(...now, ...prev);
            if (!shared) return [statsEmpty('No strength sets in this period or the one before it yet.')];

            const size = 320;
            const cx = size / 2;
            const cy = size / 2;
            const radius = 108;
            const at = (r, deg) => {
              const rad = (deg * Math.PI) / 180;
              return [(cx + r * Math.cos(rad)).toFixed(1), (cy - r * Math.sin(rad)).toFixed(1)];
            };
            // radarPath scales to its own largest value; shrinking its radius by
            // own/shared puts both periods on one scale so they compare honestly.
            const outline = (values) => {
              const own = Math.max(...values);
              return own ? radarPath(values, { cx, cy, radius: (radius * own) / shared }) : null;
            };
            const rings = [1 / 3, 2 / 3, 1]
              .map((f) => `<polygon class="rd-grid" points="${RADAR.map(([, deg]) => at(radius * f, deg).join(',')).join(' ')}"/>`)
              .join('');
            const spokes = RADAR.map(([, deg]) => {
              const [x, y] = at(radius, deg);
              return `<line class="rd-grid" x1="${cx}" y1="${cy}" x2="${x}" y2="${y}"/>`;
            }).join('');
            const labels = RADAR.map(([label, deg]) => {
              const [x, y] = at(radius + 22, deg);
              const anchor = deg === 0 ? 'start' : deg === 180 ? 'end' : 'middle';
              return `<text class="rd-label" x="${x}" y="${Number(y) + 4}" text-anchor="${anchor}">${label}</text>`;
            }).join('');
            const prevPath = outline(prev);
            const nowPath = outline(now);
            const chart = h('div', { class: 'portal-stats-radar' });
            chart.innerHTML =
              `<svg viewBox="-40 0 ${size + 80} ${size}" role="img" aria-label="Muscle distribution chart">` +
              rings +
              spokes +
              (prevPath ? `<path class="rd-prev" d="${prevPath}"/>` : '') +
              (nowPath ? `<path class="rd-now" d="${nowPath}"/>` : '') +
              labels +
              '</svg>';

            const sumNow = now.reduce((a, b) => a + b, 0);
            const sumPrev = prev.reduce((a, b) => a + b, 0);
            const pct = (n, sum) => (sum ? `${Math.round((n / sum) * 100)}%` : '–');
            const offChart = stats.muscles.filter((m) => !SPLIT_REGIONS[m.group] || !RADAR.some(([l]) => l === SPLIT_REGIONS[m.group]));
            const offSets = offChart.reduce((sum, m) => sum + m.sets, 0);
            return [
              statsTotalLine(stats),
              chart,
              h(
                'div',
                { class: 'portal-stats-legend' },
                h('span', {}, h('i', { class: 'is-now' }), 'This period'),
                h('span', {}, h('i', { class: 'is-prev is-outline' }), capitalise(STATS_PREV_LABEL[stats.range])),
              ),
              h(
                'div',
                { class: 'portal-stats-table' },
                h('div', { class: 'portal-stats-table-head' }, h('span', {}, 'Region'), h('span', {}, 'Now'), h('span', {}, 'Before')),
                ...RADAR.map(([label], i) =>
                  h(
                    'div',
                    { class: 'portal-stats-table-row' },
                    h('strong', {}, label),
                    h('span', {}, `${now[i]} `, h('small', {}, pct(now[i], sumNow))),
                    h('span', {}, `${prev[i]} `, h('small', {}, pct(prev[i], sumPrev))),
                  ),
                ),
              ),
              offSets
                ? h('p', { class: 'portal-stats-note' }, `${statsNoun(offSets, 'set')} of cardio, full body or other moves are not on the chart.`)
                : null,
            ];
          });
        }

        /** How warm each muscle is for a { group: sets } map, or null when none of
         * its sets worked a muscle the body figure draws. */
        function muscleHeat(sets) {
          const fullBody = sets.full_body ?? 0;
          // A full-body move works everything a little: it warms every group.
          const heat = (group) => (sets[group] ?? 0) + fullBody;
          const drawn = MUSCLE_KEYS.filter((g) => !['cardio', 'full_body', 'other'].includes(g));
          const max = Math.max(0, ...drawn.map(heat));
          if (!max) return null;

          const { brand, muscleRgb } = statsBodyColors();
          const LEVELS = [0.3, 0.55, 0.8, 1];
          const mix = (t) => `rgb(${muscleRgb.map((c, i) => Math.round(c + (brand[i] - c) * t)).join(',')})`;
          const level = (n) => LEVELS[Math.min(LEVELS.length - 1, Math.floor((n / max) * LEVELS.length - 1e-9))];
          const fillFor = (group) => (heat(group) > 0 ? mix(level(heat(group))) : null);
          return { fullBody, heat, drawn, LEVELS, mix, level, fillFor };
        }

        function openMuscleHeatmap() {
          openStatsRanged('Muscle heat map', (stats) => {
            const sets = Object.fromEntries(stats.muscles.map((m) => [m.group, m.sets]));
            const scale = muscleHeat(sets);
            if (!scale) return [statsEmpty('No muscle work in this period yet. Log a workout to light up the map.')];
            const { fullBody, heat, drawn, LEVELS, mix, level, fillFor } = scale;

            const ranked = drawn.filter((g) => sets[g]).sort((a, b) => sets[b] - sets[a]);
            return [
              statsTotalLine(stats),
              statsBodyPair(new Set(), fillFor),
              h(
                'div',
                { class: 'portal-stats-heatscale' },
                h('span', {}, 'Fewer sets'),
                ...LEVELS.map((t) => h('i', { style: `background:${mix(t)}` })),
                h('span', {}, 'More sets'),
              ),
              ranked.length
                ? h(
                  'div',
                  { class: 'portal-stats-chips' },
                  ...ranked.map((g) => h('span', { class: 'portal-stats-chip' }, h('i', { style: `background:${mix(level(heat(g)))}` }), `${titleCase(g)} · ${sets[g]}`)),
                )
                : null,
              fullBody ? h('p', { class: 'portal-stats-note' }, `Includes ${statsNoun(fullBody, 'full-body set')}, counted towards every muscle.`) : null,
            ];
          });
        }

        function openMainExercises() {
          openScreen({
            title: 'Main exercises',
            subtitle: 'The exercises you do most often',
            onBack: openStatistics,
            render: () =>
              statsRender(async () => {
                const { items } = await api.portal.mainExercises();
                if (!items.length) return statsEmpty('Log a workout and the exercises you do most will show up here.');
                return h(
                  'div',
                  { class: 'portal-stats portal-stats-exlist' },
                  ...items.map((ex, i) => {
                    const item = { ...ex, name: ex.exercise_name };
                    return h(
                      'button',
                      { class: 'portal-stats-ex', type: 'button', onclick: () => openExerciseDetail(item, { tab: 'history' }) },
                      h('span', { class: 'portal-stats-ex-rank' }, String(i + 1)),
                      pickerThumb(item),
                      h(
                        'span',
                        { class: 'portal-stats-ex-text' },
                        h('strong', {}, ex.exercise_name),
                        h(
                          'small',
                          {},
                          [
                            statsNoun(ex.sessions, 'workout'),
                            statsNoun(ex.sets, 'set'),
                            ex.best_weight_kg > 0 ? `best ${weightLabel(ex.best_weight_kg)}` : null,
                          ].filter(Boolean).join(' · '),
                        ),
                      ),
                      renderIcon('chevronRight', { size: 16 }),
                    );
                  }),
                );
              }),
          });
        }

        function openMonthlyReport(month = statsMonth) {
          openScreen({
            title: 'Monthly report',
            onBack: openStatistics,
            render: () =>
              statsRender(async () => {
                const report = await api.portal.monthlyReport(month ?? undefined);
                statsMonth = report.month;
                return monthlyReportBody(report);
              }),
          });
        }

        function monthlyReportBody(r) {
          const monthName = (m) => statsDate(`${m}-01`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
          const t = r.totals;
          const p = r.previous;

          const nav = h(
            'div',
            { class: 'portal-stats-monthnav' },
            h(
              'button',
              { type: 'button', 'aria-label': 'Previous month', disabled: !r.has_earlier, onclick: () => openMonthlyReport(r.prev_month) },
              renderIcon('chevronLeft', { size: 20 }),
            ),
            h('strong', {}, monthName(r.month)),
            h(
              'button',
              { type: 'button', 'aria-label': 'Next month', disabled: !r.next_month, onclick: () => openMonthlyReport(r.next_month) },
              renderIcon('chevronRight', { size: 20 }),
            ),
          );

          if (!t.workouts) {
            return h(
              'div',
              { class: 'portal-stats' },
              nav,
              statsEmpty(r.next_month ? 'No workouts logged this month.' : 'No workouts logged this month yet. Your recap builds up as you train.'),
            );
          }

          const tile = (icon, label, value, delta) =>
            h(
              'div',
              { class: 'portal-stats-tile' },
              artIcon(icon, { size: 26 }),
              h('strong', {}, value),
              h('span', {}, label, delta),
            );
          const tonnes = (kg) => `${toDisplayWeight(Math.round(kg)).toLocaleString()} ${weightUnit.get()}`;

          // The month as a calendar, Sunday first like the 7-day strip.
          const trainedOn = new Set(r.days.map((d) => d.date));
          const lead = statsDate(r.from).getUTCDay();
          const daysIn = statsDate(r.to).getUTCDate();
          const cells = [
            ...'SMTWTFS'.split('').map((d) => h('b', {}, d)),
            ...Array.from({ length: lead }, () => h('span', { class: 'is-blank' })),
            ...Array.from({ length: daysIn }, (_, i) => {
              const iso = `${r.month}-${String(i + 1).padStart(2, '0')}`;
              return h('span', { class: trainedOn.has(iso) ? 'is-trained' : '' }, String(i + 1));
            }),
          ];

          const maxMuscle = Math.max(1, ...r.muscles.map((m) => m.sets));
          const best = r.best_workout;
          return h(
            'div',
            { class: 'portal-stats' },
            nav,
            h(
              'p',
              { class: 'portal-stats-hero' },
              `You trained on ${statsNoun(t.active_days, 'day')} in ${monthName(r.month).split(' ')[0]}`,
              p.workouts ? ` — ${t.workouts >= p.workouts ? 'up' : 'down'} from ${statsNoun(p.workouts, 'workout')} the month before.` : '.',
            ),
            h(
              'div',
              { class: 'portal-stats-tiles' },
              tile('dumbbell', 'Workouts', String(t.workouts), statsDelta(t.workouts, p.workouts)),
              tile('timer', 'Time', workoutTimeLabel(t.duration_seconds), null),
              tile('weight', 'Volume', tonnes(t.volume_kg), null),
              tile('refreshCw', 'Sets', t.sets.toLocaleString(), statsDelta(t.sets, p.sets)),
              tile('activity', 'Reps', t.reps.toLocaleString(), null),
              tile('trophy', 'Records', String(t.prs), null),
            ),
            h('h3', { class: 'portal-prof-label' }, 'Workout days'),
            h('div', { class: 'portal-stats-cal' }, ...cells),
            r.muscles.length ? h('h3', { class: 'portal-prof-label' }, 'Muscles trained') : null,
            r.muscles.length
              ? h(
                'div',
                { class: 'portal-stats-bars' },
                ...r.muscles.slice(0, 8).map((m) =>
                  h(
                    'div',
                    { class: 'portal-stats-bar' },
                    h('div', { class: 'portal-stats-bar-head' }, h('strong', {}, titleCase(m.group)), h('span', {}, statsNoun(m.sets, 'set'))),
                    h('div', { class: 'portal-stats-bar-track' }, h('i', { class: 'is-now', style: `width:${(m.sets / maxMuscle) * 100}%` })),
                  ),
                ),
              )
              : null,
            r.exercises.length ? h('h3', { class: 'portal-prof-label' }, 'Top exercises') : null,
            r.exercises.length
              ? h(
                'div',
                { class: 'portal-stats-exlist' },
                ...r.exercises.map((ex, i) => {
                  const item = { ...ex, name: ex.exercise_name };
                  return h(
                    'button',
                    { class: 'portal-stats-ex', type: 'button', onclick: () => openExerciseDetail(item, { tab: 'history' }) },
                    h('span', { class: 'portal-stats-ex-rank' }, String(i + 1)),
                    pickerThumb(item),
                    h(
                      'span',
                      { class: 'portal-stats-ex-text' },
                      h('strong', {}, ex.exercise_name),
                      h('small', {}, [statsNoun(ex.sets, 'set'), ex.best_weight_kg > 0 ? `best ${weightLabel(ex.best_weight_kg)}` : null].filter(Boolean).join(' · ')),
                    ),
                    renderIcon('chevronRight', { size: 16 }),
                  );
                }),
              )
              : null,
            best && best.total_volume_kg > 0 ? h('h3', { class: 'portal-prof-label' }, 'Biggest workout') : null,
            best && best.total_volume_kg > 0
              ? h(
                'button',
                {
                  class: 'portal-lb-entry',
                  type: 'button',
                  onclick: async () => {
                    try {
                      const full = await api.portal.workoutLog(best.id);
                      openWorkoutLogDetail(full, () => openMonthlyReport(r.month));
                    } catch (err) {
                      toast(err.message || 'Could not open that workout', 'error');
                    }
                  },
                },
                h('span', { class: 'portal-lb-entry-icon' }, artIcon('trophy', { size: 30 })),
                h(
                  'span',
                  { class: 'portal-lb-entry-text' },
                  h('strong', {}, best.workout_name),
                  h('span', {}, `${date(best.log_date)} · ${tonnes(best.total_volume_kg)} · ${workoutTimeLabel(best.duration_seconds)}`),
                ),
                renderIcon('chevronRight', { size: 18 }),
              )
              : null,
          );
        }

        function openWorkoutLogDetail(log, onDeleted) {
          const byExercise = setsByExercise(log.sets);
          const share = () => shareWorkoutLog(log);

          const remove = () =>
            confirmDialog({
              title: 'Delete this workout?',
              message: 'The session is removed from your history. Records you set stay on your wall.',
              confirmLabel: 'Delete',
              danger: true,
              onConfirm: async () => {
                await api.portal.deleteWorkoutLog(log.id);
                toast('Workout deleted');
                await onDeleted();
              },
            });

          const edit = () => openWorkoutLogEditor(log, onDeleted);

          /** Hevy's "Copy Workout": a new live session with this one's exercises
           * and every set's numbers filled in, none of them ticked off yet. */
          const copyWorkout = () => {
            if (activeSession.read()) {
              toast('Finish or discard the workout in progress first', 'error');
              return;
            }
            const previous = {};
            const lastSession = {};
            const exercises = [...byExercise].map(([name, sets]) => {
              const type = loggedTypeOf(sets[0], sets);
              // This session stands in for "last time", so the Previous column and
              // the next-set suggestion read off what is being repeated.
              const done = sets.filter((set) => set.set_type !== 'warmup' && set.completed !== 0);
              if (done.length) {
                const { weight_kg, reps, duration_seconds, distance_km, est_1rm_kg } = done.at(-1);
                previous[name] = { exercise_name: name, weight_kg, reps, duration_seconds, distance_km, est_1rm_kg, log_date: log.log_date };
                lastSession[name] = done.map((set) => ({
                  set_type: set.set_type,
                  weight_kg: set.weight_kg,
                  reps: set.reps,
                  rpe: set.rpe,
                  log_date: log.log_date,
                }));
              }
              return {
                ...demoFields(sets[0]),
                exercise_name: name,
                muscle_group: sets[0].muscle_group,
                log_type: type,
                target_sets: sets.length,
                target_reps: '',
                // A run or a row is usually one block, with nothing to rest for.
                rest_seconds: type === 'distance_duration' ? 0 : 90,
                sets: sets.map((set) => ({
                  set_type: set.set_type,
                  weight_display: Number(set.weight_kg) > 0 ? String(toDisplayWeight(Number(set.weight_kg))) : '',
                  weight_kg: Number(set.weight_kg) || 0,
                  reps: Number(set.reps) > 0 ? Number(set.reps) : '',
                  duration_seconds: Number(set.duration_seconds) || 0,
                  distance_km: Number(set.distance_km) > 0 ? String(set.distance_km) : '',
                  completed: false,
                })),
              };
            });
            startWorkoutSession({ name: log.workout_name, day: { exercises }, previous, lastSession });
          };

          /** This session as one plan day: each exercise's working sets and the
           * reps it hit. */
          const routineDay = () => {
            const exercises = [...byExercise].slice(0, 30).map(([name, sets]) => {
              const type = loggedTypeOf(sets[0], sets);
              const working = sets.filter((set) => set.set_type !== 'warmup');
              const counted = working.length ? working : sets;
              const reps = counted.map((set) => Number(set.reps) || 0).filter((n) => n > 0);
              const longest = Math.max(0, ...counted.map((set) => Number(set.duration_seconds) || 0));
              const farthest = Math.max(0, ...counted.map((set) => Number(set.distance_km) || 0));
              // The plan's target is free text: reps for a lift, a time or a
              // distance for a hold or a run.
              const target =
                type === 'duration' && longest
                  ? durationLabel(longest)
                  : type === 'distance_duration' && farthest
                    ? `${farthest} km`
                    : reps.length
                      ? Math.min(...reps) === Math.max(...reps)
                        ? String(reps[0])
                        : `${Math.min(...reps)}-${Math.max(...reps)}`
                      : '8-12';
              return {
                ...demoFields(sets[0]),
                exercise_name: name,
                muscle_group: sets[0].muscle_group,
                target_sets: Math.min(20, counted.length),
                target_reps: target,
                rest_seconds: type === 'distance_duration' ? 0 : 90,
              };
            });
            return { day_name: log.workout_name.slice(0, 120), notes: null, exercises };
          };

          const saveAsNewPlan = () =>
            openPlanEditor(
              {
                name: log.workout_name.slice(0, 100),
                description: null,
                // A past session saved for later shouldn't take over the Workout tab
                // unless the member flips the switch.
                activate: false,
                days: [routineDay()],
              },
              { unsaved: true },
            );

          /** The session as one more day at the end of a plan the member already
           * has, opened in the builder to check before Save. */
          const addToPlan = async (planId) => {
            try {
              const plan = await api.portal.routine(planId);
              openPlanEditor({ ...plan, days: [...plan.days, routineDay()] }, { unsaved: true, showDay: plan.days.length });
              toast(`Added as day ${plan.days.length + 1} — tap Save to keep it`);
            } catch (err) {
              toast(err.message || 'Could not open that plan', 'error');
            }
          };

          /** Hevy's "Save as Routine", with a choice of where it goes: a new plan,
           * or a new day in one of the member's own. A trainer's plan isn't the
           * member's to change, so it isn't offered. Nothing is saved until the
           * member taps Save in the builder. */
          const saveAsRoutine = async () => {
            let routines;
            try {
              routines = await api.portal.routines();
            } catch (err) {
              toast(err.message || 'Could not load your plans', 'error');
              return;
            }
            if (!routines.items.length) return saveAsNewPlan();
            const full = routines.items.length >= MAX_OWN_PLANS;
            actionSheet('Save to', [
              {
                icon: 'plus',
                label: 'New plan',
                hint: full ? `${MAX_OWN_PLANS} plans max` : null,
                disabled: full,
                onClick: saveAsNewPlan,
              },
              ...routines.items.map((plan) => ({
                icon: 'list',
                label: plan.name,
                // A plan is a week: seven days and it's full.
                hint: plan.day_count >= 7 ? 'Full' : daysLabel(plan.day_count),
                disabled: plan.day_count >= 7,
                onClick: () => addToPlan(plan.id),
              })),
            ]);
          };

          const more = h(
            'button',
            {
              class: 'portal-screen-action',
              type: 'button',
              'aria-label': 'More options',
              onclick: () =>
                actionSheet(log.workout_name, [
                  { icon: 'download', label: 'Save as routine', onClick: saveAsRoutine },
                  { icon: 'copy', label: 'Copy workout', onClick: copyWorkout },
                  { icon: 'edit', label: 'Edit workout', onClick: edit },
                  { icon: 'upload', label: 'Share workout', onClick: share },
                  { icon: 'trash', label: 'Delete workout', danger: true, onClick: remove },
                ]),
            },
            renderIcon('more', { size: 20 }),
          );

          openScreen({
            title: 'Workout detail',
            action: more,
            render: () =>
              workoutDetailBody(log, {
                person: me.member,
                unit: weightUnit.get(),
                toDisplay: toDisplayWeight,
                thumb: pickerThumb,
                onExercise: (exercise) => openExerciseDetail(exercise, { tab: 'history' }),
                share,
                edit,
              }),
          });
        }

        /**
         * Hevy's "Edit Workout" for a finished session: its name, length, notes and
         * every set, in the logger's own card and row style. Nothing is sent until
         * Save, and back with changes asks first. The server works the totals and
         * records out again from what is saved.
         */
        function openWorkoutLogEditor(log, onDeleted) {
          const editableSet = (set) => ({
            set_type: set.set_type,
            weight_kg: Number(set.weight_kg) || 0,
            weight_display: Number(set.weight_kg) > 0 ? String(toDisplayWeight(Number(set.weight_kg))) : '',
            reps: Number(set.reps) > 0 ? Number(set.reps) : '',
            duration_seconds: Number(set.duration_seconds) || 0,
            distance_km: Number(set.distance_km) > 0 ? String(set.distance_km) : '',
            rpe: set.rpe ?? null,
            notes: set.notes ?? null,
            completed: set.completed !== 0,
          });

          const grouped = new Map();
          for (const set of log.sets) {
            if (!grouped.has(set.exercise_name)) grouped.set(set.exercise_name, []);
            grouped.get(set.exercise_name).push(set);
          }
          const draft = {
            workout_name: log.workout_name,
            minutes: String(Math.round((Number(log.duration_seconds) || 0) / 60)),
            notes: log.notes ?? '',
            exercises: [...grouped].map(([name, sets]) => {
              const exercise = { ...sets[0], exercise_name: name };
              // What the session recorded decides the columns, not the catalogue.
              return { ...exercise, log_type: loggedTypeOf(exercise, sets), sets: sets.map(editableSet) };
            }),
          };
          let dirty = false;
          const touched = () => {
            dirty = true;
          };

          // The same minutes wheel as the live logger's Duration sheet. One node
          // kept across repaints, so a set edit doesn't rebuild it.
          const durationField = h('button', {
            class: 'portal-pe-input portal-we-duration-btn',
            type: 'button',
            'aria-label': 'Edit duration',
            onclick: openDurationPicker,
          });
          const paintDuration = () => {
            clear(durationField).append(h('span', {}, minuteLabel(Number(draft.minutes) || 0)), renderIcon('chevronDown', { size: 15 }));
          };
          paintDuration();

          function openDurationPicker() {
            const wheel = minuteWheel({
              onPick: (minutes) => {
                draft.minutes = String(minutes);
                touched();
                paintDuration();
              },
            });
            openModal({
              title: 'Duration',
              className: 'portal-action-modal portal-duration-modal',
              body: h('div', { class: 'portal-duration-sheet' }, wheel.node),
              footer: [h('button', { class: 'btn primary block', type: 'button', onclick: closeModal }, 'Done')],
            });
            wheel.show(Number(draft.minutes) || 0);
          }

          const root = h('div', { class: 'portal-we' });

          const blankSet = (last) => ({
            set_type: 'normal',
            weight_kg: last?.weight_kg ?? 0,
            weight_display: last?.weight_display ?? '',
            reps: last?.reps ?? '',
            duration_seconds: last?.duration_seconds ?? 0,
            distance_km: last?.distance_km ?? '',
            rpe: null,
            notes: null,
            completed: true,
          });

          function setRow(exercise, set, index) {
            const type = exercise.log_type;
            const working = exercise.sets.slice(0, index + 1).filter((s) => s.set_type !== 'warmup').length;
            const typeInfo = SET_TYPES.find((t) => t.key === set.set_type);

            const number = (props, read, write) =>
              h('input', {
                class: 'portal-set-input',
                type: 'number',
                min: 0,
                placeholder: '0',
                value: read(),
                oninput: (event) => {
                  write(event.target.value);
                  touched();
                },
                ...props,
              });
            const weight = () =>
              number(
                { inputmode: 'decimal', step: 0.5, 'aria-label': `Weight in ${weightUnit.get()}` },
                () => set.weight_display,
                (value) => {
                  set.weight_display = value;
                  set.weight_kg = toKg(value);
                },
              );
            const reps = () =>
              number({ inputmode: 'numeric', step: 1, 'aria-label': 'Reps' }, () => set.reps, (value) => {
                set.reps = value === '' ? '' : Number(value);
              });
            const distance = () =>
              number({ inputmode: 'decimal', step: 0.01, 'aria-label': 'Distance in km' }, () => set.distance_km, (value) => {
                set.distance_km = value;
              });
            const time = () =>
              h('input', {
                class: 'portal-set-input is-time',
                type: 'text',
                inputmode: 'numeric',
                autocomplete: 'off',
                'aria-label': 'Time — digits fill in from the right',
                placeholder: '0:00',
                value: set.duration_seconds > 0 ? durationLabel(set.duration_seconds) : '',
                oninput: (event) => {
                  const digits = timeDigitsOf(event.target.value);
                  set.duration_seconds = digits ? digitsToSeconds(digits) : 0;
                  event.target.value = formatTimeDigits(digits);
                  touched();
                },
              });

            const inputs = {
              weight_reps: () => [weight(), reps()],
              reps: () => [reps()],
              duration: () => [time()],
              distance_duration: () => [distance(), time()],
            }[type]();

            return h(
              'div',
              { class: `portal-set-row is-edit${inputs.length === 1 ? ' is-single' : ''}` },
              h(
                'button',
                {
                  class: `portal-set-type t-${set.set_type}`,
                  type: 'button',
                  title: `${typeInfo?.label ?? 'Normal'} set — tap to change type`,
                  'aria-label': `Set ${index + 1}, ${typeInfo?.label ?? 'Normal'}. Change set type`,
                  onclick: () =>
                    openSetTypeSheet({
                      current: set.set_type,
                      number: exercise.sets.slice(0, index).filter((s) => s.set_type !== 'warmup').length + 1,
                      onPick: (key) => {
                        set.set_type = key;
                        touched();
                        paint();
                      },
                      onRemove:
                        exercise.sets.length > 1
                          ? () => {
                            exercise.sets.splice(exercise.sets.indexOf(set), 1);
                            touched();
                            paint();
                          }
                          : null,
                    }),
                },
                set.set_type === 'normal' ? String(working) : (typeInfo?.short ?? String(working)),
              ),
              ...inputs,
              h(
                'button',
                {
                  class: 'portal-set-remove',
                  type: 'button',
                  'aria-label': `Remove set ${index + 1}`,
                  // The last set stays: an exercise is removed from its menu.
                  disabled: exercise.sets.length <= 1,
                  onclick: () => {
                    exercise.sets.splice(index, 1);
                    touched();
                    paint();
                  },
                },
                renderIcon('close', { size: 16, stroke: 2.2 }),
              ),
            );
          }

          function moveExercise(from, to) {
            const [moved] = draft.exercises.splice(from, 1);
            draft.exercises.splice(to, 0, moved);
            touched();
            paint();
          }

          function exerciseCard(exercise, exIndex) {
            const columns = {
              weight_reps: [weightHeading(exercise), 'Reps'],
              reps: ['Reps'],
              duration: ['Time'],
              distance_duration: ['Km', 'Time'],
            }[exercise.log_type];
            return h(
              'div',
              { class: 'portal-ex-card' },
              h(
                'div',
                { class: 'portal-ex-head' },
                exerciseThumbButton(exercise),
                h(
                  'div',
                  { class: 'portal-ex-title' },
                  h('div', { class: 'portal-ex-name' }, exercise.exercise_name),
                  h('div', { class: 'portal-ex-meta' }, h('span', { class: 'portal-muscle-badge' }, capitalise(muscleLabel(exercise.muscle_group)))),
                ),
                h(
                  'button',
                  {
                    class: 'portal-ex-menu',
                    type: 'button',
                    'aria-label': `${exercise.exercise_name} options`,
                    onclick: () =>
                      actionSheet(exercise.exercise_name, [
                        exIndex > 0 ? { icon: 'arrowUp', label: 'Move up', onClick: () => moveExercise(exIndex, exIndex - 1) } : null,
                        exIndex < draft.exercises.length - 1
                          ? { icon: 'arrowDown', label: 'Move down', onClick: () => moveExercise(exIndex, exIndex + 1) }
                          : null,
                        {
                          icon: 'trash',
                          label: 'Remove exercise',
                          danger: true,
                          onClick: () => {
                            draft.exercises.splice(exIndex, 1);
                            touched();
                            paint();
                          },
                        },
                      ]),
                  },
                  renderIcon('more', { size: 20, stroke: 2.5 }),
                ),
              ),
              h(
                'div',
                { class: `portal-set-row portal-set-header is-edit${columns.length === 1 ? ' is-single' : ''}` },
                h('span', {}, 'Set'),
                ...columns.map((label) => h('span', {}, label)),
                h('span', {}, ''),
              ),
              ...exercise.sets.map((set, index) => setRow(exercise, set, index)),
              h(
                'button',
                {
                  class: 'portal-ex-btn is-add',
                  type: 'button',
                  onclick: () => {
                    // A new set inherits the one above, as in the logger.
                    exercise.sets.push(blankSet(exercise.sets.at(-1)));
                    touched();
                    paint();
                  },
                },
                renderIcon('plus', { size: 18, stroke: 2.2 }),
                h('span', {}, 'Add set'),
              ),
            );
          }

          function paint() {
            clear(root).append(
              h(
                'div',
                { class: 'portal-pe-head' },
                h('input', {
                  class: 'portal-input portal-pe-name',
                  type: 'text',
                  maxlength: 120,
                  placeholder: 'Workout name',
                  'aria-label': 'Workout name',
                  value: draft.workout_name,
                  oninput: (event) => {
                    draft.workout_name = event.target.value;
                    touched();
                  },
                }),
                h(
                  'div',
                  { class: 'portal-pe-field portal-we-duration' },
                  h('span', {}, 'Duration'),
                  durationField,
                ),
                h(
                  'textarea',
                  {
                    class: 'portal-input portal-pe-notes',
                    rows: 2,
                    maxlength: 1000,
                    placeholder: 'Notes (optional)',
                    'aria-label': 'Workout notes',
                    oninput: (event) => {
                      draft.notes = event.target.value;
                      touched();
                    },
                  },
                  draft.notes,
                ),
              ),
              ...draft.exercises.map(exerciseCard),
              h(
                'button',
                {
                  class: 'portal-add-ex',
                  type: 'button',
                  onclick: () =>
                    openExercisePicker((items) => {
                      for (const item of items) {
                        const exercise = { exercise_name: item.name, muscle_group: item.muscle_group, ...demoFields(item) };
                        draft.exercises.push({ ...exercise, log_type: logTypeOf(item), sets: [blankSet()] });
                      }
                      touched();
                      paint();
                    }),
                },
                renderIcon('plus', { size: 20, stroke: 2.2 }),
                h('span', {}, 'Add exercise'),
              ),
            );
          }

          /** The sets as the server takes them. Rows left empty are dropped, the
           * way the logger drops them at Finish, and only the fields an exercise
           * logs are sent, so a plank row cannot carry a stray weight. */
          function payloadSets() {
            return draft.exercises.flatMap((exercise) => {
              const type = exercise.log_type;
              const lifts = type === 'weight_reps';
              const counts = lifts || type === 'reps';
              const timed = type === 'duration' || type === 'distance_duration';
              return exercise.sets
                .map((set, index) => ({
                  exercise_name: exercise.exercise_name,
                  muscle_group: exercise.muscle_group,
                  set_number: index + 1,
                  set_type: set.set_type,
                  weight_kg: lifts ? Number(set.weight_kg) || 0 : 0,
                  reps: counts ? Number(set.reps) || 0 : 0,
                  duration_seconds: timed ? Number(set.duration_seconds) || 0 : 0,
                  distance_km: type === 'distance_duration' ? Number(set.distance_km) || 0 : 0,
                  rpe: set.rpe,
                  notes: set.notes,
                  completed: set.completed,
                }))
                .filter((set) => set.reps > 0 || set.weight_kg > 0 || set.duration_seconds > 0 || set.distance_km > 0);
            });
          }

          const saveBtn = h('button', { class: 'btn primary portal-we-save', type: 'button', onclick: save }, 'Save');

          async function save() {
            const name = draft.workout_name.trim();
            if (!name) {
              toast('Give the workout a name', 'error');
              return;
            }
            const sets = payloadSets();
            if (!sets.length) {
              toast('Log at least one set', 'error');
              return;
            }
            saveBtn.disabled = true;
            try {
              const updated = await api.portal.updateWorkoutLog(log.id, {
                workout_name: name,
                duration_seconds: Math.max(0, Math.min(1440, Math.round(Number(draft.minutes) || 0))) * 60,
                notes: draft.notes.trim(),
                sets,
              });
              toast('Workout updated');
              openWorkoutLogDetail(updated, onDeleted);
            } catch (err) {
              saveBtn.disabled = false;
              toast(err.message || 'Could not save this workout', 'error');
            }
          }

          const backToDetail = () => openWorkoutLogDetail(log, onDeleted);
          paint();
          openScreen({
            title: 'Edit workout',
            action: saveBtn,
            render: () => root,
            onBack: () => {
              if (!dirty) {
                backToDetail();
                return;
              }
              confirmDialog({
                title: 'Discard your changes?',
                message: 'The workout stays as it was saved.',
                confirmLabel: 'Discard',
                danger: true,
                onConfirm: backToDetail,
              });
            },
          });
        }

        /* -------------------------------------------------------------- Diet tab */

        /** The trainer's full plan in a sheet — the "View plan" link and the plan row
         * both open it. Read-only: the member logs against it from the meal cards. */
        function openPlanSheet(plan, targets) {
          const total = (meal) => meal.items.reduce((sum, item) => sum + (Number(item.calories) || 0), 0);
          openModal({
            title: plan.name,
            body: h(
              'div',
              { class: 'portal-plan-sheet' },
              h(
                'div',
                { class: 'portal-plan-targets' },
                ...[
                  [targets.target_calories, 'kcal'],
                  [`${targets.target_protein_g}g`, 'Protein'],
                  [`${targets.target_carbs_g}g`, 'Carbs'],
                  [`${targets.target_fats_g}g`, 'Fats'],
                ].map(([value, label]) => h('div', {}, h('strong', {}, String(value)), h('span', {}, label))),
              ),
              ...(plan.meals.length
                ? plan.meals.map((meal) =>
                  h(
                    'div',
                    { class: 'portal-trainer-box' },
                    h(
                      'div',
                      { class: 'portal-trainer-label' },
                      h('span', {}, meal.meal_name),
                      h('span', {}, `${total(meal)} kcal`),
                    ),
                    ...meal.items.map((item) =>
                      h(
                        'div',
                        { class: 'portal-planned-row' },
                        h('span', {}, item.food_name),
                        h('span', { class: 'muted' }, `${item.portion_size} · ${item.calories} kcal`),
                      ),
                    ),
                  ),
                )
                : [h('div', { class: 'portal-empty' }, 'Your trainer has not added meals to this plan yet.')]),
            ),
          });
        }

        /**
         * Every past day of a month at a glance: a dot on each day food was logged,
         * coloured by how it landed against that day's budget (within 10% is on
         * target). Months step back as far as the member likes; a tapped day goes
         * to `onPick`. Budgets use today's goal, as the insights week does.
         */
        function openDietCalendar({ selected, onPick }) {
          const todayIso = today();
          const pad = (n) => String(n).padStart(2, '0');
          let year = Number(selected.slice(0, 4));
          let month = Number(selected.slice(5, 7)) - 1;
          // Months can be flipped faster than they load; only the latest may paint.
          let loadSeq = 0;
          const host = h('div', { class: 'portal-dcal' });

          const status = (d) => {
            if (!d?.entry_count) return '';
            const pct = d.budget > 0 ? d.calories / d.budget : 0;
            return pct > 1.1 ? ' over' : pct >= 0.9 ? ' on' : ' under';
          };

          const step = (delta) => {
            const next = new Date(year, month + delta, 1);
            year = next.getFullYear();
            month = next.getMonth();
            load();
          };

          function paint(byDate) {
            const monthKey = `${year}-${pad(month + 1)}`;
            const isCurrent = monthKey === todayIso.slice(0, 7);
            const daysInMonth = new Date(year, month + 1, 0).getDate();
            const startOffset = (new Date(year, month, 1).getDay() + 6) % 7; // week starts Monday
            const logged = byDate ? [...byDate.values()].filter((d) => d.entry_count) : [];
            const avg = logged.length ? Math.round(logged.reduce((sum, d) => sum + d.calories, 0) / logged.length) : 0;

            const cells = Array.from({ length: startOffset }, () => h('span', { class: 'portal-dcal-day empty' }));
            for (let day = 1; day <= daysInMonth; day++) {
              const iso = `${monthKey}-${pad(day)}`;
              cells.push(
                h(
                  'button',
                  {
                    type: 'button',
                    class: `portal-dcal-day${status(byDate?.get(iso))}${iso === selected ? ' selected' : ''}${iso === todayIso ? ' today' : ''}`,
                    disabled: iso > todayIso,
                    'aria-pressed': iso === selected ? 'true' : 'false',
                    onclick: () => {
                      closeModal();
                      onPick(iso);
                    },
                  },
                  h('span', {}, String(day)),
                  h('i'),
                ),
              );
            }

            clear(host).append(
              h(
                'div',
                { class: 'portal-dcal-head' },
                h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Previous month', onclick: () => step(-1) }, renderIcon('chevronLeft', { size: 18 })),
                h('strong', {}, new Date(year, month, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })),
                h(
                  'button',
                  { type: 'button', class: 'icon-btn', 'aria-label': 'Next month', disabled: isCurrent, onclick: () => step(1) },
                  renderIcon('chevronRight', { size: 18 }),
                ),
              ),
              h('div', { class: 'portal-dcal-grid portal-dcal-weekdays' }, ...['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => h('span', {}, d))),
              h('div', { class: `portal-dcal-grid${byDate ? '' : ' loading'}` }, ...cells),
              h(
                'p',
                { class: 'portal-dcal-summary' },
                !byDate
                  ? 'Loading…'
                  : logged.length
                    ? `${logged.length} day${logged.length === 1 ? '' : 's'} logged · avg ${avg.toLocaleString()} kcal`
                    : 'Nothing logged this month',
              ),
              h(
                'div',
                { class: 'portal-dcal-legend' },
                ...[['on', 'On target'], ['under', 'Under'], ['over', 'Over']].map(([tone, label]) => h('span', { class: tone }, h('i'), label)),
              ),
            );
          }

          async function load() {
            const seq = ++loadSeq;
            paint(null);
            const monthKey = `${year}-${pad(month + 1)}`;
            const end = monthKey === todayIso.slice(0, 7) ? todayIso : `${monthKey}-${pad(new Date(year, month + 1, 0).getDate())}`;
            try {
              const res = await api.portal.dietSummary({ end, days: Number(end.slice(8)) });
              if (seq === loadSeq) paint(new Map(res.days.map((d) => [d.log_date, d])));
            } catch (err) {
              if (seq === loadSeq) toast(err.message || 'Could not load this month', 'error');
            }
          }

          openModal({ title: 'Diet history', subtitle: 'Tap a day to see what you ate', className: 'portal-dcal-modal', body: host });
          load();
        }

        /** Each meal's rough share of the day's budget — what a meal's bar fills
         * towards ("of ~820"). The shares are a guide for pacing the day, not a
         * target the member set. Meals share one look: calories are the accent,
         * so no meal gets a colour of its own. */
        const MEAL_SHARE = { breakfast: 0.25, lunch: 0.35, dinner: 0.3, snack: 0.1, pre_workout: 0.1, post_workout: 0.1 };

        /** What the Diet tab last painted, so a reload after adding food animates
         * the gauge, macros and water from where they were rather than from zero. */
        let lastDietPaint = null;
        const DIET_MODE_KEY = 'gymbook.diet.gaugeMode';
        const readDietMode = () => {
          try {
            return localStorage.getItem(DIET_MODE_KEY) === 'eaten' ? 'eaten' : 'left';
          } catch {
            return 'left';
          }
        };
        const motionOff = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

        /** Runs `fn` two frames after `node` is in the document, so a style change
         * it makes is a transition rather than the first paint. */
        function afterMount(node, fn, tries = 90) {
          requestAnimationFrame(() => {
            if (node.isConnected) requestAnimationFrame(fn);
            else if (tries > 0) afterMount(node, fn, tries - 1);
          });
        }

        /** Rolls a number in `node` from `from` to `to`, eased, once mounted. */
        function rollNumber(node, from, to, fmt = (n) => Math.round(n).toLocaleString()) {
          node.textContent = fmt(motionOff() ? to : from);
          if (from === to || motionOff()) return;
          afterMount(node, () => {
            const start = performance.now();
            const tick = (now) => {
              const t = Math.min(1, (now - start) / 750);
              node.textContent = fmt(from + (to - from) * (1 - (1 - t) ** 3));
              if (t < 1) requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          });
        }

        /** A progress ring of `size` px; `from`/`to` are 0..1 and it sweeps between them. */
        function dietRing({ size, stroke, from, to, cls = '' }) {
          const r = (size - stroke) / 2;
          const c = 2 * Math.PI * r;
          const fill = svg('circle', {
            class: 'dt-ring-fill',
            cx: size / 2,
            cy: size / 2,
            r,
            fill: 'none',
            'stroke-width': stroke,
            'stroke-linecap': 'round',
            'stroke-dasharray': c.toFixed(2),
            style: `stroke-dashoffset:${(c * (1 - from)).toFixed(2)}`,
            transform: `rotate(-90 ${size / 2} ${size / 2})`,
          });
          const ring = svg(
            'svg',
            { class: `dt-ring ${cls}`, viewBox: `0 0 ${size} ${size}`, 'aria-hidden': 'true' },
            svg('circle', { class: 'dt-ring-track', cx: size / 2, cy: size / 2, r, fill: 'none', 'stroke-width': stroke }),
            to > 0 || from > 0 ? fill : null,
          );
          if (from !== to) afterMount(ring, () => { fill.style.strokeDashoffset = (c * (1 - to)).toFixed(2); });
          return ring;
        }

        /**
         * The day's calorie gauge: a 270° arc with a knob riding its end, the
         * number in the middle, and the budget in the gap at the bottom. It sweeps
         * from `prev` to `eaten`. Both readings (left / eaten) are in the DOM and
         * the hero's mode class picks one, so a tap flips it without a repaint.
         */
        function dietGauge({ eaten, budget, prev }) {
          const size = 220;
          const stroke = 16;
          const cx = size / 2;
          const r = cx - stroke / 2 - 4;
          const c = 2 * Math.PI * r;
          const arc = c * 0.75;
          const share = (v) => (budget > 0 ? Math.min(Math.max(v, 0) / budget, 1) : 0);
          const over = eaten > budget;
          const dash = (v) => `${(arc * share(v)).toFixed(2)} ${c.toFixed(2)}`;
          const turn = (v) => `rotate(${(270 * share(v)).toFixed(1)}deg)`;

          const fill = svg('circle', {
            class: `dt-gauge-fill${over ? ' over' : ''}`,
            cx,
            cy: cx,
            r,
            fill: 'none',
            'stroke-width': stroke,
            'stroke-linecap': 'round',
            style: `stroke-dasharray:${dash(prev)}`,
            transform: `rotate(135 ${cx} ${cx})`,
          });
          // The knob starts at the arc's 0 (135°) and the group turns it along.
          const knobAt = (deg) => [cx + r * Math.cos((deg * Math.PI) / 180), cx + r * Math.sin((deg * Math.PI) / 180)];
          const [kx, ky] = knobAt(135);
          const knob = svg(
            'g',
            { class: `dt-gauge-knob${eaten > 0 ? '' : ' idle'}`, style: `transform-origin:${cx}px ${cx}px;transform:${turn(prev)}` },
            svg('circle', { cx: kx, cy: ky, r: stroke / 2 + 2 }),
          );
          // Quarter ticks inside the arc.
          const ticks = [0.25, 0.5, 0.75].map((f) => {
            const deg = 135 + 270 * f;
            const a = (deg * Math.PI) / 180;
            const r1 = r - stroke / 2 - 7;
            const r2 = r1 - 5;
            return svg('line', {
              class: 'dt-gauge-tick',
              x1: cx + r1 * Math.cos(a),
              y1: cx + r1 * Math.sin(a),
              x2: cx + r2 * Math.cos(a),
              y2: cx + r2 * Math.sin(a),
            });
          });

          const leftNum = h('strong', { class: 'dt-gauge-num show-left' });
          const eatenNum = h('strong', { class: 'dt-gauge-num show-eaten' });
          const left = Math.round(budget - eaten);
          const prevLeft = Math.round(budget - prev);
          rollNumber(leftNum, Math.abs(prevLeft), Math.abs(left));
          rollNumber(eatenNum, Math.round(prev), Math.round(eaten));

          const node = h(
            'div',
            { class: 'dt-gauge' },
            svg(
              'svg',
              { viewBox: `0 0 ${size} ${size}`, 'aria-hidden': 'true' },
              svg(
                'defs',
                {},
                svg(
                  'linearGradient',
                  { id: 'dtGaugeGrad', x1: '0', y1: '1', x2: '1', y2: '0' },
                  svg('stop', { offset: '0', class: 'dt-grad-a' }),
                  svg('stop', { offset: '1', class: 'dt-grad-b' }),
                ),
              ),
              svg('circle', {
                class: 'dt-gauge-track',
                cx,
                cy: cx,
                r,
                fill: 'none',
                'stroke-width': stroke,
                'stroke-linecap': 'round',
                'stroke-dasharray': `${arc.toFixed(2)} ${c.toFixed(2)}`,
                transform: `rotate(135 ${cx} ${cx})`,
              }),
              ...ticks,
              fill,
              knob,
            ),
            h(
              'div',
              { class: 'dt-gauge-center' },
              h('span', { class: `dt-gauge-ico${over ? ' over' : ''}` }, renderIcon('flame', { size: 18, stroke: 2 })),
              leftNum,
              eatenNum,
              h('span', { class: 'dt-gauge-label show-left' }, left >= 0 ? 'kcal left' : 'kcal over'),
              h('span', { class: 'dt-gauge-label show-eaten' }, 'kcal eaten'),
            ),
            h('span', { class: 'dt-gauge-budget' }, `of ${Math.round(budget).toLocaleString()}`),
          );
          if (prev !== eaten) {
            afterMount(node, () => {
              fill.style.strokeDasharray = dash(eaten);
              knob.style.transform = turn(eaten);
            });
          }
          return node;
        }

        /** One macro as a ring tile; the hero's mode picks "left" or "eaten". */
        const macroTile = ({ tone, label, eaten, target, prev }) => {
          const share = (v) => (target > 0 ? Math.min(Math.max(v, 0) / target, 1) : 0);
          const pct = target > 0 ? Math.round((eaten / target) * 100) : 0;
          const left = Math.round(target - eaten);
          return h(
            'div',
            { class: `dt-macro ${tone}${eaten > target ? ' over' : ''}` },
            h(
              'div',
              { class: 'dt-macro-ring' },
              dietRing({ size: 50, stroke: 5, from: share(prev), to: share(eaten) }),
              h('span', {}, `${pct}%`),
            ),
            h(
              'div',
              { class: 'dt-macro-text' },
              h('small', {}, label),
              h('strong', { class: 'show-left' }, left >= 0 ? `${left}g` : `${-left}g`),
              h('strong', { class: 'show-eaten' }, `${Math.round(eaten)}g`),
              h('em', { class: 'show-left' }, left >= 0 ? `left of ${target}g` : 'over target'),
              h('em', { class: 'show-eaten' }, `of ${target}g`),
            ),
          );
        };

        async function renderDietTab() {
          const status = await api.portal.fitnessStatus();
          if (!status.has_access) return upgradeSheet(status, { onRefresh: () => switchTab('diet') });

          let logDate = dietDate;
          /* A week of days, oldest first — normally the one ending today. A day
             picked from the history calendar further back gets a week around it
             instead, so it is still there to show which day this is. */
          const weekEnd = logDate < addDays(today(), -6) ? addDays(logDate, 3) : today();
          const [plan, day, weights, week] = await Promise.all([
            api.portal.currentDiet(),
            api.portal.dietDay(logDate),
            api.portal.weightLog({ days: 90 }).catch(() => null),
            api.portal.dietSummary({ end: weekEnd, days: 7 }).catch(() => null),
          ]);
          const targets = plan.targets;
          // The gauge is measured against the day's whole budget: the goal plus the
          // share of exercise the member chose to eat back.
          const budgetTotal = day.budget.goal + day.budget.exercise;
          const ex = day.exercise;
          const openSettings = () =>
            openNutritionSettings({ onSaved: reload, gymName: gymDisplayName(ctx) }).catch((err) => toast(err.message || 'Could not open diet settings', 'error'));

          // Where the last paint of this same day left off: the starting point of
          // every sweep below. A different day (or the first open) starts at zero.
          const prev = lastDietPaint?.date === logDate
            ? lastDietPaint
            : { calories: 0, protein_g: 0, carbs_g: 0, fats_g: 0, water_ml: 0 };
          lastDietPaint = {
            date: logDate,
            calories: day.totals.calories,
            protein_g: day.totals.protein_g,
            carbs_g: day.totals.carbs_g,
            fats_g: day.totals.fats_g,
            water_ml: day.water_ml,
          };

          // `added` is the macros of a food entry that just went in — undefined for a
          // deletion or a water bump, which can only move totals away from target.
          // Comparing the pre-add snapshot still held in `day` against the delta
          // catches the exact moment a target is crossed without a second fetch.
          const reload = async (added) => {
            if (added) {
              const crossedCalories = day.totals.calories < budgetTotal
                && day.totals.calories + (added.calories || 0) >= budgetTotal;
              const crossedProtein = day.totals.protein_g < targets.target_protein_g
                && day.totals.protein_g + (added.protein_g || 0) >= targets.target_protein_g;
              if (crossedCalories || crossedProtein) sound.playTargetReached();
            }
            dietDate = logDate;
            await refreshTab('diet');
          };

          const body = h('div', { class: 'portal-tab-body portal-diet' });

          const pickDate = (iso) => {
            logDate = iso;
            reload();
          };

          /* Date strip: each day's number sits in a ring of how that day went
             against its budget — on target, under, or over at a glance. */
          const days = Array.from({ length: 7 }, (_, i) => addDays(weekEnd, i - 6));
          const weekByDate = new Map((week?.days ?? []).map((d) => [d.log_date, d]));
          let activePill;
          const strip = h(
            'div',
            { class: 'dt-week' },
            ...days.map((iso) => {
              const lbl = dayLabel(iso);
              const d = weekByDate.get(iso);
              const ratio = d?.entry_count && d.budget > 0 ? d.calories / d.budget : 0;
              const tone = !d?.entry_count ? '' : ratio > 1.1 ? ' over' : ratio >= 0.9 ? ' on' : ' under';
              const pill = h(
                'button',
                {
                  class: `dt-day${iso === logDate ? ' active' : ''}${iso === today() ? ' is-today' : ''}${tone}`,
                  type: 'button',
                  disabled: iso > today(),
                  'aria-pressed': iso === logDate ? 'true' : 'false',
                  'aria-label': longDate(iso),
                  onclick: () => pickDate(iso),
                },
                h('span', { class: 'dt-day-wd' }, iso === today() ? 'Today' : lbl.weekday),
                h(
                  'span',
                  { class: 'dt-day-ring' },
                  dietRing({ size: 36, stroke: 3, from: Math.min(ratio, 1), to: Math.min(ratio, 1) }),
                  h('strong', {}, String(lbl.day)),
                ),
              );
              if (iso === logDate) activePill = pill;
              return pill;
            }),
          );
          const kcalLeft = Math.round(budgetTotal - day.totals.calories);
          const gramsOf = (letter, eaten, target) => h('span', {}, `${letter} ${Math.round(eaten)}/${Math.round(target)}g`);
          const dates = h(
            'div',
            { class: 'portal-diet-dates pin-top' },
            h(
              'div',
              { class: 'portal-diet-datebar' },
              h('strong', {}, new Date(`${logDate}T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })),
              logDate !== today()
                ? h('button', { class: 'portal-diet-datebtn', type: 'button', onclick: () => pickDate(today()) }, 'Today')
                : null,
              h(
                'button',
                { class: 'portal-diet-datebtn', type: 'button', onclick: () => openDietCalendar({ selected: logDate, onPick: pickDate }) },
                renderIcon('calendar', { size: 15 }),
                h('span', {}, 'History'),
              ),
              h(
                'button',
                { class: 'portal-diet-datebtn icon', type: 'button', 'aria-label': 'Diet settings', title: 'Diet settings', onclick: openSettings },
                renderIcon('settings', { size: 16 }),
              ),
            ),
            strip,
            // The day in one line, hung under the pinned week once the gauge is gone.
            h(
              'div',
              { class: 'portal-diet-sum', 'aria-hidden': 'true' },
              h('strong', {}, kcalLeft >= 0 ? `${kcalLeft.toLocaleString()} kcal left` : `${Math.abs(kcalLeft).toLocaleString()} kcal over`),
              h(
                'span',
                {},
                gramsOf('P', day.totals.protein_g, targets.target_protein_g),
                gramsOf('C', day.totals.carbs_g, targets.target_carbs_g),
                gramsOf('F', day.totals.fats_g, targets.target_fats_g),
              ),
            ),
          );
          body.append(dates);
          // The week fits a normal phone, but a narrow one overflows and would open
          // on the oldest day. Deferred a frame: no scrollWidth until it is mounted.
          if (activePill) {
            requestAnimationFrame(() => {
              strip.scrollLeft = Math.max(0, activePill.offsetLeft + activePill.offsetWidth - strip.clientWidth);
            });
          }

          /* Hero: eaten | gauge | burned, then the three macros as rings. A tap on
             the gauge flips every reading between what is left and what is eaten,
             and the choice is remembered. Fibre, sugar and the budget sum live on
             the insights screen — this card stays one glance. */
          const openInsights = () =>
            openScreen({
              title: 'Nutrition insights',
              subtitle: logDate === today() ? 'Today' : longDate(logDate),
              render: () => buildNutritionInsights({ day, targets, logDate, mealSlots: MEAL_SLOTS, portionLabel }),
            });
          const hero = h('section', { class: `portal-diet-hero dt-hero mode-${readDietMode()}` });
          const toggleMode = () => {
            const next = hero.classList.contains('mode-eaten') ? 'left' : 'eaten';
            hero.classList.remove('mode-left', 'mode-eaten');
            hero.classList.add(`mode-${next}`);
            try {
              localStorage.setItem(DIET_MODE_KEY, next);
            } catch {
              // Private window: it just won't be remembered.
            }
          };
          // `alt` is what the stat reads in "eaten" mode, so it never repeats the
          // number in the middle of the gauge.
          const sideStat = ({ cls, icon, label, value, from, alt, onclick }) => {
            const reading = (r, show) => {
              const num = h('strong', { class: show });
              rollNumber(num, r.from, r.value);
              return [num, h('small', { class: show }, r.label)];
            };
            return h(
              onclick ? 'button' : 'div',
              { class: `dt-side ${cls}`, ...(onclick ? { type: 'button', onclick } : {}) },
              h('span', { class: 'dt-side-ico' }, renderIcon(icon, { size: 16, stroke: 2.1 })),
              ...(alt ? [...reading({ label, value, from }, 'show-left'), ...reading(alt, 'show-eaten')] : reading({ label, value, from }, '')),
            );
          };
          hero.append(
            h(
              'div',
              { class: 'dt-hero-row' },
              sideStat({
                cls: 'eaten',
                icon: 'utensils',
                label: 'Eaten',
                value: Math.round(day.totals.calories),
                from: Math.round(prev.calories),
                alt: kcalLeft >= 0
                  ? { label: 'Left', value: kcalLeft, from: Math.max(0, Math.round(budgetTotal - prev.calories)) }
                  : { label: 'Over', value: -kcalLeft, from: Math.max(0, Math.round(prev.calories - budgetTotal)) },
              }),
              h(
                'button',
                {
                  class: 'dt-gauge-btn',
                  type: 'button',
                  'aria-label': `${Math.round(day.totals.calories)} of ${Math.round(budgetTotal)} kcal eaten. Tap to switch between left and eaten.`,
                  onclick: toggleMode,
                },
                dietGauge({ eaten: day.totals.calories, budget: budgetTotal, prev: prev.calories }),
              ),
              sideStat({
                cls: 'burned',
                icon: 'activity',
                label: 'Burned',
                value: ex.total_burned,
                from: ex.total_burned,
                onclick: () => openExerciseSheet(),
              }),
            ),
            h(
              'div',
              { class: 'dt-macros' },
              macroTile({ tone: 'protein', label: 'Protein', eaten: day.totals.protein_g, target: targets.target_protein_g, prev: prev.protein_g }),
              macroTile({ tone: 'carbs', label: 'Carbs', eaten: day.totals.carbs_g, target: targets.target_carbs_g, prev: prev.carbs_g }),
              macroTile({ tone: 'fats', label: 'Fat', eaten: day.totals.fats_g, target: targets.target_fats_g, prev: prev.fats_g }),
            ),
            h(
              'button',
              { class: 'portal-insights-link', type: 'button', onclick: openInsights },
              h('span', { class: 'dt-insights-ico' }, renderIcon('barChart', { size: 16, stroke: 2.1 })),
              h('span', {}, 'Nutrition insights'),
              h('small', {}, 'Fibre, sugar & trends'),
              renderIcon('chevronRight', { size: 16 }),
            ),
          );
          body.append(hero);

          pinAfter(dates, hero);

          // Late in the day and well short on protein: one pack near them that
          // closes the gap. Once a day at most — closing it is "not today".
          const proteinLeft = Math.round(targets.target_protein_g - day.totals.protein_g);
          const gapKey = `gap:${logDate}`;
          if (logDate === today() && new Date().getHours() >= 15 && proteinLeft >= 20 && !shopSnoozed(gapKey)) {
            const gapSlot = h('div', { class: 'portal-gap-slot' });
            body.append(gapSlot);
            api.portal
              .gapPicks(proteinLeft)
              .then((res) => {
                if (!res.picks.length || !gapSlot.isConnected) return;
                gapSlot.append(
                  gapPickCard(res, {
                    eatenProtein: day.totals.protein_g,
                    targetProtein: targets.target_protein_g,
                    onClose: () => {
                      snoozeShop(gapKey, DAY_MS);
                      gapSlot.remove();
                    },
                  }),
                );
              })
              .catch(() => { });
          }

          const askCoach = () =>
            openCoachSheet({
              ...coachHandlers(),
              screen: 'diet',
              // "Track foods" on a meal plan: the coach makes way for Quick track,
              // open on that plan.
              onTrackPlan: (saved) => {
                closeModal();
                openFoodSearch({ logDate, onAdded: reload, startTab: 'plans', openPlanId: saved.id });
              },
            });

          /** Leaves the sheet before the tab repaints underneath it, so nothing
           * stale is left on screen. */
          const fromSheet = (fn) => () => {
            closeModal();
            fn();
          };

          function openExerciseSheet() {
            const { wearable } = ex;
            const exRow = ({ icon, name, meta, kcal, onRemove }) =>
              h(
                'div',
                { class: 'portal-ex-row' },
                h('span', { class: 'portal-ex-ico' }, artIcon(icon, { size: 22 })),
                h('div', { class: 'portal-ex-text' }, h('strong', {}, name), h('small', {}, meta)),
                h('span', { class: 'portal-ex-kcal' }, `${kcal} kcal`),
                onRemove
                  ? h(
                    'button',
                    {
                      class: 'icon-btn',
                      type: 'button',
                      'aria-label': `Remove ${name}`,
                      onclick: async (event) => {
                        event.currentTarget.disabled = true;
                        try {
                          await onRemove();
                          closeModal();
                          toast(`${name} removed`);
                          await reload();
                        } catch (err) {
                          toast(err.message || 'Could not remove that', 'error');
                          event.currentTarget.disabled = false;
                        }
                      },
                    },
                    renderIcon('close', { size: 14 }),
                  )
                  : null,
              );
            const addbackNote = ex.addback_pct === 0
              ? 'Not added to your food budget — change this in Diet settings.'
              : ex.addback_pct === 50
                ? `Half added to your food budget: +${ex.credited} kcal.`
                : `Added to your food budget: +${ex.credited} kcal.`;

            openModal({
              title: 'Exercise',
              subtitle: `${ex.total_burned} kcal burned`,
              body: h(
                'div',
                { class: 'portal-ex-sheet' },
                ...ex.workouts.map((w) =>
                  exRow({ icon: 'weight', name: w.workout_name, meta: `Workout · ${minutesLabel(w.duration_seconds)}`, kcal: w.calories }),
                ),
                ...ex.activities.map((a) =>
                  exRow({ icon: 'activity', name: a.name, meta: `${a.duration_minutes} min`, kcal: a.calories, onRemove: () => api.portal.deleteActivity(a.id) }),
                ),
                wearable
                  ? exRow({
                    icon: 'heartPulse',
                    name: 'Watch & phone',
                    meta: [
                      wearable.steps !== null ? `${wearable.steps.toLocaleString()} steps` : null,
                      wearable.active_calories !== null ? `${wearable.active_calories.toLocaleString()} kcal active` : null,
                    ].filter(Boolean).join(' · '),
                    kcal: wearable.extra,
                  })
                  : null,
                wearable?.active_calories != null
                  ? h(
                    'small',
                    { class: 'portal-ex-note' },
                    `Only what your watch counted beyond the ~${wearable.daily_life_allowance.toLocaleString()} kcal of everyday movement your goal already includes, and never on top of workouts logged here.`,
                  )
                  : null,
                ex.workouts.length || ex.activities.length || wearable?.extra
                  ? h('small', { class: 'portal-ex-note' }, addbackNote)
                  : h('div', { class: 'portal-ex-empty' }, 'Nothing yet. Workouts you finish in the app appear here on their own.'),
                h(
                  'button',
                  {
                    class: 'portal-add-food',
                    type: 'button',
                    onclick: fromSheet(() =>
                      openActivitySheet({ logDate, onAdded: reload }).catch((err) => toast(err.message || 'Could not open that', 'error')),
                    ),
                  },
                  h('span', { class: 'portal-add-ico' }, renderIcon('plus', { size: 13, stroke: 2.4 })),
                  'Log activity',
                ),
              ),
            });
          }

          const latestWeight = weights?.latest ?? null;
          const unit = weightUnit.get();
          const firstWeight = weights?.items[0];
          const weightChange = latestWeight && firstWeight && firstWeight.log_date !== latestWeight.log_date
            ? Math.round((toDisplayWeight(latestWeight.weight_kg) - toDisplayWeight(firstWeight.weight_kg)) * 10) / 10
            : null;
          const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${Math.abs(n)} ${unit}`;

          function openWeightTrend() {
            const points = weights.items.map((w) => ({ date: w.log_date, value: toDisplayWeight(w.weight_kg) }));
            const readout = h('div', { class: 'portal-weight-readout' });
            const sub = [
              weightChange !== null ? `${signed(weightChange)} since ${shortDate(firstWeight.log_date)}` : null,
              weights.goal_weight_kg ? `goal ${weightLabel(weights.goal_weight_kg)}` : null,
            ].filter(Boolean).join(' · ');

            openModal({
              title: 'Weight',
              subtitle: sub || weightLabel(latestWeight.weight_kg),
              body: h(
                'div',
                { class: 'portal-ex-sheet' },
                points.length >= 2
                  ? h(
                    'div',
                    { class: 'portal-weight-chart' },
                    progressChart(points, {
                      format: (v) => String(Math.round(v * 10) / 10),
                      onSelect: (i) => {
                        readout.textContent = `${points[i].value} ${unit} · ${shortDate(points[i].date)}`;
                      },
                    }),
                    readout,
                  )
                  : h('div', { class: 'portal-ex-empty' }, 'Log another weigh-in to start your trend line.'),
                h(
                  'button',
                  { class: 'portal-add-food', type: 'button', onclick: fromSheet(() => openWeighIn({ weights, onSaved: reload })) },
                  h('span', { class: 'portal-add-ico' }, renderIcon('plus', { size: 13, stroke: 2.4 })),
                  'Log weight',
                ),
              ),
            });
          }

          /* Exercise, weight and where today's targets come from: one row of tiles
             with the detail in sheets, so the meals sit close under the summary —
             logging food is what this tab is opened for most. */
          const quickTile = ({ tone, icon, label, value, note, onclick }) =>
            h(
              'button',
              { class: `dt-tile ${tone}`, type: 'button', onclick },
              h(
                'span',
                { class: 'dt-tile-top' },
                h('span', { class: 'dt-tile-ico' }, renderIcon(icon, { size: 17, stroke: 2.1 })),
                renderIcon('chevronRight', { size: 14, stroke: 2.2 }),
              ),
              h('small', {}, label),
              h('strong', {}, value),
              h('em', {}, note),
            );
          const exerciseCount = ex.workouts.length + ex.activities.length;
          const targetsTile = plan.target_source === 'trainer' && plan.plan
            ? quickTile({ tone: 'plan', icon: 'target', label: 'Plan', value: plan.plan.name, note: `${targets.target_calories} kcal`, onclick: () => openPlanSheet(plan.plan, targets) })
            : quickTile({
              tone: 'plan',
              icon: plan.target_source === 'own' ? 'user' : 'target',
              label: 'Targets',
              value: `${targets.target_calories} kcal`,
              note: plan.target_source === 'own' ? 'Your own' : 'Set yours',
              onclick: openSettings,
            });
          body.append(
            h(
              'div',
              { class: 'dt-tiles' },
              quickTile({
                tone: 'exercise',
                icon: 'activity',
                label: 'Exercise',
                value: ex.total_burned ? `${ex.total_burned} kcal` : 'None yet',
                note: exerciseCount ? `${exerciseCount} logged` : 'Tap to log',
                onclick: openExerciseSheet,
              }),
              weights
                ? quickTile({
                  tone: 'weight',
                  icon: 'weight',
                  label: 'Weight',
                  value: latestWeight ? weightLabel(latestWeight.weight_kg) : 'Not logged',
                  note: weightChange !== null ? signed(weightChange) : latestWeight ? shortDate(latestWeight.log_date) : 'Tap to log',
                  // Nothing to chart yet: straight to the weigh-in.
                  onclick: latestWeight ? openWeightTrend : () => openWeighIn({ weights, onSaved: reload }),
                })
                : null,
              targetsTile,
            ),
          );

          /* Water: a glass that fills with a moving surface, the count beside it. */
          const waterTarget = Math.max(1, targets.target_water_ml);
          const waterShare = (ml) => Math.min(Math.max(ml, 0) / waterTarget, 1);
          const glassesDone = Math.floor(day.water_ml / 250);
          const glassesGoal = Math.ceil(waterTarget / 250);
          const waterLeft = Math.max(0, waterTarget - day.water_ml);
          const bump = async (ml) => {
            try {
              await api.portal.logWater({ add_ml: ml, log_date: logDate });
              if (ml > 0) sound.playWaterLogged();
              await reload();
            } catch (err) {
              toast(err.message || 'Could not update your water', 'error');
            }
          };
          const waterFill = h('div', {
            class: `dt-water-fill${day.water_ml > 0 || prev.water_ml > 0 ? '' : ' is-dry'}`,
            style: `height:${(waterShare(prev.water_ml) * 100).toFixed(1)}%`,
          });
          if (prev.water_ml !== day.water_ml) {
            afterMount(waterFill, () => { waterFill.style.height = `${(waterShare(day.water_ml) * 100).toFixed(1)}%`; });
          }
          const waterNum = h('strong', {});
          rollNumber(waterNum, prev.water_ml, day.water_ml);
          body.append(
            h(
              'section',
              { class: `dt-water${day.water_ml >= waterTarget ? ' done' : ''}` },
              h(
                'div',
                { class: 'dt-water-glass', role: 'img', 'aria-label': `${day.water_ml} of ${waterTarget} ml` },
                waterFill,
                h('span', { class: waterShare(day.water_ml) >= 0.45 ? 'high' : '' }, `${Math.round(waterShare(day.water_ml) * 100)}%`),
              ),
              h(
                'div',
                { class: 'dt-water-main' },
                h(
                  'div',
                  { class: 'dt-water-head' },
                  h('small', {}, renderIcon('droplet', { size: 13, stroke: 2.2 }), 'Hydration'),
                  h('div', { class: 'dt-water-amount' }, waterNum, h('span', {}, `/ ${waterTarget.toLocaleString()} ml`)),
                  h(
                    'p',
                    {},
                    day.water_ml >= waterTarget
                      ? `Goal reached · ${glassesDone} glasses`
                      : `${glassesDone} of ${glassesGoal} glasses · ${waterLeft.toLocaleString()} ml to go`,
                  ),
                ),
                h(
                  'div',
                  { class: 'dt-water-actions' },
                  h('button', { class: 'dt-water-btn primary', type: 'button', onclick: () => bump(250) }, renderIcon('plus', { size: 15, stroke: 2.4 }), '250 ml'),
                  h('button', { class: 'dt-water-btn', type: 'button', onclick: () => bump(500) }, renderIcon('plus', { size: 15, stroke: 2.4 }), '500 ml'),
                  h(
                    'button',
                    { class: 'dt-water-btn ghost', type: 'button', 'aria-label': 'Remove 250 ml', disabled: day.water_ml <= 0, onclick: () => bump(-250) },
                    renderIcon('minus', { size: 15, stroke: 2.4 }),
                  ),
                ),
              ),
            ),
          );

          /* Meals */
          const plannedByMeal = new Map();
          for (const meal of plan.plan?.meals ?? []) {
            // The trainer's meal names are free text ("Pre-Workout", "Snack"); match
            // them to the four fixed log slots by the closest sensible key so the
            // recommendation shows up next to where the member actually logs it.
            const key = MEAL_SLOTS.find((slot) => meal.meal_name.toLowerCase().replace(/[^a-z]/g, '').includes(slot.key.replace('_', '')))?.key
              ?? 'snack';
            if (!plannedByMeal.has(key)) plannedByMeal.set(key, []);
            plannedByMeal.get(key).push(meal);
          }

          const visibleSlots = MEAL_SLOTS.filter(
            (slot) => ['breakfast', 'lunch', 'dinner', 'snack'].includes(slot.key)
              || day.meals[slot.key]?.length
              || plannedByMeal.has(slot.key),
          );
          const allEntries = visibleSlots.flatMap((slot) => day.meals[slot.key] ?? []);

          body.append(
            h(
              'div',
              { class: 'portal-meals-head' },
              h(
                'div',
                {},
                h('h3', { class: 'portal-section-title' }, 'Meals'),
                h(
                  'small',
                  {},
                  allEntries.length
                    ? `${allEntries.length} item${allEntries.length === 1 ? '' : 's'} · ${Math.round(day.totals.calories).toLocaleString()} kcal`
                    : 'Nothing tracked yet',
                ),
              ),
              plan.plan
                ? h(
                  'button',
                  { class: 'portal-link-btn', type: 'button', onclick: () => openPlanSheet(plan.plan, targets) },
                  'View plan',
                  renderIcon('arrowRight', { size: 15, stroke: 2.2 }),
                )
                : null,
            ),
          );

          const nowSlot = logDate === today() ? mealForNow() : null;
          const addTo = (slotKey) => openFoodSearch({ logDate, onAdded: reload, mealType: slotKey });
          const removeEntry = async (event, entry) => {
            const btn = event.currentTarget;
            btn.disabled = true;
            btn.closest('.dt-entry')?.classList.add('leaving');
            try {
              await api.portal.deleteFoodEntry(entry.id);
              sound.playFoodRemoved();
              await reload();
            } catch (err) {
              toast(err.message || 'Could not remove that', 'error');
              btn.disabled = false;
              btn.closest('.dt-entry')?.classList.remove('leaving');
            }
          };

          const timeline = h('div', { class: 'dt-meals' });
          for (const slot of visibleSlots) {
            const entries = day.meals[slot.key] ?? [];
            const planned = plannedByMeal.get(slot.key) ?? [];
            const sum = (field) => entries.reduce((total, e) => total + (Number(e[field]) || 0), 0);
            const eaten = Math.round(sum('calories'));
            const aim = Math.round((budgetTotal * (MEAL_SHARE[slot.key] ?? MEAL_SHARE.snack)) / 10) * 10;
            const fillPct = aim > 0 ? Math.min((eaten / aim) * 100, 100) : 0;
            const isNow = slot.key === nowSlot;
            const plannedItems = planned.flatMap((meal) => meal.items);
            const plannedKcal = plannedItems.reduce((total, item) => total + (Number(item.calories) || 0), 0);

            const meta = entries.length
              ? h(
                'span',
                { class: 'dt-meal-macros' },
                h('i', { class: 'protein' }, `P ${Math.round(sum('protein_g'))}`),
                h('i', { class: 'carbs' }, `C ${Math.round(sum('carbs_g'))}`),
                h('i', { class: 'fats' }, `F ${Math.round(sum('fats_g'))}`),
              )
              : h('span', { class: 'dt-meal-hint' }, `Aim for ~${aim.toLocaleString()} kcal`);

            timeline.append(
              h(
                'article',
                { class: `dt-meal${isNow ? ' is-now' : ''}${entries.length ? ' has-food' : ''}` },
                h(
                  'div',
                  { class: 'dt-meal-node', 'aria-hidden': 'true' },
                  slot.art
                    ? h('img', { class: 'dt-meal-art', src: `/images/meals/${slot.art}.webp`, alt: '', width: 32, height: 32, decoding: 'async' })
                    : renderIcon(slot.icon, { size: 18, stroke: 2.1 }),
                ),
                h(
                  'div',
                  { class: 'dt-meal-card' },
                  h(
                    'div',
                    { class: 'dt-meal-head' },
                    h(
                      'div',
                      { class: 'dt-meal-title' },
                      h('strong', {}, slot.label, isNow ? h('span', { class: 'dt-now' }, 'Now') : null),
                      meta,
                    ),
                    entries.length
                      ? h(
                        'div',
                        { class: 'dt-meal-kcal' },
                        h('strong', {}, eaten.toLocaleString()),
                        h('small', {}, `of ~${aim.toLocaleString()}`),
                      )
                      : null,
                    // An empty meal has the wide "Track …" button below instead.
                    entries.length || plannedItems.length
                      ? h(
                        'button',
                        { class: 'dt-meal-add', type: 'button', 'aria-label': `Add to ${slot.label}`, onclick: () => addTo(slot.key) },
                        renderIcon('plus', { size: 18, stroke: 2.4 }),
                      )
                      : null,
                  ),
                  entries.length ? h('div', { class: 'dt-meal-bar' }, h('i', { style: `width:${fillPct.toFixed(1)}%` })) : null,
                  entries.length
                    ? h(
                      'ul',
                      { class: 'dt-entries' },
                      ...entries.map((entry) =>
                        h(
                          'li',
                          { class: 'dt-entry' },
                          h(
                            'div',
                            { class: 'dt-entry-text' },
                            h('strong', {}, entry.food_name),
                            h(
                              'small',
                              {},
                              qualityBadge(entryQuality(entry)),
                              `${portionLabel(entry)} · P ${entry.protein_g}g · C ${entry.carbs_g}g · F ${entry.fats_g}g`,
                            ),
                          ),
                          h('span', { class: 'dt-entry-kcal' }, String(entry.calories)),
                          h(
                            'button',
                            { class: 'dt-entry-del', type: 'button', 'aria-label': `Remove ${entry.food_name}`, onclick: (event) => removeEntry(event, entry) },
                            renderIcon('close', { size: 13, stroke: 2.2 }),
                          ),
                        ),
                      ),
                    )
                    : null,
                  plannedItems.length
                    ? h(
                      'details',
                      { class: 'dt-suggest', ...(entries.length ? {} : { open: true }) },
                      h(
                        'summary',
                        {},
                        renderIcon('sparkle', { size: 14, stroke: 2.2 }),
                        h('span', {}, 'Your trainer suggests'),
                        h('small', {}, `${plannedItems.length} · ${Math.round(plannedKcal)} kcal`),
                        renderIcon('chevronDown', { size: 15, stroke: 2.2 }),
                      ),
                      ...plannedItems.map((item) =>
                        h(
                          'div',
                          { class: 'dt-suggest-row' },
                          h('span', {}, item.food_name),
                          h('small', {}, `${item.portion_size} · ${item.calories} kcal`),
                        ),
                      ),
                    )
                    : null,
                  !entries.length && !plannedItems.length
                    ? h(
                      'button',
                      { class: 'dt-meal-empty', type: 'button', onclick: () => addTo(slot.key) },
                      renderIcon('search', { size: 15, stroke: 2.2 }),
                      `Track ${slot.label.toLowerCase()}`,
                    )
                    : null,
                ),
              ),
            );
          }
          body.append(timeline);

          // A sibling of the tab body rather than inside it: the body's entry
          // animation transforms it, and a transformed ancestor would pin the
          // fixed-position button to the body instead of the screen. Ask Coach is
          // for today only — the coach reads today's food against the targets, so
          // on a past day its answer would be about the wrong day.
          return h(
            'div',
            { class: 'portal-diet-wrap' },
            body,
            logDate === today() ? coachFab('diet', askCoach) : null,
            dietFab({ logDate, onAdded: reload }),
          );
        }

        /** What the coach's cards can do wherever it is opened from; a screen adds
         * its own (a running workout's next set, say) or replaces one. */
        function coachHandlers() {
          let changed = false;
          return {
            unit: weightUnit.get(),
            weightLabel,
            onTrackPlan: async (saved) => {
              closeModal();
              dietDate = today();
              await switchTab('diet');
              if (active === 'diet' && !screenOpen) {
                openFoodSearch({ logDate: today(), onAdded: () => refreshTab('diet'), startTab: 'plans', openPlanId: saved.id });
              }
            },
            onStartWorkout: async (card) => {
              if (activeSession.read()) {
                toast('Finish the workout you have running first', 'error');
                return false;
              }
              // Last time's sets for each exercise, as a plan's own day brings.
              const known = new Map();
              try {
                for (const item of (await api.portal.exercises()).items) known.set(item.name, item);
              } catch {
                // Offline: it starts without them.
              }
              const pick = (field) => Object.fromEntries(card.exercises.map((e) => [e.exercise_name, known.get(e.exercise_name)?.[field] ?? null]));
              closeModal();
              startWorkoutSession({
                name: card.name,
                day: { exercises: card.exercises.map((e) => ({ ...known.get(e.exercise_name), ...e })) },
                previous: pick('previous'),
                lastSession: pick('last_session'),
                loggedWeights: pick('logged_weights'),
              });
              return true;
            },
            // The builder belongs to the Workout tab, whichever tab this is.
            onOpenPlan: async (plan) => {
              closeModal();
              await switchTab('workout');
              if (active === 'workout') openPlanEditor(plan);
            },
            // The screen underneath shows what a card just logged. Never while a
            // workout is on it: that is repainted by the logger alone.
            onChanged: (type) => {
              if (changed || ['workout', 'plan', 'next_set', 'swap', 'memory'].includes(type)) return;
              if (screenOpen || !['home', 'diet'].includes(active)) return;
              changed = true;
              setTimeout(() => {
                changed = false;
                if (!screenOpen && ['home', 'diet'].includes(active)) refreshTab(active);
              }, 400);
            },
          };
        }

        const openCoachFromHome = (opts = {}) => openCoachSheet({ ...coachHandlers(), screen: 'home', ...opts });

        /**
         * Home's coach: today in a line, this week, the one thing most worth
         * knowing, and the questions people open it for. Its slot stays empty for a
         * member or gym without the coach.
         */
        function coachHomeCard() {
          const slot = h('div', { class: 'coach-home-slot' });
          if (isLibrary() || isCoaching()) return slot;
          api.portal
            .coachBrief()
            .then(({ brief }) => {
              const insight = brief.insights[0];
              slot.replaceChildren(
                h(
                  'section',
                  { class: 'coach-home', 'aria-label': 'Your AI coach' },
                  h(
                    'div',
                    { class: 'coach-home-head' },
                    h(
                      'span',
                      { class: 'coach-home-face' },
                      h(
                        'span',
                        { class: 'coach-home-face-in' },
                        renderIcon('sparkle', { size: 20, stroke: 2 }),
                        h('img', { src: '/images/coach/coach-avatar.webp', alt: '', decoding: 'async', onerror: (e) => e.currentTarget.remove() }),
                      ),
                      h('i', { class: 'coach-home-live', 'aria-hidden': 'true' }),
                    ),
                    h(
                      'div',
                      { class: 'coach-home-text' },
                      // The week's count lives in the streak card just below, so not here too.
                      h('div', { class: 'coach-home-name' }, h('strong', {}, 'AI Coach')),
                      h('p', {}, brief.headline),
                    ),
                  ),
                  insight
                    ? h(
                      'button',
                      { class: 'coach-insight', type: 'button', onclick: () => openCoachFromHome({ initialQuestion: insight.ask }) },
                      h('span', { class: 'coach-insight-ico' }, renderIcon(insight.icon, { size: 18, stroke: 2.1 })),
                      h('span', { class: 'coach-insight-text' }, h('strong', {}, insight.title), h('small', {}, insight.text)),
                      renderIcon('chevronRight', { size: 16, stroke: 2.2 }),
                    )
                    : null,
                  h(
                    'div',
                    { class: 'coach-home-ask' },
                    h(
                      'button',
                      { class: 'coach-home-box', type: 'button', onclick: () => openCoachFromHome() },
                      renderIcon('sparkle', { size: 18, stroke: 2.2 }),
                      h('span', {}, 'Ask your coach anything…'),
                    ),
                    h(
                      'button',
                      { class: 'coach-home-scan', type: 'button', 'aria-label': 'Scan a meal', title: 'Scan a meal', onclick: () => openCoachFromHome({ scan: true }) },
                      renderIcon('camera', { size: 20, stroke: 2 }),
                    ),
                  ),
                  h(
                    'div',
                    { class: 'coach-chips' },
                    ...brief.prompts
                      .filter((p) => p.icon !== 'camera')
                      .slice(0, 4)
                      .map((p) =>
                        h(
                          'button',
                          { class: 'coach-chip', type: 'button', onclick: () => openCoachFromHome({ initialQuestion: p.text }) },
                          renderIcon(p.icon, { size: 16, stroke: 2.2 }),
                          h('span', {}, p.text),
                        ),
                      ),
                  ),
                ),
              );
            })
            .catch(() => {
              // No add-on, switched off, or offline: Home simply has no coach card.
            });
          return slot;
        }

        // Screens whose coach button has already shown its label this visit.
        const coachPeeked = new Set();

        /**
         * Ask Coach as a floating button, so the coach is one tap away however far
         * down the screen is scrolled. The slot stays empty unless this gym has the
         * coach. The first time a screen shows it, its label slides out for a few
         * seconds so the member knows what the face is.
         */
        function coachFab(screen, onOpen) {
          const slot = h('div', { class: 'coach-fab-slot' });
          coachStatus().then((s) => {
            if (!s.enabled) return;
            const peek = !coachPeeked.has(screen);
            coachPeeked.add(screen);
            slot.replaceChildren(
              h(
                'button',
                { class: `coach-fab${peek ? ' peek' : ''}`, type: 'button', title: 'Ask Coach', 'aria-label': 'Ask Coach', onclick: onOpen },
                h('span', { class: 'coach-fab-label', 'aria-hidden': 'true' }, 'Ask Coach'),
                h(
                  'span',
                  { class: 'coach-fab-face' },
                  renderIcon('sparkle', { size: 24, stroke: 2 }),
                  // The sparkle stands in until the face loads, or if it never does.
                  h('img', { src: '/images/coach/coach-avatar.webp', alt: '', decoding: 'async', onerror: (e) => e.currentTarget.remove() }),
                ),
              ),
            );
          });
          return slot;
        }

        /**
         * The Diet tab's floating + : every way food goes in starts here, on the
         * meal the clock suggests. Quick track is the slot a typed or spoken "what
         * did you eat" will live in once that exists.
         */
        function dietFab({ logDate, onAdded }) {
          const fab = h(
            'button',
            { class: 'diet-fab', type: 'button', 'aria-label': 'Track food', 'aria-expanded': 'false', 'aria-haspopup': 'menu' },
            renderIcon('plus', { size: 26, stroke: 2.4 }),
          );
          const onKey = (event) => {
            if (event.key === 'Escape') setOpen(false);
          };
          const item = (icon, title, note, onclick) =>
            h(
              'button',
              {
                class: 'diet-fab-item',
                type: 'button',
                role: 'menuitem',
                onclick: () => {
                  setOpen(false);
                  onclick();
                },
              },
              h('span', { class: 'diet-fab-ico' }, renderIcon(icon, { size: 20, stroke: 2 })),
              h('span', { class: 'diet-fab-text' }, h('strong', {}, title), h('small', {}, note)),
            );
          const menu = h(
            'div',
            { class: 'diet-fab-menu', role: 'menu', 'aria-label': 'Track food' },
            item('search', 'Quick track', 'Search, recents & favourites', () => openFoodSearch({ logDate, onAdded })),
            item('scan', 'Scan barcode', 'Packaged food from its label', () => openFoodSearch({ logDate, onAdded, startOn: 'scan' })),
            item('utensils', 'My meal plans', 'Track a saved plan, food by food', () => openFoodSearch({ logDate, onAdded, startTab: 'plans' })),
          );
          const layer = h('div', { class: 'diet-fab-layer', onclick: (event) => event.target === layer && setOpen(false) }, menu);

          let backLayer = null;
          function setOpen(open) {
            layer.classList.toggle('open', open);
            fab.classList.toggle('open', open);
            fab.setAttribute('aria-expanded', String(open));
            if (open) document.addEventListener('keydown', onKey);
            else document.removeEventListener('keydown', onKey);
            // The phone's back closes the open menu, not the app.
            if (open && !backLayer) {
              backLayer = pushBackLayer(() => {
                backLayer = null;
                if (!layer.isConnected) return false;
                setOpen(false);
              });
            } else if (!open) {
              removeBackLayer(backLayer);
              backLayer = null;
            }
          }
          fab.addEventListener('click', () => setOpen(!fab.classList.contains('open')));

          return h('div', {}, layer, fab);
        }

        /* --------------------------------------------------------- Notifications */

        /** /api/portal/notifications/config, once per portal instance (refreshed by
         * the Notifications & Sounds screen). Null until it lands — enabling needs its public key. */
        let pushConfig = null;
        let unread = 0;
        const bellBadge = h('span', { class: 'portal-bell-badge', hidden: true });

        function setUnread(count) {
          unread = Math.max(0, Number(count) || 0);
          bellBadge.hidden = unread === 0;
          bellBadge.textContent = unread > 9 ? '9+' : String(unread);
          push.setAppBadge(unread);
        }

        async function loadPushConfig({ refresh = false } = {}) {
          if (pushConfig && !refresh) return pushConfig;
          pushConfig = await api.portal.notifications.config();
          setUnread(pushConfig.unread);
          return pushConfig;
        }

        // The bell's count, and this device's subscription re-sent so the server
        // keeps up with anything the browser rotated while the app was closed — or
        // registered again after signing back in. Home's reminder card waits for it,
        // so it never asks about notifications that are about to come back on.
        const pushSynced = loadPushConfig()
          .then((config) => push.syncPushSubscription(config.public_key))
          .catch(() => false);

        // Coming back to the app (from the lock screen, another app) is when the
        // bell is most likely stale — announcements reach the notification center
        // whether or not this device gets pushes.
        const refreshUnread = () => {
          if (document.visibilityState !== 'visible' || !memberSession.token) return;
          api.portal.notifications
            .list({ limit: 1 })
            .then((res) => setUnread(res.unread))
            .catch(() => { });
        };
        document.addEventListener('visibilitychange', refreshUnread);

        detachPushListener?.();
        detachPushListener = push.onPushMessage((notification, foreground) => {
          if (notification.celebrate) {
            // A check-in push has no notification-center row, so the count stands.
            if (Number.isFinite(notification.unread)) setUnread(notification.unread);
            if (foreground) onDoorCheckIn({ ...notification.celebrate, title: notification.title, body: notification.body });
            return;
          }
          setUnread(Number.isFinite(notification.unread) ? notification.unread : unread + 1);
          if (!foreground) return;
          // sw.js left the system notification silent because the app is on
          // screen; this is the sound and buzz in its place.
          sound.playNotification({ urgent: Boolean(notification.urgent) });
          toast(notification.title || 'New notification', notification.urgent ? 'error' : 'info');
        });
        const detachMessages = detachPushListener;
        detachPushListener = () => {
          detachMessages();
          document.removeEventListener('visibilitychange', refreshUnread);
        };

        /**
         * Asks for permission and registers this device. Must be called straight
         * from a tap — see enablePush() in push.js for why.
         * @returns {Promise<boolean>} whether notifications ended up on.
         */
        async function turnOnPush() {
          if (!pushConfig) {
            loadPushConfig().catch(() => { });
            toast('Still loading — try again in a moment', 'info');
            return false;
          }
          try {
            await push.enablePush(pushConfig.public_key);
            await loadPushConfig({ refresh: true });
            toast('Notifications are on for this device');
            return true;
          } catch (err) {
            toast(err.message || 'Could not turn on notifications', err.code === 'dismissed' ? 'info' : 'error');
            return false;
          }
        }

        /**
         * The Android app's first launch: Android's own notification prompt, then
         * Health Connect's permission screen, straight after the first sign-in — so
         * a new member is set up without hunting through Profile for either. Once
         * per install (whatever the answers; both stay in Profile, and Home's card
         * covers notifications), and only for what is still undecided: a phone that
         * already allows notifications, or a member already connected to Health
         * Connect, is not asked again.
         *
         * The web portal never does this: browsers only show the prompt from a tap,
         * and quietly block a site that asks on load.
         */
        const PERMISSION_SETUP_KEY = 'gymbook.permissions.asked';
        function permissionSetupPending() {
          if (!isNativeApp) return false;
          try {
            return !localStorage.getItem(PERMISSION_SETUP_KEY);
          } catch {
            return false;
          }
        }

        async function runPermissionSetup() {
          if (!permissionSetupPending() || !content.isConnected || !memberSession.token) return;
          try {
            localStorage.setItem(PERMISSION_SETUP_KEY, String(Date.now()));
          } catch {
            return; // Cannot remember having asked: better not to ask on every launch.
          }

          await pushSynced;
          if (!content.isConnected) return;
          if (push.pushCapability() === 'ready' && push.permissionState() === 'default' && !push.pushTurnedOff()) {
            const config = await loadPushConfig().catch(() => null);
            if (config) {
              try {
                await push.enablePush(config.public_key);
                await loadPushConfig({ refresh: true }).catch(() => { });
              } catch (err) {
                // Saying no is an answer, not an error; Home's card asks again later.
                if (err.code === 'register') toast(err.message, 'error');
              }
            }
          }

          if (!content.isConnected || !healthConnectSupported || !TABS.some((tabDef) => tabDef.key === 'diet')) return;
          try {
            const { status, granted } = await healthConnectStatus();
            // Not installed (Android 13 and older): left to Connected apps, rather
            // than sending a new member off to the Play Store unasked.
            if (status !== 'available' || granted.length) return;
            // Also checks the gym offers it at all (a 402 lands in the catch).
            const { connections } = await api.portal.wearables();
            if (connections.some((c) => c.provider === HEALTH_CONNECT) || !content.isConnected) return;
            const result = await requestHealthConnectAccess();
            if (!result.granted?.length) return;
            await api.portal.connectWearable(HEALTH_CONNECT);
            toast('Health Connect connected');
            await syncHealthConnect();
          } catch {
            // Offline, no add-on, or Health Connect busy: Connected apps still works.
          }
        }

        /** Every notification the member has had, newest first. Opening it counts
         * as having seen them — the badge clears, the unread dots stay for this look. */
        async function openNotificationCenter() {
          const list = h('div', { class: 'portal-notif-list' }, h('div', { class: 'portal-loading' }, 'Loading…'));
          openModal({ title: 'Notifications', icon: 'bell', className: 'portal-notif-modal', body: list });

          let items;
          try {
            ({ items } = await api.portal.notifications.list({ limit: 50 }));
          } catch (err) {
            clear(list).append(h('p', { class: 'muted' }, err.message || 'Could not load notifications'));
            return;
          }
          if (items.some((item) => !item.read_at)) {
            api.portal.notifications
              .markRead()
              .then((res) => setUnread(res.unread))
              .catch(() => { });
          }

          if (!items.length) {
            clear(list).append(
              h(
                'div',
                { class: 'portal-notif-empty' },
                renderIcon('bell', { size: 34 }),
                h('strong', {}, 'You’re all caught up'),
                h('p', {}, isLibrary() ? 'Renewal reminders and announcements will appear here.' : 'Reminders and gym announcements will appear here.'),
              ),
            );
            return;
          }

          const reachable = new Set([...TABS.map((tab) => tab.key), 'pass', 'pay', 'schedule', ...(isCoaching() ? ['attendance', 'materials', 'fees', 'live'] : [])]);
          clear(list).append(
            ...items.map((item) => {
              const style = NOTIFICATION_STYLE[item.category] ?? NOTIFICATION_STYLE.announcement;
              const target = reachable.has(item.screen) || item.screen === 'coach' ? item.screen : null;
              const parts = [
                h('span', { class: 'portal-notif-ico' }, artIcon(style.icon, { size: 28 })),
                h(
                  'span',
                  { class: 'portal-notif-text' },
                  h('strong', {}, item.title),
                  h('span', {}, item.body),
                  item.image_url
                    ? h('img', { class: 'portal-notif-img', src: `${pathPrefix}${item.image_url}`, alt: '', loading: 'lazy' })
                    : null,
                  h('small', {}, relativeTime(item.created_at)),
                ),
                item.read_at ? null : h('i', { class: 'portal-notif-dot', 'aria-label': 'New' }),
              ];
              const cls = `portal-notif tone-${style.tone}${item.read_at ? '' : ' unread'}${item.urgent ? ' urgent' : ''}`;
              return target
                ? h(
                  'button',
                  {
                    class: cls,
                    type: 'button',
                    onclick: () => {
                      closeModal();
                      if (target === 'coach') openCoachFromHome();
                      else switchTab(target);
                    },
                  },
                  ...parts,
                )
                : h('div', { class: cls }, ...parts);
            }),
          );
        }

        /**
         * Home's "turn on reminders" card, for whichever way this member is missing
         * out: never asked, switched off from Profile, blocked in the browser, or on
         * an iPhone that needs the app installed first.
         *
         * A card rather than asking on load: a cold permission prompt is mostly
         * denied, and a denial is final. "Not now" snoozes it for longer each time
         * (push.snoozePrimer), so it comes back without nagging.
         *
         * Returns its slot straight away and fills it once the service worker has
         * said whether this device is subscribed, so Home never waits on that.
         */
        function pushPrimerSlot() {
          const slot = h('div', { class: 'portal-push-slot' });
          if (push.primerDue()) {
            pushPrimerCard()
              .then((card) => card && slot.append(card))
              .catch(() => { });
          }
          return slot;
        }

        async function pushPrimerCard() {
          await pushSynced;
          // The first-launch permission prompt is on its way: no card under it.
          if (permissionSetupPending()) return null;
          const capability = push.pushCapability();
          let mode;
          if (capability === 'ios-install') mode = 'install';
          else if (capability === 'denied') mode = 'blocked';
          else if (capability === 'ready') {
            const granted = push.permissionState() === 'granted';
            if (granted && (await push.currentSubscription().catch(() => null))) return null;
            // "You turned them off" only for a member who did, from Profile — not
            // after signing out and back in, which turns them back on by itself.
            mode = granted && push.pushTurnedOff() ? 'off' : 'ask';
          } else return null;

          const what = isLibrary()
            ? 'renewal reminders and announcements from the front desk, like closures and holiday hours'
            : personal
              ? 'water, meal and workout nudges'
              : 'water, meal and workout nudges, plus gym announcements like closures and holiday hours';
          const COPY = {
            ask: { title: 'Get reminders on this phone', text: `${what[0].toUpperCase()}${what.slice(1)}.`, action: 'Turn on' },
            off: {
              title: 'Notifications are off',
              text: `You turned them off on this phone, so you are missing ${what}.`,
              action: 'Turn back on',
            },
            blocked: {
              title: 'Notifications are blocked',
              text: `You are missing ${what}. ${PUSH_UNAVAILABLE.denied.sub}`,
              action: null,
            },
            install: {
              title: 'Get reminders on this phone',
              text: 'On iPhone, notifications work once the app is on your Home Screen. Add it, open it from there, then turn them on.',
              action: 'Add to Home Screen',
            },
          };
          const copy = COPY[mode];

          const card = h(
            'div',
            { class: `portal-push-primer is-${mode}` },
            h('span', { class: 'portal-push-primer-ico' }, artIcon(mode === 'blocked' ? 'alert' : 'bell', { size: 30 })),
            h('div', { class: 'portal-push-primer-text' }, h('strong', {}, copy.title), h('span', {}, copy.text)),
            h(
              'div',
              { class: 'portal-push-primer-actions' },
              copy.action
                ? h(
                  'button',
                  {
                    class: 'btn sm primary',
                    type: 'button',
                    onclick: async () => {
                      if (mode === 'install') {
                        promptInstall();
                        return;
                      }
                      if (await turnOnPush()) card.remove();
                    },
                  },
                  copy.action,
                )
                : null,
              h(
                'button',
                {
                  class: 'btn sm ghost',
                  type: 'button',
                  onclick: () => {
                    push.snoozePrimer();
                    card.remove();
                  },
                },
                copy.action ? 'Not now' : 'Got it',
              ),
            ),
          );
          return card;
        }

        /**
         * Home's "install the app" card, for members still using the portal in a
         * browser tab. Shown only where an install can actually happen (canInstall():
         * Chrome has offered its install prompt, or Safari on iPhone/iPad) — Chrome
         * stops offering it once the app is installed, so a member who installed
         * and then opened a link in the browser is not nagged.
         *
         * Live rather than decided once: Chrome's beforeinstallprompt often lands
         * after Home has rendered, and appinstalled should take the card away.
         *
         * Steps aside on an iPhone when the notification card is already asking
         * for the same Home Screen install, so Home never shows two of them.
         */
        function installPrimerSlot() {
          const slot = h('div', { class: 'portal-push-slot' });
          if (!installPrimerDue()) return slot;
          if (push.pushCapability() === 'ios-install' && push.primerDue()) return slot;

          let card = null;
          let unsubscribe = null;
          const detach = () => {
            unsubscribe?.();
            unsubscribe = null;
          };
          unsubscribe = onInstallChange((available) => {
            // A refreshed Home replaces this slot without a tab switch, so the
            // cleanup below never runs for it — let go once it has left the page.
            if (card && !slot.isConnected) return detach();
            if (available && !card) slot.append((card = installPrimerCard(() => detach())));
            else if (!available && card) {
              card.remove();
              card = null;
            }
          });
          registerCleanup(detach);
          return slot;
        }

        function installPrimerCard(onDone) {
          const name = gymDisplayName(ctx);
          const ios = isIos();
          const card = h(
            'div',
            { class: 'portal-push-primer is-install' },
            h('span', { class: 'portal-push-primer-ico' }, artIcon('download', { size: 30 })),
            h(
              'div',
              { class: 'portal-push-primer-text' },
              h('strong', {}, ios ? `Add ${name} to your Home Screen` : `Install the ${name} app`),
              h(
                'span',
                {},
                isLibrary()
                  ? 'Opens full screen in one tap, with your seat pass always ready at the desk.'
                  : personal
                    ? 'Opens full screen in one tap, with today’s workout and food log ready.'
                    : 'Opens full screen in one tap, with your gym pass always ready at the door.',
              ),
            ),
            h(
              'div',
              { class: 'portal-push-primer-actions' },
              h(
                'button',
                {
                  class: 'btn sm primary',
                  type: 'button',
                  onclick: async () => {
                    // iOS only gets the how-to modal back, so the card stays until
                    // the app is opened from the Home Screen (or "Not now").
                    if (await promptInstall()) {
                      card.remove();
                      onDone();
                    }
                  },
                },
                ios ? 'Show me how' : 'Install',
              ),
              h(
                'button',
                {
                  class: 'btn sm ghost',
                  type: 'button',
                  onclick: () => {
                    snoozeInstallPrimer();
                    card.remove();
                    onDone();
                  },
                },
                'Not now',
              ),
            ),
          );
          return card;
        }

        const PUSH_UNAVAILABLE = {
          denied: {
            title: 'Notifications are blocked',
            sub: isIos()
              ? 'Turn them on in Settings → Notifications → this app, then come back.'
              : 'Allow notifications for this site in your browser’s site settings, then come back.',
          },
          'ios-version': { title: 'Update your iPhone', sub: 'Notifications need iOS 16.4 or later.' },
          insecure: { title: 'Notifications unavailable', sub: 'They need the secure (https) address of this app.' },
          unsupported: { title: 'Notifications unavailable', sub: 'This browser cannot receive notifications. Try Chrome, Edge or Safari.' },
        };

        /** The Notifications card on the Notifications & Sounds screen: this
         * device's on/off state, then what to hear about. The category switches are
         * the member's, not the device's — they apply to every phone the member has
         * turned notifications on for. `repaint` redraws the screen after a change. */
        async function notificationSection(repaint) {
          let config;
          try {
            config = await loadPushConfig({ refresh: true });
          } catch {
            return null;
          }
          const capability = push.pushCapability();
          const subscription = capability === 'ready' ? await push.currentSubscription().catch(() => null) : null;
          const onHere = Boolean(subscription) && push.permissionState() === 'granted';
          const prefs = config.preferences;

          const toggle = (key) => async () => {
            try {
              config.preferences = await api.portal.notifications.savePreferences({ [key]: !prefs[key] });
            } catch (err) {
              toast(err.message || 'Could not save', 'error');
            }
            repaint();
          };

          let deviceRow;
          if (capability === 'ready') {
            const devices = config.devices;
            deviceRow = profileRow({
              icon: 'bell',
              tone: 'orange',
              title: 'Push notifications',
              sub: onHere
                ? `On for this device${devices > 1 ? ` · ${devices} devices in total` : ''}`
                : 'Off on this device — turn on to get reminders',
              control: settingsSwitch(onHere, 'Push notifications', async () => {
                if (onHere) {
                  // Sticks across sign-outs, until switched back on.
                  await push.disablePush({ turnedOff: true });
                  // Home will ask again, but not for a couple of days.
                  push.snoozePrimer();
                  toast('Notifications turned off for this device', 'info');
                } else {
                  await turnOnPush();
                }
                repaint();
              }),
            });
            // In a plain browser tab Android files every notification under
            // "Chrome · <domain>" with an Unsubscribe button; installed, they come
            // from the gym's own app. Only an install can change that.
            if (onHere && canInstall()) {
              deviceRow = [
                deviceRow,
                profileRow({
                  icon: 'download',
                  tone: 'blue',
                  title: 'Install the app',
                  sub: `So notifications come from ${gymDisplayName(ctx)}, not your browser`,
                  onclick: () => promptInstall(),
                }),
              ];
            }
          } else if (capability === 'ios-install') {
            deviceRow = profileRow({
              icon: 'download',
              tone: 'orange',
              title: 'Add to Home Screen first',
              sub: 'iPhone and iPad deliver notifications only to Home Screen apps (iOS 16.4+)',
              onclick: () => promptInstall(),
            });
          } else {
            const copy = PUSH_UNAVAILABLE[capability] ?? PUSH_UNAVAILABLE.unsupported;
            deviceRow = profileRow({ icon: 'alert', tone: 'rose', title: copy.title, sub: copy.sub });
          }

          const CATEGORY_ROWS = {
            water: { icon: 'droplet', tone: 'blue', title: 'Water reminders', sub: 'At set times, if you are behind your daily goal' },
            nutrition: { icon: 'utensils', tone: 'green', title: 'Meal tracking', sub: 'Around lunch and dinner, to log calories & macros' },
            workout: { icon: 'timer', tone: 'orange', title: 'Workout nudges', sub: 'When a session is left running without being finished' },
            announcements: {
              icon: 'bell',
              tone: 'purple',
              title: `${isLibrary() ? 'Library' : 'Gym'} announcements`,
              sub: 'Events and holiday hours — urgent closures always come through',
            },
            membership: { icon: 'crown', tone: 'orange', title: 'Renewal reminders', sub: 'Before your plan runs out' },
          };

          const testButton = h(
            'button',
            {
              class: 'portal-prof-test',
              type: 'button',
              disabled: !onHere,
              onclick: async (event) => {
                const button = event.currentTarget;
                button.disabled = true;
                try {
                  const res = await api.portal.notifications.test();
                  if (res.delivered > 0) toast(`Test sent to ${res.delivered} device${res.delivered === 1 ? '' : 's'}`);
                  else toast('The test could not be delivered — try turning notifications off and on again', 'error');
                } catch (err) {
                  toast(err.message || 'Could not send a test', 'error');
                } finally {
                  button.disabled = false;
                }
              },
            },
            h('span', { class: 'portal-prof-ico' }, artIcon('bell', { size: 32 })),
            h(
              'span',
              { class: 'portal-prof-text' },
              h('strong', {}, 'Send a test notification'),
              h('small', {}, onHere ? 'See how reminders look on this device' : 'Turn on notifications to try it'),
            ),
            h('span', { class: 'portal-prof-play' }, renderIcon('play', { size: 14 })),
          );

          return [
            h('h3', { class: 'portal-prof-label' }, 'Notifications'),
            h(
              'div',
              { class: 'portal-prof-card' },
              ...[deviceRow].flat(),
              ...config.categories.map((key) => {
                const row = CATEGORY_ROWS[key];
                return row
                  ? profileRow({ ...row, control: settingsSwitch(Boolean(prefs[key]), row.title, toggle(key)) })
                  : null;
              }),
              profileRow({
                icon: 'volume', tone: 'purple', title: 'Notification sound', sub: 'Play a sound when one arrives',
                control: settingsSwitch(Boolean(prefs.sound), 'Notification sound', toggle('sound')),
              }),
              profileRow({
                icon: 'smartphone', tone: 'green', title: 'Notification vibration', sub: 'Buzz when one arrives (Android)',
                control: settingsSwitch(Boolean(prefs.vibrate), 'Notification vibration', toggle('vibrate')),
              }),
              testButton,
            ),
          ];
        }

        /** The in-app Audio & Feedback card on the Notifications & Sounds screen.
         * These live on this device only (see sound.js). */
        let previewIndex = 0;
        function soundSection(repaint) {
          const soundOn = sound.getSoundEnabled();
          return [
            h('h3', { class: 'portal-prof-label' }, 'Audio & Feedback'),
            h(
              'div',
              { class: 'portal-prof-card' },
              profileRow({
                icon: 'volume', tone: 'orange', title: 'Sound effects', sub: 'Play sounds for actions and notifications',
                control: settingsSwitch(soundOn, 'Sound effects', () => {
                  sound.setSoundEnabled(!soundOn);
                  repaint();
                }),
              }),
              profileRow({
                icon: 'barChart', tone: 'purple', title: 'Volume', sub: 'Adjust app sound volume', className: 'has-segmented',
                control: volumeSegmented(sound.getSoundVolume(), (value) => {
                  sound.setSoundVolume(value);
                  repaint();
                }),
              }),
              profileRow({
                icon: 'timer', tone: 'blue', title: 'Rest timer sound', sub: 'Plays when a rest is over',
                value: sound.restEndSoundLabel(),
                onclick: () => openRestSoundPicker(repaint),
              }),
              profileRow({
                icon: 'smartphone', tone: 'green', title: 'Vibration', sub: 'Vibrate for important actions',
                control: settingsSwitch(sound.getHapticsEnabled(), 'Vibration', () => {
                  sound.setHapticsEnabled(!sound.getHapticsEnabled());
                  repaint();
                }),
              }),
              h(
                'button',
                {
                  class: 'portal-prof-test',
                  type: 'button',
                  disabled: !soundOn,
                  onclick: () => {
                    const key = sound.SOUND_PREVIEW_ORDER[previewIndex % sound.SOUND_PREVIEW_ORDER.length];
                    previewIndex += 1;
                    const label = sound.previewSound(key);
                    if (label) toast(`🔊 ${label}`);
                  },
                },
                h('span', { class: 'portal-prof-ico' }, artIcon('bell', { size: 32 })),
                h(
                  'span',
                  { class: 'portal-prof-text' },
                  h('strong', {}, 'Test sound'),
                  h('small', {}, soundOn ? 'Play a sample notification sound' : 'Turn sound effects on to preview'),
                ),
                h('span', { class: 'portal-prof-play' }, renderIcon('play', { size: 14 })),
              ),
            ),
          ];
        }

        /** Picks the "rest over" sound. Tapping one chooses it and plays it, so the
         * member hears each in turn without a separate preview button. */
        function openRestSoundPicker(repaintSettings) {
          const list = h('div', { class: 'portal-sound-pick' });
          const paintList = () => {
            const current = sound.getRestEndSound();
            // append() rather than replaceChildren: the native call would print the
            // empty hint slot as the text "null".
            append(clear(list), [
              sound.getSoundEnabled() ? null : h('p', { class: 'portal-sound-pick-hint' }, 'Sound effects are off — turn them on to hear these.'),
              sound.restEndSoundOptions().map(({ key, label, sub }) =>
                h(
                  'button',
                  {
                    class: `portal-sound-opt${key === current ? ' active' : ''}`,
                    type: 'button',
                    'aria-pressed': String(key === current),
                    onclick: () => {
                      sound.setRestEndSound(key);
                      sound.previewRestEndSound(key);
                      paintList();
                      repaintSettings();
                    },
                  },
                  h('span', { class: 'portal-sound-opt-play' }, renderIcon('play', { size: 14 })),
                  h('span', { class: 'portal-sound-opt-text' }, h('strong', {}, label), h('small', {}, sub)),
                  key === current ? h('span', { class: 'portal-sound-opt-check' }, renderIcon('check', { size: 18, stroke: 2.6 })) : null,
                ),
              ),
            ]);
          };
          paintList();
          openModal({ title: 'Rest timer sound', subtitle: 'Tap one to hear it', icon: 'timer', className: 'portal-sound-modal', body: list });
        }

        /** Profile → Notifications & Sounds: every alert, sound and vibration
         * setting on one screen of its own, so the Profile tab stays short. A
         * change redraws the screen in place — no "Loading…" flash, scroll kept. */
        function openAlertsScreen() {
          const wrap = h('div', { class: 'portal-prof portal-prof-screen' });
          const paint = async () => {
            const notifications = await notificationSection(paint);
            wrap.replaceChildren(...soundSection(paint), ...(notifications ?? []));
          };
          openScreen({
            title: 'Notifications & Sounds',
            subtitle: 'Reminders, alerts, sounds and vibration',
            render: async () => {
              await paint();
              return wrap;
            },
          });
        }

        /* ----------------------------------------------------------- Profile tab */

        function openChangePasswordModal() {
          openModal({
            title: 'Change your password',
            body: buildForm(
              [
                { name: 'current_password', label: 'Current password', type: 'password', required: true, full: true },
                {
                  name: 'new_password',
                  label: 'New password',
                  type: 'password',
                  required: true,
                  full: true,
                  hint: 'At least 8 characters — not your member ID or phone number.',
                },
                { name: 'confirm_password', label: 'Confirm new password', type: 'password', required: true, full: true },
              ],
              {
                submitLabel: 'Update password',
                onSubmit: async ({ confirm_password: confirm, ...values }) => {
                  if (confirm !== values.new_password) {
                    throw new ApiError(400, 'The passwords do not match', { confirm_password: 'Does not match the new password' });
                  }
                  await api.portal.changePassword(values);
                  toast('Password updated — your other devices were signed out');
                  closeModal();
                },
              },
            ),
          });
        }

        /** Profile → Privacy policy: the server's public page (src/legalPages.js),
         * which the Android app hands to the phone's browser like any off-site link. */
        function openPrivacyPolicy() {
          h('a', { href: publicPageUrl('/privacy'), target: '_blank', rel: 'noopener noreferrer' }).click();
        }

        /**
         * Profile → Delete account. The server deletes everything personal and
         * signs every device out (src/memberDeletion.js); this phone then forgets
         * the session. Password and a typed DELETE, so it is never one tap.
         */
        function openDeleteAccountModal() {
          const intro = h(
            'div',
            { class: 'portal-delete-intro' },
            h('p', {}, h('strong', {}, 'This permanently deletes your account. It cannot be undone.')),
            h(
              'p',
              { class: 'muted' },
              'Your profile, photo, workouts, diet and weight logs, Health Connect data, coach chats, bookings and check-ins are deleted, and every device is signed out. ',
              `${gymDisplayName(ctx)} keeps its record of payments you made, without your name or contact details. Your membership itself is not cancelled or refunded — speak to the front desk about that.`,
            ),
          );
          const form = buildForm(
            [
              { name: 'password', label: 'Your password', type: 'password', required: true, full: true },
              { name: 'confirm', label: 'Type DELETE to confirm', required: true, full: true },
            ],
            {
              submitLabel: 'Delete my account',
              onSubmit: async (values) => {
                if (values.confirm.trim().toUpperCase() !== 'DELETE') {
                  throw new ApiError(400, 'Type DELETE to confirm', { confirm: 'Type DELETE' });
                }
                await api.portal.deleteAccount(values);
                // The server already removed this phone's push token with the
                // account; this stops the phone itself asking for more.
                await push.disablePush().catch(() => { });
                detachPushListener?.();
                detachPushListener = null;
                syncLiveWorkout(null);
                clearWidgets();
                forgetThisMember();
                memberSession.clear();
                closeModal();
                toast('Your account was deleted');
                ctx.navigate('/portal/login');
              },
            },
          );
          openModal({ title: 'Delete your account?', body: h('div', {}, intro, form) });
        }

        /**
         * Back to the gym finder (store app only). The member stays signed in to
         * this gym, so switching back later is one tap — but its reminders stop,
         * since the app can only show one gym and a tap on another gym's
         * notification would open the wrong one.
         */
        function confirmSwitchGym() {
          confirmDialog({
            title: `Switch to another ${t('org')}?`,
            message: `You stay signed in to ${gymDisplayName(ctx)}, so switching back is quick — but its notifications stop on this phone until you come back to it.`,
            confirmLabel: `Switch ${t('org')}`,
            onConfirm: async () => {
              await push.disablePush().catch(() => { });
              await flushMemberSync();
              syncLiveWorkout(null);
              forgetGym();
            },
          });
        }

        /** Signs this device out — on the server too, so it drops off the Devices
         * list everywhere else. */
        async function signOut() {
          // Unsent cart or workout changes, and workouts finished offline, go up
          // while the token still works.
          await flushMemberSync();
          await syncQueuedWorkouts().catch(() => { });
          const queued = queuedWorkouts().length;
          // Still offline: signing out wipes this phone's copy (below), so the
          // member decides whether that is worth losing it over.
          if (queued || hasUnsyncedMemberState()) {
            const what = queued
              ? `${queued} finished workout${queued === 1 ? ' hasn’t' : 's haven’t'} synced to your account yet`
              : 'Some of your latest changes haven’t synced to your account yet';
            confirmDialog({
              title: 'Sign out without syncing?',
              message: `${what}. Signing out removes ${queued === 1 ? 'it' : 'them'} from this phone for good. Reconnect first to keep ${queued === 1 ? 'it' : 'them'}.`,
              confirmLabel: 'Sign out anyway',
              danger: true,
              onConfirm: finishSignOut,
            });
            return;
          }
          await finishSignOut();
        }

        async function finishSignOut() {
          // Before the token goes: the next person to sign in on this phone must not
          // receive this member's reminders.
          await push.disablePush().catch(() => { });
          await api.portal.endSession('current').catch(() => { });
          detachPushListener?.();
          detachPushListener = null;
          // The session stays saved to the account; only this phone stops showing it.
          syncLiveWorkout(null);
          clearWidgets();
          forgetThisMember();
          memberSession.clear();
          ctx.navigate('/portal/login');
        }

        /**
         * Wipes what this member left on the phone — the workout in progress,
         * queued workouts, a half-built plan, the offline copies — so a phone
         * shared at the gym hands none of it to whoever signs in next. Before
         * memberSession.clear(): the keys are found through the member's id.
         */
        function forgetThisMember() {
          restAlarm.disarm();
          clearMemberDeviceData();
          planDraftStore.clear();
        }

        /**
         * Profile → Devices: every phone and browser signed in to this account,
         * this one first. Signing one out locks it at its next request and stops its
         * reminders — what a member needs after losing a phone or signing in on a
         * friend's.
         */
        /**
         * Profile → Invite a friend: the member's own invite link, shared on
         * WhatsApp (or any app), and every friend who claimed it with where
         * they stand. The friend gets a free trial pass from the link
         * (views/invite.js); the reward lands on its own once they join and pay.
         */
        function openInviteScreen() {
          const wrap = h('div', { class: 'portal-prof portal-prof-screen portal-invite' });
          const STAGE = {
            invited: { label: 'Pass sent', tone: 'blue' },
            visited: { label: 'Tried the gym', tone: 'purple' },
            ended: { label: 'Trial ended', tone: 'grey' },
            joined: { label: 'Joined', tone: 'green' },
            rewarded: { label: 'Joined', tone: 'green' },
          };
          const REWARD_STATE = {
            applied: (reward) => `You earned ${reward}`,
            held: (reward) => `${reward} — added when you renew`,
            credit: (reward) => `${reward} — use it at the desk`,
            redeemed: (reward) => `${reward} — used`,
          };
          const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

          const shareElsewhere = async (invite) => {
            try {
              if (isNativeApp) {
                await window.Capacitor.nativePromise('Share', 'share', { title: 'Invite a friend', text: invite.message, dialogTitle: 'Invite a friend' });
              } else if (navigator.share) {
                await navigator.share({ title: 'Invite a friend', text: invite.message });
              } else {
                await navigator.clipboard.writeText(invite.message);
                toast('Invite copied — paste it anywhere');
              }
            } catch (err) {
              // Closing the share sheet is not an error worth showing.
              if (err?.name !== 'AbortError' && !/cancel/i.test(err?.message || '')) toast('Could not open sharing', 'error');
            }
          };
          const copyLink = async (invite) => {
            try {
              await navigator.clipboard.writeText(invite.link);
              toast('Link copied');
            } catch {
              toast('Could not copy — press and hold the link instead', 'error');
            }
          };

          const friendRow = (item) => {
            const stage = STAGE[item.stage] ?? STAGE.invited;
            const sub =
              item.stage === 'rewarded'
                ? item.reward && REWARD_STATE[item.reward_status]
                  ? REWARD_STATE[item.reward_status](item.reward)
                  : `Joined ${date(item.rewarded_at.slice(0, 10))}`
                : `Invited ${date(item.claimed_on.slice(0, 10))}`;
            return profileRow({
              icon: item.stage === 'rewarded' ? 'gift' : 'userPlus',
              tone: stage.tone,
              title: item.friend,
              sub,
              control: h('span', { class: `portal-invite-stage tone-${stage.tone}` }, stage.label),
            });
          };

          async function paint() {
            const invite = await api.portal.referrals();
            if (!invite.available) {
              wrap.replaceChildren(h('p', { class: 'portal-devices-empty muted' }, 'Invites are not available at this gym.'));
              return;
            }
            const trial = `${plural(invite.trial_days, 'day')} free`;
            const parts = [];
            if (invite.can_invite) {
              parts.push(
                h(
                  'section',
                  { class: 'portal-prof-card portal-invite-card' },
                  h('h3', {}, `Give a friend ${trial}`),
                  h(
                    'p',
                    { class: 'muted' },
                    `They get a trial pass to scan at the front desk — ${plural(invite.trial_visits, 'visit')}.`,
                    invite.reward ? ` When they join, you get ${invite.reward}.` : '',
                  ),
                  h(
                    'div',
                    { class: 'portal-invite-link' },
                    h('span', { class: 'portal-invite-url', title: invite.link }, invite.link.replace(/^https?:\/\//, '')),
                    h('button', { class: 'btn sm', type: 'button', onclick: () => copyLink(invite) }, renderIcon('copy', { size: 15 }), 'Copy'),
                  ),
                  h(
                    'div',
                    { class: 'portal-invite-actions' },
                    h(
                      'a',
                      {
                        class: 'btn primary block',
                        href: `https://wa.me/?text=${encodeURIComponent(invite.message)}`,
                        ...(isNativeApp ? {} : { target: '_blank', rel: 'noopener' }),
                      },
                      renderIcon('whatsapp', { size: 17 }),
                      'Share on WhatsApp',
                    ),
                    h('button', { class: 'btn block', type: 'button', onclick: () => shareElsewhere(invite) }, renderIcon('send', { size: 16 }), 'More ways to share'),
                  ),
                ),
              );
            } else {
              parts.push(h('div', { class: 'portal-prof-card portal-invite-card' }, h('p', { class: 'muted' }, invite.blocked_reason)));
            }

            const t = invite.totals;
            const earned = [
              t.days_earned ? `${plural(t.days_earned, 'bonus day')} earned` : null,
              t.days_waiting ? `${plural(t.days_waiting, 'day')} waiting for your renewal` : null,
              t.credit_available ? `${money(t.credit_available)} credit to use` : null,
            ].filter(Boolean);
            parts.push(
              h('h3', { class: 'portal-prof-label' }, 'Your invites'),
              invite.items.length
                ? h('p', { class: 'portal-invite-totals muted' }, [`${t.invited} claimed`, `${t.joined} joined`, ...earned].join(' · '))
                : null,
              invite.items.length
                ? h('div', { class: 'portal-prof-card' }, ...invite.items.map(friendRow))
                : h('p', { class: 'portal-devices-empty muted' }, 'No one yet. Friends who claim your link show up here.'),
            );
            wrap.replaceChildren(...parts.filter(Boolean));
          }

          openScreen({
            title: 'Invite a friend',
            subtitle: 'A free trial for them',
            render: async () => {
              await paint();
              return wrap;
            },
          });
        }

        /**
         * Profile → Import & export: workouts and body measurements in Hevy's
         * CSV layout (src/hevy.js). One import button takes either Hevy file —
         * the server tells them apart by the header — and importing the same
         * file again skips what is already here.
         */
        function openTransferScreen() {
          const wrap = h('div', { class: 'portal-prof portal-prof-screen' });
          const fileInput = h('input', { type: 'file', accept: '.csv,text/csv', hidden: true });
          const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

          const busy = async (button, label, fn) => {
            const original = button.textContent;
            button.disabled = true;
            button.textContent = label;
            try {
              await fn();
            } catch (err) {
              toast(err.message || 'Something went wrong', 'error');
            } finally {
              button.disabled = false;
              button.textContent = original;
            }
          };

          const importedLine = (res) => {
            const range = res.from ? ` (${date(res.from)} – ${date(res.to)})` : '';
            if (res.kind === 'workouts') {
              const parts = [`Imported ${plural(res.imported, 'workout')}${range}`];
              if (res.prs) parts.push(plural(res.prs, 'personal record'));
              if (res.duplicates) parts.push(`${plural(res.duplicates, 'workout')} already here`);
              return parts.join(' · ');
            }
            const parts = [`Imported ${plural(res.imported, 'day')} of measurements${range}`];
            if (res.weigh_ins) parts.push(plural(res.weigh_ins, 'weigh-in'));
            return parts.join(' · ');
          };

          const importButton = h('button', { class: 'btn primary', type: 'button', onclick: () => fileInput.click() }, 'Choose CSV file');
          fileInput.addEventListener('change', () => {
            const [file] = fileInput.files;
            fileInput.value = ''; // so picking the same file again still fires
            if (!file) return;
            busy(importButton, 'Importing…', async () => {
              const res = await api.portal.importHevy(await file.text());
              const skipped = (res.skipped_rows || 0) + (res.future || 0);
              toast(importedLine(res) + (skipped ? ` · ${plural(skipped, 'row')} skipped` : ''), 'success');
              await paint();
            });
          });

          const exportButton = (kind, label) => {
            const button = h('button', { class: 'btn sm', type: 'button' }, label);
            button.addEventListener('click', () =>
              busy(button, 'Preparing…', async () => {
                const where = await api.portal.exportHevy(kind);
                if (where) toast(where, 'success');
              }));
            return button;
          };

          async function paint() {
            const s = await api.portal.transferSummary();
            const workoutsSub = s.workouts
              ? `${plural(s.workouts, 'workout')} · ${date(s.first_workout)} – ${date(s.last_workout)}`
              : 'No workouts logged yet';
            const bodySub = s.weigh_ins || s.measurement_days
              ? [s.weigh_ins ? plural(s.weigh_ins, 'weigh-in') : null, s.measurement_days ? `${plural(s.measurement_days, 'day')} of measurements` : null]
                .filter(Boolean)
                .join(' · ')
              : 'No weigh-ins or measurements yet';

            wrap.replaceChildren(
              h('h3', { class: 'portal-prof-label' }, 'Import from Hevy'),
              h(
                'div',
                { class: 'portal-prof-card portal-transfer-card' },
                h(
                  'p',
                  { class: 'portal-transfer-help' },
                  'In Hevy, open Profile → Settings → Export & Import Data and export your workouts or measurements. Then choose that CSV file here.',
                ),
                h(
                  'p',
                  { class: 'portal-transfer-help muted' },
                  'Workouts you already have are skipped, so importing the same file twice is safe. Measurements for a day you already logged are updated.',
                ),
                h('div', { class: 'portal-transfer-actions' }, importButton),
                fileInput,
              ),
              h('h3', { class: 'portal-prof-label' }, 'Export'),
              h(
                'div',
                { class: 'portal-prof-card' },
                profileRow({
                  icon: 'muscleArm', tone: 'blue', title: 'Workouts', sub: workoutsSub,
                  control: s.workouts ? exportButton('workouts', 'Export') : null,
                }),
                profileRow({
                  icon: 'weight', tone: 'orange', title: 'Weight & measurements', sub: bodySub,
                  control: s.weigh_ins || s.measurement_days ? exportButton('measurements', 'Export') : null,
                }),
              ),
              h(
                'p',
                { class: 'portal-devices-note muted' },
                'Exports use the same CSV layout as Hevy, so they open in Hevy, Excel or Google Sheets.',
              ),
            );
          }

          openScreen({
            title: 'Import & export',
            subtitle: 'Workouts and body measurements',
            render: async () => {
              await paint();
              return wrap;
            },
          });
        }

        /**
         * Profile → GymVym account, for a gym login: turn it into a portable
         * GymVym account (or link one the member already has) so their workouts,
         * records, food log and weigh-ins move with them. The gym keeps the
         * membership; the trainer still sees the history. See src/personal.js.
         */
        function openAccountScreen() {
          const wrap = h('div', { class: 'portal-prof portal-prof-screen' });
          let mode = null; // 'create' | 'existing', chosen from what the server says

          const note = (text) => h('p', { class: 'portal-account-note muted' }, text);
          const formCard = (form) => h('div', { class: 'portal-prof-card portal-account-form' }, form);

          function linkedView(info) {
            const account = info.account;
            return [
              h(
                'div',
                { class: 'portal-prof-card' },
                profileRow({ icon: 'checkCircle', tone: 'green', title: 'Linked to GymVym', sub: `Account ${account.code}` }),
                account.email ? profileRow({ icon: 'mail', tone: 'purple', title: 'Email', sub: 'Sign in to GymVym with this', value: account.email }) : null,
                account.phone ? profileRow({ icon: 'phone', tone: 'orange', title: 'Phone', sub: 'Or with this', value: account.phone }) : null,
              ),
              note(
                'Your workouts, records, routines, diet log, weigh-ins and coach chats are saved to this account. If you leave or change gyms, sign in to GymVym with its email or phone and the same password, and it is all there.',
              ),
            ];
          }

          async function link(payload) {
            const res = await api.portal.linkAccount(payload);
            me = { ...me, account: { linked: true, code: res.account.code } };
            const moved = res.moved?.workouts ?? 0;
            toast(moved ? `Linked — ${moved} workout${moved === 1 ? '' : 's'} moved to your account` : 'Linked to your GymVym account');
            await paint();
          }

          function createForm(upgrade) {
            const fields = [
              upgrade.phone_ok
                ? null
                : { name: 'phone', label: 'Phone number', type: 'tel', required: true, full: true, value: upgrade.phone || '' },
              upgrade.email ? null : { name: 'email', label: 'Email', type: 'email', required: true, full: true },
              {
                name: 'password', label: 'Your app password', type: 'password', required: true, full: true,
                hint: 'The account signs in with this same password.',
              },
            ].filter(Boolean);
            return buildForm(fields, { submitLabel: 'Create account', cancel: false, onSubmit: (values) => link({ mode: 'create', ...values }) });
          }

          function existingForm(upgrade) {
            return buildForm(
              [
                { name: 'identifier', label: 'GymVym email or phone', required: true, full: true, value: upgrade.email || upgrade.phone || '' },
                { name: 'account_password', label: 'GymVym password', type: 'password', required: true, full: true },
              ],
              { submitLabel: 'Link account', cancel: false, onSubmit: (values) => link({ mode: 'existing', ...values }) },
            );
          }

          function upgradeView(upgrade) {
            if (upgrade.temporary_password) {
              return [
                note('You signed in with a password from the front desk. Choose your own password first, then come back here.'),
                h('button', { class: 'btn primary', type: 'button', onclick: openChangePasswordModal }, 'Choose a password'),
              ];
            }
            mode ??= upgrade.account_exists ? 'existing' : 'create';
            const signInWith = [upgrade.phone_ok ? upgrade.phone : null, upgrade.email].filter(Boolean).join(' or ');
            const other = mode === 'create' ? 'existing' : 'create';
            return [
              note(
                'Keep your workouts, records, diet log and weigh-ins if you leave or change gyms. They move to a GymVym account you own; your trainer still sees them as now.',
              ),
              h('h3', { class: 'portal-prof-label' }, mode === 'create' ? 'Create your account' : 'Link your account'),
              mode === 'create' && signInWith ? note(`You will sign in to GymVym with ${signInWith}.`) : null,
              mode === 'existing' && upgrade.account_exists ? note('A GymVym account already uses your phone or email.') : null,
              formCard(mode === 'create' ? createForm(upgrade) : existingForm(upgrade)),
              h(
                'button',
                { class: 'btn ghost block', type: 'button', onclick: () => { mode = other; paint(); } },
                other === 'existing' ? 'Already have a GymVym account? Link it instead' : 'Create a new account instead',
              ),
            ];
          }

          async function paint() {
            const info = await api.portal.account();
            const parts = info.linked ? linkedView(info) : upgradeView(info.upgrade);
            wrap.replaceChildren(...parts.filter(Boolean));
          }

          openScreen({
            title: 'GymVym account',
            subtitle: 'Your training history, yours to keep',
            render: async () => {
              await paint();
              return wrap;
            },
          });
        }

        function openDevicesScreen() {
          const wrap = h('div', { class: 'portal-prof portal-prof-screen' });

          const signOutDevice = (session) =>
            confirmDialog({
              title: 'Sign out this device?',
              message: `${session.device} will need your password to get back in, and stops getting your reminders.`,
              confirmLabel: 'Sign out',
              danger: true,
              onConfirm: async () => {
                await api.portal.endSession(session.id);
                toast('Device signed out');
                await paint();
              },
            });

          const signOutOthers = (count) =>
            confirmDialog({
              title: 'Sign out of all other devices?',
              message: `${count === 1 ? 'The other device' : `All ${count} other devices`} will need your password to get back in. You stay signed in here.`,
              confirmLabel: 'Sign out all',
              danger: true,
              onConfirm: async () => {
                const res = await api.portal.endOtherSessions();
                toast(`Signed out of ${res.signed_out} device${res.signed_out === 1 ? '' : 's'}`);
                await paint();
              },
            });

          const deviceRow = (session) =>
            profileRow({
              icon: session.mobile ? 'smartphone' : 'monitor',
              tone: session.current ? 'green' : 'blue',
              title: session.device,
              sub: session.current
                ? `Signed in ${relativeTime(session.signed_in_at).toLowerCase()}`
                : `Last active ${relativeTime(session.last_seen_at).toLowerCase()}`,
              control: session.current
                ? h('span', { class: 'portal-device-current' }, 'This device')
                : h('button', { class: 'btn sm danger', type: 'button', onclick: () => signOutDevice(session) }, 'Sign out'),
            });

          async function paint() {
            const { sessions } = await api.portal.sessions();
            const current = sessions.filter((s) => s.current);
            const others = sessions.filter((s) => !s.current);
            // filter: the DOM's replaceChildren would print a null child as "null".
            const parts = [
              h('h3', { class: 'portal-prof-label' }, 'This device'),
              h('div', { class: 'portal-prof-card' }, ...current.map(deviceRow)),
              h('h3', { class: 'portal-prof-label' }, 'Other devices'),
              others.length
                ? h('div', { class: 'portal-prof-card' }, ...others.map(deviceRow))
                : h('p', { class: 'portal-devices-empty muted' }, 'You are not signed in anywhere else.'),
              others.length
                ? h(
                  'button',
                  { class: 'portal-prof-signout', type: 'button', onclick: () => signOutOthers(others.length) },
                  renderIcon('logout', { size: 20 }),
                  'Sign out of all other devices',
                )
                : null,
              h(
                'p',
                { class: 'portal-devices-note muted' },
                "Don't recognise a device? Sign it out, then change your password so it can't sign in again.",
              ),
            ];
            wrap.replaceChildren(...parts.filter(Boolean));
          }

          openScreen({
            title: 'Devices',
            subtitle: 'Where you are signed in',
            render: async () => {
              await paint();
              return wrap;
            },
          });
        }

        /**
         * Profile → Connected apps: Health Connect, which brings in the steps and
         * calories a watch or phone already counted (healthConnect.js). It lives on
         * the phone, so only the Android app can connect it; the web says where to.
         */
        function openConnectedAppsScreen() {
          const wrap = h('div', { class: 'portal-prof portal-prof-screen' });

          const busy = async (button, fn) => {
            button.disabled = true;
            try {
              await fn();
            } catch (err) {
              toast(err.message || 'Something went wrong', 'error');
            } finally {
              button.disabled = false;
            }
          };

          const connect = (event) =>
            busy(event.currentTarget, async () => {
              const { status } = await healthConnectStatus();
              if (status === 'not_installed' || status === 'update_required') {
                toast(`${status === 'not_installed' ? 'Install' : 'Update'} Health Connect, then come back here to connect`);
                await openHealthConnect();
                return;
              }
              if (status !== 'available') throw new Error('Health Connect is not available on this phone');
              const { granted } = await requestHealthConnectAccess();
              if (!granted.length) {
                toast('Nothing was shared. Allow GymVym in Health Connect settings, then connect again.', 'error');
                return;
              }
              await api.portal.connectWearable(HEALTH_CONNECT);
              await syncHealthConnect();
              toast('Health Connect connected');
              await paint();
            });

          const syncNow = (event) =>
            busy(event.currentTarget, async () => {
              await syncHealthConnect();
              toast('Synced');
              await paint();
            });

          const disconnect = () =>
            confirmDialog({
              title: 'Disconnect Health Connect?',
              message: 'Your synced steps and activity are deleted from the app, and stop counting towards your diet. Health Connect itself keeps everything.',
              confirmLabel: 'Disconnect',
              danger: true,
              onConfirm: async () => {
                await api.portal.disconnectWearable(HEALTH_CONNECT);
                toast('Health Connect disconnected');
                await paint();
              },
            });

          const dayRow = (day) =>
            profileRow({
              icon: 'activity',
              tone: 'green',
              title: day.log_date === today()
                ? 'Today'
                : new Date(`${day.log_date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }),
              // All in the one line: on a phone a row's value hides its sub line.
              sub: [
                day.steps !== null ? `${day.steps.toLocaleString()} steps` : null,
                day.distance_m ? `${(day.distance_m / 1000).toFixed(1)} km` : null,
                day.active_minutes ? `${day.active_minutes} min` : null,
                day.active_calories !== null ? `${day.active_calories.toLocaleString()} kcal` : null,
              ].filter(Boolean).join(' · ') || 'Nothing recorded',
            });

          async function paint() {
            const [summary, hc] = await Promise.all([api.portal.wearables(), healthConnectStatus()]);
            const connection = summary.connections.find((c) => c.provider === HEALTH_CONNECT);

            let row;
            if (!healthConnectSupported) {
              row = profileRow({
                icon: 'heartPulse', tone: 'rose', title: 'Health Connect',
                sub: isIos() ? 'Not available on iPhone yet' : 'Connect it from the GymVym app on your Android phone',
              });
            } else if (hc.status === 'unsupported') {
              row = profileRow({ icon: 'heartPulse', tone: 'rose', title: 'Health Connect', sub: 'Needs Android 9 or newer' });
            } else if (connection) {
              row = profileRow({
                icon: 'heartPulse', tone: 'rose', title: 'Health Connect',
                sub: connection.last_synced_at ? `Synced ${relativeTime(connection.last_synced_at).toLowerCase()}` : 'Not synced yet',
                control: h('span', { class: 'portal-device-current' }, 'Connected'),
              });
            } else {
              row = profileRow({
                icon: 'heartPulse', tone: 'rose', title: 'Health Connect', sub: 'Steps, calories and exercise from your watch or phone',
                control: h('button', { class: 'btn sm primary', type: 'button', onclick: connect }, 'Connect'),
              });
            }

            // Connected, but access was since turned off in Health Connect.
            const accessOff = connection && hc.status === 'available' && !hc.granted.length;
            const manageRow = healthConnectSupported && hc.status !== 'unsupported'
              ? profileRow({
                icon: accessOff ? 'alert' : 'settings', tone: accessOff ? 'orange' : 'blue',
                title: accessOff ? 'Access is off' : 'Health Connect settings',
                sub: accessOff ? 'Allow GymVym in Health Connect to keep syncing' : 'Choose what GymVym reads and sends',
                onclick: () => openHealthConnect().catch((err) => toast(err.message || 'Could not open Health Connect', 'error')),
              })
              : null;
            const syncRow = connection && healthConnectSupported && !accessOff
              ? profileRow({
                icon: 'refreshCw', tone: 'green', title: 'Sync now', sub: 'Brings in the last 7 days',
                control: h('button', { class: 'btn sm', type: 'button', onclick: syncNow }, 'Sync'),
              })
              : null;

            // The other way: what the app writes into Health Connect. An "Off" row
            // asks again — how a member who connected before a kind was added
            // allows it — or, once Android stops showing the permission screen,
            // opens Health Connect's settings instead.
            const allowSending = (event) =>
              busy(event.currentTarget, async () => {
                const { granted } = await requestHealthConnectAccess();
                if (granted.length === hc.granted.length) await openHealthConnect();
                else await writeToHealthConnect().catch(() => { });
                await paint();
              });
            const sendRow = (icon, title, permission, what) => {
              const on = hc.granted.includes(permission);
              return profileRow({
                icon, tone: on ? 'green' : 'blue', title,
                sub: on ? `${what} show in Google Fit, Samsung Health and other apps` : 'Off — tap to allow it',
                control: on ? h('span', { class: 'portal-device-current' }, 'On') : null,
                onclick: on ? null : allowSending,
              });
            };
            const sending = connection && healthConnectSupported && hc.status === 'available'
              ? [
                h('h3', { class: 'portal-prof-label' }, 'Sent to Health Connect'),
                h(
                  'div',
                  { class: 'portal-prof-card' },
                  sendRow('dumbbell', 'Workouts', 'write_workouts', 'Workouts you finish here'),
                  sendRow('utensils', 'Meals', 'write_meals', 'Meals and their calories and macros'),
                  sendRow('weight', 'Weight', 'write_weight', 'Your weigh-ins'),
                  sendRow('droplet', 'Water', 'write_water', 'How much water you drink each day'),
                ),
              ]
              : [];

            const days = [...summary.days].reverse();
            const parts = [
              h('div', { class: 'portal-prof-card' }, row, syncRow, manageRow),
              h(
                'p',
                { class: 'portal-devices-note muted' },
                'Brings in steps, active calories, distance and exercise minutes from apps that share with Health Connect — Fitbit, Samsung Health, Google Fit, Garmin, Strava and more — and sends the workouts, meals, weight and water you log here back to it. Your steps are shown only to you. Calories beyond your everyday activity count as exercise in your diet, which your trainer can see.',
              ),
              ...sending,
              days.length ? h('h3', { class: 'portal-prof-label' }, 'Last 7 days') : null,
              days.length ? h('div', { class: 'portal-prof-card' }, ...days.map(dayRow)) : null,
              connection
                ? h(
                  'button',
                  { class: 'portal-prof-signout', type: 'button', onclick: disconnect },
                  renderIcon('close', { size: 20 }),
                  'Disconnect Health Connect',
                )
                : null,
            ];
            wrap.replaceChildren(...parts.filter(Boolean));
          }

          openScreen({
            title: 'Connected apps',
            subtitle: 'Your watch and phone activity',
            render: async () => {
              try {
                await paint();
              } catch (err) {
                if (err.details?.code !== 'fitness_addon_required') throw err;
                return h(
                  'div',
                  { class: 'portal-error' },
                  h('p', {}, 'Connecting your watch is part of Diet & Workout tracking.'),
                  h('button', { class: 'btn primary', type: 'button', onclick: () => switchTab('diet') }, 'See how to get it'),
                );
              }
              return wrap;
            },
          });
        }

        function openEditProfileModal() {
          const m = me.member;
          const name = [m.first_name, m.last_name].filter(Boolean).join(' ') || t('member');
          const inputs = new Map();
          const initial = {};

          /* One input with a leading icon, its label above and its error below. */
          const field = ({ name: key, label, icon, type = 'text', placeholder, autocomplete, inputmode, hint }) => {
            const value = m[key] || '';
            initial[key] = value;
            const input = h('input', {
              name: key, type, value, placeholder, autocomplete, inputmode,
              id: `pep-${key}`, oninput: refresh,
            });
            const error = h('div', { class: 'field-error', style: 'display:none' });
            input.errorNode = error;
            inputs.set(key, input);
            return h(
              'div',
              { class: 'pep-field' },
              h('label', { for: input.id }, label),
              h('div', { class: 'pep-input' }, h('span', { class: 'pep-input-icon' }, renderIcon(icon, { size: 18, stroke: 2 })), input),
              hint ? h('p', { class: 'pep-hint' }, hint) : null,
              error,
            );
          };

          const save = h('button', { class: 'btn primary', type: 'submit', disabled: true }, renderIcon('check', { size: 18, stroke: 2.4 }), 'Save changes');
          function refresh() {
            save.disabled = [...inputs].every(([key, input]) => input.value.trim() === String(initial[key]).trim());
          }

          const identity = h(
            'section',
            { class: 'pep-identity' },
            h(
              'div',
              { class: 'pep-avatar' },
              m.photo_url ? h('img', { src: m.photo_url, alt: '' }) : h('span', {}, initials(m.first_name, m.last_name)),
            ),
            h(
              'div',
              { class: 'pep-who' },
              h('div', { class: 'pep-name' }, name),
              m.code ? h('div', { class: 'pep-code' }, m.code) : null,
            ),
            h(
              'div',
              { class: 'pep-locked' },
              h('span', { class: 'pep-locked-icon' }, renderIcon(m.phone ? 'phone' : 'idCard', { size: 16, stroke: 2 })),
              h(
                'div',
                { class: 'pep-locked-text' },
                h('strong', {}, m.phone || m.code || 'Member ID'),
                h('span', {}, m.phone ? 'Sign-in number' : 'Sign-in ID'),
              ),
              h('span', { class: 'pep-locked-tag' }, renderIcon('lock', { size: 12, stroke: 2.4 }), personal ? 'Sign-in' : 'Front desk'),
            ),
            // A GymVym account has no desk: its name is edited below, and its
            // phone number is how it signs in.
            h(
              'p',
              { class: 'pep-note' },
              personal ? 'Your phone number is how you sign in to GymVym.' : 'To change your name or phone number, ask the front desk.',
            ),
          );

          const form = h(
            'form',
            {
              class: 'pep-form',
              novalidate: true,
              onsubmit: async (event) => {
                event.preventDefault();
                for (const input of inputs.values()) {
                  input.errorNode.style.display = 'none';
                  input.parentElement.classList.remove('has-error');
                }
                const values = {};
                for (const [key, input] of inputs) values[key] = input.value.trim();
                save.disabled = true;
                save.classList.add('is-busy');
                try {
                  me.member = await api.portal.updateMe(values);
                  toast('Profile updated');
                  closeModal();
                  switchTab('profile');
                } catch (err) {
                  const unmapped = [];
                  for (const [key, message] of Object.entries(err.details || {})) {
                    const input = inputs.get(key);
                    if (!input) {
                      unmapped.push(message);
                      continue;
                    }
                    input.errorNode.textContent = message;
                    input.errorNode.style.display = 'block';
                    input.parentElement.classList.add('has-error');
                  }
                  if (unmapped.length || !err.details) toast(err.message || 'Could not save', 'error');
                  refresh();
                } finally {
                  save.classList.remove('is-busy');
                }
              },
            },
            personal
              ? h(
                'section',
                { class: 'pep-section' },
                h('h3', { class: 'pep-section-title' }, renderIcon('user', { size: 16, stroke: 2.2 }), 'Name'),
                field({ name: 'first_name', label: 'First name', icon: 'user', autocomplete: 'given-name' }),
                field({ name: 'last_name', label: 'Last name', icon: 'user', placeholder: 'Optional', autocomplete: 'family-name' }),
              )
              : null,
            h(
              'section',
              { class: 'pep-section' },
              h('h3', { class: 'pep-section-title' }, renderIcon('mail', { size: 16, stroke: 2.2 }), 'Contact'),
              field({
                name: 'email', label: 'Email address', icon: 'mail', type: 'email', placeholder: 'you@example.com',
                autocomplete: 'email', inputmode: 'email', hint: 'Receipts and plan reminders go here.',
              }),
            ),
            h(
              'section',
              { class: 'pep-section' },
              h('h3', { class: 'pep-section-title' }, renderIcon('heartPulse', { size: 16, stroke: 2.2 }), t('emergencyContact')),
              h(
                'p',
                { class: 'pep-hint pep-section-hint' },
                personal ? 'Who to call if something happens while you train.' : 'Who the gym should call if something happens while you train.',
              ),
              field({ name: 'emergency_contact', label: 'Full name', icon: 'user', placeholder: 'e.g. Priya Sharma', autocomplete: 'off' }),
              field({
                name: 'emergency_phone', label: 'Phone number', icon: 'phone', type: 'tel', placeholder: '10-digit mobile number',
                autocomplete: 'off', inputmode: 'tel',
              }),
            ),
            h(
              'div',
              { class: 'pep-actions' },
              h('button', { class: 'btn ghost', type: 'button', onclick: closeModal }, 'Cancel'),
              save,
            ),
          );

          openModal({
            title: 'Edit profile',
            subtitle: 'Keep your contact details up to date',
            className: 'portal-edit-sheet',
            autofocus: false,
            body: h('div', { class: 'portal-edit-profile' }, identity, form),
          });
        }

        async function uploadProfilePhoto(file) {
          try {
            const dataUrl = await openCropModal(file, { size: 320, quality: 0.8, title: 'Crop your photo' });
            if (!dataUrl) return;
            me.member = await api.portal.setPhoto(dataUrl);
            toast('Photo updated');
            switchTab('profile');
          } catch (err) {
            toast(err.message || 'Could not update your photo', 'error');
          }
        }

        /** Diet settings from Profile. Without the tracker the Diet tab's upgrade
         * screen is the honest answer, so that is where a locked member lands. */
        async function openDietSettings() {
          try {
            const status = await api.portal.fitnessStatus();
            if (!status.has_access) {
              await switchTab('diet');
              return;
            }
            await openNutritionSettings({ onSaved: () => (active === 'diet' ? switchTab('diet') : null), gymName: gymDisplayName(ctx) });
          } catch (err) {
            toast(err.message || 'Could not open diet settings', 'error');
          }
        }

        /**
         * Profile's "My orders": a live card for each Store order still on its way
         * (up to two) and a row into the full list, where every order opens to its
         * timeline, courier tracking, address and bill. Filled once the tab has
         * painted, so Profile never waits on it. Stays out of the way for a member
         * with no orders while the shop isn't open.
         */
        async function fillOrdersSection(slot) {
          const storeLive = me.monetization?.store_status === 'live';
          let items = [];
          try {
            ({ items } = await api.portal.storeOrders());
          } catch {
            if (!storeLive) return;
          }
          if (!slot.isConnected || (!items.length && !storeLive)) return;
          const gymName = gymDisplayName(ctx);
          const nav = createOrdersNav(slot, { gymName, onShop: storeLive ? () => switchTab('store') : null });
          const open = items.filter((order) => !orderClosed(order));
          append(clear(slot), [
            h('h3', { class: 'portal-prof-label' }, 'My orders'),
            open.length
              ? h('div', { class: 'portal-prof-live-orders' }, ...open.slice(0, 2).map((order) => orderCard(order, { gymName, onOpen: nav.openOrder, compact: true })))
              : null,
            h(
              'div',
              { class: 'portal-prof-card' },
              items.length
                ? profileRow({
                  icon: 'package', tone: 'green', title: 'All orders',
                  sub: `${items.length} order${items.length === 1 ? '' : 's'} · track deliveries and see past orders`,
                  onclick: nav.openList,
                })
                : profileRow({
                  icon: 'package', tone: 'green', title: 'No orders yet', sub: 'Supplements delivered or kept at your gym',
                  onclick: () => switchTab('store'),
                }),
            ),
          ]);
          slot.hidden = false;
        }

        async function renderProfileTab() {
          const m = me.member;
          const sub = me.subscription;
          const fullName = `${m.first_name} ${m.last_name || ''}`.trim();
          const body = h(
            'div',
            { class: 'portal-tab-body portal-prof' },
            h('div', { class: 'portal-page-head' }, h('h2', {}, 'Profile'), h('p', {}, 'Manage your account and preferences.')),
          );

          /* Hero: photo (tap the camera to replace it), name, code, status */
          const photoInput = h('input', { type: 'file', accept: 'image/*', hidden: true });
          photoInput.addEventListener('change', () => {
            const [file] = photoInput.files;
            photoInput.value = ''; // so picking the same picture again still fires
            if (file) uploadProfilePhoto(file);
          });
          const status = (() => {
            if (personal) return { tone: 'green', label: 'GymVym account' };
            if (m.status === 'frozen') return { tone: 'blue', label: 'Membership frozen' };
            if (m.status !== 'active') return { tone: 'grey', label: `Inactive ${t('member').toLowerCase()}` };
            // A CoachBook student is enrolled in a batch, not on a plan.
            if (!sub && !isCoaching()) return { tone: 'amber', label: 'No active plan' };
            return { tone: 'green', label: `Active ${t('member')}` };
          })();

          body.append(
            h(
              'section',
              { class: 'portal-prof-hero' },
              h('img', { class: 'portal-prof-hero-art', src: '/images/member/flex-silhouette.svg', alt: '' }),
              h(
                'div',
                { class: 'portal-prof-photo' },
                m.photo_url
                  ? h('img', { src: m.photo_url, alt: '' })
                  : h('span', { class: 'portal-prof-initials' }, initials(m.first_name, m.last_name)),
                h(
                  'button',
                  { class: 'portal-prof-camera', type: 'button', 'aria-label': 'Change photo', onclick: () => photoInput.click() },
                  renderIcon('camera', { size: 16, stroke: 2.2 }),
                ),
                photoInput,
              ),
              h(
                'div',
                { class: 'portal-prof-who' },
                h('div', { class: 'portal-prof-name' }, fullName),
                h('div', { class: 'portal-prof-code' }, m.code),
                h('span', { class: `portal-prof-status tone-${status.tone}` }, h('i'), status.label),
              ),
              h(
                'button',
                { class: 'portal-prof-edit', type: 'button', 'aria-label': 'Edit profile', onclick: openEditProfileModal },
                renderIcon('edit', { size: 17, stroke: 2.2 }),
                h('span', {}, 'Edit'),
                h('span', { class: 'portal-prof-edit-more' }, ' Profile'),
              ),
            ),
          );

          /* Contact details */
          const emergency = m.emergency_contact
            ? `${m.emergency_contact}${m.emergency_phone ? ` · ${m.emergency_phone}` : ''}`
            : null;
          body.append(
            h(
              'div',
              { class: 'portal-prof-card' },
              profileRow({
                icon: 'phone', tone: 'orange', title: 'Phone', sub: 'Your registered phone number',
                value: m.phone || 'Not set', onclick: openEditProfileModal,
              }),
              profileRow({
                icon: 'mail', tone: 'purple', title: 'Email', sub: 'Your email address',
                value: m.email || 'Add email', onclick: openEditProfileModal, className: m.email ? '' : 'is-empty',
              }),
              emergency
                ? profileRow({
                  icon: 'heartPulse', tone: 'rose', title: t('emergencyContact'), sub: 'Who we call if needed',
                  value: emergency, onclick: openEditProfileModal,
                })
                : null,
              m.joined_on
                ? profileRow({
                  icon: 'calendar', tone: 'blue', title: 'Joined', sub: `${t('member')} since`,
                  value: date(m.joined_on), onclick: gymScreens ? () => switchTab('pay') : null,
                })
                : null,
            ),
          );

          // Pass and Pay are not bottom tabs (see buildTabs) — this is where they
          // live for a member who came straight to Profile instead of tapping the
          // topbar QR button or a Home quick action. A library keeps its own Pass
          // tab, so only Pay folds in here for it; a gym folds in both.
          if (sub && sub.due > 0) {
            body.append(
              h('div', { class: 'portal-due-banner' }, renderIcon('outgoing', { size: 16 }), ` ${money(sub.due)} due — pay at the front desk`),
            );
          }
          const memberTile = (tone, icon, title, sub, onclick) =>
            h(
              'button',
              { class: `portal-prof-tile tone-${tone}`, type: 'button', onclick },
              h('span', { class: 'portal-prof-tile-mark', 'aria-hidden': 'true' }, artIcon(icon, { size: 72 })),
              h('span', { class: 'portal-prof-tile-ico' }, artIcon(icon, { size: 36 })),
              h('span', { class: 'portal-prof-tile-text' }, h('strong', {}, title), h('small', {}, sub)),
              h('span', { class: 'portal-prof-tile-go' }, renderIcon('arrowRight', { size: 16, stroke: 2.4 })),
            );
          body.append(
            ...(!gymScreens
              ? []
              : isCoaching()
              ? [
                h('h3', { class: 'portal-prof-label' }, 'My institute'),
                h(
                  'div',
                  { class: 'portal-prof-tiles' },
                  memberTile('orange', 'qrCode', 'Student ID', 'Your QR code for the gate and the desk', () => switchTab('pass')),
                  memberTile('blue', 'calendar', 'Attendance', 'Your month, lecture by lecture', () => switchTab('attendance')),
                  memberTile('purple', 'fileText', 'Notes & DPPs', 'Download study material', () => switchTab('materials')),
                  memberTile('green', 'wallet', 'Fees & receipts', 'Installments and PDF receipts', () => switchTab('fees')),
                ),
              ]
              : [
                h('h3', { class: 'portal-prof-label' }, 'Membership'),
                h(
                  'div',
                  { class: `portal-prof-tiles${isLibrary() ? ' is-single' : ''}` },
                  isLibrary()
                    ? null
                    : memberTile('orange', 'qrCode', 'View & scan digital pass', 'Show your QR code at the gym', () => switchTab('pass')),
                  memberTile('blue', 'billing', 'Invoices & payment history', 'View all your invoices and payments', () => switchTab('pay')),
                ),
              ]),
          );

          // Invite a friend (src/referrals.js): only where the gym offers it,
          // so the row is added once the server says so and Profile never waits.
          const inviteSlot = h('div', { class: 'portal-prof-invite', hidden: true });
          body.append(inviteSlot);
          // A GymVym account: its gyms — linked ones, trial passes still to
          // use — and the way to find another. The one place gyms live here.
          if (personal) {
            const findRow = profileRow({
              icon: 'search', tone: 'blue', title: `Find a ${t('org')}`,
              sub: 'Link your membership, book a free trial or join online',
              onclick: connectGym,
            });
            const gymsSlot = h(
              'div',
              { class: 'portal-prof-gyms' },
              h('h3', { class: 'portal-prof-label' }, 'Your gyms'),
              h('div', { class: 'portal-prof-card' }, findRow),
            );
            body.append(gymsSlot);
            api.gyms
              .list()
              .then(({ gyms, trials }) => {
                if (!gyms.length && !trials.length) return;
                const stateSub = {
                  open: (gym) => `Linked ${date(String(gym.linked_at).slice(0, 10))}`,
                  lapsed: () => 'Its app is paused by the gym — your history is safe here',
                  closed: () => 'No longer on GymVym — your history is safe here',
                };
                gymsSlot.replaceChildren(
                  h('h3', { class: 'portal-prof-label' }, 'Your gyms'),
                  h(
                    'div',
                    { class: 'portal-prof-card' },
                    ...gyms.map((gym) =>
                      profileRow({
                        icon: 'building', tone: gym.state === 'open' ? 'blue' : 'grey', title: gym.gym_name,
                        sub: stateSub[gym.state](gym),
                        onclick: () => openLinkedGymSheet(gym),
                      }),
                    ),
                    ...trials.map((trial) =>
                      profileRow({
                        icon: 'idCard', tone: 'green', title: `Free trial · ${trial.gym_name}`,
                        sub: trial.valid_from === trial.valid_until ? date(trial.valid_from) : `${dayMonth(trial.valid_from)} – ${date(trial.valid_until)}`,
                        value: 'Show pass',
                        onclick: () => openTrialPassSheet(trial),
                      }),
                    ),
                    findRow,
                  ),
                );
              })
              .catch(() => { });
          }
          if (!isLibrary() && !isCoaching() && gymScreens) {
            api.portal
              .referrals()
              .then((invite) => {
                if (!invite.available) return;
                const reward = invite.reward ? `${invite.reward} for you` : 'Track who joins';
                inviteSlot.replaceChildren(
                  h(
                    'div',
                    { class: 'portal-prof-card' },
                    profileRow({
                      icon: 'userPlus', tone: 'green', title: 'Invite a friend',
                      sub: `A free trial pass for them · ${reward}`,
                      value: invite.totals?.joined ? `${invite.totals.joined} joined` : null,
                      onclick: openInviteScreen,
                    }),
                  ),
                );
                inviteSlot.hidden = false;
              })
              .catch(() => { });
          }

          // Statistics: a gym's members only — the study apps have no workouts.
          if (!isLibrary()) {
            body.append(
              h('h3', { class: 'portal-prof-label' }, 'Training'),
              h(
                'div',
                { class: 'portal-prof-card' },
                profileRow({
                  icon: 'barChart', tone: 'blue', title: 'Statistics',
                  sub: 'Body graph, muscle distribution and monthly report', onclick: openStatistics,
                }),
                profileRow({
                  icon: 'upload', tone: 'green', title: 'Import & export',
                  sub: 'Bring in your Hevy history, or download yours as CSV', onclick: openTransferScreen,
                }),
                // Also in the workout logger's options, mid-session.
                profileRow({
                  icon: 'weight', tone: 'orange', title: 'Weight unit', sub: 'For workouts, records and body weight',
                  control: h(
                    'div',
                    { class: 'portal-segmented', role: 'group', 'aria-label': 'Weight unit' },
                    ...['kg', 'lb'].map((unit) =>
                      h(
                        'button',
                        {
                          class: `portal-segment${weightUnit.get() === unit ? ' active' : ''}`,
                          type: 'button',
                          'aria-pressed': String(weightUnit.get() === unit),
                          onclick: () => {
                            if (weightUnit.get() === unit) return;
                            weightUnit.set(unit);
                            refreshTab('profile');
                          },
                        },
                        unit,
                      ),
                    ),
                  ),
                }),
              ),
            );
          }

          const ordersSlot = h('div', { class: 'portal-prof-orders', hidden: true });
          body.append(ordersSlot);
          fillOrdersSection(ordersSlot);

          /* Settings */
          const installRow = profileRow({
            icon: 'download', tone: 'blue', title: 'Add to Home Screen', sub: 'Install the app on this phone',
            onclick: () => promptInstall(), className: 'install-hidden',
          });
          unsubscribeInstall?.();
          unsubscribeInstall = onInstallChange((available) => installRow.classList.toggle('install-hidden', !available));

          const dark = getAppMode() !== 'light';
          body.append(
            h('h3', { class: 'portal-prof-label' }, 'Settings'),
            h(
              'div',
              { class: 'portal-prof-card' },
              profileRow({
                icon: 'bell', tone: 'orange', title: 'Notifications & Sounds', sub: 'Reminders, alerts, sounds and vibration',
                onclick: openAlertsScreen,
              }),
              TABS.some((tabDef) => tabDef.key === 'diet')
                ? profileRow({
                  icon: 'nutrition', tone: 'green', title: 'Diet & nutrition', sub: 'Calorie and macro goals, body stats, exercise calories',
                  onclick: openDietSettings,
                })
                : null,
              TABS.some((tabDef) => tabDef.key === 'diet')
                ? profileRow({
                  icon: 'heartPulse', tone: 'rose', title: 'Connected apps', sub: 'Sync steps, workouts and meals with Health Connect',
                  onclick: openConnectedAppsScreen,
                })
                : null,
              profileRow({ icon: 'key', tone: 'rose', title: 'Change password', sub: 'Update your app password for security', onclick: openChangePasswordModal }),
              profileRow({
                icon: 'smartphone', tone: 'blue', title: 'Devices', sub: 'See where you are signed in and sign devices out',
                onclick: openDevicesScreen,
              }),
              profileRow({
                icon: 'moon', tone: 'purple', title: dark ? 'Dark Mode' : 'Switch to Dark Mode', sub: 'Change app appearance',
                control: settingsSwitch(dark, 'Dark mode', () => {
                  toggleAppMode();
                  switchTab('profile');
                }),
              }),
              installRow,
              // A gym login of a gym: its gym — switch, pause for Personal Mode,
              // or leave. Institutes and study halls have no Personal Mode, so
              // theirs stays a plain switch.
              personal || gymLocked
                ? null
                : !isLibrary() && !isCoaching()
                  ? profileRow({
                    icon: 'building', tone: 'blue', title: `Your ${t('org')}`,
                    sub: `${gymDisplayName(ctx)} · switch, pause or leave`,
                    onclick: openYourGymScreen,
                  })
                  : isNativeApp
                    ? profileRow({
                      icon: 'building', tone: 'blue', title: `Switch ${t('org')}`, sub: `Now: ${gymDisplayName(ctx)}`,
                      onclick: confirmSwitchGym,
                    })
                    : null,
            ),
            h('h3', { class: 'portal-prof-label' }, 'Privacy & account'),
            h(
              'div',
              { class: 'portal-prof-card' },
              profileRow({
                icon: 'lock', tone: 'blue', title: 'Privacy policy', sub: 'What the app collects and how it is used',
                onclick: openPrivacyPolicy,
              }),
              // A gym login's portable account (src/personal.js).
              !personal && !isLibrary() && !isCoaching()
                ? profileRow({
                  icon: 'member', tone: 'green', title: 'GymVym account',
                  sub: me.account?.linked ? 'Your history goes with you' : 'Keep your history if you change gyms',
                  value: me.account?.linked ? 'Linked' : null,
                  onclick: openAccountScreen,
                })
                : null,
              profileRow({
                icon: 'trash', tone: 'rose', title: 'Delete account', sub: 'Permanently delete your account and data',
                onclick: openDeleteAccountModal,
              }),
            ),
            h(
              'button',
              {
                class: 'portal-prof-signout',
                type: 'button',
                onclick: signOut,
              },
              renderIcon('logout', { size: 20 }),
              'Sign out',
            ),
          );

          return body;
        }

        openStoreTab = () => switchTab('store');
        const TAB_RENDERERS = {
          home: renderHomeTab,
          pass: renderPassTab,
          schedule: () => (isLibrary() ? renderLibrarySchedule() : renderGymSchedule()),
          workout: renderWorkoutTab,
          diet: renderDietTab,
          pay: renderPayTab,
          store: renderStoreTab,
          profile: renderProfileTab,
          // CoachBook replaces Home and Schedule and adds its own screens; the Pass
          // (the QR student ID) and Profile stay the portal's own.
          ...(isCoaching() ? coachingPortalTabs({ getMe: () => me, switchTab, registerCleanup, openScreen }) : {}),
        };

        paintTabbar();
        const topbar = h(
          'header',
          { class: 'portal-topbar' },
          ctx.context?.tenant?.logo_url || personal
            ? h('img', { class: 'portal-topbar-logo-img', src: ctx.context?.tenant?.logo_url || GYMVYM_MARK, alt: gymDisplayName(ctx) })
            : isLibrary()
              ? h('div', { class: 'portal-topbar-logo' }, renderIcon(isCoaching() ? 'graduation' : 'book', { size: 16 }))
              : h('img', { class: 'portal-topbar-logo-img', src: '/icons/gym-logo.svg', alt: gymDisplayName(ctx) }),
          h(
            'div',
            { class: 'portal-topbar-name' },
            h('div', { class: 'portal-topbar-brand' }, h('div', {}, gymDisplayName(ctx)), topbarSub),
            // The page's heading, once it has scrolled under this bar (stickyHeader.js).
            h('div', { class: 'portal-topbar-page', 'aria-hidden': 'true' }),
          ),
          h(
            'div',
            { class: 'portal-topbar-actions' },
            hasMachines()
              ? h(
                'button',
                { class: 'portal-qr-btn', type: 'button', title: 'Scan a machine', 'aria-label': 'Scan a machine', onclick: scanMachine },
                renderIcon('scan', { size: 20 }),
              )
              : null,
            h(
              'button',
              {
                class: 'portal-qr-btn portal-bell-btn',
                type: 'button',
                title: 'Notifications',
                'aria-label': 'Notifications',
                onclick: openNotificationCenter,
              },
              renderIcon('bell', { size: 20 }),
              bellBadge,
            ),
          ),
        );

        // A tapped notification lands on #/portal/<screen> (see sw.js). The hash is
        // put back to plain #/portal straight away — tabs never touch the hash, so a
        // reload would otherwise reopen the notification's screen forever after.
        const requested = window.location.hash.replace(/^#\/portal\/?/, '').split(/[/?]/)[0];
        // A machine sticker read by the phone's own camera: #/portal/machine/<id>.
        const machineLink = /^#\/portal\/machine\/(\d{1,9})/.exec(window.location.hash);
        if (requested) history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/portal`);
        const reachable = new Set([...TABS.map((tab) => tab.key), 'pass', 'pay', 'schedule', ...(isCoaching() ? ['attendance', 'materials', 'fees', 'live'] : [])]);
        const restored = lastTab.get();
        // The phone's workout notification: its taps routed to this portal instance.
        // Taps that launched the app are handed over right here, before the first
        // tab is drawn — an "open" picks that tab, and a button changes the session
        // that tab will show. (Nothing is on the page yet, hence `mounting`.)
        let mounting = true;
        let openRequested = false;
        setLiveWorkoutHandler((event) => {
          if (!mounting && !content.isConnected) return;
          if (event.type === 'open') {
            if (mounting) openRequested = true;
            else if (active !== 'workout' || screenOpen || workoutMinimized) resumeWorkout();
          } else {
            applyNotificationAction(event.id, { repaint: !mounting });
          }
        });
        // The home-screen widgets (widgets.js) the same way: a tap that launched
        // the app picks where it opens instead of the first tab.
        let widgetTarget = null;
        setWidgetHandler((event) => {
          if (mounting) {
            if (event.type === 'open') widgetTarget = event.target;
          } else if (!content.isConnected) {
            // A portal since signed out of.
          } else if (event.type === 'open') {
            openFromWidget(event.target);
          } else if (event.type === 'changed' && !screenOpen && (active === 'diet' || active === 'home')) {
            refreshTab(active);
          }
        });
        mounting = false;
        // Brought up to date, or taken down for a session finished elsewhere.
        syncLiveWorkout(liveNotificationContent(activeSession.read()));
        refreshWidgets();
        // Today's steps from Health Connect; Home repaints once they land.
        startHealthConnectSync();
        window.addEventListener('gymbook:wearables-synced', function onWearablesSynced() {
          if (!content.isConnected) {
            window.removeEventListener('gymbook:wearables-synced', onWearablesSynced);
          } else if (!screenOpen && (active === 'home' || active === 'diet')) {
            refreshTab(active);
          }
        });
        // Workouts finished offline reaching the account once the signal is back
        // (workoutOutbox.js). Finish's own send says nothing here: its summary
        // already did. The tab behind repaints so history shows them — unless
        // the logger is up, which must not be swapped out mid-set.
        let finishing = false;
        window.addEventListener('gymbook:workouts-synced', function onWorkoutsSynced(event) {
          if (!content.isConnected) {
            window.removeEventListener('gymbook:workouts-synced', onWorkoutsSynced);
            return;
          }
          if (finishing) return;
          const count = event.detail?.count ?? 1;
          toast(count === 1 ? 'Your offline workout is now in your history' : `${count} offline workouts are now in your history`);
          if (!screenOpen && (active === 'home' || (active === 'workout' && !activeSession.read()))) refreshTab(active);
        });
        // Anything queued from an earlier visit goes up now, if it can.
        if (queuedWorkouts().length) syncQueuedWorkouts().catch(() => { });
        // A reload mid-rest that lands on another tab; the Workout tab disarms it.
        restAlarm.arm();
        let firstPaint;
        if (widgetTarget && !openRequested) {
          openFromWidget(widgetTarget);
        } else {
          // Opened with no signal mid-workout (the phone closed the app in a
          // basement gym): straight back to the logger, the one screen that
          // works fully offline.
          const offlineSession = offline && !requested && Boolean(activeSession.read());
          firstPaint = switchTab(
            openRequested || offlineSession ? 'workout' : reachable.has(requested) ? requested : reachable.has(restored) ? restored : 'home',
          );
        }
        // First launch of the app: its permission prompts, once Home is on screen
        // and the launch screen has faded, so they come over the gym, not a blank.
        // With the diet setup due they wait for it to close, rather than landing
        // on top of its questions.
        const askPermissions = (delay) => {
          if (permissionSetupPending()) setTimeout(() => runPermissionSetup().catch(() => { }), delay);
        };
        // First open with the diet tracker: the guided diet setup, over the first
        // tab once it has painted. Not over a notification or machine someone
        // tapped to get here — it waits for an ordinary launch.
        const dietSetupFirst = Boolean(me.diet_setup_due) && !requested && !machineLink && !widgetTarget && !openRequested;
        if (dietSetupFirst) {
          Promise.resolve(firstPaint).then(() => {
            if (!content.isConnected) return;
            openDietSetup({
              mode: 'first',
              gymName: gymDisplayName(ctx),
              onDone: () => (!screenOpen && (active === 'diet' || active === 'home') ? refreshTab(active) : null),
              onClose: () => askPermissions(700),
            }).catch(() => askPermissions(0));
          });
        } else {
          Promise.resolve(firstPaint).then(() => askPermissions(1200));
        }
        if (requested === 'notifications') openNotificationCenter();
        // Over the first tab once it has painted, so Back lands on it — and so the
        // tab finishing its load cannot paint over the machine.
        if (machineLink && hasMachines()) Promise.resolve(firstPaint).then(() => openMachine(Number(machineLink[1])));
        if (requested === 'coach' && !isLibrary() && !isCoaching()) {
          coachStatus().then((s) => {
            if (s.enabled && content.isConnected) openCoachFromHome();
          });
        }

        // A student opening the institute on a laptop (to watch lectures, sit a
        // test) gets a full-screen layout with a sidebar instead of the phone
        // frame; see .portal-frame.is-wide in app.css.
        const app = h('div', { class: 'portal-app' }, topbar, content, liveBar, tabbar.node);
        // A native app's tab bar stays behind the keyboard; in the WebView the page
        // resizes and the bar rides up over what the member is typing into (the
        // logger's KG / REPS boxes). While a typing field has focus, the bar goes.
        // focusout waits a tick so hopping KG -> REPS doesn't flash it back in.
        const isTypingField = (el) =>
          el?.isContentEditable ||
          el?.tagName === 'TEXTAREA' ||
          (el?.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|range|color|file|image|hidden)$/.test(el.type));
        let typingTimer = null;
        app.addEventListener('focusin', (e) => {
          if (!isTypingField(e.target)) return;
          clearTimeout(typingTimer);
          app.classList.add('is-typing');
        });
        app.addEventListener('focusout', () => {
          clearTimeout(typingTimer);
          typingTimer = setTimeout(() => {
            if (!isTypingField(document.activeElement)) app.classList.remove('is-typing');
          }, 60);
        });

        return h('div', { class: isCoaching() ? 'portal-frame is-wide' : 'portal-frame' }, app);
      }

      /* --------------------------------------------------------------- entry --- */

      export async function renderPortal(ctx) {
        // Signed in to GymVym from a gym's preview in the finder: back to that gym.
        if (memberSession.token && pathSlug === 'personal' && resumeFinder()) {
          window.location.hash = '#/portal/find-gym';
          return h('div');
        }
        if (memberSession.token) {
          try {
            const me = await api.portal.me();
            offlineMe.write(me);
            return renderPortalApp(ctx, me);
          } catch (err) {
            // No signal: the app opens on the profile it last loaded, so a
            // workout in progress can be carried on and finished offline. Tabs
            // that need the server say so on their own.
            if (isOfflineError(err)) {
              const cached = offlineMe.read();
              if (cached) return renderPortalApp(ctx, cached, { offline: true });
              // Not the sign-in form: the member is still signed in, and the
              // boot's own "no internet" screen says what is actually wrong.
              throw err;
            }
            if (!(err instanceof ApiError)) throw err;
            // A 401 already cleared memberSession (see request() in api.js) — fall
            // through to the sign-in screen below.
          }
        }
        return renderPortalLogin(ctx);
      }
