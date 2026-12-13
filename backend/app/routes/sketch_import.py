"""Ollic Sketch, Import plan: the plans people bring into a sketch (pictures and PDF pages to trace over, CAD drawings,
and pictures read by Ollic AI: Auto-convert). Each file is kept privately in the "sketch-imports" storage folder, under
<owner id>/<sketch id>/<time>-<name>; only the sketch's owner can add, read or remove it. The sketch itself only keeps
the file's path (in its refImages list), so a sketch opened on another device fetches its pictures from here."""

from __future__ import annotations

import io
import re
import time
import uuid

import base64
import binascii
import json
from datetime import datetime, timezone
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, Response, UploadFile, status
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from ..prompt_writer import PRICES
from ..sketch_ai import SketchAIFailed, tools_for

from ..auth import CurrentUser, get_current_user
from ..supabase import BackendUnavailable

router = APIRouter()
BUCKET = "sketch-imports"
MAX_BYTES = 50 * 1024 * 1024
MAX_PIXELS = 6000 * 6000 + 1           # the browser reduces larger pictures to 6000 px on the long side
NOT_FOUND = "Sketch not found."
Image.MAX_IMAGE_PIXELS = None           # checked here instead, with a plain message


def _owned(request: Request, user: CurrentUser, sketch_id: uuid.UUID) -> dict:
    row = request.app.state.repo.get_sketch(user, str(sketch_id))
    if not row or row.get("owner_id") != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    return row


def _kind(data: bytes) -> tuple[str, str] | None:
    """What a file really is, from its first bytes (not its name): (kind, content type)."""
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "picture", "image/png"
    if data[:3] == b"\xff\xd8\xff":
        return "picture", "image/jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "picture", "image/webp"
    if data[:5] == b"%PDF-":
        return "pdf", "application/pdf"
    head = data[:4096]
    if re.search(rb"(^|\n)\s*0\s*\r?\n\s*SECTION\s*\r?\n", head) and b"\x00" not in head:
        return "dxf", "application/dxf"
    return None


def _safe_name(name: str) -> str:
    base = re.sub(r"[^A-Za-z0-9._-]+", "-", (name or "plan").strip())[:80].strip("-.") or "plan"
    return base


def _path_of(user: CurrentUser, sketch_id: uuid.UUID, path: str) -> str:
    """A path given by the browser, accepted only inside this user's folder for this sketch."""
    prefix = f"{user.id}/{sketch_id}/"
    if not path.startswith(prefix) or ".." in path or "//" in path or len(path) > 300:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "File not found.")
    return path


@router.post("/sketches/{sketch_id}/imports", status_code=status.HTTP_201_CREATED)
def upload_import(sketch_id: uuid.UUID, request: Request, file: UploadFile = File(...), name: str = Form("plan"),
                  user: CurrentUser = Depends(get_current_user)):
    """Keeps a plan for this sketch. Pictures are checked to be real pictures (and not larger than 6000 x 6000)."""
    _owned(request, user, sketch_id)
    data = file.file.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "The file is larger than 50 MB.")
    if not data:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "The file is empty.")
    kind = _kind(data)
    if not kind:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "That file is not a plan Ollic Sketch can use: use a PNG, JPEG or WebP picture, a PDF or a DXF drawing.")
    what, content_type = kind
    width = height = None
    if what == "picture":
        try:
            img = Image.open(io.BytesIO(data))
            width, height = img.size
            if width * height > MAX_PIXELS:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "The picture is larger than 6000 x 6000 pixels.")
            img.verify()
        except HTTPException:
            raise
        except (UnidentifiedImageError, OSError, SyntaxError, ValueError) as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "That picture could not be read. Use a PNG, JPEG or WebP picture.") from exc
    ext = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "application/pdf": "pdf", "application/dxf": "dxf"}[content_type]
    stem = _safe_name(re.sub(r"\.[A-Za-z0-9]{1,5}$", "", name or ""))
    path = f"{user.id}/{sketch_id}/{int(time.time() * 1000)}-{uuid.uuid4().hex[:6]}-{stem}.{ext}"
    try:
        request.app.state.storage.upload(user, path, data, content_type, bucket=BUCKET)
    except BackendUnavailable as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "The plan could not be kept just now. It stays in this browser; it is sent again when you save.") from exc
    return {"path": path, "kind": what, "content_type": content_type, "size": len(data), "width": width, "height": height}


