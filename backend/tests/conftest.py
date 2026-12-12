"""Test fixtures.

The fake repository and storage behave like Supabase with row-level security on:
every read and write is limited to the calling user's rows. They let the API's own
ownership checks be tested here; the same isolation is checked against a real
Supabase project by scripts/verify_isolation.py once one is configured.
"""

from __future__ import annotations

import copy
import time
import uuid
from datetime import datetime, timezone

import jwt
import pytest
from fastapi.testclient import TestClient

from app.auth import TokenVerifier
from app.config import Settings
from app.jobs import InlineRunner
from app.main import create_app
from app.openai_images import ImageResult, ProviderError

SECRET = "test-secret-for-hs256-tokens-only-0123456789"


BUYER_PAGE_OWNERS: dict[str, str] = {}   # what the database tells the storage policy: whose page a slug is


class FakeRepo:
    def __init__(self):
        self.projects: dict[str, dict] = {}
        self.files: dict[str, dict] = {}
        self.jobs: dict[str, dict] = {}
        self.images: dict[str, dict] = {}
        self.usage: list[dict] = []
        self.plans: dict[str, str] = {}  # user id -> "premium"; everyone else is on "free"
        self.roles: dict[str, str] = {}  # user id -> "admin" / "reviewer" / "tester"; everyone else is a "customer"
        self.allowances: dict[str, dict] = {}  # user id -> {"vs_image": 2, "vs_video": 1}
        self.models: dict[str, dict] = {}
        self.components: list[dict] = []
        self.shots: dict[str, dict] = {}
        self.videos: dict[str, dict] = {}
        self.sketches: dict[str, dict] = {}
        self.ai_sessions: dict[str, dict] = {}
        self.ai_calls: list[dict] = []
        self.model_materials: dict[str, dict] = {}
        self.material_prefs: dict[str, dict] = {}
        self.user_materials: dict[str, dict] = {}
        self.model_cameras: dict[str, dict] = {}
        self.buyer_pages: dict[str, dict] = {}
        self.model_units: dict[str, dict] = {}
        self.buyer_leads: list[dict] = []
        self.buyer_stats: dict[tuple, int] = {}

    def _now(self):
        return datetime.now(timezone.utc).isoformat()

    # Ollic AI in Sketch
    def create_ai_session(self, user, record):
        row = {"id": str(uuid.uuid4()), "status": "open", "stage": "start", "scope": {}, "chat": [], "refs": [], "plan": [], "log": [], "report": None, "summary": None,
               "input_tokens": 0, "output_tokens": 0, "cost_usd": "0", **record, "owner_id": user.id, "created_at": self._now(), "updated_at": self._now()}
        self.ai_sessions[row["id"]] = row
        return copy.deepcopy(row)

    def get_ai_session(self, user, session_id):
        r = self.ai_sessions.get(session_id)
        return copy.deepcopy(r) if r and r["owner_id"] == user.id else None

    def list_ai_sessions(self, user):
        return [copy.deepcopy(r) for r in self.ai_sessions.values() if r["owner_id"] == user.id]

    def update_ai_session(self, user, session_id, fields):
        r = self.ai_sessions.get(session_id)
        if not r or r["owner_id"] != user.id:
            return None
        r.update(copy.deepcopy(fields)); r["updated_at"] = self._now()
        return copy.deepcopy(r)

    def create_ai_call(self, user, record):
        s = self.ai_sessions.get(record["session_id"])
        assert s and s["owner_id"] == user.id, "the database would refuse a call logged against another user's session"
        row = {"id": str(uuid.uuid4()), **record, "owner_id": user.id, "created_at": self._now()}
        self.ai_calls.append(row)
        return copy.deepcopy(row)

    # realistic materials
    def get_model_materials(self, user, model_id):
        r = self.model_materials.get(model_id)
        return copy.deepcopy(r) if r and r["owner_id"] == user.id else None

    def put_model_materials(self, user, model_id, assignments):
        m = self.models.get(model_id)
        assert m and m["owner_id"] == user.id, "the database would refuse materials for another user's model"
        r = self.model_materials.get(model_id)
        assert not r or r["owner_id"] == user.id
        self.model_materials[model_id] = {"model_id": model_id, "owner_id": user.id, "assignments": copy.deepcopy(assignments), "updated_at": self._now()}
        return copy.deepcopy(self.model_materials[model_id])

    def get_material_prefs(self, user):
        r = self.material_prefs.get(user.id)
        return copy.deepcopy(r) if r else None

    def put_material_prefs(self, user, prefs):
        self.material_prefs[user.id] = {"owner_id": user.id, **copy.deepcopy(prefs), "updated_at": self._now()}
        return copy.deepcopy(self.material_prefs[user.id])

    def get_model_cameras(self, user, model_id):
        r = self.model_cameras.get(model_id)
        return copy.deepcopy(r) if r and r["owner_id"] == user.id else None

    def get_buyer_page(self, user, model_id):
        r = self.buyer_pages.get(model_id)
        return copy.deepcopy(r) if r and r["owner_id"] == user.id else None

    def put_buyer_page(self, user, model_id, record):
        m = self.models.get(model_id)
        assert m and m["owner_id"] == user.id and m["project_id"] == record["project_id"], "the database would refuse a page for another user's model"
        old = self.buyer_pages.get(model_id) or {"id": str(uuid.uuid4()), "created_at": self._now(), "published": False, "published_at": None, "glb_path": None}
        assert not any(p["slug"] == record["slug"] and k != model_id for k, p in self.buyer_pages.items()), "slugs are unique"
        self.buyer_pages[model_id] = {**old, **copy.deepcopy(record), "model_id": model_id, "owner_id": user.id, "updated_at": self._now()}
        BUYER_PAGE_OWNERS[record["slug"]] = user.id
        return copy.deepcopy(self.buyer_pages[model_id])

    def update_buyer_page(self, user, model_id, fields):
        r = self.buyer_pages.get(model_id)
        if not r or r["owner_id"] != user.id:
            return None
        if fields.get("glb_path"):
            assert fields["glb_path"].split("/")[0] == r["slug"], "the database checks the file is under the page's slug"
        r.update(copy.deepcopy(fields)); r["updated_at"] = self._now()
        return copy.deepcopy(r)

    def public_buyer_page(self, slug):
        for p in self.buyer_pages.values():
            if p["slug"] == slug and p.get("published") and p.get("glb_path"):   # as buyer_page_public(): only what the page shows
                show = (p["settings"] or {}).get("show") or {}
                units = []
                for u in (self.model_units.get(p["model_id"]) or {}).get("units", []):
                    x = {k: u.get(k) for k in ("id", "name", "floor", "bedrooms", "area", "spaces")}
                    if show.get("availability", True):
                        x["status"] = u.get("status")
                    if show.get("prices", False):
                        x["price"] = u.get("price")
                    units.append({k: v for k, v in x.items() if v is not None})
                return {"slug": p["slug"], "settings": copy.deepcopy(p["settings"]), "scene": copy.deepcopy(p["scene"]), "glb_path": p["glb_path"],
                        "published_at": p["published_at"], "units": units}
        return None

    # as buyer_lead_submit(), buyer_page_event() and the owner-only policies
    def _published(self, slug):
        return next((p for p in self.buyer_pages.values() if p["slug"] == slug and p.get("published") and p.get("glb_path")), None)

    def submit_buyer_lead(self, slug, lead):
        import datetime as _dt
        p = self._published(slug)
        if not p:
            return {"ok": False, "error": "gone"}
        now = _dt.datetime.now(_dt.timezone.utc)
        recent = [x for x in self.buyer_leads if x["page_id"] == p["id"] and x["ip_hash"] == lead.get("ip_hash")
                  and now - _dt.datetime.fromisoformat(x["created_at"]) < _dt.timedelta(minutes=10)]
        if len(recent) >= 3:
            return {"ok": False, "error": "rate"}
        unit = next((u for u in (self.model_units.get(p["model_id"]) or {}).get("units", []) if u["id"] == lead.get("unit_id")), None)
        self.buyer_leads.append({"id": str(uuid.uuid4()), "page_id": p["id"], "owner_id": p["owner_id"], "kind": lead["kind"], "name": lead["name"],
                                 "phone": lead.get("phone"), "email": lead.get("email"), "message": lead.get("message"),
                                 "unit_id": unit["id"] if unit else None, "unit_name": unit["name"] if unit else None, "visit_date": lead.get("visit_date"),
                                 "status": "new", "ip_hash": lead.get("ip_hash"), "created_at": now.isoformat()})
        k = (p["id"], now.date().isoformat(), "lead"); self.buyer_stats[k] = self.buyer_stats.get(k, 0) + 1
        return {"ok": True}

    def buyer_page_event(self, slug, kind):
        import datetime as _dt
        p = self._published(slug)
        if not p or kind not in ("view", "enter", "whatsapp", "call", "email", "unit"):
            return False
        k = (p["id"], _dt.date.today().isoformat(), kind); self.buyer_stats[k] = self.buyer_stats.get(k, 0) + 1
        return True

    _LEAD_FIELDS = ("id", "kind", "name", "phone", "email", "message", "unit_id", "unit_name", "visit_date", "status", "created_at")

    def list_buyer_leads(self, user, page_id):
        rows = [x for x in self.buyer_leads if x["page_id"] == page_id and x["owner_id"] == user.id]
        return [{k: x[k] for k in self._LEAD_FIELDS} for x in sorted(rows, key=lambda x: x["created_at"], reverse=True)]

    def update_buyer_lead(self, user, page_id, lead_id, status):
        for x in self.buyer_leads:
            if x["id"] == lead_id and x["page_id"] == page_id and x["owner_id"] == user.id:
                x["status"] = status
                return {k: x[k] for k in self._LEAD_FIELDS}
        return None

    def buyer_page_stats(self, user, page_id, since):
        if not any(p["id"] == page_id and p["owner_id"] == user.id for p in self.buyer_pages.values()):
            return []
        return [{"day": d, "kind": k, "n": n} for (pid, d, k), n in sorted(self.buyer_stats.items()) if pid == page_id and d >= since]

    def get_model_units(self, user, model_id):
        r = self.model_units.get(model_id)
        return copy.deepcopy(r) if r and r["owner_id"] == user.id else None

    def put_model_units(self, user, model_id, units):
        m = self.models.get(model_id)
        assert m and m["owner_id"] == user.id, "the database would refuse units for another user's model"
        self.model_units[model_id] = {"model_id": model_id, "owner_id": user.id, "units": copy.deepcopy(units), "updated_at": self._now()}
        return copy.deepcopy(self.model_units[model_id])

    def put_model_cameras(self, user, model_id, record):
        m = self.models.get(model_id)
        assert m and m["owner_id"] == user.id, "the database would refuse views for another user's model"
        self.model_cameras[model_id] = {"model_id": model_id, "owner_id": user.id, **copy.deepcopy(record), "updated_at": self._now()}
        return copy.deepcopy(self.model_cameras[model_id])

    def create_user_material(self, user, record):
        row = {"id": str(uuid.uuid4()), **copy.deepcopy(record), "owner_id": user.id, "created_at": self._now(), "updated_at": self._now()}
        self.user_materials[row["id"]] = row
        return copy.deepcopy(row)

    def list_user_materials(self, user):
        return [copy.deepcopy(r) for r in sorted(self.user_materials.values(), key=lambda r: r["created_at"], reverse=True) if r["owner_id"] == user.id]

    def get_user_material(self, user, material_id):
        r = self.user_materials.get(material_id)
        return copy.deepcopy(r) if r and r["owner_id"] == user.id else None

    def delete_user_material(self, user, material_id):
        r = self.user_materials.get(material_id)
        if not r or r["owner_id"] != user.id:
            return False
        del self.user_materials[material_id]
        return True

    # Sketch (plan and 3D modeller)
    def create_sketch(self, user, record):
        row = {"id": str(uuid.uuid4()), "owner_id": user.id, **copy.deepcopy(record), "created_at": self._now(), "updated_at": self._now()}
        self.sketches[row["id"]] = row
        return copy.deepcopy(row)

    def list_sketches(self, user):
        rows = sorted((r for r in self.sketches.values() if r["owner_id"] == user.id), key=lambda r: r["updated_at"], reverse=True)
        return [{k: v for k, v in r.items() if k != "doc"} for r in rows]

    def get_sketch(self, user, sketch_id):
        r = self.sketches.get(sketch_id)
        return copy.deepcopy(r) if r and r["owner_id"] == user.id else None

    def update_sketch(self, user, sketch_id, fields):
        r = self.sketches.get(sketch_id)
        if not r or r["owner_id"] != user.id:
            return None
        r.update(copy.deepcopy(fields)); r["updated_at"] = self._now()
        return copy.deepcopy(r)

    def delete_sketch(self, user, sketch_id):
        r = self.sketches.get(sketch_id)
        if not r or r["owner_id"] != user.id:
            return False
        del self.sketches[sketch_id]
        return True

    def create_project(self, user, name):
        row = {"id": str(uuid.uuid4()), "owner_id": user.id, "name": name, "status": "draft", "input_type": "unknown", "created_at": self._now(), "updated_at": self._now()}
        self.projects[row["id"]] = row
        return copy.deepcopy(row)

    def list_projects(self, user):
        return [copy.deepcopy(p) for p in sorted(self.projects.values(), key=lambda p: p["created_at"], reverse=True) if p["owner_id"] == user.id]

    def get_project(self, user, project_id):
        p = self.projects.get(project_id)
        return copy.deepcopy(p) if p and p["owner_id"] == user.id else None

    def update_project(self, user, project_id, fields):
        p = self.projects.get(project_id)
        if not p or p["owner_id"] != user.id:
            return None
        p.update(fields)
        return copy.deepcopy(p)

    def delete_project(self, user, project_id):
        p = self.projects.get(project_id)
        if not p or p["owner_id"] != user.id:
            return False
        del self.projects[project_id]
        for table in (self.files, self.jobs, self.images, self.models, self.shots, self.videos):  # on delete cascade
            for k in [k for k, r in table.items() if r["project_id"] == project_id]:
                del table[k]
        self.components = [c for c in self.components if c["project_id"] != project_id]
        for e in self.usage:  # on delete set null: usage history is kept
            if e.get("project_id") == project_id:
                e["project_id"] = None
        return True

    def create_source_file(self, user, record):
        p = self.projects.get(record["project_id"])
        assert p and p["owner_id"] == user.id, "row-level security would reject this insert"
        row = {**record, "owner_id": user.id, "created_at": self._now()}
        self.files[row["id"]] = row
        return copy.deepcopy(row)

    def list_source_files(self, user, project_id):
        return [copy.deepcopy(f) for f in self.files.values() if f["project_id"] == project_id and f["owner_id"] == user.id]

    def get_source_file(self, user, file_id):
        f = self.files.get(file_id)
        return copy.deepcopy(f) if f and f["owner_id"] == user.id else None

    # Phase 2 tables, with the same per-owner rules as row-level security
    def _owned_project(self, user, project_id):
        p = self.projects.get(project_id)
        assert p and p["owner_id"] == user.id, "row-level security would reject this insert"

    def _own(self, table, user, row_id):
        r = getattr(self, table).get(row_id)
        return copy.deepcopy(r) if r and r["owner_id"] == user.id else None

    def create_job(self, user, record):
        self._owned_project(user, record["project_id"])
        if record.get("idempotency_key") and any(j["owner_id"] == user.id and j.get("idempotency_key") == record["idempotency_key"] for j in self.jobs.values()):
            raise AssertionError("unique (owner_id, idempotency_key) would reject this insert")
        row = {"id": str(uuid.uuid4()), "attempts": 0, "result": None, "error": None, "started_at": None, "finished_at": None, "worker": None,
               **record, "owner_id": user.id, "created_at": self._now(), "updated_at": self._now()}
        self.jobs[row["id"]] = row
        return copy.deepcopy(row)

    def get_job(self, user, job_id):
        return self._own("jobs", user, job_id)

    def find_job_by_key(self, user, key):
        return next((copy.deepcopy(j) for j in self.jobs.values() if j["owner_id"] == user.id and j.get("idempotency_key") == key), None)

    def update_job(self, user, job_id, fields):
        j = self.jobs.get(job_id)
        if not j or j["owner_id"] != user.id:
            return None
        allowed = {"status", "stage", "result", "error", "attempts", "worker", "started_at", "finished_at"}
        assert set(fields) <= allowed, f"column grants would reject updating {set(fields) - allowed}"
        j.update(fields, updated_at=self._now())
        return copy.deepcopy(j)

    def list_jobs(self, user, project_id, limit=20):
        rows = [j for j in self.jobs.values() if j["project_id"] == project_id and j["owner_id"] == user.id]
        return [copy.deepcopy(j) for j in sorted(rows, key=lambda j: j["created_at"], reverse=True)][:limit]

    def count_jobs_since(self, user, since_iso, statuses, tier):
        return sum(1 for j in self.jobs.values() if j["owner_id"] == user.id and j["created_at"] >= since_iso and j["status"] in statuses and j["input"].get("tier") == tier)

    # Phase 3
    def create_model(self, user, record):
        self._owned_project(user, record["project_id"])
        assert record["glb_path"].split("/")[:2] == [user.id, record["project_id"]], "path check constraint"
        row = {**record, "owner_id": user.id, "created_at": self._now()}
        self.models[row["id"]] = row
        return copy.deepcopy(row)

    def get_model(self, user, model_id):
        return self._own("models", user, model_id)

    def list_models(self, user, project_id):
        rows = [m for m in self.models.values() if m["project_id"] == project_id and m["owner_id"] == user.id]
        return [copy.deepcopy(m) for m in sorted(rows, key=lambda m: m["created_at"], reverse=True)]

    def add_components(self, user, rows):
        for r in rows:
            m = self.models.get(r["model_id"])
            assert m and m["owner_id"] == user.id, "row-level security would reject this insert"
            assert not any(c["model_id"] == r["model_id"] and c["global_id"] == r["global_id"] for c in self.components), "unique (model_id, global_id)"
            self.components.append({**r, "owner_id": user.id})

    def list_components(self, user, model_id, limit=5000):
        return [copy.deepcopy(c) for c in self.components if c["model_id"] == model_id and c["owner_id"] == user.id][:limit]

    def get_profile(self, user):
        return {"id": user.id, "plan": self.plans.get(user.id, "free"), "role": self.roles.get(user.id, "customer"), "allowances": self.allowances.get(user.id, {})}

    def create_rendered_image(self, user, record):
        self._owned_project(user, record["project_id"])
        assert record["storage_path"].split("/")[:2] == [user.id, record["project_id"]], "path check constraint"
        assert record["kind"] != "concept" or "concept" in record["label"].lower(), "concept label constraint"
        row = {**record, "owner_id": user.id, "created_at": self._now()}
        self.images[row["id"]] = row
        return copy.deepcopy(row)

    def get_rendered_image(self, user, image_id):
        return self._own("images", user, image_id)

    def list_rendered_images(self, user, project_id):
        rows = [i for i in self.images.values() if i["project_id"] == project_id and i["owner_id"] == user.id]
        return [copy.deepcopy(i) for i in sorted(rows, key=lambda i: i["created_at"], reverse=True)]

    def create_usage_event(self, user, record):
        if record.get("project_id"):
            self._owned_project(user, record["project_id"])
        row = {"id": str(uuid.uuid4()), **record, "owner_id": user.id, "created_at": self._now()}
        self.usage.append(row)
        return copy.deepcopy(row)

    def list_usage_events(self, user, limit=100):
        return [copy.deepcopy(e) for e in reversed(self.usage) if e["owner_id"] == user.id][:limit]

    # walkthrough shots and videos
    def create_shot(self, user, record):
        self._owned_project(user, record["project_id"])
        row = {"id": str(uuid.uuid4()), "position": 0, **record, "owner_id": user.id, "created_at": self._now()}
        self.shots[row["id"]] = row
        return copy.deepcopy(row)

    def get_shot(self, user, shot_id):
        return self._own("shots", user, shot_id)

    def list_shots(self, user, project_id):
        rows = [s for s in self.shots.values() if s["project_id"] == project_id and s["owner_id"] == user.id]
        return [copy.deepcopy(s) for s in sorted(rows, key=lambda s: (s["position"], s["created_at"]))]

    def update_shot(self, user, shot_id, fields):
        s = self.shots.get(shot_id)
        if not s or s["owner_id"] != user.id:
            return None
        assert set(fields) <= {"name", "position"}, "column grants would reject this update"
        s.update(fields)
        return copy.deepcopy(s)

    def delete_shot(self, user, shot_id):
        s = self.shots.get(shot_id)
        if not s or s["owner_id"] != user.id:
            return False
        del self.shots[shot_id]
        return True

    def create_video(self, user, record):
        self._owned_project(user, record["project_id"])
        assert record["storage_path"].split("/")[:2] == [user.id, record["project_id"]], "path check constraint"
        row = {"label": "AI concept — not to scale", **record, "owner_id": user.id, "created_at": self._now()}
        self.videos[row["id"]] = row
        return copy.deepcopy(row)

    def get_video(self, user, video_id):
        return self._own("videos", user, video_id)

    def _del(self, table, user, row_id, nulls=()):
        t = getattr(self, table); r = t.get(row_id)
        if not r or r["owner_id"] != user.id:
            return False
        del t[row_id]
        for other, col in nulls:   # "on delete set null" in the database
            for x in getattr(self, other).values():
                if x.get(col) == row_id:
                    x[col] = None
        return True

    def delete_video(self, user, video_id):
        return self._del("videos", user, video_id)

    def delete_source_file(self, user, file_id):
        return self._del("files", user, file_id, (("images", "source_file_id"), ("models", "source_file_id"), ("shots", "source_file_id")))

    def delete_rendered_image(self, user, image_id):
        return self._del("images", user, image_id, (("images", "parent_image_id"),))

    def delete_model(self, user, model_id):
        ok = self._del("models", user, model_id, (("shots", "model_id"),))
        self.components = [c for c in self.components if c["model_id"] != model_id]
        return ok

    def list_videos(self, user, project_id):
        rows = [v for v in self.videos.values() if v["project_id"] == project_id and v["owner_id"] == user.id]
        return [copy.deepcopy(v) for v in sorted(rows, key=lambda v: v["created_at"], reverse=True)]


