"""Buyer pages: a public, one-link 3D sales page made from a model (one page per model).

The owner publishes from the Studio: the page's words and contact, which setting surrounds the building, and the
model's materials, light and front. The model file is copied into the public "buyer-pages" folder under the page's
unguessable slug, only while the page is published; unpublishing removes it. Anyone with the link reads the page
through /api/public/buyer/{slug}, which returns only what the page shows (never the owner, the project, costs,
prompts or source files)."""

from __future__ import annotations

import csv
import hashlib
import io
import logging
import re
import threading
import secrets
import time
import uuid
from collections import deque
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

from ..auth import CurrentUser, get_current_user
from ..supabase import BackendUnavailable
from .models import _own_model
from .projects import _repo, _storage

router = APIRouter()
public_router = APIRouter()
log = logging.getLogger("ollic.buyer")

SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{7,79}$")
SETTINGS = ("street", "estate", "garden", "waterfront", "plain")
_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789"          # no look-alikes (l, 1, o, 0)
_HEX = re.compile(r"^#[0-9a-fA-F]{6}$")
_PHONE = re.compile(r"^\+?[0-9 ()-]{7,20}$")
_EMAIL = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,190}\.[A-Za-z]{2,24}$")


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")   # only what the page shows is ever stored


class Contact(_Strict):
    whatsapp: str | None = Field(None, max_length=24)
    phone: str | None = Field(None, max_length=24)
    email: str | None = Field(None, max_length=254)

    @field_validator("whatsapp", "phone")
    @classmethod
    def _phone(cls, v):
        v = (v or "").strip() or None
        if v and not _PHONE.match(v):
            raise ValueError("a phone number has digits, spaces and + only")
        return v

    @field_validator("email")
    @classmethod
    def _email(cls, v):
        v = (v or "").strip() or None
        if v and not _EMAIL.match(v):
            raise ValueError("not an email address")
        return v


class Brand(_Strict):
    name: str = Field("OLLIC", min_length=1, max_length=60)
    colour: str = "#d42127"
    partner: str | None = Field(None, max_length=60)      # "with ..." (an agent or partner), shown beside the name

    @field_validator("name", "partner")
    @classmethod
    def _words(cls, v):
        return (" ".join(str(v).split()) or None) if v is not None else v

    @field_validator("colour")
    @classmethod
    def _c(cls, v):
        if not _HEX.match(v):
            raise ValueError("a colour like #d42127")
        return v.lower()


class Show(_Strict):
    floors: bool = True
    walk: bool = True
    gallery: bool = True
    prices: bool = False
    availability: bool = True


class PageSettings(_Strict):
    name: str = Field(..., min_length=1, max_length=80)
    tagline: str = Field("", max_length=140)
    address: str = Field("", max_length=160)
    city: str = Field("", max_length=60)
    brand: Brand = Brand()
    contact: Contact = Contact()
    show: Show = Show()
    setting: Literal["street", "estate", "garden", "waterfront", "plain"] = "estate"

    @field_validator("name", "tagline", "address", "city")
    @classmethod
    def _plain(cls, v):
        return " ".join(str(v).split())


class Light(_Strict):
    preset: str | None = Field(None, max_length=40)
    place: str | None = Field(None, max_length=40)
    minutes: float | None = Field(None, ge=0, le=1440)
    day: str | None = Field(None, max_length=10, pattern=r"^\d{4}-\d{2}-\d{2}$")
    exposure: float | None = Field(None, ge=-5, le=5)
    ground: str | None = Field(None, max_length=60)
    apron: str | None = Field(None, max_length=60)


class Scene(_Strict):
    assignments: dict[str, dict] = Field(default_factory=dict)   # the materials the owner set (as in the Studio)
    light: Light = Light()
    front: list[float] | None = Field(None, min_length=2, max_length=2)

    @field_validator("assignments")
    @classmethod
    def _a(cls, v):
        if len(v) > 20000:
            raise ValueError("too many material changes")
        for k, a in v.items():
            if len(k) > 200 or not isinstance(a, dict) or not isinstance(a.get("id"), str) or len(a["id"]) > 80:
                raise ValueError("a material change is not readable")
            if set(a) - {"id", "tint", "scale", "rotation", "rough", "offset"}:
                raise ValueError("a material change has unknown fields")
        return v


