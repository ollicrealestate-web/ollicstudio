"""End-to-end in a real browser: an architect opens a model, publishes its Buyer page from the Studio, and a buyer opens
the link in a fresh browser with no sign-in and sees the building; the architect unpublishes (the link says the page is
no longer available) and publishes again (the same link works). Supabase Auth is a stand-in; the model is real."""
from __future__ import annotations

import base64
import threading
import time
from pathlib import Path

import pytest
import uvicorn

from app.auth import TokenVerifier
from app.config import Settings
from app.jobs import ThreadRunner
from app.main import create_app

from ..conftest import SECRET, FakeImages, FakeRepo
from ..fixtures.builder import build_ifc
from ..fixtures.layout import sample_house
from .test_render_flow import InlineLinkStorage
from .test_web_flow import WEB, _free_port, fake_supabase_auth

playwright = pytest.importorskip("playwright.sync_api")
GL_ARGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]


class PublicLinkStorage(InlineLinkStorage):
    """The public folder's files come back as data links, so the buyer's browser can open them without a storage server."""
    def public_url(self, path, bucket):
        data, kind = self.buckets[bucket][path]
        return f"data:{kind};base64," + base64.b64encode(data).decode()


@pytest.fixture(scope="module")
def stack(tmp_path_factory):
    web = tmp_path_factory.mktemp("web-buyer")
    for p in WEB.rglob("*"):
        if p.is_file():
            dest = web / p.relative_to(WEB); dest.parent.mkdir(parents=True, exist_ok=True); dest.write_bytes(p.read_bytes())
    auth_port, api_port = _free_port(), _free_port()
    (web / "assets" / "config.js").write_text(f'window.OLLIC_CONFIG = {{ supabaseUrl: "http://127.0.0.1:{auth_port}", supabaseAnonKey: "anon", apiUrl: "" }};')
    settings = Settings(supabase_url=f"http://127.0.0.1:{auth_port}", supabase_anon_key="anon", supabase_jwt_secret=SECRET, web_dir=str(web))
    repo, storage = FakeRepo(), PublicLinkStorage()
    api = create_app(settings, repo=repo, storage=storage, verifier=TokenVerifier(settings), runner=ThreadRunner(),
                     image_clients={"standard": FakeImages(), "premium": None}, vision=None, prompt_writer=None)
    auth = fake_supabase_auth()
    from fastapi.middleware.cors import CORSMiddleware
    auth.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
    servers = [uvicorn.Server(uvicorn.Config(a, host="127.0.0.1", port=p, log_level="warning")) for a, p in ((auth, auth_port), (api, api_port))]
    for s in servers:
        threading.Thread(target=s.run, daemon=True).start()
    for s in servers:
        while not s.started:
            time.sleep(0.05)
    yield {"url": f"http://127.0.0.1:{api_port}", "repo": repo, "storage": storage, "dir": web}
    for s in servers:
        s.should_exit = True


