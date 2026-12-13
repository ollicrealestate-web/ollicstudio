// Calls to the Ollic backend, always with the signed-in user's token.
import { accessToken } from "./session.js";

const base = () => (window.OLLIC_CONFIG?.apiUrl || "").replace(/\/$/, "") + "/api";

export class ApiError extends Error {
  constructor(status, detail) {
    super(typeof detail === "string" ? detail : detail?.reason || "Request failed.");
    this.status = status;
    this.code = detail?.code;
  }
}

async function request(method, path, body, retry = true, extra = {}) {
  const token = await accessToken();
  if (!token) throw new ApiError(401, "Sign in to continue.");
  let res;
  try {
    res = await fetch(base() + path, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}), ...extra }, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError(0, "Could not reach the Ollic server. Check your connection and try again.");
  }
  if (res.status === 401 && retry && (await accessToken(true))) return request(method, path, body, false, extra);
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.detail || "Request failed.");
  return data;
}

/** A file from the server as text (an SVG QR code), with the user's token. */
async function requestText(path) {
  const token = await accessToken();
  if (!token) throw new ApiError(401, "Sign in to continue.");
  const res = await fetch(base() + path, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
  if (!res) throw new ApiError(0, "Could not reach the Ollic server. Check your connection and try again.");
  if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).detail || "Request failed.");
  return res.text();
}