class GalleryPick(_Strict):
    kind: Literal["render", "film"]
    id: uuid.UUID


class ViewPose(_Strict):
    position: list[float] = Field(..., min_length=3, max_length=3)
    target: list[float] = Field(..., min_length=3, max_length=3)
    fov: float = Field(45, gt=5, lt=120)

    @field_validator("position", "target")
    @classmethod
    def _finite(cls, v):
        if any(not (-1e5 < x < 1e5) for x in v):
            raise ValueError("a view is out of range")
        return v


class ViewIn(_Strict):
    name: str = Field(..., min_length=1, max_length=80)
    pose: ViewPose


class PublishIn(_Strict):
    settings: PageSettings
    scene: Scene = Scene()
    gallery: list[GalleryPick] = Field(default_factory=list, max_length=24)   # the owner's renders and films to show
    views: list[ViewIn] = Field(default_factory=list, max_length=12)           # saved camera views, as buttons on the page
    logo: str | None = Field(None, max_length=2_000_000)                       # a new logo: data:image/png|jpeg|webp;base64,...
    remove_logo: bool = False


class Unit(_Strict):
    id: str = Field(..., min_length=1, max_length=60, pattern=r"^[A-Za-z0-9_-]+$")
    name: str = Field(..., min_length=1, max_length=60)
    floor: str | None = Field(None, max_length=200)
    bedrooms: int = Field(0, ge=0, le=20)
    area: float = Field(0, ge=0, le=100000)
    price: float | None = Field(None, ge=0, le=1e13)
    status: Literal["available", "reserved", "sold"] = "available"
    spaces: list[str] = Field(default_factory=list, max_length=300)

    @field_validator("spaces")
    @classmethod
    def _sp(cls, v):
        if any(not isinstance(x, str) or len(x) > 64 for x in v):
            raise ValueError("a room is not readable")
        return v


class UnitsIn(_Strict):
    units: list[Unit] = Field(default_factory=list, max_length=500)

    @field_validator("units")
    @classmethod
    def _unique(cls, v):
        if len({u.id for u in v}) != len(v):
            raise ValueError("two units have the same id")
        return v


@router.get("/models/{model_id}/units")
def get_units(model_id: uuid.UUID, request: Request, user: CurrentUser = Depends(get_current_user)):
    _own_model(request, user, model_id)
    row = _repo(request).get_model_units(user, str(model_id))
    return {"units": (row or {}).get("units") or [], "updated_at": (row or {}).get("updated_at")}


@router.put("/models/{model_id}/units")
def put_units(model_id: uuid.UUID, body: UnitsIn, request: Request, user: CurrentUser = Depends(get_current_user)):
    """The flats with their floor, bedrooms, size, price and status. A published page shows changes within a minute."""
    _own_model(request, user, model_id)
    row = _repo(request).put_model_units(user, str(model_id), [u.model_dump() for u in body.units])
    return {"units": row.get("units") or [], "updated_at": row.get("updated_at")}


def _new_slug(name: str) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:40].strip("-") or "building"
    return f"{base}-{''.join(secrets.choice(_ALPHABET) for _ in range(10))}"


def _owner_view(page: dict | None, request: Request | None = None, user: CurrentUser | None = None) -> dict:
    if not page:
        return {"page": None}
    assets, scene = page.get("assets") or {}, page.get("scene") or {}
    logo_url = None
    if assets.get("logo") and request is not None:
        try:
            logo_url = _storage(request).signed_urls(user, [assets["logo"]], bucket=request.app.state.settings.models_bucket).get(assets["logo"])
        except BackendUnavailable:
            logo_url = None
    return {"page": {"id": page["id"], "slug": page["slug"], "path": f"/p/{page['slug']}", "published": bool(page.get("published")),
                     "published_at": page.get("published_at"), "updated_at": page.get("updated_at"), "settings": page.get("settings") or {},
                     "gallery": assets.get("gallery") or [], "views": scene.get("views") or [], "logo_url": logo_url, "has_logo": bool(assets.get("logo")),
                     "notes": page.get("_notes") or []}}


