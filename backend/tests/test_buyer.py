"""Buyer pages: publish from a model (one link, the same after updates), anyone opens it without signing in, only what
the page shows is public, unpublish takes it offline and removes its file, owner only."""
import re
import uuid
from pathlib import Path


GLB = b"glTF\x02\x00\x00\x00" + b"\x00" * 64
SETTINGS = {"name": "Ollic Apartments Katampe", "tagline": "Two- and one-bedroom flats in Katampe Extension", "address": "Plot 2681, Katampe",
            "city": "Abuja", "brand": {"name": "OLLIC", "colour": "#D42A2F"}, "contact": {"whatsapp": "08159998141", "phone": "+234 815 999 8141"},
            "show": {"prices": False}, "setting": "estate"}
SCENE = {"assignments": {"2O2Fr$t4X7Zf8NOew3FLOH#0/+": {"id": "mt-brick-red"}}, "light": {"preset": "golden", "minutes": 1050}, "front": [0, 1]}


def _model(client, repo, storage, user):
    pid = client.post("/api/projects", json={"name": "Katampe apartments"}, headers=user["headers"]).json()["id"]
    owner = type("U", (), {"id": user["id"]})()
    path = f"{user['id']}/{pid}/m.glb"
    storage.upload(owner, path, GLB, "model/gltf-binary", bucket="models")
    return pid, repo.create_model(owner, {"id": str(uuid.uuid4()), "project_id": pid, "source_file_id": None, "job_id": None, "glb_path": path, "report": {}})["id"]


def test_publish_open_without_signing_in_update_and_unpublish(client, repo, storage, alice):
    pid, mid = _model(client, repo, storage, alice)
    assert client.get(f"/api/models/{mid}/buyer-page", headers=alice["headers"]).json() == {"page": None}
    r = client.post(f"/api/models/{mid}/buyer-page", json={"settings": SETTINGS, "scene": SCENE}, headers=alice["headers"])
    assert r.status_code == 200, r.text
    page = r.json()["page"]
    slug = page["slug"]
    assert re.fullmatch(r"ollic-apartments-katampe-[a-z2-9]{10}", slug) and page["path"] == f"/p/{slug}" and page["published"]
    files = storage.buckets["buyer-pages"]
    assert list(files) and all(k.startswith(f"{slug}/model-") for k in files) and next(iter(files.values()))[0] == GLB   # the model, copied

    # anyone (no sign-in) reads the page: its words, setting, materials and light, and the model's public link
    pub = client.get(f"/api/public/buyer/{slug}")
    assert pub.status_code == 200, pub.text
    p = pub.json()
    assert p["settings"]["name"] == "Ollic Apartments Katampe" and p["settings"]["brand"]["colour"] == "#d42a2f" and p["settings"]["setting"] == "estate"
    assert p["scene"]["assignments"] == SCENE["assignments"] and p["scene"]["light"]["minutes"] == 1050 and p["scene"]["front"] == [0, 1]
    assert p["model_url"] == f"https://example.supabase.co/storage/v1/object/public/buyer-pages/{next(iter(files))}"

    # updating keeps the link; the file is replaced (the old one removed)
    first = next(iter(files))
    r2 = client.post(f"/api/models/{mid}/buyer-page", json={"settings": {**SETTINGS, "tagline": "Now selling"}, "scene": SCENE}, headers=alice["headers"])
    assert r2.json()["page"]["slug"] == slug and list(files) != [first] and len(files) == 1
    assert client.get(f"/api/public/buyer/{slug}").json()["settings"]["tagline"] == "Now selling"

    # unpublish: offline at once, its public file gone
    r3 = client.delete(f"/api/models/{mid}/buyer-page", headers=alice["headers"])
    assert r3.status_code == 200 and r3.json()["page"]["published"] is False and not files
    gone = client.get(f"/api/public/buyer/{slug}")
    assert gone.status_code == 404 and gone.json()["detail"] == "This page is no longer available."
    # publishing again brings the same link back
    r4 = client.post(f"/api/models/{mid}/buyer-page", json={"settings": SETTINGS, "scene": SCENE}, headers=alice["headers"])
    assert r4.json()["page"]["slug"] == slug and client.get(f"/api/public/buyer/{slug}").status_code == 200


