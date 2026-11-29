"""Talks to Supabase's database (PostgREST) and storage APIs as the signed-in user.

Every call sends the project's public anon key plus the user's own access token,
so Supabase applies row-level security. Queries also filter by owner in code, so
a missing or mistaken policy still cannot expose another customer's data.
"""

from __future__ import annotations

from typing import Any, Protocol
from urllib.parse import quote

import httpx

from .auth import CurrentUser
from .config import Settings


class BackendUnavailable(Exception):
    """Supabase could not be reached or answered with an unexpected error."""


class Repository(Protocol):
    def create_project(self, user: CurrentUser, name: str) -> dict: ...
    def list_projects(self, user: CurrentUser) -> list[dict]: ...
    def get_project(self, user: CurrentUser, project_id: str) -> dict | None: ...
    def update_project(self, user: CurrentUser, project_id: str, fields: dict) -> dict | None: ...
    def delete_project(self, user: CurrentUser, project_id: str) -> bool: ...
    def create_source_file(self, user: CurrentUser, record: dict) -> dict: ...
    def list_source_files(self, user: CurrentUser, project_id: str) -> list[dict]: ...
    def get_source_file(self, user: CurrentUser, file_id: str) -> dict | None: ...
    # Phase 2
    def create_job(self, user: CurrentUser, record: dict) -> dict: ...
    def get_job(self, user: CurrentUser, job_id: str) -> dict | None: ...
    def find_job_by_key(self, user: CurrentUser, key: str) -> dict | None: ...
    def update_job(self, user: CurrentUser, job_id: str, fields: dict) -> dict | None: ...
    def list_jobs(self, user: CurrentUser, project_id: str, limit: int = 20) -> list[dict]: ...
    def count_jobs_since(self, user: CurrentUser, since_iso: str, statuses: tuple[str, ...], tier: str) -> int: ...
    def get_profile(self, user: CurrentUser) -> dict | None: ...
    # walkthrough shots and videos
    def create_shot(self, user: CurrentUser, record: dict) -> dict: ...
    def get_shot(self, user: CurrentUser, shot_id: str) -> dict | None: ...
    def list_shots(self, user: CurrentUser, project_id: str) -> list[dict]: ...
    def update_shot(self, user: CurrentUser, shot_id: str, fields: dict) -> dict | None: ...
    def delete_shot(self, user: CurrentUser, shot_id: str) -> bool: ...
    def create_video(self, user: CurrentUser, record: dict) -> dict: ...
    def get_video(self, user: CurrentUser, video_id: str) -> dict | None: ...
    def delete_video(self, user: CurrentUser, video_id: str) -> bool: ...
    def delete_source_file(self, user: CurrentUser, file_id: str) -> bool: ...
    def delete_rendered_image(self, user: CurrentUser, image_id: str) -> bool: ...
    def delete_model(self, user: CurrentUser, model_id: str) -> bool: ...
    def list_videos(self, user: CurrentUser, project_id: str) -> list[dict]: ...
    # Phase 3
    def create_model(self, user: CurrentUser, record: dict) -> dict: ...
    def get_model(self, user: CurrentUser, model_id: str) -> dict | None: ...
    def list_models(self, user: CurrentUser, project_id: str) -> list[dict]: ...
    def add_components(self, user: CurrentUser, rows: list[dict]) -> None: ...
    def list_components(self, user: CurrentUser, model_id: str, limit: int = 5000) -> list[dict]: ...

    def create_rendered_image(self, user: CurrentUser, record: dict) -> dict: ...
    def get_rendered_image(self, user: CurrentUser, image_id: str) -> dict | None: ...
    def list_rendered_images(self, user: CurrentUser, project_id: str) -> list[dict]: ...
    def create_usage_event(self, user: CurrentUser, record: dict) -> dict: ...
    # Sketch (plan and 3D modeller)
    def get_model_materials(self, user: CurrentUser, model_id: str) -> dict | None: ...
    def put_model_materials(self, user: CurrentUser, model_id: str, assignments: dict) -> dict: ...
    def get_material_prefs(self, user: CurrentUser) -> dict | None: ...
    def create_user_material(self, user: CurrentUser, record: dict) -> dict: ...
    def get_model_cameras(self, user: CurrentUser, model_id: str) -> dict | None: ...
    def put_model_cameras(self, user: CurrentUser, model_id: str, record: dict) -> dict: ...
    def list_user_materials(self, user: CurrentUser) -> list[dict]: ...
    def get_user_material(self, user: CurrentUser, material_id: str) -> dict | None: ...
    def delete_user_material(self, user: CurrentUser, material_id: str) -> bool: ...
    def put_material_prefs(self, user: CurrentUser, prefs: dict) -> dict: ...
    def create_sketch(self, user: CurrentUser, record: dict) -> dict: ...
    def list_sketches(self, user: CurrentUser) -> list[dict]: ...
    def get_sketch(self, user: CurrentUser, sketch_id: str) -> dict | None: ...
    def update_sketch(self, user: CurrentUser, sketch_id: str, fields: dict) -> dict | None: ...
    def delete_sketch(self, user: CurrentUser, sketch_id: str) -> bool: ...
    def list_usage_events(self, user: CurrentUser, limit: int = 100) -> list[dict]: ...
    # Ollic AI in Sketch
    def create_ai_session(self, user: CurrentUser, record: dict) -> dict: ...
    def get_ai_session(self, user: CurrentUser, session_id: str) -> dict | None: ...
    def list_ai_sessions(self, user: CurrentUser) -> list[dict]: ...
    def update_ai_session(self, user: CurrentUser, session_id: str, fields: dict) -> dict | None: ...
    def create_ai_call(self, user: CurrentUser, record: dict) -> dict: ...
    # Buyer pages
    def get_buyer_page(self, user: CurrentUser, model_id: str) -> dict | None: ...
    def put_buyer_page(self, user: CurrentUser, model_id: str, record: dict) -> dict: ...
    def update_buyer_page(self, user: CurrentUser, model_id: str, fields: dict) -> dict | None: ...
    def public_buyer_page(self, slug: str) -> dict | None: ...
    def get_model_units(self, user: CurrentUser, model_id: str) -> dict | None: ...
    def put_model_units(self, user: CurrentUser, model_id: str, units: list) -> dict: ...
    def submit_buyer_lead(self, slug: str, lead: dict) -> dict: ...
    def buyer_page_event(self, slug: str, kind: str) -> bool: ...
    def list_buyer_leads(self, user: CurrentUser, page_id: str) -> list[dict]: ...
    def update_buyer_lead(self, user: CurrentUser, page_id: str, lead_id: str, status: str) -> dict | None: ...
    def buyer_page_stats(self, user: CurrentUser, page_id: str, since: str) -> list[dict]: ...


