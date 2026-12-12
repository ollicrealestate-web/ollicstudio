"""End-to-end in a real browser: signed in, an architect imports a plan picture into a saved sketch; it goes to their
private "sketch-imports" folder; they save; the sketch opened in another browser (nothing kept there) fetches the
picture from the account and shows it."""
from __future__ import annotations

import io

import pytest
from PIL import Image, ImageDraw

from .test_buyer_flow import GL_ARGS, stack  # noqa: F401  (the same servers)

playwright = pytest.importorskip("playwright.sync_api")


def _plan_png() -> bytes:
    im = Image.new("RGB", (900, 700), "white")
    d = ImageDraw.Draw(im)
    d.rectangle([100, 100, 800, 600], outline="black", width=3)
    d.line([450, 100, 450, 600], fill="black", width=2)
    buf = io.BytesIO(); im.save(buf, format="PNG")
    return buf.getvalue()


def test_a_plan_picture_is_kept_in_the_account_and_comes_back_elsewhere(stack):  # noqa: F811
    with playwright.sync_playwright() as p:
        browser = p.chromium.launch(args=GL_ARGS)
        a = browser.new_context(viewport={"width": 1280, "height": 900})
        page = a.new_page()
        errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(stack["url"] + "/app.html#sign-up")
        page.fill("#upName", "Collins"); page.fill("#upEmail", "plans@sketch.test"); page.fill("#upPassword", "correct-horse-1")
        page.click("#signUpForm button[type=submit]"); page.wait_for_selector("#projectsView:not([hidden])")
        page.goto(stack["url"] + "/sketch.html")
        page.wait_for_function("window.__sketch?.ready && window.__sketch.store.signedIn", timeout=60000)
        page.evaluate("""async () => { const M = await import("./assets/sketch/model.js"); window.__sketch.store.startNew(M.newProject("Guzape plan")); }""")
        page.click("#fileSave")
        page.wait_for_function("!!window.__sketch.store.cloudId", timeout=20000)
        sid = page.evaluate("window.__sketch.store.cloudId")
        # import a plan picture: it goes to the account's private folder at once
        page.set_input_files("#planInput", files=[{"name": "Guzape ground floor.png", "mimeType": "image/png", "buffer": _plan_png()}])
        page.wait_for_selector("#ipTrace", timeout=30000); page.click("#ipTrace")
        page.wait_for_function("(window.__sketch.doc.refImages || [])[0]?.file", timeout=30000)
        path = page.evaluate("window.__sketch.doc.refImages[0].file")
        user_id = next(r["owner_id"] for r in stack["repo"].sketches.values() if r["id"] == sid)
        assert path.startswith(f"{user_id}/{sid}/") and path.endswith("-Guzape-ground-floor.png")
        assert stack["storage"].buckets["sketch-imports"][path][1] == "image/png"
        page.keyboard.press("Escape")
        page.click("#fileSave")
        page.wait_for_function(f"!window.__sketch.store.unsaved()", timeout=20000)
        saved = stack["repo"].sketches[sid]["doc"]["refImages"][0]
        assert saved["file"] == path and "data:" not in str(saved)
        session = page.evaluate("localStorage.getItem('ollic.session')")
        # another browser: nothing kept there; the sketch fetches its picture from the account
        b = browser.new_context(viewport={"width": 1280, "height": 900})
        other = b.new_page()
        oerr = []; other.on("pageerror", lambda e: oerr.append(str(e)))
        other.goto(stack["url"] + "/app.html")
        other.evaluate("s => localStorage.setItem('ollic.session', s)", session)
        other.goto(stack["url"] + f"/sketch.html?id={sid}")
        other.wait_for_function("window.__sketch?.ready && (window.__sketch.doc.refImages || []).length === 1", timeout=60000)
        other.wait_for_function("(() => { const a = window.__sketch, r = a.doc.refImages[0]; return !!a.pictures.bitmap(r); })()", timeout=30000)
        size = other.evaluate("(() => { const a = window.__sketch, b = a.pictures.bitmap(a.doc.refImages[0]); return [b.width, b.height]; })()")
        assert size == [900, 700]
        assert not errors and not oerr, errors + oerr
        browser.close()
