# BigMike

A 6-day push / pull / legs lifting app for iPhone. Plain HTML and JavaScript, no build step. Workouts and logs stay on the phone (localStorage), with a backup file in Settings.

## Install on iPhone

1. Open https://23mccabemi.github.io/WorkoutAppStandalone/ in Safari.
2. Tap Share, then Add to Home Screen, then Add.
3. Always open it from the home screen icon. Safari tabs keep separate data.

## Updating

Edit the files, bump `CACHE` in `sw.js`, and push to main. The phone picks up the new version the next time BigMike is opened (sometimes it takes a second open).

## Tests

`tests/playtest.py` runs a full play test in a phone-sized Chromium (Python Playwright). Serve the folder on port 8765 first: `python3 -m http.server 8765`.

## Form check

Tap the **Form check** pill on a lift to turn it on for that lift (off by default). A teal **Check form** button then shows on the set screen: prop the phone up, and BigMike counts the reps out loud with a stick figure of you, then shows a form report. **Use these reps** fills the reps into the set (lunges and split squats fill per leg). The camera icons on a plan day (Plan tab) run a practice check that logs nothing.

It runs on the phone with MediaPipe Pose Landmarker. The library (`@mediapipe/tasks-vision@0.10.32` from jsDelivr) and the pose model (from Google's storage) download the first time, about 10 MB, then come from the offline cache. No video is saved or uploaded; the last 20 reports per lift stay in this phone's storage.

`form.js` is a port of the form core of Clyde (the Android app). `tests/form_parity.mjs` runs it on Clyde's landmark clips and compares with the Kotlin results in `tests/form_kotlin_ref.tsv`:

    node tests/form_parity.mjs ../adhd-buddy/app/src/test/resources/form

`tests/form_camera.py` runs the camera screen in Chromium with a fake camera playing a clip (see the top of the file).
