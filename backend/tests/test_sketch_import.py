"""Ollic Sketch, Import plan: plans kept privately per sketch; only the owner can add, read or remove them; files are
checked to be what they claim; a sketch's plans go when the sketch is deleted."""

import io

from PIL import Image

from .test_sketches import _create


def _png(w=400, h=300):
    buf = io.BytesIO(); Image.new("RGB", (w, h), (250, 250, 250)).save(buf, format="PNG")
    return buf.getvalue()


def _jpeg(w=400, h=300):
    buf = io.BytesIO(); Image.new("RGB", (w, h), (240, 240, 240)).save(buf, format="JPEG")
    return buf.getvalue()


PDF = b"%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n"
DXF = b"  0\nSECTION\n  2\nHEADER\n  0\nENDSEC\n  0\nSECTION\n  2\nENTITIES\n  0\nENDSEC\n  0\nEOF\n"


def _up(client, user, sid, data, name="plan.png", ctype="image/png"):
    return client.post(f"/api/sketches/{sid}/imports", files={"file": (name, data, ctype)}, data={"name": name}, headers=user["headers"])


def test_owner_keeps_reads_and_removes_a_plan(client, storage, alice):
    sid = _create(client, alice)["id"]
    r = _up(client, alice, sid, _png(), "Ground floor plan (scan).png")
    assert r.status_code == 201, r.text
    j = r.json()
    assert j["kind"] == "picture" and j["width"] == 400 and j["height"] == 300
    assert j["path"].startswith(f"{alice['id']}/{sid}/") and j["path"].endswith("-Ground-floor-plan-scan.png")
    assert storage.buckets["sketch-imports"][j["path"]][1] == "image/png"
    got = client.get(f"/api/sketches/{sid}/imports/file", params={"path": j["path"]}, headers=alice["headers"])
    assert got.status_code == 200 and got.content == storage.buckets["sketch-imports"][j["path"]][0] and got.headers["content-type"] == "image/png"
    assert "private" in got.headers["cache-control"]
    assert client.delete(f"/api/sketches/{sid}/imports", params={"path": j["path"]}, headers=alice["headers"]).status_code == 204
    assert j["path"] not in storage.buckets["sketch-imports"]


def test_what_is_accepted(client, alice):
    sid = _create(client, alice)["id"]
    assert _up(client, alice, sid, _jpeg(), "photo.jpg", "image/jpeg").json()["kind"] == "picture"
    assert _up(client, alice, sid, PDF, "plans.pdf", "application/pdf").json()["kind"] == "pdf"
    assert _up(client, alice, sid, DXF, "plan.dxf", "application/dxf").json()["kind"] == "dxf"
    # a file is what its bytes say, not its name
    bad = _up(client, alice, sid, b"MZ\x90\x00 this is a program", "plan.png")
    assert bad.status_code == 422 and "PNG, JPEG or WebP" in bad.json()["detail"]
    assert _up(client, alice, sid, b"\x89PNG\r\n\x1a\nbroken", "plan.png").status_code == 422
    assert _up(client, alice, sid, b"", "plan.png").status_code == 422
    big = _up(client, alice, sid, _png(6100, 6000))
    assert big.status_code == 422 and "6000" in big.json()["detail"]


def test_nobody_else(client, alice, bob):
    sid = _create(client, alice)["id"]
    path = _up(client, alice, sid, _png()).json()["path"]
    # another user: not their sketch, so nothing to add, read or remove
    assert _up(client, bob, sid, _png()).status_code == 404
    assert client.get(f"/api/sketches/{sid}/imports/file", params={"path": path}, headers=bob["headers"]).status_code == 404
    assert client.delete(f"/api/sketches/{sid}/imports", params={"path": path}, headers=bob["headers"]).status_code == 404
    # Bob's own sketch cannot reach Alice's file by its path
    bsid = _create(client, bob)["id"]
    assert client.get(f"/api/sketches/{bsid}/imports/file", params={"path": path}, headers=bob["headers"]).status_code == 404
    # nor can Alice step out of the sketch's folder
    for p in (f"{alice['id']}/{sid}/../other.png", f"{alice['id']}/other/x.png", "x.png"):
        assert client.get(f"/api/sketches/{sid}/imports/file", params={"path": p}, headers=alice["headers"]).status_code == 404
    assert client.post(f"/api/sketches/{sid}/imports", files={"file": ("p.png", _png(), "image/png")}).status_code == 401


def test_deleting_a_sketch_removes_its_plans(client, storage, alice):
    s = _create(client, alice)
    sid = s["id"]
    p1 = _up(client, alice, sid, _png()).json()["path"]
    p2 = _up(client, alice, sid, _jpeg(), "b.jpg", "image/jpeg").json()["path"]
    doc = client.get(f"/api/sketches/{sid}", headers=alice["headers"]).json()["doc"]
    doc["refImages"] = [{"id": "ri-1", "levelId": "lv-0", "file": p1}, {"id": "ri-2", "levelId": "lv-0", "file": p2}]
    assert client.put(f"/api/sketches/{sid}", json={"doc": doc}, headers=alice["headers"]).status_code == 200
    assert client.delete(f"/api/sketches/{sid}", headers=alice["headers"]).status_code == 204
    assert p1 not in storage.buckets["sketch-imports"] and p2 not in storage.buckets["sketch-imports"]