@router.get("/models/{model_id}/buyer-page")
def get_page(model_id: uuid.UUID, request: Request, user: CurrentUser = Depends(get_current_user)):
    _own_model(request, user, model_id)
    return _owner_view(_repo(request).get_buyer_page(user, str(model_id)), request, user)


LOGO_PX = 512
FILM_MAX = 140 * 1024 * 1024        # the public folder takes files up to 150 MB
_PIC_TYPES = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp"}


def _logo_png(data_url: str) -> bytes:
    """A logo sent from the Studio, checked (a real PNG, JPEG or WebP picture) and redrawn as a PNG at most 512 px (so
    nothing but the picture is kept)."""
    import base64
    import io as _io

    from PIL import Image
    m = re.fullmatch(r"data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)", data_url or "")
    if not m:
        raise HTTPException(422, "The logo must be a PNG, JPEG or WebP picture.")
    try:
        raw = base64.b64decode(m.group(2), validate=False)
        im = Image.open(_io.BytesIO(raw)); im.verify()
        im = Image.open(_io.BytesIO(raw)); im.load()
    except Exception:
        raise HTTPException(422, "The logo picture could not be read.")
    if im.format not in ("PNG", "JPEG", "WEBP"):
        raise HTTPException(422, "The logo must be a PNG, JPEG or WebP picture.")
    im = im.convert("RGBA")
    im.thumbnail((LOGO_PX, LOGO_PX))
    out = _io.BytesIO(); im.save(out, format="PNG", optimize=True)
    return out.getvalue()


def _public_paths(page: dict | None) -> list[str]:
    """Every file a page has in the public folder: its model, logo, gallery and materials."""
    if not page:
        return []
    scene, settings = page.get("scene") or {}, page.get("settings") or {}
    paths = [page.get("glb_path"), (settings.get("brand") or {}).get("logo")]
    paths += [g.get("path") for g in scene.get("gallery") or []]
    paths += [p for m in scene.get("materials") or [] for p in (m.get("maps") or {}).values()]
    return [p for p in paths if isinstance(p, str) and p.startswith(page["slug"] + "/")]


