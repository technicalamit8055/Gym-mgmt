import { buildDeterministicFallbackFeedback, MAX_KEYFRAMES, type AiCoachingFeedback, type KeyframeSnapshot } from './coachingPrompt.ts';
import { buildDemoLandmarks, drawDemoSceneFrame, totalDemoDurationSec } from './demoSimulator.ts';
import { renderPoseOverlay, syncCanvasToContainer } from './overlayRenderer.ts';
import {
  EXERCISE_RULES,
  createLandmarkSmoother,
  evaluateFrame,
  type ExerciseId,
  type FrameEvaluation,
  type JointLabelKey,
  type NormalizedLandmark,
} from './poseMath.ts';
import { RepStateMachine, type KeyframeEvent, type TempoStateSnapshot } from './repStateMachine.ts';

/**
 * app.ts
 * ------
 * Dashboard controller connecting:
 *  - HTML5 <video> upload + MediaPipe Pose Landmarker (VIDEO mode)
 *  - Built-in 3-rep biomechanical simulator fallback
 *  - RepStateMachine + overlayRenderer synced via rVFC / rAF
 *  - Keyframe JPEG extraction & post-analysis /api/analyze-form critique
 */

const MEDIAPIPE_BUNDLE_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/vision_bundle.mjs';
const MEDIAPIPE_WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm';
const POSE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

interface PoseLandmarkerLike {
  detectForVideo(video: HTMLVideoElement, timestampMs: number): {
    landmarks?: NormalizedLandmark[][];
    worldLandmarks?: NormalizedLandmark[][];
  };
  close?: () => void;
}

const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const videoEl = el<HTMLVideoElement>('workout-video');
const demoCanvas = el<HTMLCanvasElement>('demo-canvas');
const overlayCanvas = el<HTMLCanvasElement>('overlay-canvas');
const emptyStateEl = el<HTMLDivElement>('empty-state');
const exerciseSelect = el<HTMLSelectElement>('exercise-select');
const speedSelect = el<HTMLSelectElement>('speed-select');
const uploadInput = el<HTMLInputElement>('video-upload');
const demoBtn = el<HTMLButtonElement>('demo-btn');
const emptyDemoBtn = el<HTMLButtonElement>('empty-demo-btn');
const toggleSkeleton = el<HTMLInputElement>('toggle-skeleton');
const toggleLabels = el<HTMLInputElement>('toggle-labels');
const toggleWorld3D = el<HTMLInputElement>('toggle-world3d');
const repCountEl = el<HTMLElement>('rep-count');
const phasePillEl = el<HTMLDivElement>('phase-pill');
const phaseTextEl = el<HTMLElement>('phase-text');
const phaseTimerEl = el<HTMLElement>('phase-timer');
const cameraCueEl = el<HTMLElement>('camera-cue');
const engineStatusEl = el<HTMLElement>('engine-status');
const lastTempoEl = el<HTMLElement>('last-tempo');
const repTableBody = el<HTMLTableSectionElement>('rep-table-body');
const keyframeStrip = el<HTMLDivElement>('keyframe-strip');
const keyframeCountEl = el<HTMLElement>('keyframe-count');
const aiAnalyzeBtn = el<HTMLButtonElement>('ai-analyze-btn');
const aiSourceBadge = el<HTMLElement>('ai-source-badge');
const aiSummaryBody = el<HTMLDivElement>('ai-summary-body');

const overlayCtx = overlayCanvas.getContext('2d')!;
const captureCanvas = document.createElement('canvas');
const captureCtx = captureCanvas.getContext('2d')!;

let poseLandmarker: PoseLandmarkerLike | null = null;
let poseInitPromise: Promise<PoseLandmarkerLike> | null = null;

let currentExercise: ExerciseId = 'romanian_deadlift';
let mode: 'idle' | 'video' | 'demo' = 'idle';
let playbackSessionId = 0;
let objectUrl: string | null = null;
let demoStartWallMs = 0;
let demoRafId = 0;
let videoLoopId = 0;
let lastVideoTime = -1;
let lastInferTsMs = 0;
let latestSnapshot: TempoStateSnapshot | null = null;
let latestLandmarks: NormalizedLandmark[] | null = null;
let latestWorldLandmarks: NormalizedLandmark[] | null = null;
let capturedKeyframes: KeyframeSnapshot[] = [];