@router.get("/sketches/{sketch_id}/imports/file")
def import_file(sketch_id: uuid.UUID, request: Request, path: str = Query(..., max_length=300), user: CurrentUser = Depends(get_current_user)):
    """One of this sketch's plans, for a browser that does not have it yet (the sketch opened on another device)."""
    _owned(request, user, sketch_id)
    path = _path_of(user, sketch_id, path)
    try:
        data = request.app.state.storage.download(user, path, bucket=BUCKET)
    except (BackendUnavailable, KeyError) as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "File not found.") from exc
    kind = _kind(data)
    return Response(data, media_type=kind[1] if kind else "application/octet-stream",
                    headers={"Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff"})


@router.delete("/sketches/{sketch_id}/imports", status_code=status.HTTP_204_NO_CONTENT)
def delete_import(sketch_id: uuid.UUID, request: Request, path: str = Query(..., max_length=300), user: CurrentUser = Depends(get_current_user)):
    _owned(request, user, sketch_id)
    try:
        request.app.state.storage.remove(user, [_path_of(user, sketch_id, path)], bucket=BUCKET)
    except BackendUnavailable as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "The file could not be removed just now. Try again.") from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def remove_sketch_files(request: Request, user: CurrentUser, row: dict) -> None:
    """When a sketch is deleted, its plans go with it (the ones it still lists, and the pictures Ollic AI read)."""
    prefix = f"{user.id}/{row['id']}/"
    paths = [p for p in ((x or {}).get("file") for x in ((row.get("doc") or {}).get("refImages") or [])) if isinstance(p, str) and p.startswith(prefix)]
    try:
        for sess in request.app.state.repo.list_ai_sessions(user):
            if sess.get("owner_id") == user.id and sess.get("sketch_id") == str(row["id"]) and (sess.get("scope") or {}).get("kind") == CONVERT_KIND:
                paths += [r["path"] for r in sess.get("refs") or [] if isinstance(r, dict) and str(r.get("path", "")).startswith(prefix)]
    except BackendUnavailable:
        pass
    if paths:
        try:
            request.app.state.storage.remove(user, paths, bucket=BUCKET)
        except BackendUnavailable:
            pass


# ---------------------------------------------------------------- Auto-convert: Ollic AI reads a plan picture
CONVERT_KIND = "plan-convert"
CONVERT_SIDE = 2600            # the browser sends pictures (or tiles) at most this long on a side
CONVERT_TOKENS_OUT = 9000      # a full reading of a house plan
NOT_SET_UP = "Ollic AI is not set up on this server yet (the assistant key is missing)."


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _Pt(_Strict):
    x: float
    y: float


class _Wall(_Strict):
    x1: float
    y1: float
    x2: float
    y2: float
    thickness: float = Field(gt=0)


class _Door(_Strict):
    wall: int = Field(ge=0)
    x: float
    y: float
    width: float = Field(gt=0)
    hinge: _Pt | None = None
    into: _Pt | None = None
    style: Literal["single", "double", "sliding", "opening"] = "single"


class _Window(_Strict):
    wall: int = Field(ge=0)
    x: float
    y: float
    width: float = Field(gt=0)
    style: Literal["casement", "sliding", "fixed"] = "casement"


class _Column(_Strict):
    x: float
    y: float
    size: float = Field(gt=0)
    round: bool = False


class _Room(_Strict):
    name: str = Field(min_length=1, max_length=60)
    x: float
    y: float


class _Dim(_Strict):
    text: str = Field(max_length=30)
    value_mm: float = Field(gt=0, le=500000)
    x1: float
    y1: float
    x2: float
    y2: float


