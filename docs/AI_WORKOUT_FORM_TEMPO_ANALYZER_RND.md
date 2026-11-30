# R&D: AI Workout Form & Tempo Analyzer (Live Camera + Annotated Canvas)

**Target Feature:** Live camera workout recording in the Gymbook / GymVym member app (`public/js/views/portal.js`, `portalWorkout.js`, Capacitor Android) with real-time biomechanical pose tracking, annotated coaching overlays rendered directly onto the video canvas, burned-in video recording, and post-set multimodal AI critique.

**Target Exercises (Phase 1):** Romanian Deadlift (RDL), Squat, Bench Press.

---

## 1. Executive Summary & Core Architecture

Running a cloud vision model on live 30 FPS video is too slow (>500 ms RTT) and too expensive for real-time coaching. Conversely, pure rule-based math cannot give holistic qualitative feedback ("bar drifting forward out of the hole").

The recommended architecture is a **Hybrid Edge-Vision + Cloud-Keyframe Pipeline**:

```
┌─────────────────────────────────────────────────────────────────────────┐
│                        MEMBER DEVICE (Web / Capacitor)                  │
│                                                                         │
│  [Live Camera getUserMedia]                                             │
│         │                                                               │
│         ▼                                                               │
│  [Offscreen/Hidden <video>] ──(rVFC / rAF @ 24-30fps)──► [MediaPipe]    │
│         │                                                PoseLandmarker │
│         │                                                      │        │
│         ▼                                                      ▼        │
│  [Composited Display & Record <canvas>] ◄── [One-Euro Smoother + Math]  │
│    1. Draw raw video frame                     │                        │
│    2. Draw skeleton, angle arcs, HUD           ▼                        │
│    3. Burn live form cues & tempo       [Rep & Tempo State Machine]     │
│         │                                      │                        │
│         ├──► canvas.captureStream(30)          ├──► Keyframe JPEGs (≤4) │
│         │    └─► MediaRecorder (.webm/.mp4)    └──► Rep/Angle Telemetry │
└─────────┼──────────────────────────────────────────────┼────────────────┘
          │ (Local save / @capacitor/share)              │ (Post-set POST)
          ▼                                              ▼
   Annotated Workout Clip                     [Gymbook Express Backend]
                                              POST /api/portal/form-analyze
                                              (src/aiCoach.js -> Vertex AI)
```

### Why this fits Gymbook's existing stack
1. **No Frontend Bundler:** Gymbook's `public/js/` uses native ES modules without Vite/Webpack. MediaPipe's `@mediapipe/tasks-vision` WASM + `.task` model can be vendored into `public/js/vendor/mediapipe/` (matching `vendor:jsqr`, `vendor:zxing`, `vendor:hls` in `package.json`).
2. **Existing Camera Permission Flow:** `public/js/nativePermissions.js` already provides `ensureCameraPermission()`, which bridges `@capacitor/camera` on Android before calling `navigator.mediaDevices.getUserMedia`.
3. **Existing Vertex AI Client:** `src/aiCoach.js` already configures `@google/genai` (`GoogleGenAI` with Vertex AI). Sending 3–4 extracted keyframe JPEGs + structured rep/angle JSON instead of a 30 MB video keeps latency under ~1.5 s and token cost minimal.

---

## 2. Live Camera, Canvas Compositing & Recording Pipeline

### 2.1 Camera Acquisition
- **Permission:** Call `ensureCameraPermission()` (`public/js/nativePermissions.js`) first so Capacitor Android prompts cleanly and throws `NotAllowedError` if denied.
- **Constraints:**
  ```js
  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: useFrontCamera ? 'user' : 'environment',
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30, max: 30 },
    },
    audio: false,
  });
  ```
- **Video Element Attributes:** `playsInline = true`, `muted = true`, `autoplay = true` (required on iOS Safari & Android WebView to prevent fullscreen takeover or autoplay blocks).
- **Front-Camera Mirroring Rule:** If `facingMode === 'user'`, mirror the **preview** CSS or draw mirrored video + un-mirrored text on canvas. Never mirror text labels or recorded output if it makes gym plates/text backwards; alternatively, mirror both video and landmarks consistently before drawing text.

### 2.2 Dual-Purpose Composited Canvas (Display + Burned-In Recording)
If `MediaRecorder` records the raw `MediaStream` from `getUserMedia`, the saved video will **not** contain the skeleton, joint angles, or tempo HUD.

Instead, render everything onto a single `<canvas>` at the video's native aspect ratio (capped at `1280×720` or `960×540` for mobile GPU budget):
1. `ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height)`
2. `renderPoseOverlay(ctx, ...)` — skeleton, angle arcs, color-coded joint badges, live form cue banner, rep counter, and tempo timer.
3. **Recording:**
   ```js
   const recordedStream = canvas.captureStream(30);
   const mimeType = pickSupportedMimeType(); // mp4/avc1 -> webm/vp9 -> webm/vp8
   const recorder = new MediaRecorder(recordedStream, {
     mimeType,
     videoBitsPerSecond: 2_500_000,
   });
   ```