const smoother = createLandmarkSmoother(65);
const stateMachine = new RepStateMachine(currentExercise);

async function ensurePoseLandmarker(): Promise<PoseLandmarkerLike> {
  if (poseLandmarker) return poseLandmarker;
  if (!poseInitPromise) {
    engineStatusEl.textContent = 'Loading MediaPipe Pose Landmarker (WASM)…';
    poseInitPromise = (async () => {
      const visionModule = (await import(MEDIAPIPE_BUNDLE_URL)) as {
        FilesetResolver: { forVisionTasks(url: string): Promise<unknown> };
        PoseLandmarker: { createFromOptions(vision: unknown, opts: unknown): Promise<PoseLandmarkerLike> };
      };
      const vision = await visionModule.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
      try {
        poseLandmarker = await visionModule.PoseLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: POSE_MODEL_URL, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numPoses: 1,
        });
      } catch {
        poseLandmarker = await visionModule.PoseLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: POSE_MODEL_URL, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numPoses: 1,
        });
      }
      engineStatusEl.textContent = 'MediaPipe Pose Landmarker ready (33 keypoints)';
      return poseLandmarker;
    })();
  }
  return poseInitPromise;
}

function stopActivePlayback(): void {
  playbackSessionId += 1;
  cancelAnimationFrame(demoRafId);
  cancelAnimationFrame(videoLoopId);
  if (typeof videoEl.cancelVideoFrameCallback === 'function' && videoLoopId) {
    videoEl.cancelVideoFrameCallback(videoLoopId);
  }
  demoRafId = 0;
  videoLoopId = 0;
  videoEl.pause();
  videoEl.srcObject = null;
  videoEl.removeAttribute('src');
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }
}

function resetAnalysisState(): void {
  smoother.reset();
  stateMachine.setExercise(currentExercise);
  stateMachine.reset();
  latestSnapshot = null;
  latestLandmarks = null;
  latestWorldLandmarks = null;
  capturedKeyframes = [];
  lastVideoTime = -1;
  lastInferTsMs = 0;
  cameraCueEl.textContent = EXERCISE_RULES[currentExercise].cameraCue;
  repCountEl.textContent = '0';
  phaseTextEl.textContent = 'Top / Lockout';
  phaseTimerEl.textContent = '0.0s';
  phasePillEl.className = 'phase-pill phase-top';
  lastTempoEl.textContent = 'Last Rep Tempo: —';
  aiAnalyzeBtn.disabled = true;
  aiSourceBadge.textContent = 'Awaiting analysis';
  aiSummaryBody.innerHTML =
    '<p class="muted-text">Complete at least 1 rep, then click <strong>Generate AI Coaching</strong> to evaluate keyframe snapshots + worst angle deviations with Gemini Flash.</p>';
  renderRepTable([]);
  renderKeyframeStrip([]);
  renderOverlayNow(null);
}

function captureSnapshotFromSource(source: HTMLVideoElement | HTMLCanvasElement, event: KeyframeEvent): void {
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  if (!srcW || !srcH) return;

  const maxW = 640;
  const scale = Math.min(1, maxW / srcW);
  captureCanvas.width = Math.max(1, Math.round(srcW * scale));
  captureCanvas.height = Math.max(1, Math.round(srcH * scale));
  captureCtx.drawImage(source, 0, 0, captureCanvas.width, captureCanvas.height);

  const dataUrl = captureCanvas.toDataURL('image/jpeg', 0.78);
  const base64Data = dataUrl.split(',')[1] ?? '';
  if (!base64Data) return;

  const snap: KeyframeSnapshot = {
    stage: event.stage,
    repNumber: event.repCandidate,
    timestampMs: Math.round(event.timestampMs),
    mimeType: 'image/jpeg',
    base64Data,
  };

  // Keep up to 4 most informative snapshots: overwrite same stage if a later rep updates it, or cap at MAX_KEYFRAMES.
  const idx = capturedKeyframes.findIndex((k) => k.stage === snap.stage);
  if (idx >= 0) {
    capturedKeyframes[idx] = snap;
  } else if (capturedKeyframes.length < MAX_KEYFRAMES) {
    capturedKeyframes.push(snap);
  }
  renderKeyframeStrip(capturedKeyframes);
}