class PlanReading(_Strict):
    """What Ollic AI read, checked strictly: nothing extra, nothing outside the picture, sensible counts."""
    walls: list[_Wall] = Field(max_length=400)
    doors: list[_Door] = Field(max_length=200)
    windows: list[_Window] = Field(max_length=200)
    columns: list[_Column] = Field(max_length=200)
    rooms: list[_Room] = Field(max_length=100)
    dimensions: list[_Dim] = Field(max_length=200)
    note: str | None = Field(default=None, max_length=500)

    def check(self, w: int, h: int) -> "PlanReading":
        def inside(x, y, what):
            if not (-0.5 <= x <= w + 0.5 and -0.5 <= y <= h + 0.5):
                raise ValueError(f"{what} at ({x:.0f}, {y:.0f}) is outside the {w} x {h} picture")
        for i, a in enumerate(self.walls):
            inside(a.x1, a.y1, f"wall {i}"); inside(a.x2, a.y2, f"wall {i}")
            if a.thickness > max(w, h) / 4:
                raise ValueError(f"wall {i} is {a.thickness:.0f} px thick")
        for kind, items in (("door", self.doors), ("window", self.windows)):
            for i, o in enumerate(items):
                inside(o.x, o.y, f"{kind} {i}")
                if o.wall >= len(self.walls):
                    raise ValueError(f"{kind} {i} is in wall {o.wall}, which is not in the list")
        for i, c in enumerate(self.columns):
            inside(c.x, c.y, f"column {i}")
        for i, r in enumerate(self.rooms):
            inside(r.x, r.y, f"room {i}")
        for i, d in enumerate(self.dimensions):
            inside(d.x1, d.y1, f"dimension {i}"); inside(d.x2, d.y2, f"dimension {i}")
        return self


def _ai(request: Request):
    ai = request.app.state.sketch_ai
    if ai is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, NOT_SET_UP)
    return ai


def _model(request: Request) -> str:
    return getattr(request.app.state.sketch_ai, "model", None) or request.app.state.settings.claude_model


def convert_estimate_usd(model: str, tiles: int = 1) -> dict:
    """One reading per picture tile: the picture (about 1,600 px a side is about 3,400 tokens), the instructions, the answer."""
    pin, pout = (Decimal(p) for p in PRICES.get(model, PRICES["claude-opus-5-5"]))
    tin = tiles * (3400 + 2200)
    low = (Decimal(tin) * pin + Decimal(tiles * 2500) * pout) / 1_000_000
    high = (Decimal(tin) * pin + Decimal(tiles * CONVERT_TOKENS_OUT) * pout) / 1_000_000
    return {"low_usd": float(round(low, 2)), "high_usd": float(round(high, 2)), "tiles": tiles}


def _today_conversions(request: Request, user: CurrentUser) -> int:
    today = datetime.now(timezone.utc).date().isoformat()
    try:
        rows = request.app.state.repo.list_ai_sessions(user)
    except BackendUnavailable:
        return 0
    return sum(1 for r in rows if r.get("owner_id") == user.id and (r.get("scope") or {}).get("kind") == CONVERT_KIND and str(r.get("created_at") or today).startswith(today))


@router.get("/sketches/{sketch_id}/imports/convert/estimate")
def convert_estimate(sketch_id: uuid.UUID, request: Request, tiles: int = Query(1, ge=1, le=9), user: CurrentUser = Depends(get_current_user)):
    _owned(request, user, sketch_id)
    limit = request.app.state.settings.sketch_convert_daily_limit
    return {**convert_estimate_usd(_model(request), tiles), "available": request.app.state.sketch_ai is not None,
            "left_today": max(0, limit - _today_conversions(request, user)), "daily_limit": limit}


class ConvertIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    image: str = Field(max_length=16 * 1024 * 1024)            # a data URL (PNG or JPEG)
    session_id: uuid.UUID | None = None                        # later tiles of the same picture go in the same session
    tile: int = Field(default=0, ge=0, le=8)
    tiles: int = Field(default=1, ge=1, le=9)

    @model_validator(mode="after")
    def _tile_in_range(self):
        if self.tile >= self.tiles:
            raise ValueError("tile must be less than tiles")
        return self


