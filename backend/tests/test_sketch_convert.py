"""Ollic Sketch, Auto-convert: Ollic AI reads a plan picture. A stand-in assistant (no cost). The answer is checked
strictly (nothing extra, nothing outside the picture, sensible counts) before the browser gets it; a bad answer adds
nothing and says so plainly; the cost is logged; a day's allowance holds; only the owner can convert; the pictures
read are kept privately with the sketch and deleted with it."""

import base64
import dataclasses
import io
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.auth import TokenVerifier
from app.jobs import InlineRunner
from app.main import create_app
from app.routes.sketch_import import convert_estimate_usd
from app.sketch_ai import STAGES, system_for, tools_for

from .test_sketches import _create


class StandIn:
    model = "claude-opus-5-5"

    def __init__(self):
        self.calls = []
        self.replies = []

    def step(self, *, stage, messages, tools):
        self.calls.append({"stage": stage, "messages": messages, "tools": [t["name"] for t in tools]})
        content = self.replies.pop(0) if self.replies else [{"type": "text", "text": "No plan here."}]
        return {"content": content, "stop_reason": "tool_use", "usage": {"input_tokens": 5000, "output_tokens": 1500}, "cost_usd": Decimal("0.05"), "model": self.model}


def _reading(**kw):
    r = {"walls": [{"x1": 10, "y1": 10, "x2": 390, "y2": 10, "thickness": 12}, {"x1": 390, "y1": 10, "x2": 390, "y2": 290, "thickness": 12}],
         "doors": [{"wall": 0, "x": 100, "y": 10, "width": 40, "hinge": {"x": 80, "y": 10}, "into": {"x": 90, "y": 40}, "style": "single"}],
         "windows": [{"wall": 1, "x": 390, "y": 150, "width": 60}], "columns": [], "rooms": [{"name": "Living", "x": 200, "y": 150}],
         "dimensions": [{"text": "4500", "value_mm": 4500, "x1": 10, "y1": 300 - 5, "x2": 280, "y2": 295}]}
    r.update(kw)
    return [{"type": "tool_use", "id": "t1", "name": "read_plan", "input": r}]


def _pic(w=400, h=300, fmt="PNG"):
    buf = io.BytesIO(); Image.new("RGB", (w, h), (250, 250, 250)).save(buf, format=fmt)
    return f"data:image/{fmt.lower()};base64," + base64.b64encode(buf.getvalue()).decode()


@pytest.fixture
def ai():
    return StandIn()


@pytest.fixture
def cclient(settings, repo, storage, ai):
    return TestClient(create_app(settings, repo=repo, storage=storage, verifier=TokenVerifier(settings), runner=InlineRunner(), sketch_ai=ai))


def test_the_reading_stage_has_its_own_instructions_and_one_tool():
    assert "read_plan" in STAGES
    assert [t["name"] for t in tools_for("read_plan", [{"name": "add_cladding", "input_schema": {}}])] == ["read_plan"]
    sys = system_for("read_plan")
    assert len(sys) == 1 and "floor plan" in sys[0]["text"] and "COMPLETE their design" not in sys[0]["text"]


def test_a_good_reading_comes_back_checked_and_costed(cclient, ai, repo, storage, alice):
    sid = _create(cclient, alice)["id"]
    est = cclient.get(f"/api/sketches/{sid}/imports/convert/estimate", headers=alice["headers"]).json()
    assert est["available"] and 0 < est["low_usd"] <= est["high_usd"] and est["left_today"] == 20
    ai.replies.append(_reading())
    r = cclient.post(f"/api/sketches/{sid}/imports/convert", json={"image": _pic()}, headers=alice["headers"])
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["width"] == 400 and j["height"] == 300 and len(j["reading"]["walls"]) == 2 and j["reading"]["doors"][0]["hinge"] == {"x": 80, "y": 10}
    assert j["reading"]["windows"][0]["style"] == "casement"   # the default
    call = ai.calls[0]
    assert call["stage"] == "read_plan" and call["tools"] == ["read_plan"]
    blocks = call["messages"][0]["content"]
    assert blocks[0]["type"] == "image" and blocks[0]["source"]["media_type"] == "image/png" and "400 x 300" in blocks[1]["text"]
    sess = repo.ai_sessions[j["session_id"]]
    assert sess["scope"]["kind"] == "plan-convert" and sess["status"] == "built" and Decimal(sess["cost_usd"]) == Decimal("0.05")
    assert repo.ai_calls[-1]["stage"] == "read_plan"
    # the picture read is kept privately with the sketch
    path = sess["refs"][0]["path"]
    assert path.startswith(f"{alice['id']}/{sid}/") and path in storage.buckets["sketch-imports"]