function renderKeyframeStrip(frames: KeyframeSnapshot[]): void {
  keyframeCountEl.textContent = `${frames.length} / ${MAX_KEYFRAMES} snapshots`;
  if (!frames.length) {
    keyframeStrip.innerHTML =
      '<div class="keyframe-placeholder">Top, Mid-Descent, and Bottom frames capture automatically during reps.</div>';
    return;
  }
  keyframeStrip.innerHTML = frames
    .map(
      (f) => `
      <div class="keyframe-item">
        <img src="data:${f.mimeType};base64,${f.base64Data}" alt="Rep ${f.repNumber} ${f.stage}" />
        <div class="keyframe-cap">
          <span>${f.stage.replace('_', ' ').toUpperCase()}</span>
          <span>Rep ${f.repNumber}</span>
        </div>
      </div>`,
    )
    .join('');
}

function renderRepTable(reps: TempoStateSnapshot['completedReps']): void {
  if (!reps.length) {
    repTableBody.innerHTML =
      '<tr><td colspan="5" class="table-empty">No completed reps yet. Start demo or upload a clip.</td></tr>';
    return;
  }
  repTableBody.innerHTML = reps
    .map((rep) => {
      const scoreClass = rep.formScore >= 85 ? 'score-good' : 'score-warn';
      return `
      <tr>
        <td><strong>#${rep.repNumber}</strong></td>
        <td>${(rep.descentMs / 1000).toFixed(1)}s</td>
        <td>${(rep.ascentMs / 1000).toFixed(1)}s</td>
        <td><span class="score-badge ${scoreClass}">${rep.formScore}/100</span></td>
        <td>${escapeHtml(rep.keyCorrection)}</td>
      </tr>`;
    })
    .join('');
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);
}

function updateTelemetryCards(evaluation: FrameEvaluation | null): void {
  const joints: JointLabelKey[] = ['HEAD', 'TORSO', 'HIP', 'KNEE', 'SHIN'];
  for (const joint of joints) {
    const card = document.querySelector<HTMLElement>(`.metric-card[data-joint="${joint}"]`);
    if (!card) continue;
    const valEl = card.querySelector<HTMLElement>('.metric-val')!;
    const rangeEl = card.querySelector<HTMLElement>('.metric-range')!;

    if (!evaluation) {
      card.classList.remove('is-ok', 'is-warn');
      valEl.textContent = '—°';
      rangeEl.textContent = 'Waiting';
      continue;
    }

    const m = evaluation.metrics[joint];
    valEl.textContent = `${Math.round(m.angleDeg)}°`;
    rangeEl.textContent = m.targetRange ? `Target ${m.targetRange[0]}–${m.targetRange[1]}°` : 'Tracked';
    card.classList.toggle('is-ok', m.status === 'ok');
    card.classList.toggle('is-warn', m.status === 'warn');
  }
}

function updateHud(snap: TempoStateSnapshot): void {
  repCountEl.textContent = String(snap.repCount);
  phaseTextEl.textContent = snap.phaseLabel;
  phaseTimerEl.textContent = `${(snap.currentPhaseElapsedMs / 1000).toFixed(1)}s`;
  phasePillEl.className = `phase-pill phase-${snap.phase.toLowerCase()}`;

  if (snap.lastDescentMs !== null && snap.lastAscentMs !== null) {
    lastTempoEl.textContent = `Last Rep: Descent ${(snap.lastDescentMs / 1000).toFixed(1)}s | Ascent ${(snap.lastAscentMs / 1000).toFixed(1)}s`;
  }

  updateTelemetryCards(snap.evaluation);
  renderRepTable(snap.completedReps);
  aiAnalyzeBtn.disabled = snap.completedReps.length === 0;
}

function renderOverlayNow(evaluation: FrameEvaluation | null): void {
  const stage = overlayCanvas.parentElement!;
  const w = stage.clientWidth || 960;
  const h = stage.clientHeight || 540;
  const synced = syncCanvasToContainer(overlayCanvas, w, h);
  overlayCtx.setTransform(synced.dpr, 0, 0, synced.dpr, 0, 0);

  const vw = mode === 'demo' ? demoCanvas.width : videoEl.videoWidth || w;
  const vh = mode === 'demo' ? demoCanvas.height : videoEl.videoHeight || h;

  renderPoseOverlay(overlayCtx, synced.width, synced.height, evaluation, latestSnapshot?.phase ?? 'TOP', {
    showSkeleton: toggleSkeleton.checked,
    showLabels: toggleLabels.checked,
    showAngleArcs: true,
    videoWidth: vw,
    videoHeight: vh,
  });
}