def test_nothing_private_is_public(client, repo, storage, alice):
    pid, mid = _model(client, repo, storage, alice)
    slug = client.post(f"/api/models/{mid}/buyer-page", json={"settings": SETTINGS, "scene": SCENE}, headers=alice["headers"]).json()["page"]["slug"]
    text = client.get(f"/api/public/buyer/{slug}").text
    for secret in (alice["id"], pid, mid, "@example.com", "owner", "project_id", "model_id", "cost", "prompt", "source", "sign?token", "/models/"):
        assert secret not in text, secret
    # and nothing but the page's own fields can be stored to begin with
    for bad in ({"settings": {**SETTINGS, "cost_usd": 12}}, {"settings": SETTINGS, "scene": {**SCENE, "prompt": "x"}},
                {"settings": {**SETTINGS, "contact": {"email": "not an email"}}}, {"settings": {**SETTINGS, "setting": "moon"}},
                {"settings": {**SETTINGS, "brand": {"colour": "red"}}}, {"settings": SETTINGS, "scene": {"assignments": {"k": {"id": "mt", "secret": 1}}}}):
        assert client.post(f"/api/models/{mid}/buyer-page", json=bad, headers=alice["headers"]).status_code == 422, bad


def test_only_the_owner_manages_a_page(client, repo, storage, alice, bob):
    pid, mid = _model(client, repo, storage, alice)
    for call in (lambda h: client.get(f"/api/models/{mid}/buyer-page", headers=h), lambda h: client.post(f"/api/models/{mid}/buyer-page", json={"settings": SETTINGS}, headers=h),
                 lambda h: client.delete(f"/api/models/{mid}/buyer-page", headers=h)):
        assert call(bob["headers"]).status_code == 404
        assert call({}).status_code == 401
    assert client.get("/api/public/buyer/Not-A-Slug!").status_code == 404
    assert client.get("/api/public/buyer/nobody-has-this-1").status_code == 404


def test_the_link_as_a_qr_code(client, repo, storage, alice):
    pid, mid = _model(client, repo, storage, alice)
    assert client.get(f"/api/models/{mid}/buyer-page/qr.svg", params={"origin": "https://ollicstudio.onrender.com"}, headers=alice["headers"]).status_code == 404
    slug = client.post(f"/api/models/{mid}/buyer-page", json={"settings": SETTINGS, "scene": SCENE}, headers=alice["headers"]).json()["page"]["slug"]
    r = client.get(f"/api/models/{mid}/buyer-page/qr.svg", params={"origin": "https://ollicstudio.onrender.com"}, headers=alice["headers"])
    assert r.status_code == 200 and r.headers["content-type"].startswith("image/svg+xml") and b"<svg" in r.content and b"<path" in r.content
    assert client.get(f"/api/models/{mid}/buyer-page/qr.svg", params={"origin": "javascript:alert(1)"}, headers=alice["headers"]).status_code == 422
    import segno
    assert segno.make(f"https://ollicstudio.onrender.com/p/{slug}", error="m").version <= 5   # small enough to scan from a flyer


def test_the_page_address_serves_the_buyer_page(settings, repo, storage):
    from dataclasses import replace

    from fastapi.testclient import TestClient
    from app.auth import TokenVerifier
    from app.jobs import InlineRunner
    from app.main import create_app
    web = Path(__file__).resolve().parents[2] / "web"
    c = TestClient(create_app(replace(settings, web_dir=str(web)), repo=repo, storage=storage, verifier=TokenVerifier(settings), runner=InlineRunner()))
    r = c.get("/p/ollic-apartments-abcdefgh2k")
    assert r.status_code == 200 and "text/html" in r.headers["content-type"] and "buyer.js" in r.text
    assert c.get("/app.html").status_code == 200      # the rest of the site is unchanged


