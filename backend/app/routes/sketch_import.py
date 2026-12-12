"""Ollic Sketch, Import plan: the plans people bring into a sketch (pictures and PDF pages to trace over; CAD drawings
from the next phases). Each file is kept privately in the "sketch-imports" storage folder, under
<owner id>/<sketch id>/<time>-<name>; only the sketch's owner can add, read or remove it. The sketch itself only keeps
the file's path (in its refImages list), so a sketch opened on another device fetches its pictures from here."""

from __future__ import annotations

import io
import re
import time
import uuid

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, Response, UploadFile, status
from PIL import Image, UnidentifiedImageError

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
    """When a sketch is deleted, its plans go with it (the ones it still lists)."""
    prefix = f"{user.id}/{row['id']}/"
    paths = [p for p in ((x or {}).get("file") for x in ((row.get("doc") or {}).get("refImages") or [])) if isinstance(p, str) and p.startswith(prefix)]
    if paths:
        try:
            request.app.state.storage.remove(user, paths, bucket=BUCKET)
        except BackendUnavailable:
            pass