def test_publish_a_buyer_page_and_open_it_without_signing_in(stack, tmp_path):
    ifc = tmp_path / "block.ifc"; ifc.write_bytes(build_ifc(sample_house(), seed="buyer"))
    shots = Path(stack["dir"]).parent
    with playwright.sync_playwright() as p:
        browser = p.chromium.launch(args=GL_ARGS)
        page = browser.new_page(viewport={"width": 1280, "height": 900}, reduced_motion="reduce")
        errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(stack["url"] + "/app.html#sign-up")
        page.fill("#upName", "Collins"); page.fill("#upEmail", "collins@buyer.test"); page.fill("#upPassword", "correct-horse-1")
        page.click("#signUpForm button[type=submit]"); page.wait_for_selector("#projectsView:not([hidden])")
        page.fill("#newProjectName", "Ollic Apartments Katampe"); page.click("#newProjectForm button[type=submit]")
        page.click(".svc-card:has-text('Render your model')"); page.wait_for_selector("#svcStart:not([hidden])")
        page.set_input_files("#fileInput", str(ifc))
        page.wait_for_selector("#viewerWrap:not([hidden]) canvas", timeout=60000)
        page.wait_for_function("window.__ollic?.modelId", timeout=60000)

        # the Buyer page panel: the project's name is filled in, OLLIC's contact by default
        page.click("#buyerBtn"); page.wait_for_selector("#buyerPanel:not([hidden]) #bpfPublish")
        assert page.input_value("#bpfName") == "Ollic Apartments Katampe" and page.input_value("#bpfWa") == "08159998141"
        page.fill("#bpfTag", "Two- and one-bedroom flats"); page.fill("#bpfAddress", "Plot 2681, Katampe"); page.fill("#bpfCity", "Abuja")
        page.select_option("#bpfSetting", "street")
        page.fill("#bpfWa", "12"); page.click("#bpfPublish")
        assert "digits" in page.inner_text("#bpfMsg")                         # checked before anything is sent
        page.fill("#bpfWa", "0815 999 8141"); page.click("#bpfPublish")
        page.wait_for_selector("#bpfLive:not([hidden])", timeout=30000)
        link = page.input_value("#bpfLink")
        assert link.startswith(stack["url"] + "/p/ollic-apartments-katampe-")
        page.wait_for_function("document.querySelector('#bpfQr').src.startsWith('data:image/svg+xml')", timeout=10000)
        page.screenshot(path=str(shots / "e2e-buyer-panel.png"), full_page=True)

        # a buyer: a fresh browser, no sign-in
        buyer = browser.new_context(viewport={"width": 412, "height": 860}, has_touch=True, is_mobile=True)
        bp = buyer.new_page(); berrors = []; bp.on("pageerror", lambda e: berrors.append(str(e)))
        bp.goto(link)
        bp.wait_for_function("window.__buyer?.ready || window.__buyer?.error", timeout=60000)
        assert bp.evaluate("window.__buyer.error") is None
        assert bp.inner_text("#bpName") == "Ollic Apartments Katampe" and bp.inner_text("#bpWhere") == "Plot 2681, Katampe, Abuja"
        assert bp.evaluate("window.__buyer.viewer.engine().elements.length") > 20
        assert bp.evaluate("window.__buyer.viewer.engine().scene.children.some(o => o.name === 'setting' && o.children.length > 3)")
        bp.screenshot(path=str(shots / "e2e-buyer-page.png"))
        assert not bp.evaluate("document.cookie") and "collins@buyer.test" not in bp.content()

        # the buyer books an inspection; it reaches the architect's Studio, and only theirs
        bp.click("#bpContactBtn"); bp.click("#bpBookBtn"); bp.wait_for_selector("#bpBook:not([hidden])")
        bp.fill("#bpbName", "Ada Obi"); bp.fill("#bpbPhone", "0803 123 4567"); bp.fill("#bpbMsg", "Saturday morning?")
        bp.wait_for_timeout(2100)                                                # a person takes a moment; a robot does not
        bp.click("#bpbSend"); bp.wait_for_selector("#bpbThanks:not([hidden])", timeout=15000)
        assert [x["name"] for x in stack["repo"].buyer_leads] == ["Ada Obi"]
        page.click("#bplRefresh")
        page.wait_for_function("document.querySelector('#bplNew').textContent === '1 new'", timeout=15000)
        assert "Ada Obi" in page.inner_text("#bplTable") and "Saturday morning?" in page.inner_text("#bplTable")
        assert page.inner_text(".bpl-tile[data-k=lead] b") == "1" and int(page.inner_text(".bpl-tile[data-k=view] b")) >= 1
        bp.click("[data-close=bpBook]")

        # unpublish: the link says so; publish again: the same link works
        page.click("#bpfUnpublish"); page.wait_for_selector("#bpfLive", state="hidden")
        assert not stack["storage"].buckets["buyer-pages"]
        bp.reload(); bp.wait_for_selector("#bpGone:not([hidden])", timeout=20000)
        assert "no longer available" in bp.inner_text("#bpGone h1")
        page.click("#bpfPublish"); page.wait_for_selector("#bpfLive:not([hidden])", timeout=30000)
        assert page.input_value("#bpfLink") == link
        bp.reload(); bp.wait_for_function("window.__buyer?.ready", timeout=60000)
        assert not errors and not berrors, errors + berrors
        browser.close()