UNITS = [{"id": "u-flat-1a", "name": "Flat 1A", "floor": "Level 1", "bedrooms": 2, "area": 98.5, "price": 85000000, "status": "available", "spaces": ["0a", "0b"]},
         {"id": "u-flat-1b", "name": "Flat 1B", "floor": "Level 1", "bedrooms": 1, "area": 60, "price": 55000000, "status": "reserved", "spaces": ["0c"]}]


def test_units_are_the_owners_and_show_live_on_the_page(client, repo, storage, alice, bob):
    pid, mid = _model(client, repo, storage, alice)
    assert client.get(f"/api/models/{mid}/units", headers=alice["headers"]).json()["units"] == []
    r = client.put(f"/api/models/{mid}/units", json={"units": UNITS}, headers=alice["headers"])
    assert r.status_code == 200, r.text and len(r.json()["units"]) == 2
    assert client.get(f"/api/models/{mid}/units", headers=bob["headers"]).status_code == 404
    assert client.put(f"/api/models/{mid}/units", json={"units": UNITS}, headers=bob["headers"]).status_code == 404
    slug = client.post(f"/api/models/{mid}/buyer-page", json={"settings": SETTINGS, "scene": SCENE}, headers=alice["headers"]).json()["page"]["slug"]
    units = client.get(f"/api/public/buyer/{slug}").json()["units"]
    # the page shows availability but not prices (as set: show.prices is off)
    assert [(u["name"], u["status"], u["bedrooms"], u["area"]) for u in units] == [("Flat 1A", "available", 2, 98.5), ("Flat 1B", "reserved", 1, 60)]
    assert all("price" not in u for u in units)
    # sold in the Studio: the open page sees it on its next read, without publishing again
    client.put(f"/api/models/{mid}/units", json={"units": [{**UNITS[0], "status": "sold"}, UNITS[1]]}, headers=alice["headers"])
    assert client.get(f"/api/public/buyer/{slug}").json()["units"][0]["status"] == "sold"
    # prices shown when the owner says so
    client.post(f"/api/models/{mid}/buyer-page", json={"settings": {**SETTINGS, "show": {"prices": True}}, "scene": SCENE}, headers=alice["headers"])
    assert client.get(f"/api/public/buyer/{slug}").json()["units"][1]["price"] == 55000000


def test_bad_units_are_refused(client, repo, storage, alice):
    pid, mid = _model(client, repo, storage, alice)
    for bad in ([{**UNITS[0], "status": "let"}], [{**UNITS[0], "bedrooms": -1}], [{**UNITS[0], "owner": "x"}], [UNITS[0], UNITS[0]], [{**UNITS[0], "id": "a b"}]):
        assert client.put(f"/api/models/{mid}/units", json={"units": bad}, headers=alice["headers"]).status_code == 422, bad


# ---------------------------------------------------------------- phase 4: leads and numbers
def _published(client, repo, storage, user, units=True):
    pid, mid = _model(client, repo, storage, user)
    if units:
        client.put(f"/api/models/{mid}/units", json={"units": [{"id": "u-flat-1a", "name": "Flat 1A", "floor": "Level 1", "bedrooms": 2, "area": 40, "status": "available", "spaces": []}]},
                   headers=user["headers"])
    slug = client.post(f"/api/models/{mid}/buyer-page", json={"settings": SETTINGS, "scene": SCENE}, headers=user["headers"]).json()["page"]["slug"]
    return mid, slug


LEAD = {"name": "Ada Obi", "phone": "0803 123 4567", "message": "Can I come on Saturday?", "unit_id": "u-flat-1a", "elapsed_ms": 9000}