function processFrameLandmarks(
  rawLandmarks: NormalizedLandmark[],
  timestampMs: number,
  frameWidth: number,
  frameHeight: number,
  snapshotSource: HTMLVideoElement | HTMLCanvasElement,
  worldLandmarks: NormalizedLandmark[] | null = null,
): void {
  latestLandmarks = rawLandmarks;
  latestWorldLandmarks = worldLandmarks;
  const smoothed = smoother.smooth(rawLandmarks, timestampMs);
  const snap = stateMachine.update(smoothed, timestampMs, {
    frameWidth,
    frameHeight,
    worldLandmarks,
    useWorld3D: toggleWorld3D.checked,
  });
  latestSnapshot = snap;

  for (const event of snap.keyframeRequests) {
    captureSnapshotFromSource(snapshotSource, event);
  }
  updateHud(snap);
  renderOverlayNow(snap.evaluation);
}

function startDemoMode(): void {
  stopActivePlayback();
  const sessionId = playbackSessionId;
  mode = 'demo';
  emptyStateEl.hidden = true;
  resetAnalysisState();

  demoCanvas.width = 960;
  demoCanvas.height = 540;
  demoCanvas.hidden = false;
  videoEl.style.opacity = '0';

  const dCtx = demoCanvas.getContext('2d')!;
  const speed = Number(speedSelect.value) || 1;
  const durationSec = totalDemoDurationSec();
  demoStartWallMs = performance.now();
  engineStatusEl.textContent = `Running 3-rep biomechanical simulator (${EXERCISE_RULES[currentExercise].shortName})…`;

  const tick = (nowMs: number) => {
    if (mode !== 'demo' || playbackSessionId !== sessionId) return;
    const elapsedSec = Math.min(durationSec, ((nowMs - demoStartWallMs) / 1000) * speed);
    const frame = buildDemoLandmarks(currentExercise, elapsedSec, demoCanvas.width, demoCanvas.height);

    drawDemoSceneFrame(dCtx, demoCanvas.width, demoCanvas.height, currentExercise, frame.landmarks);
    processFrameLandmarks(frame.landmarks, elapsedSec * 1000, demoCanvas.width, demoCanvas.height, demoCanvas);

    if (!frame.done) {
      demoRafId = requestAnimationFrame(tick);
    } else {
      engineStatusEl.textContent = `Demo complete · ${latestSnapshot?.repCount ?? 0} reps analyzed · Click Generate AI Coaching`;
      void runAiCoachingAnalysis();
    }
  };

  demoRafId = requestAnimationFrame(tick);
}

async function handleVideoUpload(file: File): Promise<void> {
  stopActivePlayback();
  const sessionId = playbackSessionId;
  mode = 'video';
  demoCanvas.hidden = true;
  videoEl.style.opacity = '1';
  emptyStateEl.hidden = true;
  resetAnalysisState();

  objectUrl = URL.createObjectURL(file);
  videoEl.src = objectUrl;
  videoEl.playbackRate = Number(speedSelect.value) || 1;

  try {
    await ensurePoseLandmarker();
  } catch (err) {
    engineStatusEl.textContent = `Could not load MediaPipe CDN (${(err as Error).message}). Try Demo Mode offline.`;
    return;
  }
  if (playbackSessionId !== sessionId) return;

  const scheduleNextFrame = () => {
    if (mode !== 'video' || playbackSessionId !== sessionId) return;
    if (typeof videoEl.requestVideoFrameCallback === 'function') {
      videoLoopId = videoEl.requestVideoFrameCallback(() => runVideoLoop());
    } else {
      videoLoopId = requestAnimationFrame(runVideoLoop);
    }
  };

  const runVideoLoop = () => {
    if (mode !== 'video' || playbackSessionId !== sessionId) return;
    if (!videoEl.paused && !videoEl.ended && videoEl.readyState >= 2 && poseLandmarker) {
      if (videoEl.currentTime !== lastVideoTime) {
        lastVideoTime = videoEl.currentTime;
        const ts = Math.max(lastInferTsMs + 1, performance.now());
        lastInferTsMs = ts;
        const result = poseLandmarker.detectForVideo(videoEl, ts);
        const lms = result.landmarks?.[0];
        if (lms?.length) {
          const wms = result.worldLandmarks?.[0] ?? null;
          processFrameLandmarks(lms, videoEl.currentTime * 1000, videoEl.videoWidth, videoEl.videoHeight, videoEl, wms);
        }
      }
    }
    scheduleNextFrame();
  };

  videoEl.onloadedmetadata = () => {
    if (playbackSessionId !== sessionId) return;
    engineStatusEl.textContent = `Analyzing ${file.name} (${videoEl.videoWidth}×${videoEl.videoHeight})`;
    videoEl.play().catch(() => {
      engineStatusEl.textContent = 'Press Play on the video player to begin pose analysis';
    });
    scheduleNextFrame();
  };

  videoEl.onseeked = () => {
    smoother.reset();
    lastVideoTime = -1;
  };
}