export const api = {
  getBuyerPage: modelId => request("GET", `/models/${modelId}/buyer-page`),
  publishBuyerPage: (modelId, body) => request("POST", `/models/${modelId}/buyer-page`, body),
  unpublishBuyerPage: modelId => request("DELETE", `/models/${modelId}/buyer-page`),
  getUnits: modelId => request("GET", `/models/${modelId}/units`),
  putUnits: (modelId, units) => request("PUT", `/models/${modelId}/units`, { units }),
  buyerPageQr: (modelId, origin) => requestText(`/models/${modelId}/buyer-page/qr.svg?origin=${encodeURIComponent(origin)}`),
  buyerLeads: modelId => request("GET", `/models/${modelId}/buyer-page/leads`),
  setLeadStatus: (modelId, leadId, status) => request("PATCH", `/models/${modelId}/buyer-page/leads/${leadId}`, { status }),
  buyerLeadsCsv: modelId => requestText(`/models/${modelId}/buyer-page/leads.csv`),
  buyerNumbers: (modelId, days = 30) => request("GET", `/models/${modelId}/buyer-page/numbers?days=${days}`),
  // realistic materials: what each part of a model shows (what the user changed), favourites and recently used
  getModelMaterials: modelId => request("GET", `/models/${modelId}/materials`),
  putModelMaterials: (modelId, assignments) => request("PUT", `/models/${modelId}/materials`, { assignments }),
  getMaterialPrefs: () => request("GET", "/material-prefs"),
  putMaterialPrefs: prefs => request("PUT", "/material-prefs", prefs),
  getCameras: modelId => request("GET", `/models/${modelId}/cameras`),
  putCameras: (modelId, body) => request("PUT", `/models/${modelId}/cameras`, body),
  cameraWords: (text, buildingHeight) => request("POST", "/camera/words", { text, building_height: buildingHeight }),
  matchPicture: (blob, buildingHeight) => { const f = new FormData(); f.append("image", blob, "picture.jpg"); f.append("building_height", String(buildingHeight)); return postForm("/camera/match-picture", f, null, "Ollic AI could not read the picture"); },
  listMyMaterials: () => request("GET", "/my-materials"),
  /** The model's IFC with the materials chosen in the 3D preview written into it, as a file. */
  ifcWithMaterials: async (modelId, body) => {
    const token = await accessToken();
    if (!token) throw new ApiError(401, "Sign in to continue.");
    const res = await fetch(base() + `/models/${modelId}/ifc-with-materials`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new ApiError(res.status, d.detail || "The IFC could not be made."); }
    const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") || "")?.[1] || "model with materials.ifc";
    return { blob: await res.blob(), name };
  },
  deleteMyMaterial: id => request("DELETE", `/my-materials/${id.replace(/^my-/, "")}`),
  createMyMaterial: (form, onProgress) => postForm("/my-materials", form, onProgress, "The material could not be saved"),
  suggestMaterial: blob => { const f = new FormData(); f.append("image", blob, "photo.jpg"); return postForm("/my-materials/suggest", f, null, "Ollic AI could not look at the photo"); },
  // Sketch (the plan and 3D modeller): one JSON document per sketch, owned by the user
  listSketches: () => request("GET", "/sketches"),
  createSketch: body => request("POST", "/sketches", body),
  getSketch: id => request("GET", `/sketches/${id}`),
  // Ollic Sketch, Import plan: the plans kept privately with a sketch
  uploadSketchImport: (sketchId, blob, name, onProgress) => { const f = new FormData(); f.append("file", blob, name); f.append("name", name); return postForm(`/sketches/${sketchId}/imports`, f, onProgress, "The plan could not be kept"); },
  sketchImportFile: async (sketchId, path) => {
    const token = await accessToken();
    if (!token) throw new ApiError(401, "Sign in to continue.");
    const res = await fetch(`${base()}/sketches/${sketchId}/imports/file?path=${encodeURIComponent(path)}`, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
    if (!res) throw new ApiError(0, "Could not reach the Ollic server. Check your connection and try again.");
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).detail || "The plan could not be fetched.");
    return res.blob();
  },
  convertEstimate: (sketchId, tiles = 1) => request("GET", `/sketches/${sketchId}/imports/convert/estimate?tiles=${tiles}`),
  convertPlan: (sketchId, body) => request("POST", `/sketches/${sketchId}/imports/convert`, body),
  deleteSketchImport: (sketchId, path) => request("DELETE", `/sketches/${sketchId}/imports?path=${encodeURIComponent(path)}`),
  updateSketch: (id, body) => request("PUT", `/sketches/${id}`, body),
  deleteSketch: id => request("DELETE", `/sketches/${id}`),
  // Ollic AI in Sketch ("Complete my design")
  aiConfig: () => request("GET", "/sketch-ai/config"),
  aiCreateSession: body => request("POST", "/sketch-ai/sessions", body),
  aiEstimate: q => request("GET", `/sketch-ai/estimate?${new URLSearchParams(q)}`),
  aiSession: id => request("GET", `/sketch-ai/sessions/${id}`),
  aiSessions: sketchId => request("GET", `/sketch-ai/sessions${sketchId ? `?sketch_id=${sketchId}` : ""}`),
  aiUpdateSession: (id, body) => request("PATCH", `/sketch-ai/sessions/${id}`, body),
  aiStep: (id, body) => request("POST", `/sketch-ai/sessions/${id}/step`, body),
  aiAddReference: (id, body) => request("POST", `/sketch-ai/sessions/${id}/references`, body),
  listProjects: () => request("GET", "/projects"),
  createProject: name => request("POST", "/projects", { name }),
  getProject: id => request("GET", `/projects/${id}`),
  deleteProject: id => request("DELETE", `/projects/${id}`),
  // Phase 2: concept renders. The key makes a double-click or a retry start one render, not two.
  startRender: (projectId, body, key) => request("POST", `/projects/${projectId}/architectural-render`, body, true, { "Idempotency-Key": key }),
  editRender: (renderId, instruction, key, extra = {}) => request("POST", `/renders/${renderId}/edit`, { instruction, ...extra }, true, { "Idempotency-Key": key }),
  outputs: projectId => request("GET", `/projects/${projectId}/outputs`),
  cancelJob: id => request("POST", `/jobs/${id}/cancel`),
  writePrompt: (projectId, body) => request("POST", `/projects/${projectId}/render-prompt`, body),
  readPlan: (projectId, fileId) => request("POST", `/projects/${projectId}/plan/read`, { source_file_id: fileId }),
  fileLink: (projectId, fileId) => request("GET", `/projects/${projectId}/files/${fileId}/link`),
  videos: projectId => request("GET", `/projects/${projectId}/videos`),
  deleteFile: (projectId, fileId) => request("DELETE", `/projects/${projectId}/files/${fileId}`),
  deleteRender: renderId => request("DELETE", `/renders/${renderId}`),
  deleteVideo: videoId => request("DELETE", `/videos/${videoId}`),
  makeClip: (projectId, body) => request("POST", `/projects/${projectId}/cinematic`, body),
  // the architect's model
  scenes: () => request("GET", "/scenes"),
  sceneFromImage: (projectId, fileId) => request("POST", `/projects/${projectId}/look/scene-from-image`, { file_id: fileId }),
  look: projectId => request("GET", `/projects/${projectId}/look`),
  saveLook: (projectId, look) => request("PUT", `/projects/${projectId}/look`, look),
  suggestLook: (projectId, body) => request("POST", `/projects/${projectId}/look/suggest`, body),
  addModelMaterials: (projectId, groups) => request("POST", `/projects/${projectId}/look/materials`, { groups }),
  revitToIfc: (projectId, fileId) => request("POST", `/projects/${projectId}/revit-to-ifc`, { source_file_id: fileId }),
  importIfc: (projectId, fileId, key) => request("POST", `/projects/${projectId}/import-ifc`, { source_file_id: fileId }, true, { "Idempotency-Key": key }),
  models: projectId => request("GET", `/projects/${projectId}/models`),
  // AI walkthroughs: Claude plans the shots; the options for filming them
  planFilm: (projectId, body) => request("POST", `/projects/${projectId}/film-plan`, body),
  filmEngines: () => request("GET", "/film/engines"),
  joinFilm: (projectId, body) => request("POST", `/projects/${projectId}/films/join`, body),
};