@router.post("/models/{model_id}/buyer-page")
def publish(model_id: uuid.UUID, body: PublishIn, request: Request, user: CurrentUser = Depends(get_current_user)):
    """Publishes the page (or updates it: the link stays the same). The model file, the logo, the chosen renders and
    films, and the owner's own materials the model uses are copied into the page's public folder as they are now."""
    model = _own_model(request, user, model_id)
    repo, storage, settings = _repo(request), _storage(request), request.app.state.settings
    page = repo.get_buyer_page(user, str(model_id))
    old = page
    slug = page["slug"] if page else _new_slug(body.settings.name)
    assets = dict((page or {}).get("assets") or {})
    notes: list[str] = []
    page_settings = body.settings.model_dump()
    # everything is checked before anything changes: a refused publish leaves the page as it was
    logo_png = _logo_png(body.logo) if body.logo else None
    chosen = []
    for pick in body.gallery:
        row = repo.get_rendered_image(user, str(pick.id)) if pick.kind == "render" else repo.get_video(user, str(pick.id))
        if not row or row.get("project_id") != model["project_id"]:
            raise HTTPException(422, f"A {'picture' if pick.kind == 'render' else 'film'} chosen for the gallery is not one of this project's.")
        chosen.append((pick, row))
    # a new page's row first (the storage folder belongs to the page's owner through it), then the files, then published
    if not page:
        page = repo.put_buyer_page(user, str(model_id), {"project_id": model["project_id"], "slug": slug, "settings": page_settings,
                                                         "scene": body.scene.model_dump(), "published": False})
    ms = int(time.time() * 1000)
    folder = f"{slug}/v{ms}{secrets.token_hex(2)}"

    # the logo: a new one is kept privately (to publish again later) and copied to the page
    old_private_logo = assets.get("logo")
    if logo_png:
        png = logo_png
        private = f"{user.id}/{model['project_id']}/buyer-logo-{ms}.png"
        storage.upload(user, private, png, "image/png", bucket=settings.models_bucket)
        assets["logo"] = private
    elif body.remove_logo:
        assets.pop("logo", None)
    if assets.get("logo"):
        try:
            png = storage.download(user, assets["logo"], bucket=settings.models_bucket)
            storage.upload(user, f"{folder}/logo.png", png, "image/png", bucket=settings.buyer_bucket)
            page_settings["brand"]["logo"] = f"{folder}/logo.png"
        except (BackendUnavailable, KeyError):
            notes.append("The logo could not be copied; publish again to try once more.")

    # the gallery: the owner's own renders and films of this project
    gallery, picks = [], []
    for i, (pick, row) in enumerate(chosen):
        try:
            if pick.kind == "render":
                ext = (row["storage_path"].rsplit(".", 1)[-1] or "jpg").lower()
                data = storage.download(user, row["storage_path"], bucket=settings.renders_bucket)
                path = f"{folder}/g{i}.{ext if ext in _PIC_TYPES else 'jpg'}"
                storage.upload(user, path, data, _PIC_TYPES.get(ext, "image/jpeg"), bucket=settings.buyer_bucket)
                gallery.append({"kind": "render", "path": path, "label": row.get("label"), "w": row.get("width"), "h": row.get("height")})
            else:
                data = storage.download(user, row["storage_path"], bucket=settings.videos_bucket)
                if len(data) > FILM_MAX:
                    notes.append(f"The film \"{row.get('title') or 'film'}\" is larger than 140 MB, so it was left out.")
                    continue
                path = f"{folder}/g{i}.mp4"
                storage.upload(user, path, data, "video/mp4", bucket=settings.buyer_bucket)
                gallery.append({"kind": "film", "path": path, "title": row.get("title"), "label": row.get("label"), "w": row.get("width"), "h": row.get("height"),
                                "duration": float(row.get("duration_s") or 0)})
            picks.append({"kind": pick.kind, "id": str(pick.id)})
        except (BackendUnavailable, KeyError):
            notes.append("A gallery item could not be copied; publish again to try once more.")
    assets["gallery"] = picks

    # the owner's own materials the model uses (made from their photos): copied so buyers see them too
    materials = []
    mine = sorted({a["id"][3:] for a in body.scene.assignments.values() if str(a.get("id", "")).startswith("my-")})
    for mid in mine[:40]:
        try:
            row = repo.get_user_material(user, mid)
        except BackendUnavailable:
            row = None
        if not row:
            continue
        st, maps = row.get("settings") or {}, {}
        for k, src in (row.get("maps") or {}).items():
            if k not in ("color", "normal", "rough", "ao"):
                continue
            ext = src.rsplit(".", 1)[-1].lower()
            try:
                data = storage.download(user, src, bucket="user-materials")
            except (BackendUnavailable, KeyError):
                continue
            path = f"{folder}/m/{mid}/{k}.{ext if ext in _PIC_TYPES else 'jpg'}"
            storage.upload(user, path, data, _PIC_TYPES.get(ext, "image/jpeg"), bucket=settings.buyer_bucket)
            maps[k] = path
        if maps.get("color"):
            materials.append({"id": f"my-{mid}", "name": row["name"], "cls": row["cls"], "size": st.get("size", 1), "sizeV": st.get("sizeV"),
                              "rough": st.get("rough", 0.6), "metal": st.get("metal", 0), "plain": st.get("plain", "#cccccc"), "maps": maps})

    # the model
    new = f"{slug}/model-{ms}.glb"
    data = storage.download(user, model["glb_path"], bucket=settings.models_bucket)
    storage.upload(user, new, data, "model/gltf-binary", bucket=settings.buyer_bucket)
    scene = {**body.scene.model_dump(), "gallery": gallery, "views": [v.model_dump() for v in body.views], "materials": materials}
    page = repo.update_buyer_page(user, str(model_id), {"project_id": model["project_id"], "glb_path": new, "published": True, "published_at": datetime.now(timezone.utc).isoformat(),
                                                       "settings": page_settings, "scene": scene, "assets": assets})
    # the old public copies, and a replaced private logo
    stale = [p for p in _public_paths(old) if p not in set(_public_paths(page))]
    for bucket, paths in ((settings.buyer_bucket, stale), (settings.models_bucket, [old_private_logo] if old_private_logo and old_private_logo != assets.get("logo") else [])):
        if paths:
            try:
                storage.remove(user, paths, bucket=bucket)
            except BackendUnavailable:
                log.warning("old Buyer page files could not be removed: %s", paths[:3])
    page["_notes"] = notes
    return _owner_view(page, request, user)