4. **Export / Share:** On stop, assemble `new Blob(chunks, { type: mimeType })`, allow instant playback in `<video>`, download, or native share via `@capacitor/share` (already in `package.json`).

### 2.3 Thermal & Frame-Rate Throttling on Mobile
- **Decoupled Render vs. Inference:** Draw video + last known overlay at **30 FPS** (`requestAnimationFrame`), but cap `poseLandmarker.detectForVideo()` to **20–24 FPS** (skip inference if `< 42 ms` since last inference).
- **Frame Sync:** Prefer `videoEl.requestVideoFrameCallback` when available for uploaded/recorded clip playback; use wall-clock monotonic timestamps (`performance.now()`) for live camera streams (MediaPipe `VIDEO` mode requires strictly increasing `timestampMs`).

---

## 3. Pose Estimation & Biomechanical Rules

### 3.1 Model & Smoothing
- **Model:** MediaPipe `PoseLandmarker` (`pose_landmarker_lite/float16/1`, 33 landmarks).
  - Use `delegate: 'GPU'` with automatic fallback to `'CPU'` (as already prototyped in `rnd/form-analyzer/src/app.ts`).
  - **2D vs. 3D `worldLandmarks`:** Use `worldLandmarks` (metric 3D coordinates in meters, origin at hip midpoint) for joint angle calculations whenever available. This prevents foreshortening errors when a member places their phone on a water bottle at a **30°–45° oblique angle** instead of a strict 90° side profile. Keep 2D normalized `landmarks` for drawing overlays onto the canvas.
- **Smoothing:** **One-Euro Filter** (`minCutoff`, `beta`, `dCutoff`) per landmark coordinate. Unlike a simple moving average, the One-Euro Filter eliminates jitter when holding at lockout/bottom while remaining responsive during fast concentric reps.

### 3.2 Exercise Biomechanics & Coaching Rules

| Exercise | Camera Angle | Primary Tracked Angles | Form Faults & Color Triggers (Green / Amber / Red) |
| :--- | :--- | :--- | :--- |
| **Romanian Deadlift (RDL)** | Side or 45° | • **Hip Hinge** (`shoulder–hip–knee`)<br>• **Knee Flexion** (`hip–knee–ankle`)<br>• **Torso/Spine** (`ear–shoulder–hip` vs vertical)<br>• **Bar Proximity** (`wrist.x - ankle.x`) | • **Knee too bent** (< 145°): *"Soften knees, don't squat it"*<br>• **Spine rounding** (torso/head drift): *"Chest proud, brace lats"*<br>• **Bar drifting away** (wrist-ankle horizontal gap > threshold): *"Keep bar close to shins"* |
| **Squat** | Side or 45° | • **Hip Depth** (`hip.y` vs `knee.y`)<br>• **Knee Flexion** (`hip–knee–ankle`)<br>• **Torso Lean** (`shoulder–hip` vs vertical)<br>• **Shin Angle** (`knee–ankle` vs vertical) | • **Insufficient depth** (at bottom, `hip.y < knee.y - tol`): *"Sink hips below parallel"*<br>• **Excessive forward lean** (torso angle > shin angle + 15°): *"Drive chest up"*<br>• **Heel lift / knee cave** (if frontal): *"Push knees out"* |
| **Bench Press** | Side or 45° | • **Elbow Flexion** (`shoulder–elbow–wrist`)<br>• **Forearm Verticality** (`elbow–wrist` vs vertical)<br>• **Shoulder-Elbow Tuck** (upper arm angle)<br>• **Bar Path** (wrist trajectory) | • **Half-rep / high stop** (min elbow angle > 95°): *"Touch chest, full ROM"*<br>• **Flared elbows / non-vertical forearm**: *"Tuck elbows ~45°, stack wrists"*<br>• **No bottom pause / bounce**: *"Control the touch"* |

---

## 4. Rep & Tempo State Machine

Each exercise maps to a primary **progress metric** (e.g., Hip Hinge angle for RDL, Hip-Knee depth / Knee angle for Squat, Elbow angle for Bench Press) normalized to `[0.0 (Top/Lockout) → 1.0 (Bottom)]`:

```
  [TOP / LOCKOUT] ──(progress > 0.18 for ≥80ms)──► [DESCENT (Eccentric)]
         ▲                                                  │
         │                                    (velocity ≈ 0 & progress > 0.65)
  (progress < 0.15)                                         ▼
         │                                          [BOTTOM (Pause)]
         └────────── [ASCENT (Concentric)] ◄──(progress dropping > 0.05)──┘
```