@pytest.mark.parametrize("bad, why", [
    ([{"type": "text", "text": "I see a plan."}], "did not return a reading"),
    (_reading(walls=[{"x1": 10, "y1": 10, "x2": 900, "y2": 10, "thickness": 12}], doors=[], windows=[]), "outside"),
    (_reading(walls=[{"x1": 1, "y1": 1, "x2": 2, "y2": 2, "thickness": 5}] * 401, doors=[], windows=[]), "walls"),
    (_reading(extra_field=1), "extra"),
    (_reading(doors=[{"wall": 7, "x": 100, "y": 10, "width": 40}]), "not in the list"),
    (_reading(walls=[{"x1": 10, "y1": 10, "x2": 390, "y2": 10, "thickness": -3}], doors=[], windows=[]), "thickness"),
])
def test_a_bad_reading_adds_nothing_and_says_so(cclient, ai, repo, alice, bad, why):
    sid = _create(cclient, alice)["id"]
    ai.replies.append(bad)
    r = cclient.post(f"/api/sketches/{sid}/imports/convert", json={"image": _pic()}, headers=alice["headers"])
    assert r.status_code == 502, r.text
    msg = r.json()["detail"]
    assert why in msg and "Nothing was added" in msg and "trace over it" in msg
    assert list(repo.ai_sessions.values())[-1]["status"] == "stopped"
    assert repo.ai_calls, "the cost is logged even when the answer is refused"


def test_pictures_are_checked(cclient, ai, alice):
    sid = _create(cclient, alice)["id"]
    assert cclient.post(f"/api/sketches/{sid}/imports/convert", json={"image": "data:image/png;base64,bm90IGEgcGljdHVyZQ=="}, headers=alice["headers"]).status_code == 422
    assert cclient.post(f"/api/sketches/{sid}/imports/convert", json={"image": _pic(2700, 100)}, headers=alice["headers"]).status_code == 422
    assert cclient.post(f"/api/sketches/{sid}/imports/convert", json={"image": _pic(), "tile": 2, "tiles": 2}, headers=alice["headers"]).status_code == 422
    assert cclient.post(f"/api/sketches/{sid}/imports/convert", json={"image": _pic(), "colour": "red"}, headers=alice["headers"]).status_code == 422
    assert not ai.calls


def test_tiles_share_one_session(cclient, ai, repo, alice):
    sid = _create(cclient, alice)["id"]
    ai.replies += [_reading(), _reading()]
    a = cclient.post(f"/api/sketches/{sid}/imports/convert", json={"image": _pic(), "tile": 0, "tiles": 2}, headers=alice["headers"]).json()
    b = cclient.post(f"/api/sketches/{sid}/imports/convert", json={"image": _pic(), "tile": 1, "tiles": 2, "session_id": a["session_id"]}, headers=alice["headers"]).json()
    assert a["session_id"] == b["session_id"] and b["session_cost_usd"] == pytest.approx(0.10)
    assert "part 2 of 2" in ai.calls[1]["messages"][0]["content"][1]["text"]
    assert len(repo.ai_sessions[a["session_id"]]["refs"]) == 2


def test_only_the_owner_and_within_the_days_allowance(settings, repo, storage, ai, alice, bob):
    settings = dataclasses.replace(settings, sketch_convert_daily_limit=2)
    c = TestClient(create_app(settings, repo=repo, storage=storage, verifier=TokenVerifier(settings), runner=InlineRunner(), sketch_ai=ai))
    sid = _create(c, alice)["id"]
    assert c.post(f"/api/sketches/{sid}/imports/convert", json={"image": _pic()}, headers=bob["headers"]).status_code == 404
    assert c.get(f"/api/sketches/{sid}/imports/convert/estimate", headers=bob["headers"]).status_code == 404
    ai.replies += [_reading(), _reading(), _reading()]
    for _ in range(2):
        assert c.post(f"/api/sketches/{sid}/imports/convert", json={"image": _pic()}, headers=alice["headers"]).status_code == 200
    r = c.post(f"/api/sketches/{sid}/imports/convert", json={"image": _pic()}, headers=alice["headers"])
    assert r.status_code == 429 and "allowance" in r.json()["detail"]
    assert c.get(f"/api/sketches/{sid}/imports/convert/estimate", headers=alice["headers"]).json()["left_today"] == 0
    # someone else's session cannot be continued
    other = _create(c, bob)["id"]
    sess = next(iter(repo.ai_sessions))
    assert c.post(f"/api/sketches/{other}/imports/convert", json={"image": _pic(), "session_id": sess}, headers=bob["headers"]).status_code == 404


def test_not_set_up_says_so(client, alice):
    sid = _create(client, alice)["id"]
    assert client.get(f"/api/sketches/{sid}/imports/convert/estimate", headers=alice["headers"]).json()["available"] is False
    r = client.post(f"/api/sketches/{sid}/imports/convert", json={"image": _pic()}, headers=alice["headers"])
    assert r.status_code == 503 and "Ollic AI" in r.json()["detail"]


def test_deleting_the_sketch_deletes_the_pictures_read(cclient, ai, repo, storage, alice):
    sid = _create(cclient, alice)["id"]
    ai.replies.append(_reading())
    j = cclient.post(f"/api/sketches/{sid}/imports/convert", json={"image": _pic(fmt="JPEG")}, headers=alice["headers"]).json()
    path = repo.ai_sessions[j["session_id"]]["refs"][0]["path"]
    assert path.endswith(".jpg") and path in storage.buckets["sketch-imports"]
    assert cclient.delete(f"/api/sketches/{sid}", headers=alice["headers"]).status_code == 204
    assert path not in storage.buckets["sketch-imports"]


def test_estimate_grows_with_tiles():
    one, four = convert_estimate_usd("claude-opus-5-5", 1), convert_estimate_usd("claude-opus-5-5", 4)
    assert 0 < one["high_usd"] < 1 and four["high_usd"] > 3 * one["high_usd"]