@router.delete("/models/{model_id}/buyer-page")
def unpublish(model_id: uuid.UUID, request: Request, user: CurrentUser = Depends(get_current_user)):
    """Takes the page offline at once and removes all its public files (model, logo, gallery, materials). Its words and
    choices stay, so publishing again keeps the link and brings everything back."""
    _own_model(request, user, model_id)
    repo, storage, settings = _repo(request), _storage(request), request.app.state.settings
    page = repo.get_buyer_page(user, str(model_id))
    if not page:
        raise HTTPException(404, "This model has no Buyer page.")
    paths = _public_paths(page)
    page = repo.update_buyer_page(user, str(model_id), {"published": False, "glb_path": None})
    if paths:
        storage.remove(user, paths, bucket=settings.buyer_bucket)
    return _owner_view(page, request, user)


@router.get("/models/{model_id}/buyer-page/qr.svg")
def qr_code(model_id: uuid.UUID, request: Request, origin: str = Query(..., max_length=200), user: CurrentUser = Depends(get_current_user)):
    """The page's link as a QR code (to print on flyers and site boards). origin: the site's address, as the Studio sees it."""
    _own_model(request, user, model_id)
    if not re.fullmatch(r"https?://[A-Za-z0-9.-]+(:\d{2,5})?", origin):
        raise HTTPException(422, "The site's address is not valid.")
    page = _repo(request).get_buyer_page(user, str(model_id))
    if not page:
        raise HTTPException(404, "This model has no Buyer page.")
    import io

    import segno
    buf = io.BytesIO()
    segno.make(f"{origin}/p/{page['slug']}", error="m").save(buf, kind="svg", scale=8, border=2, dark="#111111", xmldecl=False)
    return Response(buf.getvalue(), media_type="image/svg+xml", headers={"Cache-Control": "no-store"})


# ---------------------------------------------------------------- the public side (no sign-in)
@public_router.get("/api/public/buyer/{slug}")
def public_page(slug: str, request: Request):
    if not SLUG.match(slug):
        raise HTTPException(404, "This page is not available.")
    page = request.app.state.repo.public_buyer_page(slug)
    if not page or not page.get("glb_path"):
        return JSONResponse({"detail": "This page is no longer available."}, status_code=404, headers={"Cache-Control": "no-store"})
    settings, storage = request.app.state.settings, request.app.state.storage
    url = lambda p: storage.public_url(p, settings.buyer_bucket)   # noqa: E731
    page_settings, scene = dict(page.get("settings") or {}), dict(page.get("scene") or {})
    brand = dict(page_settings.get("brand") or {})
    logo = brand.pop("logo", None)
    page_settings["brand"] = brand
    gallery = [{k: v for k, v in {**{k: g.get(k) for k in ("kind", "label", "title", "w", "h", "duration")}, "url": url(g["path"])}.items() if v is not None}
               for g in scene.pop("gallery", None) or [] if g.get("path")]
    materials = [{**{k: v for k, v in m.items() if k != "maps"}, "urls": {k: url(p) for k, p in (m.get("maps") or {}).items()}} for m in scene.pop("materials", None) or []]
    views = scene.pop("views", None) or []
    body = {"slug": page["slug"], "settings": page_settings, "scene": scene, "units": page.get("units") or [],
            "model_url": url(page["glb_path"]), "logo_url": url(logo) if logo else None, "gallery": gallery, "views": views, "materials": materials,
            "published_at": page.get("published_at")}
    return JSONResponse(body, headers={"Cache-Control": "public, max-age=30"})


@public_router.get("/p/{slug}", include_in_schema=False)
def page_html(slug: str, request: Request):
    import os
    web = request.app.state.settings.web_dir
    if not web or not os.path.isfile(os.path.join(web, "buyer.html")):
        raise HTTPException(404, "Not found")
    return FileResponse(os.path.join(web, "buyer.html"), media_type="text/html", headers={"Cache-Control": "no-cache"})


# ---------------------------------------------------------------- leads: a buyer asks to inspect (or asks a question)
LEAD_STATUSES = ("new", "contacted", "visited", "closed")
EVENTS = ("view", "enter", "whatsapp", "call", "email", "unit")
MIN_FILL_MS = 2000                 # a person takes longer than this to fill the form; a script does not