class FileStorage(Protocol):
    def upload(self, user: CurrentUser, path: str, data: bytes, content_type: str, bucket: str | None = None) -> None: ...
    def upload_file(self, user: CurrentUser, path: str, file_path: str, content_type: str, bucket: str | None = None) -> None: ...
    def remove(self, user: CurrentUser, paths: list[str], bucket: str | None = None) -> None: ...
    def download(self, user: CurrentUser, path: str, bucket: str | None = None) -> bytes: ...
    def signed_urls(self, user: CurrentUser, paths: list[str], bucket: str | None = None, expires_in: int = 3600) -> dict[str, str]: ...
    def public_url(self, path: str, bucket: str) -> str: ...


def _user_headers(settings: Settings, user: CurrentUser) -> dict[str, str]:
    return {"apikey": settings.supabase_anon_key, "Authorization": f"Bearer {user.token}"}


def _eq(value: str) -> str:
    return "eq." + quote(str(value), safe="-")


class SupabaseRepository:
    def __init__(self, settings: Settings, client: httpx.Client | None = None):
        self._s = settings
        self._http = client or httpx.Client(base_url=f"{settings.supabase_url}/rest/v1", timeout=20)

    def _call(self, method: str, path: str, user: CurrentUser, *, params=None, json: Any = None, prefer: str | None = None) -> Any:
        headers = _user_headers(self._s, user)
        if prefer:
            headers["Prefer"] = prefer
        try:
            res = self._http.request(method, path, params=params, json=json, headers=headers)
        except httpx.HTTPError as exc:
            raise BackendUnavailable(f"Supabase could not be reached: {exc.__class__.__name__}") from exc
        if res.status_code >= 400:
            raise BackendUnavailable(f"Supabase returned {res.status_code} for {method} {path}")
        return res.json() if res.content else None

    def create_project(self, user, name):
        rows = self._call("POST", "/projects", user, json={"name": name, "owner_id": user.id}, prefer="return=representation")
        return rows[0]

    def list_projects(self, user):
        return self._call("GET", "/projects", user, params={"select": "*", "owner_id": _eq(user.id), "order": "created_at.desc"})

    def get_project(self, user, project_id):
        rows = self._call("GET", "/projects", user, params={"select": "*", "id": _eq(project_id), "owner_id": _eq(user.id)})
        return rows[0] if rows else None

    def update_project(self, user, project_id, fields):
        rows = self._call("PATCH", "/projects", user, params={"id": _eq(project_id), "owner_id": _eq(user.id)}, json=fields, prefer="return=representation")
        return rows[0] if rows else None

    def delete_project(self, user, project_id):
        rows = self._call("DELETE", "/projects", user, params={"id": _eq(project_id), "owner_id": _eq(user.id)}, prefer="return=representation")
        return bool(rows)

    def create_source_file(self, user, record):
        rows = self._call("POST", "/source_files", user, json={**record, "owner_id": user.id}, prefer="return=representation")
        return rows[0]

    def list_source_files(self, user, project_id):
        return self._call("GET", "/source_files", user, params={"select": "*", "project_id": _eq(project_id), "owner_id": _eq(user.id), "order": "created_at.desc"})

    def get_source_file(self, user, file_id):
        rows = self._call("GET", "/source_files", user, params={"select": "*", "id": _eq(file_id), "owner_id": _eq(user.id)})
        return rows[0] if rows else None

    # ------------------------------------------------------------ realistic materials: what each part shows, favourites
    def get_model_materials(self, user, model_id):
        rows = self._call("GET", "/model_materials", user, params={"select": "*", "model_id": _eq(model_id), "owner_id": _eq(user.id)})
        return rows[0] if rows else None

    def put_model_materials(self, user, model_id, assignments):
        rows = self._call("POST", "/model_materials", user, params={"on_conflict": "model_id"},
                          json={"model_id": model_id, "owner_id": user.id, "assignments": assignments},
                          prefer="resolution=merge-duplicates,return=representation")
        return rows[0]

    def get_material_prefs(self, user):
        rows = self._call("GET", "/material_prefs", user, params={"select": "*", "owner_id": _eq(user.id)})
        return rows[0] if rows else None

    def put_material_prefs(self, user, prefs):
        rows = self._call("POST", "/material_prefs", user, params={"on_conflict": "owner_id"}, json={**prefs, "owner_id": user.id},
                          prefer="resolution=merge-duplicates,return=representation")
        return rows[0]

    def get_model_cameras(self, user, model_id):
        rows = self._call("GET", "/model_cameras", user, params={"select": "*", "model_id": _eq(model_id), "owner_id": _eq(user.id)})
        return rows[0] if rows else None

    def put_model_cameras(self, user, model_id, record):
        rows = self._call("POST", "/model_cameras", user, params={"on_conflict": "model_id"}, json={**record, "model_id": model_id, "owner_id": user.id},
                          prefer="resolution=merge-duplicates,return=representation")
        return rows[0]

    def get_buyer_page(self, user, model_id):
        rows = self._call("GET", "/buyer_pages", user, params={"select": "*", "model_id": _eq(model_id), "owner_id": _eq(user.id)})
        return rows[0] if rows else None

    def put_buyer_page(self, user, model_id, record):
        rows = self._call("POST", "/buyer_pages", user, params={"on_conflict": "model_id"}, json={**record, "model_id": model_id, "owner_id": user.id},
                          prefer="resolution=merge-duplicates,return=representation")
        return rows[0]

    def update_buyer_page(self, user, model_id, fields):
        rows = self._call("PATCH", "/buyer_pages", user, params={"model_id": _eq(model_id), "owner_id": _eq(user.id)}, json=fields, prefer="return=representation")
        return rows[0] if rows else None

    def get_model_units(self, user, model_id):
        rows = self._call("GET", "/model_units", user, params={"select": "*", "model_id": _eq(model_id), "owner_id": _eq(user.id)})
        return rows[0] if rows else None

    def put_model_units(self, user, model_id, units):
        rows = self._call("POST", "/model_units", user, params={"on_conflict": "model_id"}, json={"model_id": model_id, "owner_id": user.id, "units": units},
                          prefer="resolution=merge-duplicates,return=representation")
        return rows[0]

    def _anon_rpc(self, name, body):
        headers = {"apikey": self._s.supabase_anon_key, "Authorization": f"Bearer {self._s.supabase_anon_key}"}
        try:
            res = self._http.post(f"/rpc/{name}", json=body, headers=headers)
        except httpx.HTTPError as exc:
            raise BackendUnavailable(f"Supabase could not be reached: {exc.__class__.__name__}") from exc
        if res.status_code >= 400:
            raise BackendUnavailable(f"Supabase returned {res.status_code} for {name}")
        return res.json() if res.content else None

    def submit_buyer_lead(self, slug, lead):
        """A buyer's request from a published page: through the database's own function (it checks the page, the unit
        and how often this visitor and this page have sent). Returns {"ok": true} or {"ok": false, "error": gone|rate}."""
        return self._anon_rpc("buyer_lead_submit", {"p_slug": slug, "p_kind": lead["kind"], "p_name": lead["name"], "p_phone": lead.get("phone"),
                                                    "p_email": lead.get("email"), "p_message": lead.get("message"), "p_unit_id": lead.get("unit_id"),
                                                    "p_visit_date": lead.get("visit_date"), "p_ip_hash": lead.get("ip_hash")}) or {"ok": False, "error": "gone"}

    def buyer_page_event(self, slug, kind):
        return bool(self._anon_rpc("buyer_page_event", {"p_slug": slug, "p_kind": kind}))

    def list_buyer_leads(self, user, page_id):
        return self._call("GET", "/buyer_leads", user, params={"select": "id,kind,name,phone,email,message,unit_id,unit_name,visit_date,status,created_at",
                                                              "page_id": _eq(page_id), "owner_id": _eq(user.id), "order": "created_at.desc", "limit": "1000"})

    def update_buyer_lead(self, user, page_id, lead_id, status):
        rows = self._call("PATCH", "/buyer_leads", user, params={"id": _eq(lead_id), "page_id": _eq(page_id), "owner_id": _eq(user.id),
                                                                "select": "id,kind,name,phone,email,message,unit_id,unit_name,visit_date,status,created_at"},
                          json={"status": status}, prefer="return=representation")
        return rows[0] if rows else None

    def buyer_page_stats(self, user, page_id, since):
        return self._call("GET", "/buyer_page_stats", user, params={"select": "day,kind,n", "page_id": _eq(page_id), "day": f"gte.{since}", "order": "day.asc"})

    def public_buyer_page(self, slug):
        """A published page's content, read by anyone (no sign-in): through the database's own public function, which
        returns only what the page shows."""
        headers = {"apikey": self._s.supabase_anon_key, "Authorization": f"Bearer {self._s.supabase_anon_key}"}
        try:
            res = self._http.post("/rpc/buyer_page_public", json={"p_slug": slug}, headers=headers)
        except httpx.HTTPError as exc:
            raise BackendUnavailable(f"Supabase could not be reached: {exc.__class__.__name__}") from exc
        if res.status_code >= 400:
            raise BackendUnavailable(f"Supabase returned {res.status_code} for the public page")
        return res.json() if res.content else None

    def create_user_material(self, user, record):
        return self._call("POST", "/user_materials", user, json={**record, "owner_id": user.id}, prefer="return=representation")[0]

    def list_user_materials(self, user):
        return self._call("GET", "/user_materials", user, params={"select": "*", "owner_id": _eq(user.id), "order": "created_at.desc"})

    def get_user_material(self, user, material_id):
        rows = self._call("GET", "/user_materials", user, params={"select": "*", "id": _eq(material_id), "owner_id": _eq(user.id)})
        return rows[0] if rows else None

    def delete_user_material(self, user, material_id):
        rows = self._call("DELETE", "/user_materials", user, params={"id": _eq(material_id), "owner_id": _eq(user.id)}, prefer="return=representation")
        return bool(rows)

    # ------------------------------------------------------------ Sketch (plan and 3D modeller)
    def create_sketch(self, user, record):
        return self._call("POST", "/sketch_projects", user, json={**record, "owner_id": user.id}, prefer="return=representation")[0]

    def list_sketches(self, user):
        return self._call("GET", "/sketch_projects", user, params={"select": "id,owner_id,name,schema_version,created_at,updated_at", "owner_id": _eq(user.id), "order": "updated_at.desc"})

    def get_sketch(self, user, sketch_id):
        rows = self._call("GET", "/sketch_projects", user, params={"select": "*", "id": _eq(sketch_id), "owner_id": _eq(user.id)})
        return rows[0] if rows else None

    def update_sketch(self, user, sketch_id, fields):
        rows = self._call("PATCH", "/sketch_projects", user, params={"id": _eq(sketch_id), "owner_id": _eq(user.id)}, json=fields, prefer="return=representation")
        return rows[0] if rows else None

    def delete_sketch(self, user, sketch_id):
        rows = self._call("DELETE", "/sketch_projects", user, params={"id": _eq(sketch_id), "owner_id": _eq(user.id)}, prefer="return=representation")
        return bool(rows)

    # ------------------------------------------------------------ Ollic AI in Sketch
    def create_ai_session(self, user, record):
        return self._call("POST", "/sketch_ai_sessions", user, json={**record, "owner_id": user.id}, prefer="return=representation")[0]

    def get_ai_session(self, user, session_id):
        rows = self._call("GET", "/sketch_ai_sessions", user, params={"select": "*", "id": _eq(session_id), "owner_id": _eq(user.id)})
        return rows[0] if rows else None

    def list_ai_sessions(self, user):
        return self._call("GET", "/sketch_ai_sessions", user, params={"select": "id,owner_id,sketch_id,status,stage,detail,cost_usd,estimate_usd,created_at,updated_at", "owner_id": _eq(user.id), "order": "created_at.desc", "limit": "50"})

    def update_ai_session(self, user, session_id, fields):
        rows = self._call("PATCH", "/sketch_ai_sessions", user, params={"id": _eq(session_id), "owner_id": _eq(user.id)}, json=fields, prefer="return=representation")
        return rows[0] if rows else None

    def create_ai_call(self, user, record):
        return self._call("POST", "/sketch_ai_calls", user, json={**record, "owner_id": user.id}, prefer="return=representation")[0]

    # ------------------------------------------------------------ Phase 2: jobs, renders, usage
    def _insert(self, table, user, record):
        return self._call("POST", f"/{table}", user, json={**record, "owner_id": user.id}, prefer="return=representation")[0]

    def _one(self, table, user, row_id):
        rows = self._call("GET", f"/{table}", user, params={"select": "*", "id": _eq(row_id), "owner_id": _eq(user.id)})
        return rows[0] if rows else None

    def create_job(self, user, record):
        return self._insert("jobs", user, record)

    def get_job(self, user, job_id):
        return self._one("jobs", user, job_id)

    def find_job_by_key(self, user, key):
        rows = self._call("GET", "/jobs", user, params={"select": "*", "idempotency_key": _eq(key), "owner_id": _eq(user.id)})
        return rows[0] if rows else None

    def update_job(self, user, job_id, fields):
        rows = self._call("PATCH", "/jobs", user, params={"id": _eq(job_id), "owner_id": _eq(user.id)}, json=fields, prefer="return=representation")
        return rows[0] if rows else None

    def list_jobs(self, user, project_id, limit=20):
        return self._call("GET", "/jobs", user, params={"select": "*", "project_id": _eq(project_id), "owner_id": _eq(user.id), "order": "created_at.desc", "limit": str(limit)})

    def count_jobs_since(self, user, since_iso, statuses, tier):
        rows = self._call("GET", "/jobs", user, params={"select": "id", "owner_id": _eq(user.id), "created_at": f"gte.{since_iso}",
                                                       "status": f"in.({','.join(statuses)})", "input->>tier": _eq(tier), "limit": "1000"})
        return len(rows)

    # ------------------------------------------------------------ Phase 3 and 3b
    def create_model(self, user, record):
        return self._insert("building_models", user, record)

    def get_model(self, user, model_id):
        return self._one("building_models", user, model_id)

    def list_models(self, user, project_id):
        return self._call("GET", "/building_models", user, params={"select": "*", "project_id": _eq(project_id), "owner_id": _eq(user.id), "order": "created_at.desc"})

    def add_components(self, user, rows):
        for i in range(0, len(rows), 500):  # PostgREST bulk insert, in batches
            self._call("POST", "/building_components", user, json=[{**r, "owner_id": user.id} for r in rows[i:i + 500]], prefer="return=minimal")

    def list_components(self, user, model_id, limit=5000):
        return self._call("GET", "/building_components", user, params={"select": "*", "model_id": _eq(model_id), "owner_id": _eq(user.id), "limit": str(limit)})

    # ------------------------------------------------------------ walkthrough shots and videos
    def create_shot(self, user, record):
        return self._insert("camera_shots", user, record)

    def get_shot(self, user, shot_id):
        return self._one("camera_shots", user, shot_id)

    def list_shots(self, user, project_id):
        return self._call("GET", "/camera_shots", user, params={"select": "*", "project_id": _eq(project_id), "owner_id": _eq(user.id), "order": "position.asc,created_at.asc"})

    def update_shot(self, user, shot_id, fields):
        rows = self._call("PATCH", "/camera_shots", user, params={"id": _eq(shot_id), "owner_id": _eq(user.id)}, json=fields, prefer="return=representation")
        return rows[0] if rows else None

    def delete_shot(self, user, shot_id):
        rows = self._call("DELETE", "/camera_shots", user, params={"id": _eq(shot_id), "owner_id": _eq(user.id)}, prefer="return=representation")
        return bool(rows)

    def create_video(self, user, record):
        return self._insert("final_videos", user, record)

    def _delete(self, table, user, row_id):
        rows = self._call("DELETE", f"/{table}", user, params={"id": _eq(row_id), "owner_id": _eq(user.id)}, prefer="return=representation")
        return bool(rows)

    def get_video(self, user, video_id):
        return self._one("final_videos", user, video_id)

    def delete_video(self, user, video_id):
        return self._delete("final_videos", user, video_id)

    def delete_source_file(self, user, file_id):
        return self._delete("source_files", user, file_id)

    def delete_rendered_image(self, user, image_id):
        return self._delete("rendered_images", user, image_id)

    def delete_model(self, user, model_id):
        return self._delete("building_models", user, model_id)

    def list_videos(self, user, project_id):
        return self._call("GET", "/final_videos", user, params={"select": "*", "project_id": _eq(project_id), "owner_id": _eq(user.id), "order": "created_at.desc"})

    def get_profile(self, user):
        try:
            rows = self._call("GET", "/profiles", user, params={"select": "id,plan,role,allowances", "id": _eq(user.id)})
        except BackendUnavailable:      # before migration 10 there is no allowances column
            rows = self._call("GET", "/profiles", user, params={"select": "id,plan,role", "id": _eq(user.id)})
        return rows[0] if rows else None

    def create_rendered_image(self, user, record):
        return self._insert("rendered_images", user, record)

    def get_rendered_image(self, user, image_id):
        return self._one("rendered_images", user, image_id)

    def list_rendered_images(self, user, project_id):
        return self._call("GET", "/rendered_images", user, params={"select": "*", "project_id": _eq(project_id), "owner_id": _eq(user.id), "order": "created_at.desc"})

    def create_usage_event(self, user, record):
        return self._insert("usage_events", user, record)

    def list_usage_events(self, user, limit=100):
        return self._call("GET", "/usage_events", user, params={"select": "*", "owner_id": _eq(user.id), "order": "created_at.desc", "limit": str(limit)})


