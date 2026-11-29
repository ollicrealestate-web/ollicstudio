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