class LeadIn(_Strict):
    kind: Literal["inspection", "question"] = "inspection"
    name: str = Field(..., min_length=2, max_length=80)
    phone: str | None = Field(None, max_length=24)
    email: str | None = Field(None, max_length=254)
    message: str | None = Field(None, max_length=1000)
    unit_id: str | None = Field(None, max_length=80, pattern=r"^[A-Za-z0-9_-]+$")
    visit_date: date | None = None
    website: str | None = Field(None, max_length=200)     # left empty by people (hidden from them); filled by robots
    elapsed_ms: int = Field(0, ge=0, le=86_400_000)

    @field_validator("name", "message")
    @classmethod
    def _plain(cls, v):
        if v is None:
            return v
        v = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", v).strip()
        if re.search(r"https?://|www\.", v or "", re.I) and len(re.findall(r"https?://|www\.", v, re.I)) > 1:
            raise ValueError("Please leave out web links.")
        return v or None

    @field_validator("name")
    @classmethod
    def _name(cls, v):
        if not v or len(v) < 2:
            raise ValueError("Please write your name.")
        return v

    @field_validator("phone")
    @classmethod
    def _phone(cls, v):
        v = (v or "").strip() or None
        if v and not _PHONE.match(v):
            raise ValueError("Please write a phone number with digits only (and + for the country).")
        return v

    @field_validator("email")
    @classmethod
    def _email(cls, v):
        v = (v or "").strip() or None
        if v and not _EMAIL.match(v):
            raise ValueError("Please check the email address.")
        return v


class EventIn(_Strict):
    kind: Literal["view", "enter", "whatsapp", "call", "email", "unit"]


class LeadStatusIn(_Strict):
    status: Literal["new", "contacted", "visited", "closed"]


class _Limiter:
    """How often one visitor may do something (kept in this server's memory; the database keeps its own count too)."""

    def __init__(self, n: int, seconds: float):
        self.n, self.s, self.hits, self.lock = n, seconds, {}, threading.Lock()

    def allow(self, key: str) -> bool:
        now = time.monotonic()
        with self.lock:
            q = self.hits.setdefault(key, deque())
            while q and now - q[0] > self.s:
                q.popleft()
            if len(q) >= self.n:
                return False
            q.append(now)
            if len(self.hits) > 50_000:            # forget the oldest visitors rather than grow without end
                for k in list(self.hits)[:10_000]:
                    self.hits.pop(k, None)
            return True


_LEADS = _Limiter(5, 600)          # one visitor: 5 requests in 10 minutes, all pages
_EVENTS = _Limiter(120, 60)        # one visitor: 120 counted taps a minute
_SALT = secrets.token_hex(16)