function renderAiFeedback(feedback: AiCoachingFeedback): void {
  aiSourceBadge.textContent = feedback.source === 'gemini' ? 'Gemini Flash Vision' : 'Deterministic Bio-Coach (Local)';
  const scoreTone = feedback.overallScore >= 85 ? 'var(--green)' : 'var(--amber)';

  aiSummaryBody.innerHTML = `
    <div class="ai-hero">
      <div class="ai-score-ring" style="color:${scoreTone}">${feedback.overallScore}</div>
      <div>
        <div>${escapeHtml(feedback.summary)}</div>
        <small class="muted-text">${escapeHtml(feedback.tempoVerdict)}</small>
      </div>
    </div>
    <strong>Top Priority Form Cues</strong>
    <ul class="ai-cues">
      ${feedback.topFormCues.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}
    </ul>
    ${feedback.visualObservations.length
      ? `<strong>Keyframe Observations</strong>
           <ul class="ai-cues">
             ${feedback.visualObservations.map((v) => `<li>${escapeHtml(v)}</li>`).join('')}
           </ul>`
      : ''
    }
  `;
}

async function runAiCoachingAnalysis(): Promise<void> {
  if (!latestSnapshot || latestSnapshot.completedReps.length === 0) return;
  aiAnalyzeBtn.disabled = true;
  aiSourceBadge.textContent = 'Analyzing keyframes…';

  const payload = {
    exerciseId: currentExercise,
    reps: latestSnapshot.completedReps,
    keyframes: capturedKeyframes,
  };

  try {
    const res = await fetch('/api/analyze-form', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { feedback: AiCoachingFeedback };
    renderAiFeedback(data.feedback);
  } catch {
    renderAiFeedback(buildDeterministicFallbackFeedback(payload));
  } finally {
    aiAnalyzeBtn.disabled = false;
  }
}

/* ── Event Wiring ────────────────────────────────────────────────────── */

exerciseSelect.addEventListener('change', () => {
  currentExercise = exerciseSelect.value as ExerciseId;
  if (mode === 'demo') {
    startDemoMode();
  } else {
    resetAnalysisState();
  }
});

speedSelect.addEventListener('change', () => {
  const speed = Number(speedSelect.value) || 1;
  videoEl.playbackRate = speed;
});

for (const cb of [toggleSkeleton, toggleLabels, toggleWorld3D]) {
  cb.addEventListener('change', () => {
    if (latestLandmarks && latestSnapshot) {
      const vw = mode === 'demo' ? demoCanvas.width : videoEl.videoWidth || 960;
      const vh = mode === 'demo' ? demoCanvas.height : videoEl.videoHeight || 540;
      const reEvaluated = evaluateFrame(latestLandmarks, currentExercise, latestSnapshot.phase, {
        frameWidth: vw,
        frameHeight: vh,
        worldLandmarks: latestWorldLandmarks,
        useWorld3D: toggleWorld3D.checked,
      });
      updateTelemetryCards(reEvaluated);
      renderOverlayNow(reEvaluated);
    }
  });
}

uploadInput.addEventListener('change', () => {
  const file = uploadInput.files?.[0];
  if (file) void handleVideoUpload(file);
});

demoBtn.addEventListener('click', startDemoMode);
emptyDemoBtn.addEventListener('click', startDemoMode);
aiAnalyzeBtn.addEventListener('click', () => void runAiCoachingAnalysis());
window.addEventListener('resize', () => renderOverlayNow(latestSnapshot?.evaluation ?? null));

resetAnalysisState();
