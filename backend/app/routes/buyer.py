"""Buyer pages: a public, one-link 3D sales page made from a model (one page per model).

The owner publishes from the Studio: the page's words and contact, which setting surrounds the building, and the
model's materials, light and front. The model file is copied into the public "buyer-pages" folder under the page's
unguessable slug, only while the page is published; unpublishing removes it. Anyone with the link reads the page
through /api/public/buyer/{slug}, which returns only what the page shows (never the owner, the project, costs,
prompts or source files)."""

from __future__ import annotations

import logging
import re
import secrets
import time
import uuid
from datetime import datetime, timezone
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


class PublishIn(_Strict):
    settings: PageSettings
    scene: Scene = Scene()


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


def _owner_view(page: dict | None) -> dict:
    if not page:
        return {"page": None}
    return {"page": {"id": page["id"], "slug": page["slug"], "path": f"/p/{page['slug']}", "published": bool(page.get("published")),
                     "published_at": page.get("published_at"), "updated_at": page.get("updated_at"), "settings": page.get("settings") or {}}}


@router.get("/models/{model_id}/buyer-page")
def get_page(model_id: uuid.UUID, request: Request, user: CurrentUser = Depends(get_current_user)):
    _own_model(request, user, model_id)
    return _owner_view(_repo(request).get_buyer_page(user, str(model_id)))


@router.post("/models/{model_id}/buyer-page")
def publish(model_id: uuid.UUID, body: PublishIn, request: Request, user: CurrentUser = Depends(get_current_user)):
    """Publishes the page (or updates it: the link stays the same). The model file is copied as it is now."""
    model = _own_model(request, user, model_id)
    repo, storage, settings = _repo(request), _storage(request), request.app.state.settings
    page = repo.get_buyer_page(user, str(model_id))
    slug = page["slug"] if page else _new_slug(body.settings.name)
    fields = {"project_id": model["project_id"], "slug": slug, "settings": body.settings.model_dump(), "scene": body.scene.model_dump()}
    # the row first (the storage folder belongs to the page's owner through it), then the file, then published
    page = repo.put_buyer_page(user, str(model_id), {**fields, **({} if page else {"published": False})})
    old = page.get("glb_path")
    new = f"{slug}/model-{int(time.time() * 1000)}.glb"
    data = storage.download(user, model["glb_path"], bucket=settings.models_bucket)
    storage.upload(user, new, data, "model/gltf-binary", bucket=settings.buyer_bucket)
    page = repo.update_buyer_page(user, str(model_id), {"glb_path": new, "published": True, "published_at": datetime.now(timezone.utc).isoformat()})
    if old and old != new:
        try:
            storage.remove(user, [old], bucket=settings.buyer_bucket)
        except BackendUnavailable:
            log.warning("the old Buyer page file %s could not be removed", old)
    return _owner_view(page)


@router.delete("/models/{model_id}/buyer-page")
def unpublish(model_id: uuid.UUID, request: Request, user: CurrentUser = Depends(get_current_user)):
    """Takes the page offline at once and removes its public file. Its words stay, so publishing again keeps the link."""
    _own_model(request, user, model_id)
    repo, storage, settings = _repo(request), _storage(request), request.app.state.settings
    page = repo.get_buyer_page(user, str(model_id))
    if not page:
        raise HTTPException(404, "This model has no Buyer page.")
    old = page.get("glb_path")
    page = repo.update_buyer_page(user, str(model_id), {"published": False, "glb_path": None})
    if old:
        storage.remove(user, [old], bucket=settings.buyer_bucket)
    return _owner_view(page)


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
    settings = request.app.state.settings
    body = {"slug": page["slug"], "settings": page.get("settings") or {}, "scene": page.get("scene") or {}, "units": page.get("units") or [],
            "model_url": request.app.state.storage.public_url(page["glb_path"], settings.buyer_bucket), "published_at": page.get("published_at")}
    return JSONResponse(body, headers={"Cache-Control": "public, max-age=30"})


@public_router.get("/p/{slug}", include_in_schema=False)
def page_html(slug: str, request: Request):
    import os
    web = request.app.state.settings.web_dir
    if not web or not os.path.isfile(os.path.join(web, "buyer.html")):
        raise HTTPException(404, "Not found")
    return FileResponse(os.path.join(web, "buyer.html"), media_type="text/html", headers={"Cache-Control": "no-cache"})