def test_a_buyer_asks_to_inspect_and_only_the_owner_sees_it(client, repo, storage, alice, bob):
    import datetime as dt
    from app.routes import buyer as B
    B._LEADS.hits.clear()
    mid, slug = _published(client, repo, storage, alice)
    day = (dt.date.today() + dt.timedelta(days=3)).isoformat()
    r = client.post(f"/api/public/buyer/{slug}/lead", json={**LEAD, "visit_date": day})      # no sign-in
    assert r.status_code == 200 and r.json() == {"ok": True}, r.text
    leads = client.get(f"/api/models/{mid}/buyer-page/leads", headers=alice["headers"]).json()["leads"]
    assert len(leads) == 1 and leads[0]["name"] == "Ada Obi" and leads[0]["unit_name"] == "Flat 1A" and leads[0]["visit_date"] == day and leads[0]["status"] == "new"
    assert "ip_hash" not in leads[0] and "owner_id" not in leads[0]
    # nobody else: not another user, not anyone without signing in, not the public page
    assert client.get(f"/api/models/{mid}/buyer-page/leads", headers=bob["headers"]).status_code == 404
    assert client.get(f"/api/models/{mid}/buyer-page/leads").status_code == 401
    assert "Ada" not in client.get(f"/api/public/buyer/{slug}").text
    assert client.patch(f"/api/models/{mid}/buyer-page/leads/{leads[0]['id']}", json={"status": "contacted"}, headers=bob["headers"]).status_code == 404
    # the owner marks it, and downloads the requests as a spreadsheet file
    r = client.patch(f"/api/models/{mid}/buyer-page/leads/{leads[0]['id']}", json={"status": "contacted"}, headers=alice["headers"])
    assert r.status_code == 200 and r.json()["lead"]["status"] == "contacted"
    assert client.patch(f"/api/models/{mid}/buyer-page/leads/{leads[0]['id']}", json={"status": "deleted"}, headers=alice["headers"]).status_code == 422
    csv_ = client.get(f"/api/models/{mid}/buyer-page/leads.csv", headers=alice["headers"])
    assert csv_.status_code == 200 and "text/csv" in csv_.headers["content-type"] and "Ada Obi" in csv_.text and "Flat 1A" in csv_.text
    assert "attachment" in csv_.headers["content-disposition"]


def test_lead_checks_and_spam(client, repo, storage, alice):
    from app.routes import buyer as B
    B._LEADS.hits.clear()
    mid, slug = _published(client, repo, storage, alice)
    url = f"/api/public/buyer/{slug}/lead"
    # a way to reply is needed; bad numbers and emails are refused with a plain message
    assert client.post(url, json={**LEAD, "phone": None}).status_code == 422
    assert client.post(url, json={**LEAD, "phone": "call me"}).status_code == 422
    assert client.post(url, json={**LEAD, "phone": None, "email": "ada@"}).status_code == 422
    assert client.post(url, json={**LEAD, "name": "   "}).status_code == 422
    assert client.post(url, json={**LEAD, "admin": True}).status_code == 422                     # nothing else is accepted
    assert client.post(url, json={**LEAD, "visit_date": "2001-01-01"}).status_code == 422
    # robots: the hidden field filled, or the form sent in under 2 seconds: told "ok", nothing kept
    assert client.post(url, json={**LEAD, "website": "http://spam.example"}).json() == {"ok": True}
    assert client.post(url, json={**LEAD, "elapsed_ms": 400}).json() == {"ok": True}
    assert repo.buyer_leads == []
    # one visitor: 3 kept, then the database says wait; the server's own limit stops a flood before the database
    codes = [client.post(url, json=LEAD).status_code for _ in range(6)]
    assert codes[:3] == [200, 200, 200] and codes[3] == 429 and len(repo.buyer_leads) == 3
    other = client.post(url, json=LEAD, headers={"x-forwarded-for": "203.0.113.9"})
    assert other.status_code == 200 and len(repo.buyer_leads) == 4                               # another visitor is not held up
    # a page taken down takes no more requests
    client.delete(f"/api/models/{mid}/buyer-page", headers=alice["headers"])
    assert client.post(url, json=LEAD, headers={"x-forwarded-for": "203.0.113.10"}).status_code == 404
    assert client.post("/api/public/buyer/not-a-page-at-all/lead", json=LEAD, headers={"x-forwarded-for": "203.0.113.11"}).status_code == 404


