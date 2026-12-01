"""Form check in Chromium with a fake camera playing exercise clips; checks the live and after-set rep counts.

python3 tests/form_camera.py MEDIAPIPE_PACKAGE_DIR MODEL.task Y4M_DIR SHOT_DIR
  MEDIAPIPE_PACKAGE_DIR: an unpacked npm @mediapipe/tasks-vision@0.10.32 (served in place of cdn.jsdelivr.net)
  MODEL.task: pose_landmarker_full.task (served in place of storage.googleapis.com)
  Y4M_DIR: <clip id>.y4m files, 15 fps, with a still hold before and after (ffmpeg tpad), see CLIPS
Serve the app on port 8765 first. Each clip runs in its own browser (Chromium plays one file as the camera).
"""
import asyncio, json, os, sys, time
from playwright.async_api import async_playwright

URL = "http://localhost:8765/"
PKG, MODEL, Y4M, SHOTS = sys.argv[1:5]
# clip id, BigMike lift, hand-counted reps (adhd-buddy tools/form/labels.json)
CLIPS = [
    ("as_ohp_Front", "Seated Dumbbell Shoulder Press", 3, "ui"),
    ("gk_squat_2", "Back Squat", 4, "open"),
    ("eb_curl_1", "Dumbbell Curl", 6, "open"),
    ("es_lateral", "Dumbbell Lateral Raise", 8, "open"),
]
only = sys.argv[5:] or None
now = int(time.time() * 1000)
SEED = {"v": 1, "profile": {"weight": 140, "since": now}, "sleepAsked": time.strftime("%Y-%m-%d"), "machineCrunch": True}
CT = {".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm", ".task": "application/octet-stream"}


async def route_mediapipe(ctx):
    async def cdn(route):
        rel = route.request.url.split("@0.10.32/", 1)[1].split("?")[0]
        p = os.path.join(PKG, rel)
        if not os.path.exists(p):
            return await route.fulfill(status=404)
        await route.fulfill(path=p, headers={"content-type": CT.get(os.path.splitext(p)[1], "application/octet-stream"), "access-control-allow-origin": "*"})
    async def model(route):
        await route.fulfill(path=MODEL, headers={"content-type": "application/octet-stream", "access-control-allow-origin": "*"})
    await ctx.route("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.32/**", cdn)
    await ctx.route("https://storage.googleapis.com/mediapipe-models/**", model)


async def wait(pg, js, timeout, every=0.25):
    t0 = time.time()
    while time.time() - t0 < timeout:
        v = await pg.evaluate(js)
        if v:
            return v
        await asyncio.sleep(every)
    return None


async def run(p, clip, ex, truth, how):
    y4m = os.path.join(Y4M, clip + ".y4m")
    b = await p.chromium.launch(args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", f"--use-file-for-fake-video-capture={y4m}",
                                      "--autoplay-policy=no-user-gesture-required"])
    ctx = await b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True, service_workers="block")
    await ctx.grant_permissions(["camera"], origin=URL.rstrip("/"))
    await route_mediapipe(ctx)
    pg = await ctx.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    await pg.goto(URL)
    await pg.evaluate(f"localStorage.setItem('bigmike.v1', JSON.stringify({json.dumps(SEED)}))")
    if os.environ.get("DELEGATE"): await pg.evaluate(f"localStorage.setItem('bigmike.formDelegate', '{os.environ['DELEGATE']}')")
    await pg.reload()
    if how == "ui":
        # through the app: start Push A, do the shoulder press now, turn the form check on, check form
        await pg.click("[data-a=start]"); await pg.click("[data-e=normal]")
        await pg.click(".wk-top [data-a=queue]")
        await pg.click(f"#queueList li:has-text('{ex}') [data-a=doNow]")
        await pg.click("[data-a=formToggle]")
        await pg.wait_for_timeout(300)
        await pg.screenshot(path=f"{SHOTS}/05_set_form_on.png")
        await pg.click("[data-a=formCheck]")
    else:
        await pg.evaluate(f"FormCam.open({{exercise: {json.dumps(ex)}, onUse: () => 'ok'}})")
    t0 = time.time()
    if not await wait(pg, "FormCam.state() && FormCam.state().stage === 'camera' && FormCam.state().seen", 120):
        print(clip, "camera never showed a body", await pg.evaluate("FormCam.state()"), errs)
        await b.close(); return None
    load_s = time.time() - t0
    if how == "ui":
        await pg.wait_for_timeout(500)
        await pg.screenshot(path=f"{SHOTS}/06_camera_setup.png")
    # start while the clip's still hold plays, so one whole pass of the clip is counted
    await wait(pg, "FormCam.state().idleMs > 2500", 90, 0.1)
    await pg.click("[data-fc=start]")
    if not await wait(pg, "FormCam.state().recording", 2.5, 0.1):
        await pg.click("[data-fc=now]")
    shot_taken = False
    t1 = time.time()
    while time.time() - t1 < 150:
        s = await pg.evaluate("FormCam.state()")
        if s["stage"] == "report":
            break
        if how == "ui" and not shot_taken and s["recording"] and s["reps"] >= 1:
            await pg.wait_for_timeout(400)
            await pg.screenshot(path=f"{SHOTS}/07_camera_counting.png"); shot_taken = True
        await asyncio.sleep(0.25)
    s = await pg.evaluate("FormCam.state()")
    rep = s["report"] or {}
    fps = await pg.evaluate("(() => { const s = FormCam.state(); return s.frames; })()")
    res = {"clip": clip, "lift": ex, "truth": truth, "live": s["reps"], "after": rep.get("reps"), "score": rep.get("score"),
           "flags": sorted({f["code"] for f in rep.get("flags", [])}), "frames": fps, "detect_ms": s.get("detMs"), "load_s": round(load_s, 1)}
    if how == "ui" and s["stage"] == "report":
        await pg.wait_for_timeout(500)
        await pg.screenshot(path=f"{SHOTS}/08_report.png")
        await pg.screenshot(path=f"{SHOTS}/08_report_full.png", full_page=False)
        # whole report, scrolled
        h = await pg.evaluate("document.querySelector('.fc-report').scrollHeight")
        await pg.set_viewport_size({"width": 390, "height": min(h + 20, 2600)})
        await pg.wait_for_timeout(300)
        await pg.screenshot(path=f"{SHOTS}/08_report_full.png")
        await pg.set_viewport_size({"width": 390, "height": 844})
        if await pg.locator(".flag").count():
            await pg.click(".flag >> nth=0"); await pg.wait_for_timeout(300)
            await pg.screenshot(path=f"{SHOTS}/09_report_flag_ghost.png")
        await pg.click("[data-fc=use]")
        await pg.click("[data-fc=close]")
        await pg.wait_for_timeout(300)
        res["filled"] = await pg.input_value("[data-in=r]")
        await pg.screenshot(path=f"{SHOTS}/10_set_after_use.png")
    res["errors"] = errs
    await b.close()
    return res


async def main():
    out = []
    async with async_playwright() as p:
        for clip, ex, truth, how in CLIPS:
            if only and clip not in only:
                continue
            r = await run(p, clip, ex, truth, how)
            print(json.dumps(r), flush=True)
            out.append(r)
    ok = [r for r in out if r and r["live"] == r["truth"] and r["after"] == r["truth"]]
    print(f"{len(ok)} of {len(out)} clips: live and after-set counts equal the hand count")

asyncio.run(main())