class SupabaseStorage:
    def __init__(self, settings: Settings, client: httpx.Client | None = None):
        self._s = settings
        self._http = client or httpx.Client(base_url=f"{settings.supabase_url}/storage/v1", timeout=120)

    def _bucket(self, bucket):
        return bucket or self._s.storage_bucket

    def upload(self, user, path, data, content_type, bucket=None):
        headers = {**_user_headers(self._s, user), "Content-Type": content_type, "x-upsert": "false"}
        try:
            res = self._http.post(f"/object/{self._bucket(bucket)}/{path}", content=data, headers=headers)
        except httpx.HTTPError as exc:
            raise BackendUnavailable("File storage could not be reached.") from exc
        if res.status_code >= 400:
            raise BackendUnavailable(f"File storage returned {res.status_code} for the upload.")

    def upload_file(self, user, path, file_path, content_type, bucket=None):
        """Streams a file from disk in 1 MB pieces, so a large 3D model is never held in memory."""
        import os

        def pieces():
            with open(file_path, "rb") as fh:
                while chunk := fh.read(1024 * 1024):
                    yield chunk
        headers = {**_user_headers(self._s, user), "Content-Type": content_type, "x-upsert": "false", "Content-Length": str(os.path.getsize(file_path))}
        try:
            res = self._http.post(f"/object/{self._bucket(bucket)}/{path}", content=pieces(), headers=headers, timeout=httpx.Timeout(600, connect=20))
        except httpx.HTTPError as exc:
            raise BackendUnavailable("File storage could not be reached.") from exc
        if res.status_code >= 400:
            raise BackendUnavailable(f"File storage returned {res.status_code} for the upload.")

    def remove(self, user, paths, bucket=None):
        if not paths:
            return
        try:
            res = self._http.request("DELETE", f"/object/{self._bucket(bucket)}", json={"prefixes": paths}, headers=_user_headers(self._s, user))
        except httpx.HTTPError as exc:
            raise BackendUnavailable("File storage could not be reached.") from exc
        if res.status_code >= 400:
            raise BackendUnavailable(f"File storage returned {res.status_code} when deleting files.")

    def download(self, user, path, bucket=None):
        try:
            res = self._http.get(f"/object/{self._bucket(bucket)}/{path}", headers=_user_headers(self._s, user))
        except httpx.HTTPError as exc:
            raise BackendUnavailable("File storage could not be reached.") from exc
        if res.status_code >= 400:
            raise BackendUnavailable(f"File storage returned {res.status_code} when reading a file.")
        return res.content

    def signed_urls(self, user, paths, bucket=None, expires_in=3600):
        """Short-lived links the browser can open directly; signing as the user means storage policies still apply."""
        if not paths:
            return {}
        try:
            res = self._http.post(f"/object/sign/{self._bucket(bucket)}", json={"expiresIn": expires_in, "paths": paths}, headers=_user_headers(self._s, user))
        except httpx.HTTPError as exc:
            raise BackendUnavailable("File storage could not be reached.") from exc
        if res.status_code >= 400:
            raise BackendUnavailable(f"File storage returned {res.status_code} when signing links.")
        out = {}
        for item in res.json():
            link = item.get("signedURL") or item.get("signedUrl")
            if item.get("error") or not link:
                continue
            url = link if link.startswith("http") else f"{self._s.supabase_url}/storage/v1{link}"
            out[item["path"]] = url
        return out

    def public_url(self, path, bucket):
        """A file in a public folder (a published Buyer page's model): anyone with the link can open it."""
        return f"{self._s.supabase_url}/storage/v1/object/public/{bucket}/{quote(path)}"