class FakeStorage:
    """Buckets keyed by name; source files live in "source-files" (the default)."""

    def __init__(self):
        self.buckets: dict[str, dict[str, tuple[bytes, str]]] = {"source-files": {}, "renders": {}, "models": {}, "videos": {}, "sketch-ai": {}, "user-materials": {}, "buyer-pages": {}, "sketch-imports": {}}
        self.page_owners = BUYER_PAGE_OWNERS   # Buyer pages: slug -> owner (the storage policy checks it in the database)

    @property
    def objects(self):
        return self.buckets["source-files"]

    def _own_path(self, user, path, bucket):
        if bucket == "buyer-pages":   # under the page's slug: allowed when the database says the page is the user's
            slug = path.split("/")[0]
            return self.page_owners.get(slug) == user.id
        return path.split("/")[0] == user.id

    def upload(self, user, path, data, content_type, bucket=None):
        assert self._own_path(user, path, bucket), "storage policy would reject an upload outside the user's folder"
        b = self.buckets[bucket or "source-files"]
        assert path not in b, "objects are never overwritten"
        b[path] = (bytes(data), content_type)

    def upload_file(self, user, path, file_path, content_type, bucket=None):
        self.upload(user, path, open(file_path, "rb").read(), content_type, bucket)

    def remove(self, user, paths, bucket=None):
        for p in paths:
            assert self._own_path(user, p, bucket)
            self.buckets[bucket or "source-files"].pop(p, None)

    def download(self, user, path, bucket=None):
        assert path.split("/")[0] == user.id, "storage policy would hide another user's file"
        return self.buckets[bucket or "source-files"][path][0]

    def signed_urls(self, user, paths, bucket=None, expires_in=3600):
        return {p: f"https://example.supabase.co/storage/v1/object/sign/{bucket}/{p}?token=t" for p in paths if p.split("/")[0] == user.id and p in self.buckets[bucket or "source-files"]}

    def public_url(self, path, bucket):
        return f"https://example.supabase.co/storage/v1/object/public/{bucket}/{path}"