@router.post("/sketches/{sketch_id}/imports/convert")
def convert(sketch_id: uuid.UUID, body: ConvertIn, request: Request, user: CurrentUser = Depends(get_current_user)):
    """Ollic AI reads one prepared plan picture (or one tile of it) and says what is drawn, in its pixels. The answer is
    checked strictly before it is returned; the browser then tidies it with geometry and puts it in the AI proposal."""
    _owned(request, user, sketch_id)
    ai = _ai(request)
    repo = request.app.state.repo
    try:
        raw = base64.b64decode(body.image.split(",", 1)[-1], validate=True)
        img = Image.open(io.BytesIO(raw))
        w, h = img.size
        if max(w, h) > CONVERT_SIDE or w * h > CONVERT_SIDE * CONVERT_SIDE:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"The picture is larger than {CONVERT_SIDE} pixels on a side.")
        img.verify()
        fmt = Image.open(io.BytesIO(raw)).format
    except HTTPException:
        raise
    except (binascii.Error, ValueError, UnidentifiedImageError, OSError, SyntaxError) as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "That is not a picture (use PNG or JPEG).") from exc
    if fmt not in ("PNG", "JPEG"):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "That is not a picture (use PNG or JPEG).")
    media = "image/png" if fmt == "PNG" else "image/jpeg"
    # the session: a new one for the first tile (counted against today's limit), the same one for the rest
    if body.session_id:
        sess = repo.get_ai_session(user, str(body.session_id))
        if not sess or sess.get("owner_id") != user.id or (sess.get("scope") or {}).get("kind") != CONVERT_KIND or sess.get("sketch_id") != str(sketch_id):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Session not found.")
    else:
        limit = request.app.state.settings.sketch_convert_daily_limit
        if _today_conversions(request, user) >= limit:
            raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, f"Today's Auto-convert allowance ({limit}) is used up. Trace over the plan, or try again tomorrow.")
        est = convert_estimate_usd(_model(request), body.tiles)
        sess = repo.create_ai_session(user, {"sketch_id": str(sketch_id), "detail": None, "scope": {"kind": CONVERT_KIND, "tiles": body.tiles},
                                             "estimate_usd": est["high_usd"], "stage": "read_plan", "status": "open"})
    sid = sess["id"]
    # the picture is kept privately with the sketch (deleted with it)
    path = f"{user.id}/{sketch_id}/{int(time.time() * 1000)}-{uuid.uuid4().hex[:6]}-convert-{body.tile + 1}.{'png' if fmt == 'PNG' else 'jpg'}"
    try:
        request.app.state.storage.upload(user, path, raw, media, bucket=BUCKET)
        repo.update_ai_session(user, str(sid), {"refs": list(sess.get("refs") or []) + [{"n": body.tile + 1, "path": path, "width": w, "height": h}]})
    except BackendUnavailable as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "The picture could not be kept just now. Try again.") from exc
    text = (f"This floor plan picture is {w} x {h} pixels" + (f" (part {body.tile + 1} of {body.tiles} of a larger plan; report only what is in this part)" if body.tiles > 1 else "")
            + ". Read it and call read_plan once.")
    messages = [{"role": "user", "content": [{"type": "image", "source": {"type": "base64", "media_type": media, "data": base64.b64encode(raw).decode()}}, {"type": "text", "text": text}]}]
    try:
        out = ai.step(stage="read_plan", messages=messages, tools=tools_for("read_plan", []))
    except SketchAIFailed as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, f"Ollic AI could not read the plan just now ({exc}). The picture stays placed: trace over it, or try again.") from exc
    u = out.get("usage") or {}
    tin = int(u.get("input_tokens") or 0) + int(u.get("cache_creation_input_tokens") or 0) + int(u.get("cache_read_input_tokens") or 0)
    tout = int(u.get("output_tokens") or 0)
    cost = Decimal(out.get("cost_usd") or 0)
    repo.create_ai_call(user, {"session_id": str(sid), "stage": "read_plan", "model": out.get("model") or _model(request), "input_tokens": tin,
                               "output_tokens": tout, "cache_read_tokens": int(u.get("cache_read_input_tokens") or 0), "cost_usd": str(cost)})
    total = Decimal(str(sess.get("cost_usd") or 0)) + cost
    use = next((b for b in out.get("content") or [] if isinstance(b, dict) and b.get("type") == "tool_use" and b.get("name") == "read_plan"), None)
    problem = None
    reading = None
    if use is None:
        problem = "Ollic AI did not return a reading of the plan"
    else:
        try:
            reading = PlanReading.model_validate(use.get("input")).check(w, h)
        except (ValidationError, ValueError) as exc:
            first = exc.errors()[0] if isinstance(exc, ValidationError) and exc.errors() else None
            problem = f"Ollic AI's reading was not usable ({'.'.join(str(x) for x in first['loc'])}: {first['msg']})" if first else f"Ollic AI's reading was not usable ({exc})"
    repo.update_ai_session(user, str(sid), {"input_tokens": int(sess.get("input_tokens") or 0) + tin, "output_tokens": int(sess.get("output_tokens") or 0) + tout,
                                            "cost_usd": str(total), "status": "built" if reading else "stopped",
                                            **({"report": {"tile": body.tile, "problem": problem}} if problem else {})})
    if problem:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, f"{problem}. Nothing was added; the picture stays placed: trace over it, or try again.")
    return {"session_id": str(sid), "reading": json.loads(reading.model_dump_json()), "width": w, "height": h, "cost_usd": float(cost), "session_cost_usd": float(total)}