def test_the_pages_numbers(client, repo, storage, alice, bob):
    from app.routes import buyer as B
    B._LEADS.hits.clear(); B._EVENTS.hits.clear()
    mid, slug = _published(client, repo, storage, alice)
    for k in ["view", "view", "view", "enter", "whatsapp"]:
        assert client.post(f"/api/public/buyer/{slug}/event", json={"kind": k}).status_code == 204
    assert client.post(f"/api/public/buyer/{slug}/event", json={"kind": "hack"}).status_code == 422
    client.post(f"/api/public/buyer/{slug}/lead", json=LEAD)
    n = client.get(f"/api/models/{mid}/buyer-page/numbers?days=7", headers=alice["headers"]).json()
    assert n["totals"]["view"] == 3 and n["totals"]["enter"] == 1 and n["totals"]["whatsapp"] == 1 and n["totals"]["lead"] == 1 and len(n["days"]) == 7
    assert n["days"][-1]["view"] == 3
    assert client.get(f"/api/models/{mid}/buyer-page/numbers", headers=bob["headers"]).status_code == 404


# ---------------------------------------------------------------- phase 5: gallery, logo, views, the owner's own materials
def _png(w=40, h=20, colour=(212, 33, 39, 255)):
    import io
    from PIL import Image
    buf = io.BytesIO(); Image.new("RGBA", (w, h), colour).save(buf, format="PNG")
    return buf.getvalue()


def _data_url(data, kind="png"):
    import base64
    return f"data:image/{kind};base64," + base64.b64encode(data).decode()


def _render(repo, storage, user, pid, label="AI concept — not to scale"):
    owner = type("U", (), {"id": user["id"]})()
    rid = str(uuid.uuid4()); path = f"{user['id']}/{pid}/{rid}.jpg"
    storage.upload(owner, path, b"\xff\xd8\xff render", "image/jpeg", bucket="renders")
    repo.create_rendered_image(owner, {"id": rid, "project_id": pid, "kind": "concept", "label": label, "storage_path": path, "prompt": "secret prompt words",
                                       "options": {}, "model": "m", "width": 1536, "height": 1024})
    return rid


def _film(repo, storage, user, pid):
    owner = type("U", (), {"id": user["id"]})()
    vid = str(uuid.uuid4()); path = f"{user['id']}/{pid}/{vid}.mp4"
    storage.upload(owner, path, b"\x00\x00\x00\x18ftypmp42 film", "video/mp4", bucket="videos")
    repo.create_video(owner, {"id": vid, "project_id": pid, "storage_path": path, "title": "Walk through Flat 1A", "format": "16:9", "width": 1920, "height": 1080,
                              "fps": 30, "duration_s": 12.5, "items": []})
    return vid