def make_token(sub: str, *, email: str | None = None, exp_in: int = 3600, aud: str = "authenticated", role: str = "authenticated", secret: str = SECRET) -> str:
    now = int(time.time())
    return jwt.encode({"sub": sub, "email": email or f"{sub[:8]}@example.com", "aud": aud, "role": role, "iat": now, "exp": now + exp_in}, secret, algorithm="HS256")


@pytest.fixture
def settings():
    return Settings(supabase_url="https://example.supabase.co", supabase_anon_key="anon-public-key", supabase_jwt_secret=SECRET, max_upload_bytes=2 * 1024 * 1024)


@pytest.fixture
def repo():
    return FakeRepo()


@pytest.fixture
def storage():
    return FakeStorage()


@pytest.fixture
def client(settings, repo, storage):
    app = create_app(settings, repo=repo, storage=storage, verifier=TokenVerifier(settings), runner=InlineRunner())
    return TestClient(app)


def jpeg_bytes(w=96, h=64, color=(180, 120, 90)) -> bytes:
    import io

    from PIL import Image
    buf = io.BytesIO()
    Image.new("RGB", (w, h), color).save(buf, "JPEG")
    return buf.getvalue()


class FakeImages:
    """Stands in for OpenAI in tests: records each call and returns a real JPEG with token usage."""

    USAGE = {"input_tokens": 1300, "input_tokens_details": {"text_tokens": 250, "image_tokens": 1050}, "output_tokens": 4160, "total_tokens": 5460}

    def __init__(self):
        self.calls: list[dict] = []
        self.fail_with: ProviderError | None = None
        self.usage: dict | None = dict(self.USAGE)
        self.on_call = None

    def _go(self, kind, **kw):
        self.calls.append({"kind": kind, **kw})
        if self.on_call:
            self.on_call()
        if self.fail_with:
            raise self.fail_with
        return ImageResult(data=jpeg_bytes(150, 100), output_format="jpeg", model=kw["model"], usage=self.usage, request_id="req_test")

    def generate(self, **kw):
        return self._go("generate", **kw)

    def edit(self, **kw):
        return self._go("edit", **kw)


@pytest.fixture
def fake_images():
    return FakeImages()


@pytest.fixture
def render_settings():
    return Settings(supabase_url="https://example.supabase.co", supabase_anon_key="anon-public-key", supabase_jwt_secret=SECRET,
                    max_upload_bytes=2 * 1024 * 1024, openai_api_key="sk-test-not-a-real-key",
                    cloudflare_account_id="acct-test", cloudflare_api_token="cf-test-not-a-real-token")


@pytest.fixture
def rclient(render_settings, repo, storage, fake_images):
    app = create_app(render_settings, repo=repo, storage=storage, verifier=TokenVerifier(render_settings), image_client=fake_images, runner=InlineRunner())
    return TestClient(app)


@pytest.fixture
def alice():
    uid = str(uuid.uuid4())
    return {"id": uid, "headers": {"Authorization": f"Bearer {make_token(uid)}"}}


@pytest.fixture
def bob():
    uid = str(uuid.uuid4())
    return {"id": uid, "headers": {"Authorization": f"Bearer {make_token(uid)}"}}


@pytest.fixture(scope="session")
def sample_ifc_bytes():
    from tests.fixtures.builder import build_ifc
    from tests.fixtures.layout import sample_house
    return build_ifc(sample_house(), seed="fixture")