def test_a_buyer_page_from_ollic_sketch(stack):
    """In Sketch, "Buyer page" takes the design to the Studio: a new project named after the sketch, the model read
    into 3D, and the Buyer page form open on it, ready to publish."""
    with playwright.sync_playwright() as p:
        browser = p.chromium.launch(args=GL_ARGS)
        page = browser.new_page(viewport={"width": 1280, "height": 900}, reduced_motion="reduce")
        errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(stack["url"] + "/app.html#sign-up")
        page.fill("#upName", "Collins"); page.fill("#upEmail", "sketch@buyer.test"); page.fill("#upPassword", "correct-horse-1")
        page.click("#signUpForm button[type=submit]"); page.wait_for_selector("#projectsView:not([hidden])")
        page.goto(stack["url"] + "/sketch.html")
        page.wait_for_function("window.__sketch?.ready", timeout=60000)
        page.evaluate("""async () => {
          const M = await import("./assets/sketch/model.js"), G = await import("./assets/sketch/geom.js"),
                W = await import("./assets/sketch/walls.js"), F = await import("./assets/sketch/floors.js");
          const doc = M.newProject("Guzape Duplex");
          const ring = [[0, 0], [0, 8000], [10000, 8000], [10000, 0]];
          ring.forEach((pt, i) => doc.walls.push(W.makeWall(doc, { a: G.P(...pt), b: G.P(...ring[(i + 1) % 4]), baseLevelId: doc.levels[0].id, topLevelId: null,
                                                                  unconnectedHeight: 3000, typeId: "wt-ext225" })));
          const loop = pts => pts.map((q, i) => ({ shape: "line", a: G.P(...q), b: G.P(...pts[(i + 1) % pts.length]) }));
          doc.floors.push(F.makeFloor(doc, { levelId: doc.levels[0].id, typeId: "ft-gfb150", boundary: loop(ring) }));
          window.__sketch.loadDoc(M.normalize(doc));
        }""")
        page.click("#fileBuyer")
        page.wait_for_url("**/app.html*", timeout=20000)
        page.wait_for_selector("#viewerWrap:not([hidden]) canvas", timeout=90000)
        page.wait_for_function("window.__ollic?.modelId", timeout=90000)
        page.wait_for_selector("#buyerPanel:not([hidden]) #bpfPublish", timeout=30000)
        assert page.inner_text("#projectName") == "Guzape Duplex" and page.input_value("#bpfName") == "Guzape Duplex"
        assert any(x["name"] == "Guzape Duplex" for x in stack["repo"].projects.values())
        page.fill("#bpfCity", "Abuja"); page.click("#bpfPublish")
        page.wait_for_selector("#bpfLive:not([hidden])", timeout=30000)
        link = page.input_value("#bpfLink")
        buyer = browser.new_context(viewport={"width": 412, "height": 860}, has_touch=True, is_mobile=True)
        bp = buyer.new_page(); berrors = []; bp.on("pageerror", lambda e: berrors.append(str(e)))
        bp.goto(link)
        bp.wait_for_function("window.__buyer?.ready || window.__buyer?.error", timeout=60000)
        assert bp.evaluate("window.__buyer.error") is None and bp.inner_text("#bpName") == "Guzape Duplex"
        assert bp.evaluate("window.__buyer.viewer.engine().elements.filter(e => /^IfcWall/.test(e.userData.ifcType)).length") >= 4
        assert not errors and not berrors, errors + berrors
        browser.close()
