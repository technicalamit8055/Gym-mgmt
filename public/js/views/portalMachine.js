import { api, pathSlug } from '../api.js';
import { cameraProblem, startQrScan } from '../barcodeScanner.js';
import { clear, closeModal, date, exerciseMedia, h, openModal, renderIcon, toast } from '../ui.js';

/**
 * A machine's QR sticker, from the member's side (src/routes/machines.js):
 * scanning it, the machine's page — the form demo for what is done on it, the
 * member's own last sets and best, a way into the workout logger — and the
 * "report a problem" sheet.
 *
 * Lives apart from portal.js, which hands in what only it knows (the workout
 * session, the weight unit, how to open a screen).
 */

/**
 * The machine id in a scanned value, or an error to show.
 *
 * A sticker is a link — `…/#/portal/machine/12?g=<gym>` — so a phone's own
 * camera opens it too; `GBE:12` is the same thing typed. `g` is checked
 * because machine 12 at another gym is a different machine.
 */
export function parseMachineCode(raw) {
  const text = String(raw ?? '').trim();
  const plain = /^GBE:(\d{1,9})$/i.exec(text);
  if (plain) return { id: Number(plain[1]) };
  const link = /#\/portal\/machine\/(\d{1,9})(?:\?([^#]*))?/.exec(text);
  if (!link) {
    if (/^GB1:/i.test(text)) return { error: 'That’s a member card. Scan the sticker on the machine.' };
    return { error: 'That isn’t a machine sticker. Look for the QR on the machine’s frame.' };
  }
  const gym = new URLSearchParams(link[2] ?? '').get('g');
  if (gym && pathSlug && gym !== pathSlug) return { error: 'That sticker belongs to another gym.' };
  return { id: Number(link[1]) };
}

/** The scanner sheet. `onMachine(id)` runs once a sticker is read. */
export function openMachineScanner({ onMachine }) {
  const issue = cameraProblem();
  const video = h('video', { class: 'portal-scan-video', playsinline: '', muted: '', 'aria-label': 'Camera view' });
  const stage = h('div', { class: 'portal-scan-stage' }, video, h('div', { class: 'portal-scan-guide is-square', 'aria-hidden': 'true' }, h('i')));
  const status = h('div', { class: 'portal-scan-status', role: 'status' });
  const again = h('button', { class: 'btn sm hidden', type: 'button' }, renderIcon('scan', { size: 14 }), 'Scan again');
  const code = h('input', { autocomplete: 'off', placeholder: 'Or type the code, e.g. GBE:12', 'aria-label': 'Sticker code', maxlength: 40 });
  let stopCamera = null;
  let closed = false;

  const stop = () => {
    stopCamera?.();
    stopCamera = null;
    stage.classList.remove('live');
  };
  function handle(raw) {
    const result = parseMachineCode(raw);
    if (result.error) {
      status.textContent = result.error;
      again.classList.toggle('hidden', Boolean(issue));
      return;
    }
    closed = true;
    stop();
    closeModal();
    onMachine(result.id);
  }
  async function startCamera() {
    if (issue || stopCamera || closed) return;
    again.classList.add('hidden');
    status.textContent = 'Starting camera…';
    try {
      stopCamera = await startQrScan(video, {
        onCode: (value) => {
          stopCamera = null;
          stage.classList.remove('live');
          handle(value);
        },
      });
    } catch (err) {
      stopCamera = null;
      again.classList.remove('hidden');
      status.textContent =
        err?.name === 'NotAllowedError' || err?.name === 'NotFoundError'
          ? 'No camera to use — type the code printed under the QR instead.'
          : err?.message || 'Could not start the camera — type the code instead.';
      return;
    }
    if (closed || !video.isConnected) return stop();
    stage.classList.add('live');
    status.textContent = 'Point at the QR sticker on the machine';
    return undefined;
  }
  again.addEventListener('click', startCamera);

  openModal({
    title: 'Scan a machine',
    subtitle: 'Form demo, your last sets, or report a problem',
    icon: 'scan',
    className: 'pscan-modal',
    body: h(
      'div',
      { class: 'pscan' },
      issue ? null : stage,
      status,
      issue ? h('p', { class: 'muted pscan-note' }, issue) : again,
      h(
        'form',
        { class: 'pscan-form', onsubmit: (e) => { e.preventDefault(); handle(code.value); } },
        code,
        h('button', { class: 'btn primary', type: 'submit' }, 'Open'),
      ),
    ),
    onClose: () => {
      closed = true;
      stop();
    },
  });
  if (issue) status.textContent = 'Type the code printed under the sticker’s QR.';
  else startCamera();
}