export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** Uploads one file with progress. Resolves with the stored file record. */
export async function uploadFile(projectId, file, onProgress) {
  const token = await accessToken();
  if (!token) throw new ApiError(401, "Sign in to continue.");
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${base()}/projects/${projectId}/uploads`);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onerror = () => reject(new ApiError(0, "The upload was interrupted. Check your connection and try again."));
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText || "{}"); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, data.detail || "The upload failed."));
    };
    const form = new FormData();
    form.append("file", file, file.name);
    xhr.send(form);
  });
}

/** Sends a finished animation video with its settings. Resolves with the export job. */
export async function uploadAnimation(projectId, blob, meta, onProgress) {
  const token = await accessToken();
  if (!token) throw new ApiError(401, "Sign in to continue.");
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${base()}/projects/${projectId}/animations`);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onerror = () => reject(new ApiError(0, "The upload was interrupted. Check your connection and export again."));
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText || "{}"); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, data.detail || "The upload failed."));
    };
    const form = new FormData();
    form.append("file", blob, "construction.mp4");
    form.append("meta", JSON.stringify(meta));
    xhr.send(form);
  });
}

/** Posts a form (a file and its settings) with upload progress. */
async function postForm(path, form, onProgress, failed) {
  const token = await accessToken();
  if (!token) throw new ApiError(401, "Sign in to continue.");
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${base()}${path}`);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = e => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onerror = () => reject(new ApiError(0, `${failed}: the connection was interrupted. Try again.`));
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText || "{}"); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, data.detail || `${failed}.`));
    };
    xhr.send(form);
  });
}

/** Saves a model this browser read from an IFC: the 3D file plus its report and parts. */
export function saveBrowserModel(projectId, glb, meta, onProgress) {
  const form = new FormData();
  form.append("file", new Blob([glb], { type: "model/gltf-binary" }), "model.glb");
  form.append("meta", JSON.stringify(meta));
  return postForm(`/projects/${projectId}/models/from-browser`, form, onProgress, "The 3D model could not be saved");
}

/** Sends the exact guide video of one walkthrough shot with its settings; resolves with the job. */
export function sendGold(projectId, blob, meta, onProgress) {
  const form = new FormData();
  form.append("file", blob, "gold.mp4");
  form.append("meta", JSON.stringify(meta));
  return postForm(`/projects/${projectId}/films/gold`, form, onProgress, "The gold lines could not be sent");
}
export function sendShot(projectId, blob, meta, onProgress) {
  const form = new FormData();
  form.append("file", blob, "guide.mp4");
  form.append("meta", JSON.stringify(meta));
  return postForm(`/projects/${projectId}/films`, form, onProgress, "The shot could not be sent");
}