def test_gallery_logo_views_and_own_materials(client, repo, storage, alice, bob):
    pid, mid = _model(client, repo, storage, alice)
    owner = type("U", (), {"id": alice["id"]})()
    rid, vid = _render(repo, storage, alice, pid), _film(repo, storage, alice, pid)
    # one of Alice's own materials (from her photos), used on a wall
    m = repo.create_user_material(owner, {"name": "Katampe stone", "cls": "stone", "settings": {"size": 0.6, "rough": 0.7, "plain": "#b8a890"},
                                          "maps": {"color": f"{alice['id']}/x/color.jpg", "normal": f"{alice['id']}/x/normal.png", "original": f"{alice['id']}/x/original.jpg"}})
    for k, kind in (("color.jpg", "image/jpeg"), ("normal.png", "image/png"), ("original.jpg", "image/jpeg")):
        storage.upload(owner, f"{alice['id']}/x/{k}", b"pic " + k.encode(), kind, bucket="user-materials")
    scene = {**SCENE, "assignments": {**SCENE["assignments"], "wall#0": {"id": f"my-{m['id']}", "scale": 1.0}}}
    view = {"name": "Front at dusk", "pose": {"position": [12, 3, 18], "target": [0, 1.5, 0], "fov": 50}}
    body = {"settings": {**SETTINGS, "brand": {"name": "OLLIC", "colour": "#d42127", "partner": "Katampe Homes"}}, "scene": scene,
            "gallery": [{"kind": "render", "id": rid}, {"kind": "film", "id": vid}], "views": [view], "logo": _data_url(_png(1200, 600))}
    r = client.post(f"/api/models/{mid}/buyer-page", json=body, headers=alice["headers"])
    assert r.status_code == 200, r.text
    own = r.json()["page"]
    assert own["has_logo"] and own["logo_url"] and own["gallery"] == [{"kind": "render", "id": rid}, {"kind": "film", "id": vid}] and own["views"][0]["name"] == "Front at dusk"
    slug = own["slug"]
    pub = client.get(f"/api/public/buyer/{slug}").json()
    files = storage.buckets["buyer-pages"]
    # the logo: redrawn as a PNG, at most 512 px
    import io
    from PIL import Image
    logo_path = pub["logo_url"].split("/buyer-pages/")[1]
    im = Image.open(io.BytesIO(files[logo_path][0]))
    assert im.format == "PNG" and max(im.size) == 512 and pub["settings"]["brand"] == {"name": "OLLIC", "colour": "#d42127", "partner": "Katampe Homes"}
    # the gallery: the render with its label, the film with its title; copied into the page's own folder
    g = pub["gallery"]
    assert [x["kind"] for x in g] == ["render", "film"] and g[0]["label"] == "AI concept — not to scale" and g[1]["title"] == "Walk through Flat 1A" and g[1]["duration"] == 12.5
    assert all(x["url"].startswith(f"https://example.supabase.co/storage/v1/object/public/buyer-pages/{slug}/") for x in g)
    assert files[g[1]["url"].split("/buyer-pages/")[1]] == (b"\x00\x00\x00\x18ftypmp42 film", "video/mp4")
    # views, and her own material: its pictures (not the original photo) copied, so buyers see it too
    assert pub["views"] == [view]
    mat = pub["materials"][0]
    assert mat["id"] == f"my-{m['id']}" and mat["name"] == "Katampe stone" and set(mat["urls"]) == {"color", "normal"} and mat["size"] == 0.6
    text = client.get(f"/api/public/buyer/{slug}").text
    for secret in (alice["id"], pid, "secret prompt", "original", "assets", "sign?token"):
        assert secret not in text, secret
    # only her own renders and films, of this project
    _, other = _model(client, repo, storage, bob)
    bob_render = _render(repo, storage, bob, repo.models[other]["project_id"])
    bad = client.post(f"/api/models/{mid}/buyer-page", json={**body, "logo": None, "gallery": [{"kind": "render", "id": bob_render}]}, headers=alice["headers"])
    assert bad.status_code == 422
    assert client.get(f"/api/public/buyer/{slug}").json() == pub                                # a refused publish leaves the page as it was
    assert client.post(f"/api/models/{mid}/buyer-page", json={**body, "logo": "data:image/svg+xml;base64,PHN2Zz4="}, headers=alice["headers"]).status_code == 422
    assert client.post(f"/api/models/{mid}/buyer-page", json={**body, "logo": _data_url(b"not a picture")}, headers=alice["headers"]).status_code == 422
    # updating without a new logo keeps it; the old public copies are removed, the new ones are there
    before = set(files)
    r2 = client.post(f"/api/models/{mid}/buyer-page", json={**body, "logo": None, "gallery": [{"kind": "render", "id": rid}]}, headers=alice["headers"])
    assert r2.status_code == 200 and r2.json()["page"]["has_logo"]
    pub2 = client.get(f"/api/public/buyer/{slug}").json()
    assert pub2["logo_url"] and len(pub2["gallery"]) == 1 and not (before & set(files)) and all(k.startswith(slug + "/") for k in files)
    # unpublish: every public file goes; publishing again (no new logo sent) brings them all back
    client.delete(f"/api/models/{mid}/buyer-page", headers=alice["headers"])
    assert not files
    r3 = client.post(f"/api/models/{mid}/buyer-page", json={**body, "logo": None}, headers=alice["headers"])
    pub3 = client.get(f"/api/public/buyer/{slug}").json()
    assert r3.status_code == 200 and pub3["logo_url"] and len(pub3["gallery"]) == 2 and len(pub3["materials"]) == 1
    # removing the logo
    client.post(f"/api/models/{mid}/buyer-page", json={**body, "logo": None, "remove_logo": True}, headers=alice["headers"])
    assert client.get(f"/api/public/buyer/{slug}").json()["logo_url"] is None