/* ── The machine's page ───────────────────────────────────────────────── */

const ago = (utc) => {
  const minutes = Math.round((Date.now() - Date.parse(`${String(utc).replace(' ', 'T')}Z`)) / 60_000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 60) return `${Math.max(minutes, 1)} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
};

/**
 * @param {object} data GET /portal/machines/:id
 * @param {object} hooks
 * @param {(kg:number)=>string} hooks.weightLabel "70 kg" / "154.3 lb"
 * @param {(exercise:object)=>void} hooks.onAdd puts the exercise in the workout
 * @param {boolean} hooks.inWorkout a session is running ("Add to workout" vs "Start")
 * @param {(names:string[])=>boolean} hooks.alreadyIn whether the session has it
 * @param {()=>void} hooks.onReported refreshes the page after a report
 */
export function machinePage(data, { weightLabel, onAdd, inWorkout, alreadyIn, onReported }) {
  const { machine, exercises, tracker } = data;
  const out = machine.status === 'maintenance';
  const setText = (s) => (s.weight_kg > 0 ? `${weightLabel(s.weight_kg)} × ${s.reps}` : s.reps ? `${s.reps} reps` : s.duration_seconds ? `${Math.round(s.duration_seconds / 60)} min` : '—');

  const banner = out
    ? h('div', { class: 'pm-banner is-out' }, renderIcon('ban', { size: 18 }), h('div', {}, h('strong', {}, 'Out of service'), h('div', {}, 'The team knows — it’s being fixed. Try another station for now.')))
    : machine.open_issues.length
      ? h(
          'div',
          { class: 'pm-banner' },
          renderIcon('alert', { size: 18 }),
          h('div', {}, h('strong', {}, `Reported: ${machine.open_issues[0].kind_label}`), h('div', {}, `${ago(machine.open_issues[0].created_at)} · staff have been alerted`)),
        )
      : null;

  const head = h(
    'div',
    { class: 'pm-head' },
    h('div', { class: 'pm-head-icon' }, renderIcon('equipment', { size: 26 })),
    h(
      'div',
      {},
      h('h3', {}, machine.name),
      h('p', {}, [machine.category, machine.quantity > 1 ? `${machine.quantity} at this gym` : null].filter(Boolean).join(' · ') || 'Gym equipment'),
    ),
  );

  const card = (ex, index) => {
    const best = ex.pr;
    const addLabel = alreadyIn([ex.name]) ? 'In your workout' : inWorkout ? 'Add to workout' : 'Start workout with this';
    const addBtn =
      tracker.has_access && !out
        ? h(
            'button',
            // One strong button on the page: the exercise they do here most.
            { class: `btn ${index === 0 ? 'primary ' : ''}pm-add`, type: 'button', disabled: alreadyIn([ex.name]), onclick: () => onAdd(ex) },
            renderIcon(alreadyIn([ex.name]) ? 'check' : 'plus', { size: 16 }),
            addLabel,
          )
        : null;
    const howTo = ex.instructions
      ? h('details', { class: 'pm-howto' }, h('summary', {}, 'How to do it'), h('p', {}, ex.instructions))
      : null;
    const mine = tracker.has_access
      ? ex.previous
        ? h(
            'div',
            { class: 'pm-mine' },
            h('div', { class: 'pm-stat' }, h('span', {}, 'Last time'), h('strong', {}, setText(ex.previous)), h('em', {}, date(ex.previous.log_date))),
            best
              ? h(
                  'div',
                  { class: 'pm-stat is-pr' },
                  h('span', {}, renderIcon('trophy', { size: 12 }), ' Your best'),
                  h('strong', {}, best.max_weight_kg > 0 ? weightLabel(best.max_weight_kg) : `${best.max_reps} reps`),
                  h('em', {}, best.est_1rm_kg > 0 ? `est. 1RM ${weightLabel(best.est_1rm_kg)}` : date(best.achieved_at)),
                )
              : null,
            ex.last_session?.length > 1
              ? h('div', { class: 'pm-sets' }, ...ex.last_session.map((s, i) => h('span', { class: s.set_type === 'drop' ? 'is-drop' : '' }, `${i + 1}. ${setText(s)}`)))
              : null,
          )
        : h('div', { class: 'pm-mine is-empty' }, 'You haven’t logged this yet — your sets and best will show here.')
      : null;
    return h(
      'div',
      { class: 'pm-ex' },
      ex.media_url ? h('div', { class: 'pm-demo' }, exerciseMedia(ex)) : null,
      h('div', { class: 'pm-ex-body' }, h('div', { class: 'pm-ex-name' }, ex.name), h('div', { class: 'pm-ex-muscle' }, String(ex.muscle_group || '').replace(/_/g, ' ')), mine, howTo, addBtn),
    );
  };

  return h(
    'div',
    { class: 'pm' },
    head,
    banner,
    exercises.length
      ? h('div', { class: 'pm-list' }, ...exercises.map(card))
      : h('div', { class: 'pm-empty' }, 'The gym hasn’t said which exercises this machine is for yet.'),
    !tracker.has_access && tracker.available
      ? h('p', { class: 'pm-note' }, 'Get workout tracking to see your own last sets and PRs here, and log straight from the machine.')
      : null,
    h(
      'button',
      { class: 'pm-report', type: 'button', onclick: () => openIssueSheet(machine, data.issue_kinds, onReported) },
      renderIcon('wrench', { size: 18 }),
      h('span', {}, 'Report a problem with this machine'),
    ),
  );
}

/* ── Report a problem ─────────────────────────────────────────────────── */

/** A photo shrunk to at most 1280 px on its long side, as a JPEG data URL. */
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('That photo could not be read'));
      image.src = url;
    });
    const scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function openIssueSheet(machine, kinds, onSent) {
  let kind = 'broken';
  let photo = null;
  const kindButtons = h(
    'div',
    { class: 'pm-kinds', role: 'radiogroup', 'aria-label': 'What’s wrong' },
    ...Object.entries(kinds).map(([key, label]) =>
      h(
        'button',
        {
          type: 'button',
          role: 'radio',
          class: `pm-kind${key === kind ? ' active' : ''}`,
          'aria-checked': String(key === kind),
          dataset: { kind: key },
          onclick: () => {
            kind = key;
            for (const b of kindButtons.children) {
              b.classList.toggle('active', b.dataset.kind === key);
              b.setAttribute('aria-checked', String(b.dataset.kind === key));
            }
          },
        },
        label,
      ),
    ),
  );
  const note = h('textarea', { rows: 3, maxlength: 500, placeholder: 'Anything that helps — which cable, which seat…' });
  const preview = h('div', { class: 'pm-photo-preview' });
  const fileInput = h('input', {
    type: 'file',
    accept: 'image/*',
    capture: 'environment',
    hidden: true,
    onchange: async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        photo = await shrinkPhoto(file);
        clear(preview).append(
          h('img', { src: photo, alt: 'Your photo' }),
          h('button', { type: 'button', class: 'btn sm', onclick: () => { photo = null; clear(preview); fileInput.value = ''; } }, 'Remove'),
        );
      } catch (err) {
        toast(err.message, 'error');
      }
    },
  });
  const send = h('button', { class: 'btn primary', type: 'submit' }, renderIcon('send', { size: 16 }), 'Send to staff');

  openModal({
    title: 'Report a problem',
    subtitle: machine.name,
    icon: 'wrench',
    body: h(
      'form',
      {
        class: 'pm-issue',
        onsubmit: async (e) => {
          e.preventDefault();
          send.disabled = true;
          try {
            await api.portal.reportMachineIssue(machine.id, { kind, note: note.value, photo });
            closeModal();
            toast('Thanks — the team has been alerted');
            onSent?.();
          } catch (err) {
            toast(err.message || 'Could not send that', 'error');
          } finally {
            send.disabled = false;
          }
        },
      },
      h('div', { class: 'pm-label' }, 'What’s wrong?'),
      kindButtons,
      note,
      h(
        'div',
        { class: 'pm-photo' },
        h('button', { type: 'button', class: 'btn', onclick: () => fileInput.click() }, renderIcon('camera', { size: 16 }), 'Add a photo'),
        fileInput,
        preview,
      ),
      h('div', { class: 'modal-foot', style: 'padding:8px 0 0;border:none' }, h('button', { class: 'btn ghost', type: 'button', onclick: closeModal }, 'Cancel'), send),
    ),
  });
}