### Outputs per Rep
- **Eccentric (Descent) ms**, **Pause (Bottom) ms**, **Concentric (Ascent) ms** → formatted as tempo string (e.g. `3-1-1-0`).
- **Form Score (0–100):** Starts at 100, deducts points weighted by duration and severity of angle/alignment faults during the rep.
- **Automatic Keyframe Capture:** Captures up to **4 JPEG snapshots (640 px max width, quality 0.78)** at:
  1. `top` (Lockout)
  2. `mid_descent` (50% ROM)
  3. `bottom` (Peak depth / hinge)
  4. `worst_deviation` (Frame with lowest instantaneous form score)

---

## 5. Annotated Coaching Overlay (Canvas 2D)

To remain readable on a 6-inch phone screen across a gym floor:
- **Skeleton:** 3 px rounded strokes, color-coded per segment (`#22c55e` OK, `#fbbf24` Caution, `#ef4444` Fault).
- **Joint Angle Arcs:** Translucent wedge (`rgba(..., 0.25)`) + crisp degree label (`104°`) anchored next to Hip, Knee, Torso, or Elbow.
- **HUD Overlay (Top-Left & Bottom Bar on Canvas):**
  - **Top-Left Pill:** `REP 3` | Phase badge (`ECCENTRIC 2.4s` / `BOTTOM 0.5s` / `ASCENT 1.1s`).
  - **Bottom Coaching Banner:** High-contrast pill showing the single highest-priority live cue (e.g., `"Control descent · 3s"` or `"Hit parallel"`), avoiding text clutter.

---

## 6. Post-Set AI Coaching Critique (Backend Integration)

- **Endpoint:** `POST /api/portal/form-analyze` (protected by `requireAuth` + `requireModule('fitness')` + rate limiter, following `src/routes/portal.js` and `src/routes/workouts.js`).
- **Request Payload:**
  - `exerciseId` (`romanian_deadlift` | `squat` | `bench_press`)
  - `reps`: Array of completed rep telemetry (descent/pause/ascent ms, min/max joint angles, form score, detected faults)
  - `keyframes`: Up to 4 base64 JPEG snapshots
- **Gemini Call (`src/aiCoach.js`):**
  - Uses `getClient()` (`@google/genai` Vertex AI) with `config.aiCoach.model`.
  - Passes keyframe images as `inlineData` parts + structured JSON telemetry + `responseSchema` returning:
    - `overallScore` (0–100)
    - `summary` (2–3 sentences)
    - `tempoVerdict` (e.g., `"Good 3.0s eccentric; add a 0.5s pause at the bottom"`)
    - `topFormCues` (max 3 actionable cues)
    - `visualObservations` (observations grounded in the keyframes, e.g., bar path / heel stability)
- **Fallback:** If `coachConfigured()` is false or the network fails in the gym, a deterministic local evaluator generates `AiCoachingFeedback` directly from the rep telemetry.

---

## 7. Current Workspace Audit & Phased Rollout

### Existing R&D State (`rnd/form-analyzer/`)
An early prototype shell exists in `rnd/form-analyzer/`:
- `rnd/form-analyzer/styles.css` — Dark-mode dashboard styling.
- `rnd/form-analyzer/src/app.ts` — Handles video file upload + demo mode + MediaPipe `PoseLandmarker` CDN loading + `/api/analyze-form` fetch.
- **Gaps in `rnd/form-analyzer/`:**
  1. Missing `index.html` and the 5 imported TS modules (`poseMath.ts`, `repStateMachine.ts`, `overlayRenderer.ts`, `coachingPrompt.ts`, `demoSimulator.ts`).
  2. No **live camera (`getUserMedia`)** or **composited `MediaRecorder` (`canvas.captureStream`)** implementation yet.

### Recommended Implementation Phases
1. **Phase 1 — Complete Standalone R&D Sandbox (`rnd/form-analyzer/`):**
   - Implement the missing biomechanical modules (`poseMath.ts`, `repStateMachine.ts`, `overlayRenderer.ts`, `coachingPrompt.ts`, `demoSimulator.ts`) and `index.html`.
   - Add **Live Camera** mode (`getUserMedia` + front/back toggle) and **Record Annotated Video** (`canvas.captureStream(30)` + `MediaRecorder` + download/playback).
2. **Phase 2 — Backend Endpoint (`src/routes/portal.js` & `src/aiCoach.js`):**
   - Add `POST /api/portal/form-analyze` using the existing `getClient()` Vertex AI client with rate limiting and deterministic fallback.
   - Optionally vendor `@mediapipe/tasks-vision` WASM + `pose_landmarker_lite.task` via a `npm run vendor:mediapipe` script into `public/js/vendor/mediapipe/`.
3. **Phase 3 — Member App Integration (`public/js/views/portal.js` & `portalWorkout.js`):**
   - Add a **"Form Check"** camera action button inside active workout sets (`startWorkoutSession` in `portal.js`), pre-selecting the current exercise (RDL, Squat, Bench Press), using `ensureCameraPermission()` for Capacitor Android, and attaching the form score + tempo summary to the logged set.