def _visitor(request: Request) -> str:
    """A visitor as a hash of their address (never the address itself)."""
    fwd = (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
    ip = fwd or (request.client.host if request.client else "") or "unknown"
    salt = request.app.state.settings.supabase_jwt_secret or _SALT
    return hashlib.sha256(f"{salt}|{ip}".encode()).hexdigest()[:40]


@public_router.post("/api/public/buyer/{slug}/lead")
def submit_lead(slug: str, body: LeadIn, request: Request):
    """A buyer's request from the page. Kept for the page's owner only; nothing of it is shown on the page."""
    if not SLUG.match(slug):
        raise HTTPException(404, "This page is not available.")
    if not (body.phone or body.email):
        raise HTTPException(422, "Please give a phone number or an email address, so we can reply.")
    if body.website or body.elapsed_ms < MIN_FILL_MS:
        log.info("a Buyer page request was left out as automated (%s)", "hidden field" if body.website else f"{body.elapsed_ms} ms")
        return {"ok": True}       # the sender is not told, so a robot does not learn what gave it away
    who = _visitor(request)
    if not _LEADS.allow(who):
        raise HTTPException(429, "Too many requests from here. Please try again in a few minutes, or use WhatsApp.")
    if body.visit_date and not (date.today() - timedelta(days=1) <= body.visit_date <= date.today() + timedelta(days=365)):
        raise HTTPException(422, "Please choose a day from today on.")
    lead = body.model_dump(exclude={"website", "elapsed_ms"})
    lead["visit_date"] = body.visit_date.isoformat() if body.visit_date else None
    lead["ip_hash"] = who
    res = request.app.state.repo.submit_buyer_lead(slug, lead)
    if not res.get("ok"):
        if res.get("error") == "rate":
            raise HTTPException(429, "Too many requests from here. Please try again in a few minutes, or use WhatsApp.")
        raise HTTPException(404, "This page is no longer available.")
    return {"ok": True}


@public_router.post("/api/public/buyer/{slug}/event", status_code=204)
def page_event(slug: str, body: EventIn, request: Request):
    """One more of something on the page (opened, walked in, WhatsApp, a call...): the owner's numbers. Nothing else is kept."""
    if SLUG.match(slug) and _EVENTS.allow(_visitor(request)):
        try:
            request.app.state.repo.buyer_page_event(slug, body.kind)
        except BackendUnavailable:
            log.warning("a Buyer page event could not be counted")
    return Response(status_code=204)


def _own_page(request: Request, user: CurrentUser, model_id: uuid.UUID) -> dict:
    _own_model(request, user, model_id)
    page = _repo(request).get_buyer_page(user, str(model_id))
    if not page:
        raise HTTPException(404, "This model has no Buyer page.")
    return page


@router.get("/models/{model_id}/buyer-page/leads")
def list_leads(model_id: uuid.UUID, request: Request, user: CurrentUser = Depends(get_current_user)):
    page = _own_page(request, user, model_id)
    return {"leads": _repo(request).list_buyer_leads(user, page["id"])}


@router.patch("/models/{model_id}/buyer-page/leads/{lead_id}")
def set_lead_status(model_id: uuid.UUID, lead_id: uuid.UUID, body: LeadStatusIn, request: Request, user: CurrentUser = Depends(get_current_user)):
    page = _own_page(request, user, model_id)
    lead = _repo(request).update_buyer_lead(user, page["id"], str(lead_id), body.status)
    if not lead:
        raise HTTPException(404, "This request was not found.")
    return {"lead": lead}


@router.get("/models/{model_id}/buyer-page/leads.csv")
def leads_csv(model_id: uuid.UUID, request: Request, user: CurrentUser = Depends(get_current_user)):
    """The requests as a spreadsheet file (opens in Excel or Google Sheets)."""
    page = _own_page(request, user, model_id)
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(["Received", "Name", "Phone", "Email", "Unit", "Day to visit", "Message", "Type", "Status"])
    for x in _repo(request).list_buyer_leads(user, page["id"]):
        cells = [x.get("created_at", "")[:16].replace("T", " "), x.get("name"), x.get("phone"), x.get("email"), x.get("unit_name"), x.get("visit_date"),
                 x.get("message"), x.get("kind"), x.get("status")]
        # a cell starting with = + - @ would run as a formula in a spreadsheet: written as text
        w.writerow([("'" + c) if isinstance(c, str) and c[:1] in "=+-@" else (c or "") for c in cells])
    name = re.sub(r"[^A-Za-z0-9-]+", "-", (page.get("settings") or {}).get("name") or "buyer-page").strip("-")[:60] or "buyer-page"
    return Response("\ufeff" + out.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{name}-requests.csv"', "Cache-Control": "no-store"})


@router.get("/models/{model_id}/buyer-page/numbers")
def numbers(model_id: uuid.UUID, request: Request, days: int = Query(30, ge=1, le=365), user: CurrentUser = Depends(get_current_user)):
    """How the page is doing: per day for the last days, and the totals."""
    page = _own_page(request, user, model_id)
    since = date.today() - timedelta(days=days - 1)
    rows = _repo(request).buyer_page_stats(user, page["id"], since.isoformat())
    per = {(since + timedelta(days=i)).isoformat(): {k: 0 for k in (*EVENTS, "lead")} for i in range(days)}
    for r in rows:
        if r["day"] in per and r["kind"] in per[r["day"]]:
            per[r["day"]][r["kind"]] += int(r["n"])
    totals = {k: sum(d[k] for d in per.values()) for k in (*EVENTS, "lead")}
    return {"days": [{"day": d, **v} for d, v in per.items()], "totals": totals}
